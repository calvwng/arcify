import { readFolderActionContext, runFolderAction, runFolderMove } from './spotlight-folder-actions.js';
import { captureHelperSource } from './spotlight-helper-source.js';
import { captureRoutedOpenSource, runRoutedOpen, ROUTED_OPEN_FEATURE } from './spotlight-routed-open.js';
import { readSharedToday, openSharedToday } from './shared-today.js';
import { nativeSplitAvailable } from './today-split-action.js';
import { readSplitActionContext, runSplitAction } from './spotlight-split-actions.js';
import { SpotlightArchiveActions, ARCHIVE_OPEN_TYPE } from './spotlight-archive-actions.js';
import { normalizeSpaceColor } from './space-colors.js';
import { createSidebarNewTabLauncher } from './sidebar-new-tab-launch.js';
import { isStartupLauncherTab } from './startup-launcher-tab.js';
import { ownerOf, tabIds } from './space-store.js';
import { getSpaceBookmarkById, getSpaceBookmarkTree } from './space-bookmarks.js';
import { assertSavedMoveSettled } from './saved-move-lock.js';
import { existingSavedPin, observeLivePinFocus, observePinIntent, withSavedPinOpen } from './saved-pin-open.js';
import { Utils } from './utils.js';
import { projectTabTitle } from './tab-title-projection.js';
import { normalizeBrowserPageUrl } from './browser-page-url.js';
import { SIDEBAR_COMMAND_TYPE, createSidebarCommandHandler } from './sidebar-command.js';
import { registerSpotlightInvalidation } from './spotlight-invalidation.js';
import { readSpaceNavigationContext, runSpaceNavigation } from './spotlight-space-navigation.js';
import { readTabActionContext, runTabAction } from './spotlight-tab-actions.js';
import { readSpaceActionContext, runSpaceAction } from './spotlight-space-actions.js';
import { FOLDER_ACTIONS_FEATURE, FOLDER_ACTION_COMMANDS, SPLIT_ACTIONS_FEATURE, SPLIT_ACTION_COMMANDS, ARCHIVE_ACTIONS_FEATURE, SPACE_NAVIGATION_FEATURE, SPACE_NAVIGATION_COMMANDS, TAB_ACTIONS_FEATURE, TAB_ACTION_COMMANDS, SPACE_ACTIONS_FEATURE, SPACE_ACTION_COMMANDS, GLOBAL_FAVORITES_FEATURE, HELPER_SOURCE_FEATURE, PAIRING_GENERATION_KEY, PEER_KEY, bridgeError, trustedSender, validateRequest, responseFor, sendBridgeRequest, isWindowId, isSafeUrl } from './spotlight-bridge-protocol.js';

const COMMANDS = ['folderActionContext', ...FOLDER_ACTION_COMMANDS, 'openRoutedTab', 'openSharedToday', 'splitActionContext', ...SPLIT_ACTION_COMMANDS, 'archiveContext', 'reopenArchivedTab', 'hello', 'snapshot', 'activateSpace', 'activateTab', 'openTransient', 'openTab', 'navigateTab', 'openBookmark', 'openFavorite', 'actionContext', 'tabActionContext', 'navigationContext', ...SPACE_NAVIGATION_COMMANDS, ...SPACE_ACTION_COMMANDS, ...TAB_ACTION_COMMANDS];
const JOURNAL_KEY = 'spotlightBridgeRequests';

// Only reads Arcify's authoritative model. Group IDs/names never enter the protocol.
export async function getBridgeSnapshot(store, windowId, sharedToday = false) {
    const window = await chrome.windows.get(windowId);
    if (window.incognito || window.type && window.type !== 'normal' || store.isTransientWindow?.(windowId)) throw bridgeError('INVALID_WINDOW', 'Choose a normal browser window.');
    return store.run(() => readBridgeSnapshot(store, windowId, sharedToday));
}

async function readBridgeSnapshot(store, windowId, sharedToday = false) {
    if (sharedToday) (store.sharedTodayWindows ||= new Set()).add(windowId);
    // The queue hydrates transient ownership. A cold-worker check before run()
    // cannot yet prove that this window is ordinary.
    if (store.isTransientWindow?.(windowId)) throw bridgeError('INVALID_WINDOW', 'Use Open in Space from the Little Arc control tab.');
    if (await store.discoverBookmarkSpaces()) await store.persist();
    // Reconcile ownership before projecting either Spaces or Favorites.
    const favorites = store.favoriteStore ? (await store.favoriteStore.read(windowId)).favorites : null;
    if (store.favoriteStore?.ownershipPersistence?.refresh) await store.favoriteStore.ownershipPersistence.refresh({
        state: store.favoriteStore.state, items: store.favoriteStore.items });
    const sampled = await (store.queryTabs ? store.queryTabs({ windowId }) : chrome.tabs.query({ windowId }));
    if (store.isTransientWindow?.(windowId)) throw bridgeError('INVALID_WINDOW', 'Use Open in Space from the Little Arc control tab.');
    const live = sampled.filter(tab => !isStartupLauncherTab(tab) && !store.isTransientTab?.(tab));
    const byId = new Map(live.map(tab => [tab.id, tab]));
    const [bindings, overrides] = await Promise.all([Utils.getPinnedTabStates(), Utils.getTabNameOverrides()]);
    const spaces = store.spaces.map(space => ({
        id: space.id, name: space.name, color: normalizeSpaceColor(space.color), bookmarkFolderId: space.bookmarkFolderId,
        tabIds: tabIds(space).filter(id => byId.has(id)),
        pinnedTabIds: space.spaceBookmarks.filter(id => byId.has(id)),
        temporaryTabIds: space.temporaryTabs.filter(id => byId.has(id))
    }));
    const bookmarks = [];
    const bookmarksByTab = new Map();
    const warnings = [];
    for (const space of store.spaces) {
        let tree;
        try { tree = await getSpaceBookmarkTree(space); }
        catch {
            warnings.push({ code: 'BOOKMARKS_UNAVAILABLE', spaceId: space.id,
                message: `Saved pins in “${space.name}” are unavailable. Check its Arcify bookmark folder.` });
            continue;
        }
        const collect = node => {
            if (node.url) {
                const boundIds = space.spaceBookmarks.filter(id => byId.has(id) && String(bindings[id]?.bookmarkId) === String(node.id));
                for (const id of boundIds) bookmarksByTab.set(id, node);
                bookmarks.push({ id: node.id, spaceId: space.id, title: node.title, url: node.url, tabId: boundIds[0] ?? null });
            }
            for (const child of node.children || []) collect(child);
        };
        collect(tree);
    }
    return { windowId, capturedAt: Date.now(), activeSpaceId: spaces.some(s => s.id === store.active[windowId])
        ? store.active[windowId] : ownerOf(store.spaces, live.find(t => t.active)?.id)?.id || spaces[0]?.id || null,
    // Keep auxiliary local icon bytes out of v1: older peers reject extra keys.
    spaces, bookmarks, warnings, ...(sharedToday ? { sharedToday: await readSharedToday(store) } : {}), ...(favorites ? { favorites: favorites
        .map(({ id, title, url, sourceBookmarkId, tabId }) => {
            // Native close/move/unpin can happen after FavoriteStore.read, even
            // while this worker queue is held. Export bindings against the same
            // native sample as tabs; never rewrite ownership or guess by URL.
            const tab = byId.get(tabId);
            // Adoption receipts reserve ownership before pin conversion finishes;
            // only a committed ordinary binding may be exported while unpinned.
            const ordinary = store.favoriteStore.state.bindings.some(binding => binding.favoriteId === id
                && binding.windowId === windowId && binding.tabId === tabId && binding.mode === 'ordinary');
            return { id, title, url, sourceBookmarkId,
                tabId: tab && !store.favoriteStore.recovery?.entry(tab) && (tab.pinned || ordinary) && store.favoriteStore.ownsTab(tab) && !ownerOf(store.spaces, tabId) ? tabId : null };
        }) } : {}), tabs: live.map(tab => ({ id: tab.id, windowId, title: projectTabTitle(tab, {
        overrides, binding: bindings[tab.id], bookmark: bookmarksByTab.get(tab.id), isSpacePin: Boolean(ownerOf(store.spaces, tab.id)?.spaceBookmarks.includes(tab.id))
    }), url: tab.url || tab.pendingUrl || '',
        active: Boolean(tab.active), pinned: Boolean(tab.pinned), spaceId: ownerOf(store.spaces, tab.id)?.id || null })) };
}

// Use the same activate/assign operations as the sidebar; never replace stored spaces.
export async function runBridgeAction(store, request, snapshot, { beforeMutation = async () => {}, pinIntent } = {}) {
    const { command, windowId } = request;
    if (command === 'openSharedToday') return openSharedToday(store, { ...request, id: request.tabId }, { beforeMutation });
    if (store.isTransientWindow?.(windowId)) throw bridgeError('INVALID_WINDOW', 'Use Open in Space from the Little Arc control tab.');
    if (command === 'openTransient') {
        if (!store.transientWindows) throw bridgeError('UNSUPPORTED_COMMAND', 'This Arcify build does not support Little Arc.');
        const record = await store.transientWindows.openUnlocked({ url: request.url, originWindowId: windowId }, { beforeMutation });
        store.littleArcHeader?.remember(record, windowId);
        return { tabId: record.tabId, transientWindowId: record.windowId, token: record.token };
    }
    const spaceId = request.spaceId || snapshot.activeSpaceId;
    const findSpace = id => {
        const space = snapshot.spaces.find(s => s.id === id);
        if (!space) throw bridgeError('STALE_SPACE', 'This space no longer exists. Refresh Spotlight.');
        return space;
    };
    const findTab = id => {
        const tab = snapshot.tabs.find(t => t.id === id);
        if (!tab) throw bridgeError('STALE_TAB', 'This tab is no longer in the requested window. Refresh Spotlight.');
        return tab;
    };
    const focus = async tabId => {
        const tab = await chrome.tabs.get(tabId);
        if (store.isTransientTab?.(tab)) throw bridgeError('STALE_TAB', 'This page is still in Little Arc.');
        if (tab.windowId !== windowId) throw bridgeError('STALE_TAB', 'This tab moved to another window.');
        await beforeMutation();
        await chrome.tabs.update(tabId, { active: true });
        await beforeMutation();
        await chrome.windows.update(windowId, { focused: true });
        return tabId;
    };
    if (command === 'activateSpace') {
        const space = findSpace(spaceId);
        await beforeMutation();
        await store.applyAction({ action: 'activate', windowId, spaceId });
        const stored = store.spaces.find(s => s.id === spaceId);
        const tabId = space.tabIds.includes(stored?.lastTab) ? stored.lastTab : space.tabIds.at(-1);
        // An empty space remains empty, and changes no other window's active state.
        if (tabId) await focus(tabId);
        return { ...(tabId ? { tabId } : {}) };
    }
    if (command === 'activateTab' || command === 'navigateTab') {
        const tab = findTab(request.tabId);
        if (command === 'activateTab') {
            if (tab.spaceId) { await beforeMutation(); await store.applyAction({ action: 'activate', windowId, spaceId: tab.spaceId }); }
            return { tabId: await focus(tab.id) };
        }
        const current = await chrome.tabs.get(tab.id);
        if (store.isTransientTab?.(current)) throw bridgeError('STALE_TAB', 'Use Open in Space from the Little Arc control tab.');
        if (current.windowId !== windowId) throw bridgeError('STALE_TAB', 'This tab moved to another window.');
        await beforeMutation();
        await chrome.tabs.update(tab.id, { url: normalizeBrowserPageUrl(request.url) ?? request.url });
        return { tabId: tab.id };
    }
    if (command === 'openFavorite') {
        if (!store.favoriteStore) throw bridgeError('UNSUPPORTED_COMMAND', 'This Arcify build does not support saved Favorites.');
        const tab = await store.favoriteStore.open(request.favoriteId, windowId, { beforeMutation });
        return { tabId: tab.id };
    }
    const space = findSpace(spaceId);
    if (command !== 'openBookmark') return create();
    const intent = pinIntent || observePinIntent(windowId, store.watchWindowSpace(windowId, spaceId));
    return withSavedPinOpen(windowId, request.bookmarkId, async check => {
        await assertSavedMoveSettled();
        const stored = store.spaces.find(s => s.id === spaceId);
        const path = new Set();
        const bookmark = await getSpaceBookmarkById(stored, request.bookmarkId, path);
        if (!bookmark) throw bridgeError('STALE_BOOKMARK', 'This bookmark no longer belongs to this space.');
        if (!isSafeUrl(bookmark.url)) throw bridgeError('UNSUPPORTED_URL', 'This bookmark URL cannot be opened through Spotlight.');
        // A result snapshot can predate a panel opening or a native attachment.
        // Read the current strip including pending URLs before the final guard.
        const [bindings, tabs] = await Promise.all([Utils.getPinnedTabStates(), store.queryTabs({ windowId })]);
        let existing;
        try {
            existing = await existingSavedPin({ spaceId, folderId: space.bookmarkFolderId, windowId, bookmark,
                spaces: store.spaces, tabs, bindings });
        } catch (error) {
            throw bridgeError('STALE_BOOKMARK', error.message);
        }
        if (existing !== null) {
            check();
            const previousSpace = store.active[windowId], windowKey = store.windowKeys?.get(windowId);
            let activated = false;
            const watch = observeLivePinFocus({ windowId, spaceId, folderId:space.bookmarkFolderId,
                tabId:existing, bookmarkId:bookmark.id, path, intent });
            const verify = (tab, binding, expectedSpace) => {
                if (!watch.valid(tab, binding, store.spaces) || store.active[windowId] !== expectedSpace ||
                    store.isTransientWindow?.(windowId) || store.isGlobalTab(tab) || store.isTransientTab(tab) ||
                    store.windowKeys?.get(windowId) !== windowKey || store.layoutProvisional?.has(existing) ||
                    store.layoutObservedCreations?.has(existing) || store.favoriteStore?.recovery?.protects?.(tab) ||
                    store.provisional?.has(existing) || store.recoveryCandidates?.has(existing) || isStartupLauncherTab(tab))
                    throw bridgeError('STALE_BOOKMARK', activated
                        ? 'The tab was activated, but the saved pin or window changed. Check the current window.'
                        : 'The saved tab changed. Refresh Spotlight.');
            };
            const read = () => Promise.all([chrome.tabs.get(existing), Utils.getPinnedTabState(existing), watch.refreshSession()]);
            try {
                // Preserve pairing as the final awaited authority before each
                // dispatch. Native events during that check retire the request.
                await watch.refreshSession(false);
                await beforeMutation();
                verify(tabs.find(tab => tab.id === existing), bindings[existing], previousSpace);
                watch.switching();
                await store.applyAction({ action: 'activate', windowId, spaceId });
                const [tab, binding] = await read();
                await beforeMutation();
                verify(tab, binding, spaceId);
                watch.activating();
                const focused = await chrome.tabs.update(existing, { active:true });
                activated = focused?.id === existing && focused.active === true;
                verify(focused, binding, spaceId);
                const [active, latest] = await read();
                await beforeMutation();
                verify(active, latest, spaceId);
                await chrome.windows.update(windowId, { focused:true });
                return { tabId:existing };
            } finally { watch.stop(); }
        }
        // Helium's native alias handling can drop a WebUI path on navigation.
        // Do not reinterpret a saved pin's URL or binding to compensate. A live
        // binding above still activates by ID; a closed path needs an explicit
        // canonical bookmark edit or an ordinary typed Spotlight URL selection.
        if (/^helium:/i.test(bookmark.url)) {
            const savedUrl = new URL(bookmark.url);
            if (!['', '/'].includes(savedUrl.pathname) || savedUrl.search) {
                throw bridgeError('UNSUPPORTED_URL', 'This saved Helium browser-page path cannot be reopened safely. Use its chrome:// address in the bookmark, or enter the address directly in Spotlight.');
            }
        }
        return create(bookmark, check);
    }).finally(() => { if (!pinIntent) intent.stop(); });

    async function create(bookmark, check) {
        // Create inactive first so the onActivated event cannot select an incidental opener's space.
        await beforeMutation();
        check?.();
        if (bookmark && store.unconfirmedPinReplacement?.(request)) {
            throw bridgeError('STALE_BOOKMARK', 'An open tab was replaced. Check the original tab before opening this pin.');
        }
        const url = bookmark ? bookmark.url : normalizeBrowserPageUrl(request.url) ?? request.url;
        const tab = await chrome.tabs.create({ windowId, url, active: false });
        if (bookmark) {
            // Initialize the same exact-bookmark metadata as sidebar reopening before
            // publishing membership, so the first rendered row retains its saved name.
            if (bookmark.title && tab.title !== bookmark.title) {
                await Utils.setTabNameOverride(tab.id, bookmark.url, bookmark.title);
            }
            await Utils.setPinnedTabState(tab.id, { bookmarkId: bookmark.id, pinnedUrl: bookmark.url });
        }
        await store.applyAction({ action: 'assign', tabId: tab.id, spaceId, pinned: Boolean(bookmark), ...(!bookmark ? { newTodayTab: true } : {}) });
        await store.applyAction({ action: 'activate', windowId, spaceId });
        return { tabId: await focus(tab.id) };
    }
}

export function createSpotlightBridge(store, archiveActions = new SpotlightArchiveActions(store)) {
    let chain = Promise.resolve();
    const handle = async (request, sender, routedGuard, helperGuard, startPinIntent) => {
        // Observe only while this request holds the bridge queue. An event
        // during pairing can veto a later focus, never authorize a request.
        const pinIntent = request?.command === 'openBookmark' && isWindowId(request.windowId) && store.watchWindowSpace
            ? startPinIntent() : null;
        const initialPairing = await chrome.storage.local.get([PEER_KEY, PAIRING_GENERATION_KEY]);
        const peerId = initialPairing[PEER_KEY], generation = initialPairing[PAIRING_GENERATION_KEY];
        const checkPairing = async () => {
            const latest = await chrome.storage.local.get([PEER_KEY, PAIRING_GENERATION_KEY]);
            if (!trustedSender(sender, latest[PEER_KEY]) || latest[PAIRING_GENERATION_KEY] !== generation)
                throw bridgeError('UNAUTHORIZED', 'The companion pairing changed.');
        };
        if (!trustedSender(sender, peerId)) throw bridgeError('UNAUTHORIZED', 'This extension is not paired with Arcify.');
        validateRequest(request, COMMANDS);
        const readOnly = ['folderActionContext', 'hello', 'snapshot', 'actionContext', 'tabActionContext', 'navigationContext', 'archiveContext', 'splitActionContext'].includes(request.command);
        const folderAction = FOLDER_ACTION_COMMANDS.includes(request.command);
        const spaceAction = SPACE_ACTION_COMMANDS.includes(request.command);
        const tabAction = TAB_ACTION_COMMANDS.includes(request.command);
        const navigation = SPACE_NAVIGATION_COMMANDS.includes(request.command);
        const splitAction = SPLIT_ACTION_COMMANDS.includes(request.command);
        const archiveAction = request.command === 'reopenArchivedTab';
        const routedAction = request.command === 'openRoutedTab';
        const contextualAction = folderAction || routedAction || spaceAction || tabAction || navigation || archiveAction || splitAction;
        if ((folderAction || request.command === 'folderActionContext') && !request.supportedFeatures?.includes(FOLDER_ACTIONS_FEATURE))
            throw bridgeError('UNSUPPORTED_FEATURE', 'Negotiate folder actions before sending this request.');
        if ((splitAction || request.command === 'splitActionContext') && (!request.supportedFeatures?.includes(SPLIT_ACTIONS_FEATURE) || !nativeSplitAvailable()))
            throw bridgeError('UNSUPPORTED_FEATURE', 'Negotiate supported native Split View actions before sending this request.');
        if ((archiveAction || request.command === 'archiveContext') && (!request.supportedFeatures?.includes(ARCHIVE_ACTIONS_FEATURE) || !archiveActions.supported()))
            throw bridgeError('UNSUPPORTED_FEATURE', 'Negotiate exact archive actions before sending this request.');
        if ((navigation || request.command === 'navigationContext') && !request.supportedFeatures?.includes(SPACE_NAVIGATION_FEATURE))
            throw bridgeError('UNSUPPORTED_FEATURE', 'Negotiate Space navigation before sending this request.');
        if ((tabAction || request.command === 'tabActionContext') && !request.supportedFeatures?.includes(TAB_ACTIONS_FEATURE))
            throw bridgeError('UNSUPPORTED_FEATURE', 'Negotiate tab actions before sending this request.');
        if ((spaceAction || request.command === 'actionContext') && !request.supportedFeatures?.includes(SPACE_ACTIONS_FEATURE))
            throw bridgeError('UNSUPPORTED_FEATURE', 'Negotiate Space actions before sending this request.');
        if (contextualAction && !routedAction && request.context.pairingGeneration !== (generation ?? null))
            throw bridgeError('UNAUTHORIZED', 'The companion pairing changed. Refresh Spotlight.');
        const requireFeatures = async () => {
            if (!request.supportedFeatures?.includes(GLOBAL_FAVORITES_FEATURE)
                && await store.favoriteStore?.requiresOrdinaryCapability?.()) {
                throw bridgeError('UNSUPPORTED_FEATURE', 'This Spotlight build cannot use ordinary Favorites. Update Spotlight before making workspace changes.');
            }
        };
        // Gate before the request journal, snapshot reconciliation, and action.
        // The old-client replay path must satisfy the same gate.
        await store.run(async () => { await checkPairing(); await requireFeatures(); });
        // A small session journal prevents repeated request IDs (including worker reloads)
        // from duplicating tabs. Pending outcomes are never replayed automatically.
        const { [JOURNAL_KEY]: journal = [] } = await chrome.storage.session.get(JOURNAL_KEY);
        const canonical = value => JSON.stringify(value, (key,item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(k=>[k,item[k]])) : item);
        const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
        const fingerprint = routedAction ? await digest(canonical(request)) : JSON.stringify(request);
        // The source grant is one-use even if a caller changes requestId.
        const identity = routedAction ? 'route:' + await digest(request.source.token) : request.requestId;
        const key = `${sender.id}:${generation ? `${generation}:` : ''}${identity}`;
        const prior = journal.find(entry => entry.key === key);
        if (!readOnly && prior) {
            if (prior.fingerprint !== fingerprint) throw bridgeError('INVALID_REQUEST', 'Request ID was reused with different data.');
            if (prior.response) {
                const snapshot = await getBridgeSnapshot(store, request.windowId, request.supportedFeatures?.includes('sharedTodayV1'));
                await checkPairing();
                return { ...prior.response, snapshot };
            }
            throw bridgeError('UNCERTAIN_RESULT', 'The previous action may have completed. Refresh before trying again.');
        }
        const snapshot = contextualAction ? null : await getBridgeSnapshot(store, request.windowId, request.supportedFeatures?.includes('sharedTodayV1'));
        await checkPairing();
        if (readOnly) {
            const folderContext = request.command === 'folderActionContext' ? await store.run(() => readFolderActionContext(store, request,
                { pairingGeneration: generation ?? null, beforeReturn: checkPairing })) : null;
            const splitContext = request.command === 'splitActionContext' ? await store.run(() => readSplitActionContext(store, request,
                { pairingGeneration: generation ?? null, beforeReturn: checkPairing })) : null;
            const archiveContext = request.command === 'archiveContext' ? await store.run(() => archiveActions.prepareUnlocked(request,
                { peerId, pairingGeneration: generation ?? null, beforeReturn: checkPairing })) : null;
            const navigationContext = request.command === 'navigationContext' ? await store.run(() => readSpaceNavigationContext(store, request,
                { pairingGeneration: generation ?? null, beforeReturn: checkPairing })) : null;
            const actionContext = request.command === 'actionContext' ? await store.run(() => readSpaceActionContext(store, request,
                { pairingGeneration: generation ?? null, beforeReturn: checkPairing })) : undefined;
            const tabActionContext = request.command === 'tabActionContext' ? await store.run(() => readTabActionContext(store, request,
                { pairingGeneration: generation ?? null, beforeReturn: checkPairing })) : undefined;
            await checkPairing();
            return responseFor(request, 'arcify', { ok: true, extensionId: chrome.runtime.id, snapshot,
                ...(folderContext ? { folderContext } : {}), ...(splitContext || {}), ...(archiveContext ? { archiveActions: archiveContext } : {}), ...(actionContext ? { actionContext } : {}), ...(tabActionContext ? { tabActionContext } : {}), ...(navigationContext || {}), ...(commandCapabilities(request, chrome, store)) });
        }
        const protectedEntries = journal.filter(entry => entry.routed === true && (!entry.response || !Number.isFinite(entry.createdAt) || Date.now()-entry.createdAt < 60000));
        if (routedAction && protectedEntries.filter(entry=>!entry.response).length >= 100)
            throw bridgeError('ROUTING_LIMIT', 'Too many unconfirmed openings need review. No page was opened.');
        const entry = { key, fingerprint, ...(routedAction ? {routed:true,createdAt:Date.now()} : {}) };
        // Unresolved claims are never evicted. Confirmed receipts outlive the
        // original 20-second source grant, then use the normal bounded history.
        const next = [...journal.filter(entry=>!protectedEntries.includes(entry)).slice(-99), ...protectedEntries, entry];
        await chrome.storage.session.set({ [JOURNAL_KEY]: next });
        const data = await store.run(async () => {
            await checkPairing();
            await requireFeatures();
            // Serialize with native tab events and sidebar writes; validate again at execution.
            const snapshot = contextualAction ? null : await readBridgeSnapshot(store, request.windowId, request.supportedFeatures?.includes('sharedTodayV1'));
            // Capability checks may await storage too. Pairing must be the last
            // persisted authority read before the caller's mutation boundary.
            const beforeMutation = async () => { await requireFeatures(); await helperGuard?.check(peerId); await checkPairing(); helperGuard?.assert(); };
            await beforeMutation();
            return folderAction ? (request.command === 'moveSavedFolderToSpace' ? runFolderMove(store, request, { beforeMutation }) : runFolderAction(store, request, { beforeMutation })) : routedAction ? runRoutedOpen(store, request, routedGuard, { beforeMutation, peerId }) : splitAction ? runSplitAction(store, request, { beforeMutation }) : archiveAction ? archiveActions.reopenUnlocked(request, { peerId, pairingGeneration: generation ?? null, beforeMutation }) : navigation ? runSpaceNavigation(store, request, { beforeMutation }) : tabAction ? runTabAction(store, request, { beforeMutation }) : spaceAction ? runSpaceAction(store, request, { beforeMutation })
                : runBridgeAction(store, request, snapshot, { beforeMutation, pinIntent });
        });
        if (contextualAction) {
            // Record a confirmed commit before the ancillary UI snapshot. Never
            // turn a refresh failure into permission to recreate a folder/pin.
            try {
                await checkPairing();
                entry.response = responseFor(request, 'arcify', { ok: true, ...data });
                await chrome.storage.session.set({ [JOURNAL_KEY]: next });
                const snapshot = await getBridgeSnapshot(store, request.windowId, request.supportedFeatures?.includes('sharedTodayV1'));
                await checkPairing();
                return { ...entry.response, snapshot };
            } catch (error) {
                throw bridgeError('PARTIAL_COMMIT', `The action committed, but its final confirmation or display refresh failed. Check Arcify before trying again. ${error.message}`);
            }
        }
        const response = responseFor(request, 'arcify', { ok: true, ...data, snapshot: await getBridgeSnapshot(store, request.windowId, request.supportedFeatures?.includes('sharedTodayV1')) });
        await checkPairing();
        // Do not retain a full browsing snapshot in the journal.
        entry.response = { ...response };
        delete entry.response.snapshot;
        await chrome.storage.session.set({ [JOURNAL_KEY]: next });
        return response;
    };
    return (request, sender) => {
        let routedGuard, helperGuard;
        try {
            if (request?.helperSource !== undefined) {
                validateRequest(request, COMMANDS);
                helperGuard = captureHelperSource(request);
            }
            if (request?.command === 'openRoutedTab') {
                validateRequest(request, COMMANDS);
                routedGuard = captureRoutedOpenSource(store, request);
            }
        } catch (error) { return Promise.resolve(responseFor(request, 'arcify', {ok:false,error:{code:error.code || 'FAILED',message:error.message}})); }
        let pinIntent;
        const startPinIntent = () => {
            pinIntent = observePinIntent(request.windowId, store.watchWindowSpace(request.windowId, request.spaceId));
            return pinIntent;
        };
        const pending = chain.then(() => handle(request, sender, routedGuard, helperGuard, startPinIntent))
            .finally(() => { pinIntent?.stop(); routedGuard?.dispose(); helperGuard?.dispose(); });
        chain = pending.catch(() => {});
        return pending.catch(error => responseFor(request, 'arcify', { ok: false,
            error: { code: error.code || 'FAILED', message: error.message || 'Arcify request failed.' } }));
    };
}

export function registerSpotlightBridge(store) {
    const invalidation = registerSpotlightInvalidation(store);
    const archiveActions = new SpotlightArchiveActions(store);
    const handle = createSpotlightBridge(store, archiveActions);
    const handleSidebar = createSidebarCommandHandler();
    const launchNewTab = createSidebarNewTabLauncher(store);
    chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
        if (request?.type === ARCHIVE_OPEN_TYPE) return archiveActions.open(request, sender, sendResponse);
        if (request?.type === SIDEBAR_COMMAND_TYPE) return handleSidebar(request, sender, sendResponse);
        // Other production listeners own their namespaces. Only one listener
        // may answer a runtime message; do not race their asynchronous replies.
        if (request?.type !== 'arcify-bridge') return;
        handle(request, sender).then(sendResponse);
        return true;
    });
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (request?.type !== 'spotlightBridgeLaunch') return;
        if (request.fallbackToNewTab !== undefined) {
            launchNewTab(request, sender).then(sendResponse, error => sendResponse({ ok: false,
                error: { code: error.code || 'FAILED', message: error.message } }));
            return true;
        }
        (async () => {
            if (sender.id !== chrome.runtime.id || !isWindowId(request.windowId)) throw bridgeError('INVALID_REQUEST', 'Invalid launch context.');
            await chrome.windows.get(request.windowId);
            const { [PEER_KEY]: peerId } = await chrome.storage.local.get(PEER_KEY);
            const hello = await sendBridgeRequest(peerId, 'hello', { windowId: request.windowId });
            if (hello.extensionId !== peerId) throw bridgeError('INVALID_RESPONSE', 'Companion identity mismatch.');
            await sendBridgeRequest(peerId, 'launch', { windowId: request.windowId, mode: 'new-tab' });
            sendResponse({ ok: true });
        })().catch(error => sendResponse({ ok: false, error: { code: error.code || 'FAILED', message: error.message } }));
        return true;
    });
    archiveActions.install();
    return invalidation;
}

function commandCapabilities(request, browser, store) {
    return request.command === 'hello' ? { capabilities: [
        ...(typeof browser.sidePanel?.open === 'function' ? ['openSidebar'] : []),
        ...(store.transientWindows ? ['transientWindowsV1', ...(request.supportedFeatures?.includes(ROUTED_OPEN_FEATURE) ? [ROUTED_OPEN_FEATURE] : [])] : []),
        ...(request.supportedFeatures?.includes('sharedTodayV1') ? ['sharedTodayV1'] : []),
        ...(request.supportedFeatures?.includes(HELPER_SOURCE_FEATURE) ? [HELPER_SOURCE_FEATURE] : []),
        ...(nativeSplitAvailable(browser) && request.supportedFeatures?.includes(SPLIT_ACTIONS_FEATURE) ? [SPLIT_ACTIONS_FEATURE] : []),
        ...(store.archiveStore && request.supportedFeatures?.includes(ARCHIVE_ACTIONS_FEATURE) ? [ARCHIVE_ACTIONS_FEATURE] : []),
        ...(request.supportedFeatures?.includes(FOLDER_ACTIONS_FEATURE) ? [FOLDER_ACTIONS_FEATURE] : []),
        ...(request.supportedFeatures?.includes(SPACE_ACTIONS_FEATURE) ? [SPACE_ACTIONS_FEATURE] : []),
        ...(request.supportedFeatures?.includes(SPACE_NAVIGATION_FEATURE) ? [SPACE_NAVIGATION_FEATURE] : []),
        ...(request.supportedFeatures?.includes(TAB_ACTIONS_FEATURE) ? [TAB_ACTIONS_FEATURE] : []),
        ...(store.favoriteStore ? ['persistentFavorites'] : []),
        ...(typeof store.favoriteStore?.requiresOrdinaryCapability === 'function' ? [GLOBAL_FAVORITES_FEATURE] : [])
    ] } : {};
}
