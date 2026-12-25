import { getSpaceBookmarkFolder } from './space-bookmarks.js';
import { captureFocusConfirmationIntent } from './split-focus-confirmation.js';
import { assertSavedMoveSettled } from './saved-move-lock.js';
import { assertNotNativeSplit, hasNativeSplit } from './native-split-safety.js';
import { isSplitPinUrl } from './split-pin-identity.js';
import { Utils } from './utils.js';
import { existingSavedPin, withSavedPinOpen } from './saved-pin-open.js';

const changed = () => new Error('The saved pin, window or selected Space changed. Check Pinned again.');

function sidebarSender(sender) {
    return sender?.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('sidebar.html') &&
        sender.origin === chrome.runtime.getURL('').replace(/\/$/, '') && !sender.incognito &&
        (sender.frameId == null || sender.frameId === 0) &&
        (sender.documentLifecycle == null || sender.documentLifecycle === 'active');
}

// Check only this bookmark's ancestry, including a pin inside collapsed folders.
async function readPin(space, bookmarkId, url, path) {
    const folder = await getSpaceBookmarkFolder(space);
    if (folder.id !== space.bookmarkFolderId) throw changed();
    path.add(folder.parentId);
    let [node] = await chrome.bookmarks.get(bookmarkId);
    if (!node?.url || node.id !== bookmarkId || node.url !== url || isSplitPinUrl(node.url)) throw changed();
    const pin = node;
    while (node.parentId !== folder.id) {
        const id = node.parentId;
        if (!id || path.has(id)) throw changed();
        path.add(id);
        [node] = await chrome.bookmarks.get(id);
        if (node?.id !== id || node.url) throw changed();
    }
    return pin;
}

// Hold the same queue as onCreated and onUpdated through exact binding and
// assignment. A sidebar pin must never first become a witnessed Today creation.
async function openSidebarPin(store, request, sender, connected) {
    if (!sidebarSender(sender)) throw changed();
    const { windowId, spaceId, bookmarkFolderId, bookmarkId, url } = request || {};
    if (!Number.isSafeInteger(windowId) || windowId <= 0 ||
        [spaceId, bookmarkFolderId, bookmarkId, url].some(value => typeof value !== 'string' || !value) ||
        (sender.tab && (sender.tab.windowId !== windowId || sender.tab.incognito))) throw changed();
    const intent = captureFocusConfirmationIntent(store);
    const path = new Set([bookmarkFolderId, bookmarkId]), edits = new Set(), departed = new Set();
    let stale = false, created = false, openedId;
    const matches = state => state?.bookmarkId === bookmarkId && state.pinnedUrl === url;
    const noteEdit = id => edits.add(id);
    const noteDeparture = id => departed.add(id);
    const newBindings = new Set(), arrivals = new Set();
    const noteBinding = (changes, area) => {
        if (area !== 'local' || !changes.pinnedTabStatesById) return;
        const { oldValue, newValue } = changes.pinnedTabStatesById;
        if (created) {
            if ((newValue?.[openedId] || oldValue?.[openedId]) && !matches(newValue?.[openedId])) departed.add(openedId);
            return;
        }
        for (const [id, state] of Object.entries(newValue || {}))
            if (state?.bookmarkId === bookmarkId && oldValue?.[id]?.bookmarkId !== bookmarkId)
                newBindings.add(Number(id));
    };
    const listeners = [
        [chrome.tabs.onCreated, tab => { if (tab.windowId === windowId) arrivals.add(tab.id); }],
        [chrome.tabs.onActivated, info => { if (info.windowId === windowId) stale = true; }],
        [chrome.windows.onFocusChanged, id => { if (id !== windowId) stale = true; }],
        [chrome.tabs.onUpdated, (id, delta) => { if (delta.pinned || hasNativeSplit(delta)) noteDeparture(id); }],
        [chrome.tabs.onAttached, (_id, info) => { if (info.newWindowId === windowId) stale = true; }],
        [chrome.storage.onChanged, noteBinding],
        [chrome.tabs.onDetached, noteDeparture], [chrome.tabs.onRemoved, noteDeparture],
        [chrome.tabs.onReplaced, (_added, removed) => noteDeparture(removed)],
        [chrome.bookmarks.onMoved, noteEdit], [chrome.bookmarks.onRemoved, noteEdit], [chrome.bookmarks.onChanged, noteEdit]
    ];
    const checkPath = () => { for (const id of path) if (edits.has(id)) throw changed(); };
    try {
        for (const [event, listener] of listeners) event.addListener(listener);
        return await store.run(async () => {
            const owners = store.spaces.filter(s => s.id === spaceId || s.bookmarkFolderId === bookmarkFolderId);
            if (owners.length !== 1 || owners[0].id !== spaceId || owners[0].bookmarkFolderId !== bookmarkFolderId ||
                store.active[windowId] !== spaceId || store.isTransientWindow(windowId)) throw changed();
            await assertSavedMoveSettled();
            const pin = await readPin(owners[0], bookmarkId, url, path);
            // The panel holds the optional Web Lock. Observe fresh worker-side
            // evidence without waiting for the panel or reentering this queue.
            const { win, tab } = await withSavedPinOpen(windowId, bookmarkId, async check => {
                const win = await chrome.windows.get(windowId, { populate: true });
                if (win.id !== windowId || win.type !== 'normal' || win.incognito || !win.focused ||
                    (sender.tab && !win.tabs.some(tab => tab.id === sender.tab.id && tab.url === sender.url &&
                        (!tab.pendingUrl || tab.pendingUrl === sender.url)))) throw changed();
                const bindings = await Utils.getPinnedTabStates();
                const linked = id => newBindings.has(id) || bindings[id]?.bookmarkId === bookmarkId;
                if (win.tabs.some(tab => linked(tab.id)) || [...arrivals].some(linked))
                    throw new Error('This saved page is already open. Choose its existing tab in this window.');
                const existing = await existingSavedPin({ spaceId, folderId: bookmarkFolderId, windowId,
                    bookmark: pin, spaces: store.spaces, tabs: win.tabs, bindings });
                if (existing !== null || store.unconfirmedPinReplacement({ windowId, spaceId, bookmarkId }))
                    throw new Error('An open tab changed or was replaced. Check Pinned again.');
                check();
                checkPath();
                if (stale || !intent() || !connected()) throw changed();

                // A later activation or panel disconnect must not strand the new
                // tab midway through assignment. Never focus it a second time.
                return { win, tab: await chrome.tabs.create({ url: pin.url, active: true, windowId }) };
            }, null);
            created = true;
            openedId = tab?.id;
            if (!Number.isSafeInteger(tab?.id) || tab.id <= 0 || tab.windowId !== windowId ||
                win.tabs.some(item => item.id === tab.id)) throw changed();
            const checkTab = async () => {
                const live = await chrome.tabs.get(tab.id);
                if (live?.id !== tab.id || live.windowId !== windowId || live.incognito || live.pinned ||
                    departed.has(tab.id) || store.isTransientTab(live) || store.isGlobalTab(live)) throw changed();
                assertNotNativeSplit(live);
                checkPath();
            };
            const checkBinding = async () => {
                if (!matches(await Utils.getPinnedTabState(tab.id))) throw changed();
                await checkTab();
            };
            const binding = { pinnedUrl: pin.url, bookmarkId };
            await Utils.setPinnedTabState(tab.id, binding, { onlyIfUnboundOrMatching: true, beforeWrite: checkTab });
            let aliasFailed = false;
            if (pin.title && pin.title !== tab.title) {
                // A failed display-name write must not strand an exactly bound
                // pin in Today. Assignment still requires a fresh binding.
                try { await Utils.setTabNameOverride(tab.id, pin.url, pin.title, { beforeWrite: checkBinding }); }
                catch { aliasFailed = true; }
            }
            const spaces = await store.applyAction({ action: 'assign', tabId: tab.id, spaceId, pinned: true },
                { beforeAssign: checkBinding });
            await checkBinding();
            if (!spaces.find(s => s.id === spaceId)?.spaceBookmarks.includes(tab.id) ||
                spaces.some(s => s.temporaryTabs.includes(tab.id) || (s.id !== spaceId && s.spaceBookmarks.includes(tab.id))))
                throw changed();
            return { tab, aliasFailed };
        });
    } catch (error) {
        if (created) throw new Error('The tab opened, but its saved pin could not be confirmed. Check Pinned before trying again.');
        throw error;
    } finally {
        for (const [event, listener] of listeners) event?.removeListener(listener);
    }
}

export function registerSidebarPinOpen(store) {
    chrome.runtime.onConnect.addListener(port => {
        if (port.name !== 'openSidebarPin') return;
        let live = true;
        port.onDisconnect.addListener(() => { live = false; });
        const reply = value => {
            if (live) try { port.postMessage(value); } catch { /* panel closed after dispatch */ }
        };
        const receive = request => {
            port.onMessage.removeListener(receive);
            openSidebarPin(store, request, port.sender, () => live).then(
                result => reply({ success: true, ...result }),
                error => reply({ success: false, error: error.message }));
        };
        port.onMessage.addListener(receive);
    });
}
