import { invalidateFocusConfirmation } from './split-focus-confirmation.js';
import { invalidateGeneralUndo } from './general-undo-state.js';
import { ArchiveStore } from './archive-store.js';
import { automaticLayoutRestoreEnabled } from './durable-layout-config.js';
import { getTodayOrderInverted, getTodayInsertionIndex } from './today-order.js';
import { mergeVisibleOrder } from './sidebar-tabs.js';
import { normalizeSpaceIcon } from './space-icons.js';
import { SPACE_COLORS, normalizeCustomTint, normalizeSpaceColor } from './space-colors.js';
import { createFolder } from './folder-policy.js';
import { getSpaceBookmarkById, getSpaceBookmarkFolder } from './space-bookmarks.js';
import { PIN_REPLACEMENTS_KEY, observePinDeparture, restorePinReplacementVetoes, checkpointPinReplacementVetoes } from './saved-pin-replacement-veto.js';
import { observeStartupPinInputs } from './startup-saved-pin-bindings.js';
import { isSplitPinUrl } from './split-pin-identity.js';
import { moveSpace } from './space-order.js';
import { isStartupLauncherTab, isStartupLauncherUrl } from './startup-launcher-tab.js';
import { isPracticeUrl } from './tour-practice.js';
import { syncSpaceGroups } from './tab-group-sync.js';
import { beginGroupObservation } from './group-projection-observation.js';
import { hasNativeSplit, assertNotNativeSplit, assertNativeSplitMembershipPreserved } from './native-split-safety.js';
import { Utils } from './utils.js';
import { isProtectedFavorite } from './favorite-safety.js';
import { LocalStorage } from './localstorage.js';
import { checkpointSavedMove, recoverSavedMoveData, finishSavedMoveRecovery, recoverSavedMove } from './saved-move-store.js';
import { withSavedMoveLock, SAVED_MOVE_JOURNAL_KEY } from './saved-move-lock.js';
import { captureWindowTabs, keepRestoreEvidenceWindows, matchRestoreRecord, validLegacyCloseEpoch, bindLegacyDuplicateCloseHolds, moveLegacyDuplicateCloseHolds, holdLegacyDuplicateAfterClose, holdUnboundLegacyDuplicateAfterClose, retainLegacyDuplicateCloseHolds } from './space-restore.js';
import { SPACE_CONTINUITY_KEY, createSpaceContinuityStamp, readSpaceContinuitySnapshot, createSpaceRankCheckpoint, readSpaceRankCheckpoint } from './space-continuity.js';
import { EXPLICIT_TODAY_CHECKPOINT, restoreExplicitToday, explicitTodayEpochs, explicitTodayOwner, explicitSnapshotWitness, createExplicitCheckpoint } from './explicit-today-ownership.js';
import { DURABLE_LAYOUT_KEY, initializeDurableLayout, restoreDurableLayout, captureDurableLayout, layoutCandidate, durableRestartQueue, layoutContainsCurrent, pendingLayoutWindowIds, layoutRetired, assertDurableLayoutReadable, observeDurableIndividualClose, stageDurableExhaustion, invalidateDurableCloseEvidence } from './durable-today-layout.js';
import { encodeFavoriteContinuityState as encodeLayout } from './favorite-continuity.js';
import { stageCurrentLayoutAuthority, stageObservedLayoutCreation } from './current-layout-authority.js';
import { prepareProvenContextRepair } from './proven-context-repair.js';

const sections = ['spaceBookmarks', 'temporaryTabs'];
export const tabIds = space => sections.flatMap(key => space?.[key] || []);
export const ownerOf = (spaces, tabId) => spaces.find(space => tabIds(space).includes(tabId));
const clone = value => structuredClone(value);

// A pending native event can checkpoint the new strip before onReplaced
// reaches the queue. Remember only an exact, previously checkpointed pin.
// A missing source is eligible only if this store pruned it in the meantime.
function pendingPinOwner(store, id) {
    return store.pendingCreations.has(id) || store.provisional.has(id) || store.recoveryCandidates.has(id) ||
        store.layoutObservedCreations?.has(id) || store.layoutProvisional?.has(id);
}

function captureReplacedPin(store, added, removed) {
    const record = store.snapshotByTab?.get(removed), original = store.liveTabs?.get(removed);
    const space = ownerOf(store.spaces || [], removed);
    if (!store.initialized || original?.id !== removed || !space || record?.tabId !== removed || record.section !== 'spaceBookmarks' ||
        record.spaceId !== space.id || !record.windowKey || record.windowKey !== store.windowKeys.get(original.windowId) ||
        [...store.windowKeys.values()].filter(key => key === record.windowKey).length !== 1 ||
        !record.pinnedState?.bookmarkId || !record.pinnedState.pinnedUrl || !space.spaceBookmarks.includes(removed) ||
        !Number.isSafeInteger(added) || added <= 0 || store.liveTabs.has(added) || ownerOf(store.spaces, added) ||
        store.spaces.flatMap(tabIds).filter(id => id === removed).length !== 1 ||
        pendingPinOwner(store, removed) || pendingPinOwner(store, added) || new Set(space.spaceBookmarks).size !== space.spaceBookmarks.length) return;
    const pending = { added, removed, space, original, record, folder:space.bookmarkFolderId,
        order:[...space.spaceBookmarks], pruned:false };
    (store.pendingPinReplacements ||= new Map()).set(removed, pending);
    // A veto only. Never use a replacement notice alone to focus a tab,
    // restore metadata, or bind a page after startup cleanup removed proof.
    (store.unconfirmedPinReplacements ||= new Map()).set(added, {
        windowId:original.windowId, spaceId:space.id, bookmarkId:record.pinnedState.bookmarkId
    });
    return pending;
}

async function transferReplacedPin(store, pending) {
    const { added, removed, space, folder, order, original, record } = pending;
    const eligible = tab => tab && !tab.incognito && !tab.pinned && !hasNativeSplit(tab) &&
        !store.isTransientTab(tab) && !store.isTransientWindow(tab.windowId) && !store.isGlobalTab(tab) &&
        !store.favoriteStore?.recovery?.protects?.(tab) && !isStartupLauncherTab(tab) &&
        !pendingPinOwner(store, tab.id);
    const { bookmarkId, pinnedUrl } = record.pinnedState;
    if (pending.retired || isSplitPinUrl(pinnedUrl) || typeof bookmarkId !== 'string') return;
    await Utils._serializePinnedStateOp(async () => {
        const event = chrome.storage.onChanged;
        if (!event?.removeListener) return;
        const changes = observeStartupPinInputs(original.windowId);
        let changed = false;
        const invalidate = (delta, area) => {
            if (area === 'local' && (delta.pinnedTabStatesById || delta[SAVED_MOVE_JOURNAL_KEY]) ||
                area === 'session' && (delta.spaceSession || delta.spaceWindowKeys || delta.spaceRecoveryCandidates ||
                    delta.favoriteSession || delta.favoriteRestartRecovery)) changed = true;
        };
        event.addListener(invalidate);
        try {
            const [bookmark, tabs, roots] = await Promise.all([
                getSpaceBookmarkById(space, bookmarkId), store.queryTabs({}), chrome.bookmarks.search({ title:'Arcify' })
            ]);
            const [local, session] = await Promise.all([
                chrome.storage.local.get(['spaces', 'pinnedTabStatesById', SAVED_MOVE_JOURNAL_KEY]),
                chrome.storage.session.get(['spaceSession', 'spaceWindowKeys', 'spaceRecoveryCandidates'])
            ]);
            const states = local.pinnedTabStatesById, binding = states?.[removed];
            const successor = tabs.find(tab => tab.id === added);
            const expected = pending.pruned ? order.filter(id => id !== removed) : order;
            const unchanged = spaces => {
                const owners = spaces.filter(s => s.id === record.spaceId || s.bookmarkFolderId === folder);
                return owners.length === 1 && owners[0].id === record.spaceId && owners[0].bookmarkFolderId === folder &&
                    encodeLayout(owners[0].spaceBookmarks) === encodeLayout(expected) &&
                    !spaces.some(s => tabIds(s).includes(added) || s.temporaryTabs.includes(removed) ||
                        s !== owners[0] && s.spaceBookmarks.includes(removed));
            };
            changes.check();
            if (changed || roots.filter(node => !node.url).length !== 1 ||
                store.pendingPinReplacements.get(removed) !== pending || !store.spaces.includes(space) ||
                !unchanged(store.spaces) || !unchanged(local.spaces) || !eligible(original) || !eligible(successor) ||
                successor.windowId !== original.windowId || store.windowKeys.get(original.windowId) !== record.windowKey ||
                [...store.windowKeys.values()].filter(key => key === record.windowKey).length !== 1 ||
                session.spaceSession !== true || session.spaceWindowKeys?.filter(([id,key]) =>
                    id === original.windowId || key === record.windowKey).length !== 1 ||
                !session.spaceWindowKeys.some(([id,key]) => id === original.windowId && key === record.windowKey) ||
                !Array.isArray(session.spaceRecoveryCandidates) || session.spaceRecoveryCandidates.some(id => id === added || id === removed) ||
                local[SAVED_MOVE_JOURNAL_KEY] || bookmark?.id !== bookmarkId || bookmark.url !== pinnedUrl ||
                binding?.bookmarkId !== bookmarkId || binding.pinnedUrl !== pinnedUrl || Object.hasOwn(states, added) ||
                tabs.some(tab => tab.id === removed || tab.windowId === original.windowId && states[tab.id]?.bookmarkId === bookmarkId)) return;
            // Native replacement establishes continuity, even after navigation.
            // The saved URL is only a veto on stale bookmark metadata.
            states[added] = binding;
            delete states[removed];
            await Utils.savePinnedTabStates(states);
            if (pending.pruned) space.spaceBookmarks.splice(order.indexOf(removed), 0, added);
            store.snapshotByTab.delete(removed);
            store.unconfirmedPinReplacements.delete(added);
        } finally { event.removeListener(invalidate); changes.stop(); }
    });
}

const hasRestoreUrl = (queue, tab) => queue.some(record => record.url && (record.url === tab?.url || record.url === tab?.pendingUrl));
// A historical row may be matched only against its own fresh native fields.
const sameRestoreTab = (a, b) => a && b && a.id === b.id && a.windowId === b.windowId
    && a.index === b.index && a.url === b.url && a.pendingUrl === b.pendingUrl
    && Boolean(a.pinned) === Boolean(b.pinned) && Boolean(a.incognito) === Boolean(b.incognito);

// The service worker is the only writer. UI patches express changes relative to the
// panel's previous view, so a stale panel cannot erase tabs created in another window.
export function applySpacePatch(current, before, after) {
    const removed = new Set(before.filter(s => !after.some(n => n.id === s.id)).map(s => s.id));
    let result = clone(current.filter(s => !removed.has(s.id)));
    for (const next of after) {
        const prev = before.find(s => s.id === next.id);
        let target = result.find(s => s.id === next.id);
        if (!target) {
            if (prev) continue; // A different panel deleted this space.
            target = { ...clone(next), color: normalizeSpaceColor(next.color),
                ...(next.customTint !== undefined ? { customTint: normalizeCustomTint(next.customTint) } : {}), spaceBookmarks: [], temporaryTabs: [] };
            result.push(target);
        }
        for (const [key, value] of Object.entries(next)) {
            if (key === 'color' && !SPACE_COLORS.includes(value)) continue;
            if (key === 'customTint' && value !== null && !normalizeCustomTint(value)) continue;
            if (!sections.includes(key) && JSON.stringify(value) !== JSON.stringify(prev?.[key])) target[key] = key === 'customTint' ? normalizeCustomTint(value) : clone(value);
        }
        for (const key of sections) {
            const oldIds = prev?.[key] || [];
            const newIds = next[key] || [];
            if (JSON.stringify(oldIds) === JSON.stringify(newIds)) continue;
            const oldSet = new Set(oldIds);
            if (key === 'temporaryTabs' && oldSet.size === oldIds.length && newIds.length === oldIds.length
                && new Set(newIds).size === newIds.length && newIds.every(id => oldSet.has(id))) {
                // A stale drag only rearranges its surviving captured IDs. Keep
                // concurrent creations and other uncaptured IDs in their current
                // slots, and never resurrect a tab closed or moved in the meantime.
                target[key] = mergeVisibleOrder(target[key], newIds.filter(id => target[key].includes(id)));
                continue;
            }
            const deleted = oldIds.filter(id => !newIds.includes(id));
            const added = newIds.filter(id => !oldIds.includes(id));
            for (const id of added) {
                for (const space of result) for (const section of sections) space[section] = space[section].filter(t => t !== id);
            }
            const existing = target[key].filter(id => !deleted.includes(id));
            target[key] = [...newIds.filter(id => existing.includes(id) || added.includes(id)), ...existing.filter(id => !newIds.includes(id))];
        }
    }
    // A generic metadata/membership patch never reorders surviving spaces.
    // Only the explicit ID-relative reorder action can change their order.
    return result;
}

const spaceIntentObservers = new WeakMap();
function noteSpaceActivation(store, message) {
    invalidateFocusConfirmation(store);
    spaceIntentObservers.get(store)?.forEach(observe => observe(message));
}

export class SpaceStore {
    constructor({ automaticLayoutRestore = automaticLayoutRestoreEnabled } = {}) { this.automaticLayoutRestore = automaticLayoutRestore; this.chain = Promise.resolve(); this.initialized = false; this.pendingCreations = new Set(); this.archiveStore = new ArchiveStore(this); }
    run(operation) {
        const pending = this.chain.then(async () => {
            await assertDurableLayoutReadable(await chrome.storage.local.get(DURABLE_LAYOUT_KEY));
            // Transient identity is loaded before either ownership system can
            // adopt live tabs. Observations are durable on this same queue.
            await this.transientWindows?.initialize();
            await this.transientWindows?.flushObservedUnlocked();
            // Favorite initialization never enters run(): the single shared gate
            // validates exact global ownership before Space restore/adoption.
            if (this.favoriteStore) await this.favoriteStore.initialize();
            if (this.initialized) await recoverSavedMove(this);
            await this.initialize();
            await this.favoriteStore?.recovery?.activate();
            this.forgetTransientOwnership();
            if (this.favoriteStore) await this.favoriteStore.reconcile({ updateSpaces: true });
            this.forgetTransientOwnership();
            try { return await operation(); }
            finally {
                // A failed promotion can leave staged membership after its
                // exact admission closes. Never expose that uncertain owner.
                this.forgetTransientOwnership();
                await this.transientWindows?.flushObservedUnlocked();
            }
        });
        this.chain = pending.catch(console.error);
        return pending;
    }
    async makeSpace(name, color = 'grey', folder = null) {
        folder ||= await LocalStorage.getOrCreateSpaceFolder(name);
        const entry = await LocalStorage.getOrCreateSpaceRegistryEntry(folder.id, { name, color });
        return { id: entry.spaceUuid, spaceUuid: entry.spaceUuid, uuid: entry.spaceUuid,
            bookmarkFolderId: folder.id, name, color: normalizeSpaceColor(entry.color || color),
            ...(normalizeCustomTint(entry.customTint) ? { customTint: normalizeCustomTint(entry.customTint) } : {}),
            ...(normalizeSpaceIcon(entry.icon) ? { icon: normalizeSpaceIcon(entry.icon) } : {}), spaceBookmarks: [], temporaryTabs: [] };
    }
    async initialize() {
        if (this.initialized) return;
        return withSavedMoveLock(async () => {
            const journal = (await chrome.storage.local.get(SAVED_MOVE_JOURNAL_KEY))[SAVED_MOVE_JOURNAL_KEY];
            return journal ? Utils._serializePinnedStateOp(() => this.initializeUnlocked()) : this.initializeUnlocked();
        });
    }
    async initializeUnlocked() {
        if (this.initialized) return;
        await assertDurableLayoutReadable(await chrome.storage.local.get(DURABLE_LAYOUT_KEY));
        this.currentLayoutFence=null;this.currentLayoutTransition=false;this.layoutObservedCreations=new Map();this.currentLayoutWorker=crypto.randomUUID();
        await this.transientWindows?.initialize();
        await this.transientWindows?.flushObservedUnlocked();
        if (this.favoriteStore) await this.favoriteStore.initialize();
        await this.readTodayPlacement();
        const data = await chrome.storage.local.get(['spaces', 'spaceModelVersion', 'spaceTabSnapshot', 'spaceWindowSnapshot', 'archivedTabs', 'spaceRankCheckpoint', SPACE_CONTINUITY_KEY, SAVED_MOVE_JOURNAL_KEY, EXPLICIT_TODAY_CHECKPOINT, DURABLE_LAYOUT_KEY]);
        await assertDurableLayoutReadable(data);
        const session = await chrome.storage.session.get(['spaceSession', 'spaceRestoreQueue', 'activeSpaces', 'restoredTabRanks', 'spaceWindowKeys', 'spaceRestoreWindowKeys', 'spaceRecoveryCandidates', 'spaceSavedMoveSession', 'spaceLegacyCloseEpoch', PIN_REPLACEMENTS_KEY]);
        this.provisional = new Set();
        this.recoveryCandidates = new Set(session.spaceSession ? session.spaceRecoveryCandidates || [] : []);
        const savedMoveRecovery = await recoverSavedMoveData(this, data, session);
        if (this.favoriteStore) await this.favoriteStore.reconcile({ updateSpaces: false });
        this.spaces = (data.spaces || []).map(space => ({ ...space, color: normalizeSpaceColor(space.color),
            ...(space.customTint !== undefined ? { customTint: normalizeCustomTint(space.customTint) } : {}) }));
        this.snapshotByTab = new Map((data.spaceTabSnapshot || []).filter(t => t.tabId).map(t => [t.tabId, t]));
        this.provisional = new Set();
        this.recoveryCandidates = new Set(session.spaceSession ? session.spaceRecoveryCandidates || [] : []);
        this.savedWindows = data.spaceWindowSnapshot || [];
        this.windowKeys = new Map(session.spaceSession ? session.spaceWindowKeys || [] : []);
        this.restoreWindowKeys = new Map(session.spaceSession ? session.spaceRestoreWindowKeys || [] : []);
        this.legacyCloseEpoch = session.spaceSession && validLegacyCloseEpoch(session.spaceLegacyCloseEpoch)
            ? session.spaceLegacyCloseEpoch : crypto.randomUUID();
        this.restoredMetadata = [];
        // Use the local ordering checkpoint only in a live browser session and
        // only when it matches the exact durable snapshot. Legacy/older writers
        // retain the existing session-only fallback; cold recovery clears ranks.
        const rankCheckpoint = session.spaceSession ? await readSpaceRankCheckpoint(data.spaceRankCheckpoint, data.spaceTabSnapshot) : null;
        this.restoredRanks = new Map(rankCheckpoint ?? session.restoredTabRanks ?? []);
        this.active = session.activeSpaces || {};
        this.defaultSpaceName = (await chrome.storage.sync.get('defaultSpaceName')).defaultSpaceName || 'Home';
        let live = await this.refreshLiveTabs();
        restorePinReplacementVetoes(this, session, live);
        let currentReplay=null;
        if (data.spaceModelVersion !== 2) {
            const idMap = new Map();
            const migrated = [];
            const legacyGroups = this.spaces.length ? await chrome.tabGroups.query({}) : [];
            for (const old of this.spaces) {
                const space = await this.makeSpace(old.name, old.color);
                idMap.set(old.id, space.id);
                // Legacy groups are read once to preserve existing users' membership.
                const namedGroups = legacyGroups.filter(g => g.title === old.name);
                const legacyIds = new Set(namedGroups.length ? namedGroups.map(g => g.id) : [old.id]);
                const members = live.filter(t => legacyIds.has(t.groupId) && !t.pinned && !this.isGlobalTab(t) && !this.isTransientTab(t));
                const pinned = old.spaceBookmarks || [];
                space.spaceBookmarks = members.filter(t => pinned.includes(t.id)).map(t => t.id);
                space.temporaryTabs = members.filter(t => !pinned.includes(t.id)).map(t => t.id);
                const existing = migrated.find(s => s.id === space.id);
                if (existing) {
                    for (const key of sections) existing[key].push(...space[key]);
                } else migrated.push(space);
            }
            this.spaces = migrated;
            if (migrated.length) await chrome.storage.local.set({ tabGroupImportDismissed: true });
            if (data.archivedTabs) {
                try { await this.archiveStore.migrateSpaceIdsUnlocked(idMap); }
                catch (error) {
                    // Never commit model v2 after a transient mapping write
                    // failure: that would strand numeric legacy archive owners.
                    if (error.code !== 'INVALID_ARCHIVE') throw error;
                    console.warn('Archive migration deferred:', error.message);
                }
            }
            this.restoreQueue = [];
        } else if (!session.spaceSession) {
            // Exact replay requires both a proven browser epoch and a snapshot
            // written in that epoch. The pending suffix never supplies ID proof.
            const replay = await this.readSameSessionSnapshot(data);
            currentReplay=replay;
            this.snapshotByTab.clear();
            this.restoreQueue = replay ? replay.pending : await durableRestartQueue(data);
            this.spaces.forEach(s => { s.spaceBookmarks = []; s.temporaryTabs = []; delete s.lastTab; });
            this.active = {};
            this.restoredRanks.clear();
            await chrome.storage.local.set({ pinnedTabStatesById: {}, tabNameOverridesById: {} });
            for (const record of replay?.live || []) {
                const space = this.spaces.find(space => space.id === record.spaceId);
                space[record.section].push(record.tabId);
                this.restoredMetadata.push(record);
            }
        } else {
            this.restoreQueue = retainLegacyDuplicateCloseHolds(session.spaceRestoreQueue || [], data.spaceTabSnapshot || []);
        }
        // A transient rejected checkpoint can rebuild this queue in the same
        // worker. Replay known native vetoes before any new legacy placement.
        for (const guard of this.uncommittedLegacyCloseGuards || []) guard();
        try {
            await this.archiveStore.listUnlocked();
            await this.archiveStore.initializeClaimsUnlocked();
        } catch (error) {
            // Archive corruption refuses archive operations, but cannot disable
            // unrelated Spaces. Never replace malformed data with an empty list.
            console.warn('Archive initialization deferred:', error.message);
        }
        this.savedWindows = keepRestoreEvidenceWindows(this.savedWindows, this.restoreQueue, this.restoreWindowKeys.values());
        await this.discoverBookmarkSpaces();
        if (!this.spaces.length) {
            this.spaces.push(await this.makeSpace(this.defaultSpaceName));
        }
        if (!session.spaceSession && this.favoriteStore?.ownershipPersistence?.recoverSelection) {
            this.active = await this.favoriteStore.ownershipPersistence.recoverSelection(this.spaces);
        }
        if (this.pendingCreations.size) {
            // Initialization may await bookmark/recovery I/O after its first
            // settings and native reads. Resolve pending creations at the same
            // fresh boundary as a warm onCreated event.
            await this.readTodayPlacement();
            live = await this.refreshLiveTabs();
        }
        const valid = new Set(live.map(t => t.id));
        for (const space of this.spaces) for (const key of sections) space[key] = (space[key] || []).filter(id => valid.has(id));
        await restoreExplicitToday(this, data, live.filter(tab => !this.pendingCreations.has(tab.id)));
        await initializeDurableLayout(this,data,live);
        if(currentReplay)await stageCurrentLayoutAuthority(this,currentReplay.live,live,currentReplay.epoch);
        await restoreDurableLayout(this,live);
        // An onCreated event can wake a cold worker whose initial query already
        // contains that tab. Adopt/restore older tabs first, then consume the
        // exact creation intent once; real restoration still takes precedence.
        // Explicit/durable recovery awaited other APIs after the initial tab query.
        // Use a separate all-window read for legacy matching, not for creation placement.
        const restoreView = this.restoreQueue.length ? await this.readRestoreView({ optionalNativeRead: true }) : null;
        for (const tab of live.filter(tab => !this.pendingCreations.has(tab.id))) this.track(tab, { nativeTabs: live, restoreView });
        // Creation arrival order is intentional even if Chrome enumerates its
        // native strip differently (or places each new native tab at index 0).
        const initializedCreations = [...this.pendingCreations];
        for (const id of initializedCreations) {
            const tab = this.liveTabs.get(id);
            if (tab) this.track(tab, { nativeTabs: live, created: true, restoreView });
            else this.pendingCreations.delete(id);
        }
        this.initialized = true;
        try {
            if (savedMoveRecovery) await finishSavedMoveRecovery(this, savedMoveRecovery);
            else await this.persist();
            await this.favoriteStore?.recovery?.activate();
            if (this.favoriteStore?.recovery?.entries.length) await this.persist();
            await this.favoriteStore?.recovery?.finishUndo();
            for (const id of initializedCreations) this.pendingCreations.delete(id);
        } catch (error) { this.initialized = false; throw error; }
    }
    async readSameSessionSnapshot(data) {
        const continuity = this.favoriteStore?.ownershipPersistence;
        const identity = await continuity?.browserIdentity?.({ recovered: true });
        const replay = await readSpaceContinuitySnapshot(identity, data[SPACE_CONTINUITY_KEY], data.spaceTabSnapshot);
        if (!replay) return null;
        const tabs = new Map((await this.queryTabs({})).map(tab => [tab.id, tab])), windows = new Map();
        const eligible = tab => tab && !tab.pinned && !tab.incognito && !this.isGlobalTab(tab) && !this.isTransientTab(tab) && !isStartupLauncherTab(tab);
        for (const record of replay.live) {
            const tab = tabs.get(record.tabId);
            if (eligible(tab) && !windows.has(tab.windowId)) windows.set(tab.windowId, await chrome.windows.get(tab.windowId));
        }
        // Native changes can happen while awaited window reads run. Recheck the
        // exact survivors; an observed normal-window move keeps ordinary Space
        // ownership. A move during validation is uncertainty, not permission
        // to downgrade a saved pin to a temporary tab. Retry before any writes.
        const latest = new Map((await this.queryTabs({})).map(tab => [tab.id, tab]));
        if (replay.live.some(record => eligible(latest.get(record.tabId))
            && latest.get(record.tabId).windowId !== tabs.get(record.tabId)?.windowId)) {
            throw Object.assign(new Error('A tab moved during Space recovery. Retry when its window is stable.'), { code: 'SPACE_REPLAY_CHANGED' });
        }
        replay.live = replay.live.filter(record => {
            const tab = latest.get(record.tabId), window = windows.get(tab?.windowId);
            return this.spaces.some(space => space.id === record.spaceId) && eligible(tab)
                && tab.windowId === tabs.get(record.tabId)?.windowId && window?.id === tab.windowId
                && window.type === 'normal' && !window.incognito;
        });
        const finalIdentity = await continuity.browserIdentity({ recovered: true });
        return finalIdentity?.epoch === identity.epoch && finalIdentity.generation === identity.generation
            ? {...replay,epoch:{kind:'browser',epoch:identity.epoch,generation:identity.generation}} : null;
    }
    // Bookmark folders are durable space definitions regardless of Chrome group sync.
    // Run on every worker startup and sidebar read, including version-2 installations.
    async discoverBookmarkSpaces() {
        const before = JSON.stringify(this.spaces);
        const root = await LocalStorage.getOrCreateArcifyFolder();
        const folders = (await chrome.bookmarks.getChildren(root.id)).filter(node => !node.url);
        for (const folder of folders) {
            let space = this.spaces.find(space => space.bookmarkFolderId === folder.id);
            if (!space) {
                // Recover a missing/stale folder association without duplicating the space.
                space = this.spaces.find(space => space.name === folder.title && !folders.some(node => node.id === space.bookmarkFolderId));
                if (space) space.bookmarkFolderId = folder.id;
                else { this.spaces.push(await this.makeSpace(folder.title, 'grey', folder)); continue; }
            }
            space.name = folder.title;
            const entry = await LocalStorage.getOrCreateSpaceRegistryEntry(folder.id, {
                spaceUuid: space.id, name: space.name, color: space.color, icon: space.icon, customTint: space.customTint
            });
            if (entry.spaceUuid === space.id && space.customTint === undefined && normalizeCustomTint(entry.customTint)) space.customTint = normalizeCustomTint(entry.customTint);
            // Only recover metadata belonging to this stable Space identity.
            if (entry.spaceUuid === space.id && space.icon === undefined && normalizeSpaceIcon(entry.icon)) space.icon = normalizeSpaceIcon(entry.icon);
        }
        return before !== JSON.stringify(this.spaces);
    }
    isGlobalTab(tabOrId) { return this.favoriteStore?.ownsTab(tabOrId) || false; }
    isTransientTab(tabOrId) { return this.transientWindows?.isExcluded(tabOrId) || false; }
    isTransientWindow(windowId) { return this.transientWindows?.isTransientWindow(windowId) || false; }
    // Use the same native cohort for snapshot capture and restore matching.
    // Keep native indices: ignoring our helper is not permission to renumber tabs.
    isRestoreWindowMember(tab) {
        return !this.isGlobalTab(tab) && !this.isTransientTab(tab) && !isStartupLauncherTab(tab);
    }
    observeTab(tab) {
        // Keep only ephemeral identity evidence for private tabs. In spanning
        // mode Chrome sends their events to this worker; they must never enter
        // the ordinary Space snapshots or close-to-restore queue.
        if (tab?.incognito) {
            (this.privateTabIds ||= new Set()).add(tab.id);
            (this.privateWindowIds ||= new Set()).add(tab.windowId);
            return tab;
        }
        this.transientWindows?.observe(tab); return tab;
    }
    async queryTabs(query = {}, { optionalNativeRead = false } = {}) {
        let tabs;
        try { tabs = await chrome.tabs.query(query); }
        catch (error) {
            if (optionalNativeRead) return null;
            throw error;
        }
        // An optional native read may defer a legacy match, not a containment error.
        for (const tab of tabs) this.observeTab(tab);
        await this.transientWindows?.flushObservedUnlocked();
        return tabs.filter(tab => !tab.incognito);
    }
    async refreshLiveTabs() {
        const revision = this.nativeRestoreRevision || 0;
        const tabs = await this.queryTabs({});
        this.liveTabs = new Map(tabs.map(tab => [tab.id, tab]));
        this.cachedRestoreRevision = revision;
        return tabs;
    }
    async readRestoreView({ optionalNativeRead = false } = {}) {
        const revision = this.nativeRestoreRevision || 0;
        const tabs = await this.queryTabs({}, { optionalNativeRead });
        return tabs && { revision, tabs, byId: this.restoreQueue?.length ? new Map(tabs.map(tab => [tab.id, tab])) : null };
    }
    // Invalidate synchronously at native event arrival, not when its queued handler runs.
    invalidateRestoreView() { this.nativeRestoreRevision = (this.nativeRestoreRevision || 0) + 1; }
    excludeTransientMembership(spaces = this.spaces) {
        for (const space of spaces || []) {
            for (const section of sections) space[section] = (space[section] || []).filter(id => !this.isTransientTab(id));
            if (this.isTransientTab(space.lastTab)) delete space.lastTab;
        }
        return spaces;
    }
    forgetTransientOwnership() {
        if (!this.transientWindows) return;
        const ids = new Set([
            ...(this.spaces || []).flatMap(space => [...tabIds(space), space.lastTab]),
            ...(this.snapshotByTab?.keys() || []), ...(this.provisional || []), ...(this.recoveryCandidates || []),
            ...(this.restoredRanks?.keys() || []), ...(this.restoreQueue || []).map(record => record.tabId),
            ...(this.restoredMetadata || []).map(record => record.tabId)
        ]);
        for (const id of ids) if (this.isTransientTab(id)) this.forgetTab(id);
        for (const id of Object.keys(this.active || {})) if (this.isTransientWindow(Number(id))) delete this.active[id];
        for (const keys of [this.windowKeys, this.restoreWindowKeys]) {
            for (const id of keys?.keys() || []) if (this.isTransientWindow(id)) keys.delete(id);
        }
    }
    forgetTab(tabId) {
        if (this.isGlobalTab(tabId) && (!this.initialized || ownerOf(this.spaces || [], tabId))) this.favoriteStore?.noteSpaceExclusion?.(tabId);
        for (const space of this.spaces || []) {
            for (const section of sections) space[section] = (space[section] || []).filter(id => id !== tabId);
            if (space.lastTab === tabId) delete space.lastTab;
        }
        this.snapshotByTab?.delete(tabId);
        this.provisional?.delete(tabId);
        this.recoveryCandidates?.delete(tabId);
        this.restoredRanks?.delete(tabId);
        this.explicitToday?.delete(tabId);
        this.restoredMetadata = (this.restoredMetadata || []).filter(record => record.tabId !== tabId);
        // Pending records belong to historical incarnations. A live numeric ID
        // collision is not authority to erase one (including transient cleanup).
    }
    async readTodayPlacement({ getOrder = getTodayOrderInverted } = {}) {
        this.todayOrderInverted = await getOrder();
        const [setting, bindings] = await Promise.all([
            chrome.storage.sync.get({ todayNewTabsAtTop: true }), chrome.storage.local.get('pinnedTabStatesById')
        ]);
        this.todayNewTabsAtTop = setting.todayNewTabsAtTop !== false;
        this.todayPinnedBindings = bindings.pinnedTabStatesById || {};
    }
    exactTodayOpener(tab, nativeTabs, openerTabId = tab.openerTabId, placementSpace = null) {
        const opener = nativeTabs?.find(item => item.id === openerTabId);
        if (this.isTransientTab(tab) || !opener || this.isTransientTab(opener) || opener.windowId !== tab.windowId || opener.incognito || opener.pinned || this.isGlobalTab(opener)
            || this.todayPinnedBindings?.[opener.id]?.bookmarkId
            || isStartupLauncherTab(opener)) return null;
        const owners = this.spaces.flatMap(space => sections.flatMap(section =>
            (space[section] || []).filter(id => id === opener.id).map(() => ({ space, section }))));
        if (owners.length !== 1 || owners[0].section !== 'temporaryTabs') return null;
        // Historical uncertainty cannot select a child's Space. Once its destination
        // is independently established, exact live ownership can place it locally
        // without consuming recovery records or certifying the parent's history.
        if ((this.provisional?.has(opener.id) || this.recoveryCandidates?.has(opener.id))
            && owners[0].space !== placementSpace) return null;
        return { tab: opener, space: owners[0].space };
    }
    insertCreatedToday(space, tab, { nativeTabs = [], openerTabId = null } = {}) {
        this.observeTab(tab);
        if (this.isTransientTab(tab)) return;
        const before = [...space.temporaryTabs];
        const opener = this.exactTodayOpener(tab, nativeTabs, openerTabId, space);
        const validOpener = opener?.space === space ? opener.tab : null;
        let insertAt = getTodayInsertionIndex(before, { inverted: this.todayOrderInverted,
            newTabsAtTop: this.todayNewTabsAtTop, openerTabId: validOpener?.id });
        if (hasNativeSplit(validOpener)) {
            const peers = nativeTabs.filter(item => item.windowId === tab.windowId && hasNativeSplit(item)
                && item.splitViewId === validOpener.splitViewId);
            const indices = peers.map(item => before.indexOf(item.id));
            const intact = peers.length === 2 && indices.every(index => index >= 0) && Math.abs(indices[0] - indices[1]) === 1
                && peers.every(item => this.exactTodayOpener(tab, nativeTabs, item.id, space)?.space === space
                    && item.groupId === validOpener.groupId && item.pinned === validOpener.pinned)
                && Number.isInteger(peers[0].index) && Number.isInteger(peers[1].index) && Math.abs(peers[0].index - peers[1].index) === 1;
            // Never insert between a verified pair; uncertainty means standalone.
            insertAt = intact ? this.todayOrderInverted ? Math.min(...indices) : Math.max(...indices) + 1
                : getTodayInsertionIndex(before, { inverted: this.todayOrderInverted, newTabsAtTop: this.todayNewTabsAtTop });
        }
        space.temporaryTabs.splice(insertAt, 0, tab.id);
        this.rebaseSectionRanks(space, 'temporaryTabs', before);
        // Cold initialization must retain exact intent until its first write is
        // confirmed. A rejected/uncertain write re-reads durable membership;
        // an already persisted ID is adopted without inserting it again.
        if (this.initialized) this.pendingCreations.delete(tab.id);
    }
    rebaseSectionRanks(space, section, beforeIds = space[section]) {
        this.restoredRanks ||= new Map();
        const pending = (this.restoreQueue || []).filter(record => record.spaceId === space.id && record.section === section)
            .sort((a, b) => a.order - b.order);
        const ids = space[section];
        if (!pending.length) {
            for (const id of new Set([...beforeIds, ...ids])) this.restoredRanks.delete(id);
            return;
        }
        // Keep unresolved records beside their previous surviving anchors while
        // giving the actual live order authority. Late restoration only inserts
        // its new ID and can never sort an intentional live order back to old ranks.
        const ranks = new Map(beforeIds.map((id, index) => [id, this.restoredRanks.get(id)
            ?? (this.snapshotByTab?.get(id)?.spaceId === space.id && this.snapshotByTab.get(id).section === section
                ? this.snapshotByTab.get(id).order : index)]));
        const slots = Array.from({ length: ids.length + 1 }, () => []);
        for (const record of pending) {
            const next = beforeIds.find(id => ids.includes(id) && ranks.get(id) > record.order);
            const previous = beforeIds.filter(id => ids.includes(id) && ranks.get(id) <= record.order).at(-1);
            const slot = next !== undefined ? ids.indexOf(next) : previous !== undefined ? ids.indexOf(previous) + 1
                : this.todayOrderInverted && section === 'temporaryTabs' ? 0 : ids.length;
            slots[slot].push(record);
        }
        let order = 0;
        for (let index = 0; index <= ids.length; index++) {
            for (const record of slots[index]) record.order = order++;
            if (index < ids.length) this.restoredRanks.set(ids[index], order++);
        }
        for (const id of beforeIds) if (!ids.includes(id)) this.restoredRanks.delete(id);
    }
    track(tab, { nativeTabs = null, created = false, restoreView } = {}) {
        this.observeTab(tab);
        for (const nativeTab of nativeTabs || []) this.observeTab(nativeTab);
        if (created && this.initialized) this.pendingCreations.delete(tab.id);
        if (tab.incognito || this.privateTabIds?.has(tab.id)) {
            // Do not remove historical restoration records by numeric ID: an
            // older browser session may have used the same ID for a normal tab.
            for (const space of this.spaces) {
                for (const section of sections) space[section] = space[section].filter(id => id !== tab.id);
                if (space.lastTab === tab.id) delete space.lastTab;
            }
            this.liveTabs.delete(tab.id); this.snapshotByTab.delete(tab.id);
            this.provisional.delete(tab.id); this.recoveryCandidates.delete(tab.id);
            this.restoredRanks.delete(tab.id);
            return;
        }
        this.liveTabs.set(tab.id, tab);
        const url = tab.url || tab.pendingUrl;
        if (tab.pinned || this.isGlobalTab(tab) || this.isTransientTab(tab) || isStartupLauncherTab(tab)) {
            this.forgetTab(tab.id);
            return;
        }
        if (url?.startsWith(chrome.runtime?.getURL?.('') || 'chrome-extension://invalid/') && !isPracticeUrl(url)) {
            for (const space of this.spaces) for (const key of sections) space[key] = space[key].filter(id => id !== tab.id);
            return;
        }
        // A journaled archive create stays unowned until its exact reopen
        // operation confirms assignment; worker restart cannot adopt it by URL.
        if (this.archiveStore.pendingCreatedIds.has(tab.id) && !ownerOf(this.spaces, tab.id)) return;
        const existing = ownerOf(this.spaces, tab.id);
        if (layoutCandidate(this,tab)||this.layoutObservedCreations?.has(tab.id)) (this.layoutProvisional ||= new Set()).add(tab.id);
        if (explicitTodayOwner(this, tab)) {
            this.recoveryCandidates.delete(tab.id);
            return;
        }
        if (existing) {
            if ((!this.provisional.has(tab.id) && !this.recoveryCandidates.has(tab.id)) || !url) return;
            this.provisional.delete(tab.id);
        }
        if (!url) this.provisional.add(tab.id);
        const validQueue = this.restoreQueue.filter(t => this.spaces.some(s => s.id === t.spaceId));
        this.restoreQueue = validQueue;
        const restoreKeys = new Set([...validQueue.map(t => t.windowKey), ...this.restoreWindowKeys.values()]);
        // Initial tracking, queued native events, and pending recovery supply their
        // own all-window read. An unavailable or changed one must never fall back
        // to an older cache. Existing synchronous reconciliation may use its
        // current cache only if no relevant native notification has invalidated it.
        const revision = this.nativeRestoreRevision || 0;
        let peers;
        if (validQueue.length && !this.layoutProvisional?.has(tab.id)) {
            if (restoreView === undefined && (this.cachedRestoreRevision || 0) === revision)
                peers = [...this.liveTabs.values()];
            else if (restoreView?.revision === revision && sameRestoreTab(restoreView.byId?.get(tab.id), tab))
                peers = restoreView.tabs;
        }
        // A native inventory can nominate a possible historical window, but a
        // rejected or unrelated target is not authority to reserve any window.
        // Commit only the binding used by an actually admitted historical row.
        const proposedKeys = peers && new Map(this.restoreWindowKeys);
        const restoredIndex = peers ? matchRestoreRecord(tab, validQueue, this.savedWindows,
            proposedKeys, peers.filter(tab => this.isRestoreWindowMember(tab)), { candidateKeys: restoreKeys, closeEpoch: this.legacyCloseEpoch }) : -1;
        if (restoredIndex >= 0 && validQueue[restoredIndex].windowKey
            && proposedKeys.get(tab.windowId) === validQueue[restoredIndex].windowKey) {
            const key = validQueue[restoredIndex].windowKey;
            this.restoreWindowKeys.set(tab.windowId, key);
            // This admitted record independently identifies the window. Pin the
            // previously scoped veto to its now-proven history, never to rivals.
            this.restoreQueue = bindLegacyDuplicateCloseHolds(this.restoreQueue, key, tab.windowId, this.legacyCloseEpoch);
        }
        for (const [id, key] of this.restoreWindowKeys) this.windowKeys.set(id, key);
        const restored = restoredIndex >= 0 ? this.restoreQueue.splice(restoredIndex, 1)[0] : null;
        if (restored) this.recoveryCandidates.delete(tab.id);
        else if (url && hasRestoreUrl(this.restoreQueue, tab)) this.recoveryCandidates.add(tab.id);
        else this.recoveryCandidates.delete(tab.id);
        if (existing && !restored) return;
        if (existing) for (const key of sections) existing[key] = existing[key].filter(id => id !== tab.id);
        // Chrome can attach the current tab as opener even for Cmd/Ctrl+T.
        // A blank new-tab page belongs to the selected space, not that incidental opener.
        const isNewTabPage = !url || /^(chrome:\/\/(newtab|new-tab-page)\/?|about:blank)$/.test(url);
        const openerSpace = isNewTabPage ? null : this.exactTodayOpener(tab, nativeTabs, tab.openerTabId)?.space;
        const space = this.spaces.find(s => s.id === restored?.spaceId) || openerSpace
            || this.spaces.find(s => s.id === this.active[tab.windowId])
            || this.spaces.find(s => s.name === this.defaultSpaceName) || this.spaces[0];
        if (!space) return;
        const key = restored?.section || 'temporaryTabs';
        if (restored) {
            this.restoredMetadata.push({ ...restored, tabId: tab.id });
            // Preserve extension order when Chrome restores tabs in a different order.
            this.restoredRanks ||= new Map();
            this.restoredRanks.set(tab.id, restored.order);
            const insertAt = space[key].findIndex(id => (this.restoredRanks.get(id) ?? Infinity) > restored.order);
            space[key].splice(insertAt < 0 ? space[key].length : insertAt, 0, tab.id);
        } else if (created && (!this.layoutProvisional?.has(tab.id) || this.layoutObservedCreations?.has(tab.id))) {
            this.insertCreatedToday(space, tab, { nativeTabs: nativeTabs || [], openerTabId: isNewTabPage ? null : tab.openerTabId });
        } else {
            // Initialization, attachment, Favorite release and URL updates adopt
            // membership without applying the prospective new-tab placement.
            space[key].push(tab.id);
        }
    }

    async persist({ skipGroupSync = false, beforeWrite = null, savedMove = null, preserveRecoveryQueue = false, explicitLayoutIntentIds = [], undoInvalidatedAtEvent = false } = {}) {
        if (!undoInvalidatedAtEvent) invalidateGeneralUndo(this);
        try { return await this.persistCore({skipGroupSync,beforeWrite,savedMove,preserveRecoveryQueue,explicitLayoutIntentIds}); }
        catch(error) { if(this.durableLayout || this.layoutWriteFence)this.initialized=false; this.layoutWriteFence=null; throw error; }
    }
    async persistCore({ skipGroupSync = false, beforeWrite = null, savedMove = null, preserveRecoveryQueue = false, explicitLayoutIntentIds = [] } = {}) {
        // Durable layout reconciliation can release provisional IDs before
        // the pending native replacement reaches its own queue entry.
        for (const pending of this.pendingPinReplacements?.values() || []) {
            if (pendingPinOwner(this, pending.added) || pendingPinOwner(this, pending.removed)) pending.retired = true;
        }
        const onLayoutPass = beginGroupObservation(this);
        await this.refreshLiveTabs();
        if (this.unconfirmedPinReplacements?.size || this.savedPinVetoes?.length) await checkpointPinReplacementVetoes(this);
        const tabs = this.liveTabs;
        await stageDurableExhaustion(this,[...tabs.values()]);
        const promotedCreations=[];
        for(const [id,creation] of this.layoutObservedCreations||[]){
            const tab=tabs.get(id),space=ownerOf(this.spaces,id);
            if(!tab||tab.windowId!==creation.windowId||!space?.temporaryTabs.includes(id))continue;
            const promoted=await stageObservedLayoutCreation(this,id,creation,[...tabs.values()]);
            promotedCreations.push(...promoted||[]);
        }
        if (!preserveRecoveryQueue) await restoreDurableLayout(this,[...tabs.values()]);
        const excludedAtRead = new Set([...tabs.values()].filter(tab => this.isTransientTab(tab)).map(tab => tab.id));
        const transientChanged = () => [...tabs.values()].some(tab => this.isTransientTab(tab) && !excludedAtRead.has(tab.id));
        const retry = () => this.persist({ skipGroupSync, beforeWrite, savedMove, preserveRecoveryQueue, explicitLayoutIntentIds });
        const liveWindows = new Set([...tabs.values()].filter(tab => !this.isTransientTab(tab) && !this.isTransientWindow(tab.windowId)).map(t => t.windowId));
        for (const windowId of Object.keys(this.active)) if (this.isTransientWindow(Number(windowId)) || this.privateWindowIds?.has(Number(windowId))) delete this.active[windowId];
        for (const keys of [this.windowKeys, this.restoreWindowKeys]) {
            for (const id of keys.keys()) if (!liveWindows.has(id)) keys.delete(id);
        }
        for (const tab of tabs.values()) if (tab.pinned || this.isGlobalTab(tab) || this.isTransientTab(tab)) this.forgetTab(tab.id);
        if (!preserveRecoveryQueue) {
            const restoreView = this.recoveryCandidates.size && this.restoreQueue.length ? await this.readRestoreView({ optionalNativeRead: true }) : null;
            for (const id of this.recoveryCandidates) if (tabs.has(id)) this.track(tabs.get(id), { restoreView });
            this.restoreQueue = this.restoreQueue.filter(t => this.spaces.some(s => s.id === t.spaceId) && !isStartupLauncherUrl(t.url));
        }
        if (preserveRecoveryQueue && this.restoredMetadata.length) throw new Error('Recovery metadata changed before the move. Nothing was committed.');
        for (const tab of tabs.values()) if (explicitTodayOwner(this, tab)) this.recoveryCandidates.delete(tab.id);
        // A later candidate can consume the final record for an earlier one's
        // URL in this pass. Recheck after all matching/filtering, so the earlier
        // tab is not persisted as unresolved once no applicable record remains.
        // Keep genuinely ambiguous records and blank provisional tabs protected.
        for (const id of this.recoveryCandidates) {
            const tab = tabs.get(id), url = tab?.url || tab?.pendingUrl;
            if (url && !hasRestoreUrl(this.restoreQueue, tab)) this.recoveryCandidates.delete(id);
        }
        const metadata = await chrome.storage.local.get(['pinnedTabStatesById', 'tabNameOverridesById']);
        const pinnedStates = metadata.pinnedTabStatesById || {};
        const overrides = metadata.tabNameOverridesById || {};
        if (this.restoredMetadata.length) {
            for (const record of this.restoredMetadata) {
                if (this.isTransientTab(record.tabId) || this.privateTabIds?.has(record.tabId)) continue;
                if (record.pinnedState) pinnedStates[record.tabId] = record.pinnedState;
                if (record.nameOverride) overrides[record.tabId] = record.nameOverride;
            }
            if (beforeWrite) await beforeWrite();
            if (transientChanged()) return retry();
            await chrome.storage.local.set({ pinnedTabStatesById: pinnedStates, tabNameOverridesById: overrides });
            this.restoredMetadata = [];
        }
        const snapshot = [];
        for (const space of this.spaces) for (const section of sections) {
            space[section] = [...new Set(space[section])].filter(id => {
                if (!tabs.has(id)) {
                    const replacement = this.pendingPinReplacements?.get(id);
                    if (replacement?.space === space && section === 'spaceBookmarks') replacement.pruned = true;
                    if (this.privateTabIds?.has(id)) this.snapshotByTab.delete(id);
                    return false;
                }
                if (tabs.get(id).pinned || this.isGlobalTab(tabs.get(id)) || this.isTransientTab(tabs.get(id)) || isStartupLauncherTab(tabs.get(id))) { this.snapshotByTab.delete(id); return false; }
                return true;
            });
            space[section].forEach((id, order) => {
                // An unresolved recovery tab has only a provisional space owner.
                // Keep its original record instead of persisting that guess.
                if (this.recoveryCandidates.has(id) || this.layoutProvisional?.has(id) && !explicitTodayOwner(this,tabs.get(id))) {
                    this.snapshotByTab.delete(id);
                    return;
                }
                const tab = tabs.get(id);
                if (!this.windowKeys.has(tab.windowId)) this.windowKeys.set(tab.windowId, crypto.randomUUID());
                const record = { tabId: id, spaceId: space.id, section, order: this.restoredRanks.get(id) ?? order, url: tab.url || tab.pendingUrl || '',
                    windowKey: this.windowKeys.get(tab.windowId), tabIndex: tab.index,
                    ...explicitSnapshotWitness(this, tab),
                    ...(pinnedStates[id] ? { pinnedState: pinnedStates[id] } : {}),
                    ...(overrides[id] ? { nameOverride: overrides[id] } : {}) };
                snapshot.push(record);
                this.snapshotByTab.set(id, record);
            });
        }
        // Retain unrepresented rival histories while any overlapping alias
        // is queued. A known live window still recaptures its own changed strip.
        const windowSnapshot = keepRestoreEvidenceWindows(this.savedWindows, this.restoreQueue, [], this.windowKeys.values());
        for (const windowId of liveWindows) {
            if (!this.windowKeys.has(windowId)) this.windowKeys.set(windowId, crypto.randomUUID());
            const key = this.windowKeys.get(windowId);
            if (!windowSnapshot.some(w => w.key === key)) windowSnapshot.push({ key,
                ...(!this.restoreWindowKeys.has(windowId) && [...tabs.values()].some(tab =>
                    tab.windowId === windowId && this.recoveryCandidates.has(tab.id)) ? { recoveryRole: 'current-only' } : {}),
                tabs: captureWindowTabs([...tabs.values()].filter(t => t.windowId === windowId && this.isRestoreWindowMember(t))) });
        }
        this.savedWindows = windowSnapshot;
        const identity = await this.favoriteStore?.ownershipPersistence?.browserIdentity?.();
        const stamp = await createSpaceContinuityStamp(identity, snapshot);
        // Capture exactly the in-memory guards represented by these rows.
        // New events can arrive during hashing/writing and belong to a later checkpoint.
        const includedLegacyGuards = [...(this.uncommittedLegacyCloseGuards || [])];
        const spaceTabSnapshot = [...snapshot, ...this.restoreQueue];
        const spaceRankCheckpoint = await createSpaceRankCheckpoint([...this.restoredRanks], spaceTabSnapshot);
        const checkpoint = { spaces: clone(this.spaces), spaceModelVersion: 2, spaceTabSnapshot, spaceRankCheckpoint, spaceWindowSnapshot: windowSnapshot, [SPACE_CONTINUITY_KEY]: stamp };
        checkpoint[EXPLICIT_TODAY_CHECKPOINT] = this.explicitToday?.size ? await createExplicitCheckpoint(snapshot.length, spaceRankCheckpoint.fingerprint) : null;
        // A fresh explicit move proves only its current ownership witnesses.
        // Unchosen fallback neighbours must not become required restart anchors.
        // Existing signatures stay intact; only fresh choices use subset capture.
        const contextRepair = !preserveRecoveryQueue && !savedMove && !explicitLayoutIntentIds.length
            ? await prepareProvenContextRepair(this,[...tabs.values()],snapshot,spaceRankCheckpoint.fingerprint) : null;
        checkpoint[DURABLE_LAYOUT_KEY] = contextRepair?.layout || await captureDurableLayout(this,[...tabs.values()],snapshot,spaceRankCheckpoint.fingerprint,{allowFreshExplicit:preserveRecoveryQueue||this.currentLayoutTransition,provenContextOnly:preserveRecoveryQueue||!!this.currentLayoutTransition,explicitIntentIds:[...explicitLayoutIntentIds,...promotedCreations]});
        if (savedMove) checkpoint[SAVED_MOVE_JOURNAL_KEY] = await checkpointSavedMove(savedMove, checkpoint, snapshot.length);
        if (beforeWrite) await beforeWrite();
        if (this.layoutWriteFence) await this.layoutWriteFence();
        if (this.currentLayoutFence) await this.currentLayoutFence();
        if (transientChanged()) return retry();
        if (contextRepair) await contextRepair.validate();
        if (this.layoutRetirementFence) await this.layoutRetirementFence();
        await chrome.storage.local.set(checkpoint);
        const layoutReadback=await chrome.storage.local.get(DURABLE_LAYOUT_KEY);
        if(encodeLayout(layoutReadback[DURABLE_LAYOUT_KEY])!==encodeLayout(checkpoint[DURABLE_LAYOUT_KEY]))throw new Error('Layout checkpoint could not be verified. Nothing was retried.');
        if(this.currentLayoutTransition || contextRepair || this.layoutRetirementStaged){
            const readback=await chrome.storage.local.get(Object.keys(checkpoint));
            if(encodeLayout(readback)!==encodeLayout(checkpoint))throw new Error(contextRepair ? 'Proven context checkpoint could not be verified. Nothing was retried.' : 'Current layout checkpoint could not be verified. Nothing was retried.');
        }
        for (const guard of includedLegacyGuards) this.uncommittedLegacyCloseGuards.delete(guard);
        this.durableLayout=checkpoint[DURABLE_LAYOUT_KEY];this.layoutCommittedBaseline=clone(this.durableLayout);this.layoutCommittedSnapshot=clone(checkpoint.spaceTabSnapshot);this.layoutWriteFence=null;this.layoutRetirementFence=null;this.layoutRetirementStaged=false;
        for(const id of promotedCreations)this.layoutObservedCreations.delete(id);
        this.currentLayoutFence=null;this.currentLayoutTransition=false;
        if (transientChanged()) return retry();
        const spaceSessionUpdate = { spaceSession: true, spaceLegacyCloseEpoch: this.legacyCloseEpoch, activeSpaces: this.active, spaceRestoreQueue: this.restoreQueue, restoredTabRanks: [...this.restoredRanks], spaceWindowKeys: [...this.windowKeys], spaceRestoreWindowKeys: [...this.restoreWindowKeys], spaceRecoveryCandidates: [...new Set([...this.recoveryCandidates, ...this.provisional])] };
        const favorites = this.favoriteStore;
        if (favorites?.ownershipPersistence?.checkpointSelection) {
            try {
                await favorites.ownershipPersistence.checkpointSelection({ state: favorites.state, items: favorites.items,
                    spaces: this.spaces, activeSpaces: this.active, spaceSessionUpdate, beforeWrite });
            } catch (error) {
                // A rejected checkpoint must reload its authoritative session
                // before a later read can expose the uncommitted selection.
                this.initialized = false;
                throw error;
            }
        } else {
            if (beforeWrite) await beforeWrite();
            await chrome.storage.session.set(spaceSessionUpdate);
        }
        if (transientChanged()) return retry();
        const pendingLayoutWindows=pendingLayoutWindowIds(this,[...tabs.values()],await explicitTodayEpochs(this));
        try { if (!skipGroupSync) await syncSpaceGroups(this.spaces, this.active, [...tabs.values()].filter(tab => this.isGlobalTab(tab)).map(tab => tab.id), {
            isExcludedTab: tab => this.isTransientTab(tab) || Boolean(this.favoriteStore?.recovery?.protects(tab)), isExcludedWindow: id => this.isTransientWindow(id),
            isProjectionDeferredWindow: id => pendingLayoutWindows.has(id), onLayoutPass,
            observeTab: tab => this.observeTab(tab), flushObserved: () => this.transientWindows?.flushObservedUnlocked()
        }); }
        catch (error) { console.warn('Tab group sync deferred:', error); }
    }
    // A queued activation must be able to veto an older action before its
    // durable ownership write runs. This observation never grants ownership.
    watchWindowSpace(windowId, spaceId, { observeNative = true } = {}) {
        const activation = observeNative ? chrome.tabs.onActivated : null;
        if (observeNative && (!activation?.addListener || !activation.removeListener)) throw new Error('Could not observe the active Space.');
        let current = true;
        const intent = message => {
            if (message.windowId === windowId && message.spaceId !== spaceId) current = false;
        };
        const native = info => {
            if (info.windowId !== windowId || !current) return;
            const owners = (this.spaces || []).flatMap(space =>
                tabIds(space).filter(id => id === info.tabId).map(() => space.id));
            if (owners.length !== 1 || owners[0] !== spaceId) current = false;
        };
        activation?.addListener(native);
        const observers = spaceIntentObservers.get(this) || new Set();
        observers.add(intent);
        spaceIntentObservers.set(this, observers);
        return {
            isCurrent: () => current,
            stop: () => {
                observers.delete(intent);
                try { activation?.removeListener(native); } catch { /* context closed */ }
            }
        };
    }
    unconfirmedPinReplacement({ windowId, spaceId, bookmarkId }) {
        return [...(this.unconfirmedPinReplacements?.values() || [])].some(pin =>
            pin.windowId === windowId && pin.spaceId === spaceId && pin.bookmarkId === bookmarkId);
    }
    async dispatch(message) {
        if (message.action === 'activate') noteSpaceActivation(this, message);
        return this.run(() => this.applyAction(message));
    }
    // Internal only: callers already holding run() may compose the existing operations.
    async applyAction(message, { beforeAssign = null } = {}) {
        // A newer explicit Space operation supersedes pending attachment consent,
        // even if a later operation moves the page back to the same placement.
        if (message.action !== 'get') this.favoriteStore?.attachment?.invalidate();
        switch (message.action) {
            case 'get':
                if (await this.discoverBookmarkSpaces()) await this.persist();
                if (message.openingPin && this.unconfirmedPinReplacement(message.openingPin)) {
                    throw new Error('An open tab was replaced. Check the original tab before opening this pin.');
                }
                break;
            case 'reconcilePins': {
                // Startup's legacy matcher releases the cross-document barrier
                // before entering this queue. Its observed membership must still
                // be current; stale recovery can never demote a newly moved pin.
                if (JSON.stringify(this.spaces) !== JSON.stringify(message.before)) return clone(this.spaces);
                const nativeTabs = await this.queryTabs({});
                const next = this.excludeTransientMembership(applySpacePatch(this.spaces, message.before, message.after));
                assertNativeSplitMembershipPreserved(this.spaces, next, nativeTabs.filter(tab => !this.isTransientTab(tab)));
                const previous = this.spaces; this.spaces = next;
                for (const space of next) for (const section of sections) {
                    const before = previous.find(value => value.id === space.id)?.[section] || [];
                    if (JSON.stringify(before) !== JSON.stringify(space[section])) this.rebaseSectionRanks(space, section, before);
                }
                break;
            }
            case 'patch': {
                const nativeTabs = await this.queryTabs({});
                const nextSpaces = this.excludeTransientMembership(applySpacePatch(this.spaces, message.before, message.after));
                assertNativeSplitMembershipPreserved(this.spaces, nextSpaces, nativeTabs.filter(tab => !this.isTransientTab(tab)));
                const previous = this.spaces;
                this.spaces = nextSpaces;
                for (const next of nextSpaces) for (const key of sections) {
                    const before = previous.find(space => space.id === next.id)?.[key] || [];
                    if (JSON.stringify(next[key]) !== JSON.stringify(before)) this.rebaseSectionRanks(next, key, before);
                }
                if (!this.spaces.length) this.spaces.push(await this.makeSpace(this.defaultSpaceName));
                break;
            }
            case 'metadata': {
                const space = this.spaces.find(space => space.id === message.spaceId);
                if (!space) throw new Error('This Space no longer exists.');
                const attrs = message.changes || {};
                if (Object.keys(attrs).some(key => !['name', 'color', 'icon', 'customTint'].includes(key))) throw new Error('Unsupported Space setting.');
                if (attrs.name !== undefined && (typeof attrs.name !== 'string' || !attrs.name.trim() || attrs.name.trim().length > 256)) throw new Error('Enter a Space name between 1 and 256 characters.');
                if (attrs.color !== undefined && !SPACE_COLORS.includes(attrs.color)) throw new Error('Choose one of the eight Space colors.');
                if (attrs.customTint !== undefined && attrs.customTint !== null && !normalizeCustomTint(attrs.customTint)) throw new Error('Enter a six-digit hex color, such as #8bb3f3.');
                if (attrs.icon !== undefined && attrs.icon !== null && normalizeSpaceIcon(attrs.icon) !== attrs.icon) throw new Error('Choose a preset or enter one complete emoji.');
                const folder = await getSpaceBookmarkFolder(space);
                const entry = await LocalStorage.getOrCreateSpaceRegistryEntry(folder.id, { spaceUuid: space.id, name: space.name, color: space.color, icon: space.icon, customTint: space.customTint });
                if (entry.spaceUuid !== space.id) throw new Error('This Space bookmark identity has changed. Refresh and try again.');
                const changes = { ...attrs, ...(attrs.customTint !== undefined ? { customTint: normalizeCustomTint(attrs.customTint) } : {}), ...(attrs.name !== undefined ? { name: attrs.name.trim() } : {}) };
                if (changes.name !== undefined) await chrome.bookmarks.update(folder.id, { title: changes.name });
                await LocalStorage.updateSpaceRegistryEntry(folder.id, changes);
                Object.assign(space, changes);
                break;
            }
            case 'newFolder': {
                const space = this.spaces.find(space => space.id === message.spaceId);
                if (!space) throw new Error('This Space no longer exists.');
                if (typeof message.title !== 'string' || !message.title.trim() || message.title.trim().length > 256) throw new Error('Enter a folder name between 1 and 256 characters.');
                const folder = await getSpaceBookmarkFolder(space);
                await createFolder(folder.id, folder.id, message.title.trim());
                // The bookmark API is the commit. This action changes no Space
                // state; a later ancillary persist failure must not invite a
                // retry that creates a second folder. Bookmark events refresh UIs.
                return clone(this.spaces);
            }
            case 'reorder':
                this.spaces = moveSpace(this.spaces, message);
                break;
            case 'activate':
                noteSpaceActivation(this, message);
                if (!this.isTransientWindow(message.windowId)) this.active[message.windowId] = message.spaceId;
                break;
            case 'clean':
                await this.closeOwnedTabs(message.spaceId, { windowId: message.windowId, temporaryOnly: true });
                break;
            case 'delete': {
                const space = this.spaces.find(space => space.id === message.spaceId);
                if (!space) break;
                const folderId = space.bookmarkFolderId;
                let bookmarkChanged = false;
                const invalidate = () => { bookmarkChanged = true; };
                const bookmarkEvents = [chrome.bookmarks.onMoved, chrome.bookmarks.onRemoved, chrome.bookmarks.onChanged];
                if (bookmarkEvents.some(event => !event?.addListener || !event.removeListener)) throw new Error('Bookmark change observation is unavailable.');
                for (const event of bookmarkEvents) event.addListener(invalidate);
                const assertFolderUnchanged = () => {
                    if (bookmarkChanged) throw new Error('The Space bookmark context changed during deletion.');
                };
                const validateFolder = async () => {
                    assertFolderUnchanged();
                    if (!this.spaces.includes(space) || space.bookmarkFolderId !== folderId) throw new Error('This Space bookmark identity has changed.');
                    const folder = await getSpaceBookmarkFolder(space);
                    assertFolderUnchanged();
                    return folder;
                };
                try {
                    await validateFolder();
                    await this.closeOwnedTabs(space.id, { beforeRemove: validateFolder, assertBeforeRemove: assertFolderUnchanged });
                    // Bookmark Manager/Sync may move the folder while tabs close.
                    await validateFolder();
                    await chrome.bookmarks.removeTree(folderId);
                    await LocalStorage.removeSpaceRegistryEntry(folderId);
                } finally {
                    for (const event of bookmarkEvents) event.removeListener(invalidate);
                }
                this.spaces = this.spaces.filter(entry => entry !== space);
                if (!this.spaces.length) this.spaces.push(await this.makeSpace(this.defaultSpaceName));
                break;
            }
            case 'assign': {
                if (this.isGlobalTab(message.tabId) || this.isTransientTab(message.tabId)) break;
                const target = this.spaces.find(s => s.id === message.spaceId);
                if (target) {
                    if (message.newTodayTab === true && !message.pinned) await this.readTodayPlacement();
                    const nativeTabs = await this.queryTabs({});
                    const tab = nativeTabs.find(tab => tab.id === message.tabId);
                    if (this.isTransientTab(tab || message.tabId)) break;
                    assertNotNativeSplit(tab);
                    // A queued pin open must retain its exact binding across
                    // the native read and the eventual checkpoint write.
                    if (beforeAssign) await beforeAssign();
                    this.provisional.delete(message.tabId);
                    this.recoveryCandidates.delete(message.tabId);
                    for (const space of this.spaces) for (const key of sections) space[key] = space[key].filter(id => id !== message.tabId);
                    if (message.newTodayTab === true && !message.pinned && tab && !tab.pinned && !tab.incognito) {
                        this.insertCreatedToday(target, tab);
                    } else target[message.pinned ? 'spaceBookmarks' : 'temporaryTabs'].push(message.tabId);
                }
                break;
            }
            case 'import': {
                if (this.isTransientWindow(message.windowId)) break;
                // Read native privacy before copying group names into durable
                // Space definitions, including a newly opened private window.
                await this.queryTabs({ windowId: message.windowId });
                if (this.privateWindowIds?.has(message.windowId)) throw new Error('Private windows cannot be imported into Spaces.');
                const groups = await chrome.tabGroups.query({ windowId: message.windowId });
                const tabs = await this.queryTabs({ windowId: message.windowId });
                for (const group of groups) {
                    if (this.isTransientWindow(group.windowId) || this.privateWindowIds?.has(group.windowId)) continue;
                    let name = group.title || 'Imported space';
                    const base = name;
                    for (let i = 2; this.spaces.some(s => s.name === name); i++) name = `${base} ${i}`;
                    const space = await this.makeSpace(name, group.color);
                    const ids = tabs.filter(t => t.groupId === group.id && !t.pinned && !this.isGlobalTab(t) && !this.isTransientTab(t)).map(t => t.id);
                    for (const old of this.spaces) for (const key of sections) old[key] = old[key].filter(id => !ids.includes(id));
                    space.temporaryTabs = ids;
                    this.spaces.push(space);
                }
                await chrome.storage.local.set({ tabGroupImportDismissed: true });
                break;
            }
            default: throw new Error('Unknown space action');
        }
        if (message.action !== 'get') await this.persist({ beforeWrite: beforeAssign });
        this.forgetTransientOwnership();
        return clone(this.spaces);
    }
    async closeOwnedTabs(spaceId, { windowId, temporaryOnly = false, beforeRemove = null, assertBeforeRemove = null } = {}) {
        const space = this.spaces.find(space => space.id === spaceId);
        if (!space || this.isTransientWindow(windowId)) return [];
        if (windowId !== undefined) {
            const window = await chrome.windows.get(windowId);
            if (window.type !== 'normal' || window.incognito) throw new Error('Choose a normal browser window.');
        }
        const protectedUrls = new Set();
        if (temporaryOnly && space.bookmarkFolderId) {
            const [root] = await chrome.bookmarks.getSubTree(space.bookmarkFolderId);
            const visit = node => { if (node.url) protectedUrls.add(Utils.getPinnedUrlKey(node.url)); for (const child of node.children || []) visit(child); };
            if (root) visit(root);
        }
        const legacyBindings = temporaryOnly ? await Utils.getPinnedTabStates() : {};
        const protectedIds = new Set(temporaryOnly ? space.spaceBookmarks : []), closed = [];
        const isProtected = tab => isProtectedFavorite(tab, protectedIds, legacyBindings, protectedUrls, this.favoriteStore)
            || Boolean(tab.pendingUrl && protectedUrls.has(Utils.getPinnedUrlKey(tab.pendingUrl)));
        for (const tab of await this.queryTabs({})) {
            if (windowId !== undefined && tab.windowId !== windowId || tab.pinned || tab.incognito || isStartupLauncherTab(tab)
                || this.isGlobalTab(tab) || this.isTransientTab(tab) || ownerOf(this.spaces, tab.id)?.id !== spaceId
                || temporaryOnly && isProtected(tab)) continue;
            // Revalidate the exact tab immediately before removal while holding
            // the same queue as Favorite adoption, release, cleanup and archive.
            let current;
            if (beforeRemove) await beforeRemove();
            try { current = this.observeTab(await chrome.tabs.get(tab.id)); } catch { continue; }
            await this.transientWindows?.flushObservedUnlocked();
            if (current.windowId !== tab.windowId || current.pinned || current.incognito || this.isGlobalTab(current) || this.isTransientTab(current)
                || ownerOf(this.spaces, current.id)?.id !== spaceId
                // Earlier removals may have awaited a navigation. Preserve a
                // saved destination in either the committed or pending URL.
                || temporaryOnly && isProtected(current)) continue;
            // Keep the native read last. Bookmark events fence the folder across
            // that read without introducing another asynchronous stale-tab gap.
            assertBeforeRemove?.();
            await chrome.tabs.remove(current.id); this.forgetTab(current.id); closed.push(current.id);
        }
        return closed;
    }
    install() {
        const handle = operation => this.run(async () => { await operation(); await this.persist(); }).catch(console.error);
        const trackCurrent = async id => {
            if (this.pendingCreations.has(id)) await this.readTodayPlacement();
            // Events may wait behind a move and controller/window cleanup.
            // Resolve the live ID and its current peers, never the old snapshot.
            // Retry only this read once; persistent failure retains creation
            // intent for a later native update without adopting stale evidence.
            let restoreView;
            try { restoreView = await this.readRestoreView(); }
            catch { restoreView = await this.readRestoreView(); }
            const nativeTabs = restoreView.tabs;
            const current = nativeTabs.find(item => item.id === id);
            if (!current) { this.pendingCreations.delete(id); return; }
            if (this.pendingCreations.has(id)) this.track(current, {
                nativeTabs: nativeTabs.filter(item => item.windowId === current.windowId), created: true, restoreView });
            else this.track(current, { restoreView });
        };
        // A committed or pending URL can change before its queued handler
        // updates liveTabs. Retain the latest native observation of a possible
        // alias for close vetoes only; never use it as positive identity.
        const pendingCloseViews = new Map();
        const urlsOf = tab => [tab?.url,tab?.pendingUrl].filter(Boolean);
        const observeCloseView = (id, tab) => {
            if (!tab || tab.id !== id) return;
            if (tab.incognito || tab.pinned || (this.initialized && !this.restoreQueue?.length)) { pendingCloseViews.delete(id); return; }
            const old = pendingCloseViews.get(id);
            const previouslyObserved = old?.tab.windowId === tab.windowId ? old.urls : [];
            const cached = this.liveTabs?.get(id);
            const seen = [...previouslyObserved, ...urlsOf(tab), ...(cached?.windowId === tab.windowId ? urlsOf(cached) : [])];
            // Keep only URLs still in the unresolved queue. Before storage has
            // loaded, keep just this event's URLs until initial reconciliation.
            const urls = new Set(this.restoreQueue ? seen.filter(url => this.restoreQueue.some(row => row.url === url)) : urlsOf(tab));
            if (urls.size) pendingCloseViews.set(id,{tab,urls});
            else pendingCloseViews.delete(id);
        };
        const guardAtEvent = guard => {
            if (this.initialized && !this.restoreQueue?.length) return;
            (this.uncommittedLegacyCloseGuards ||= new Set()).add(guard);
            if (this.restoreQueue) guard();
        };
        chrome.tabs.onCreated.addListener(tab => {
            this.pendingCreations.add(tab.id);
            observeCloseView(tab.id,tab);
            this.invalidateRestoreView();
            invalidateDurableCloseEvidence(this,tab.id);
            // Event-time quarantine must precede any older queued persistence.
            this.observeTab(tab);
            if(this.initialized&&!this.liveTabs?.has(tab.id)&&this.explicitTodayEpoch
                &&this.durableLayout?.cohorts.some(c=>!layoutRetired(this.durableLayout,c)&&c.binding?.windowId===tab.windowId&&!this.layoutPending?.has(c.id)))
                (this.layoutObservedCreations ||= new Map()).set(tab.id,{windowId:tab.windowId,
                    worker:this.currentLayoutWorker ||= crypto.randomUUID(),token:crypto.randomUUID()});
            this.explicitToday?.delete(tab.id);
            handle(async () => {
                await trackCurrent(tab.id);
                const last = pendingCloseViews.get(tab.id);
                if (last && !this.restoreQueue?.some(row => last.urls.has(row.url))) pendingCloseViews.delete(tab.id);
            });
        });
        chrome.tabs.onUpdated.addListener((id, change, tab) => {
            observeCloseView(id,tab);
            if (change.url !== undefined || change.pinned !== undefined || change.pendingUrl !== undefined
                || change.status !== undefined) this.invalidateRestoreView();
            invalidateDurableCloseEvidence(this,id);
            this.observeTab(tab);
            const settling = this.restoreQueue?.length && (change.status === 'complete' || change.pendingUrl !== undefined)
                && (!this.initialized || this.recoveryCandidates?.has(id) || this.provisional?.has(id));
            if (change.url || change.pinned !== undefined || settling) handle(() => trackCurrent(id));
        });
        chrome.tabs.onRemoved.addListener((id, info) => {
            observePinDeparture(this, id);
            this.invalidateRestoreView();
            invalidateDurableCloseEvidence(this,id);
            observeDurableIndividualClose(this,id,info);
            this.layoutObservedCreations?.delete(id);
            if (!info?.isWindowClosing) (this.layoutRemovedIds ||= new Set()).add(id);
            // Public exclusion deliberately fails closed before registry loading.
            // Capture only positive identity evidence here; the queued handler
            // rechecks authoritative exclusion after initialization.
            const wasTransient = this.transientWindows?.isKnownExcluded?.({ id, windowId: info?.windowId }) || false;
            const observed = pendingCloseViews.get(id);
            const previous = observed?.tab || this.liveTabs?.get(id);
            pendingCloseViews.delete(id);
            const knownKey = this.restoreWindowKeys?.get(info?.windowId);
            // Even before a window gains its first anchor, closing an unresolved
            // duplicate means a later refill cannot attest the previous ordinal.
            const duplicateClose = info?.isWindowClosing === false && !wasTransient
                && previous && previous.windowId === info.windowId && (observed?.urls.size || previous.url || previous.pendingUrl) && !previous.pinned && !previous.incognito
                && (observed || this.recoveryCandidates?.has(id) || this.provisional?.has(id) || this.pendingCreations.has(id)
                    || this.restoreQueue?.length && hasRestoreUrl(this.restoreQueue,previous));
            const holdUnresolvedDuplicate = () => {
                if (!duplicateClose || !this.restoreQueue || !this.isRestoreWindowMember(previous)) return;
                // Either observed URL may rule out a match; neither can grant one.
                for (const url of new Set([...urlsOf(previous), ...(observed?.urls || [])])) {
                    if (knownKey) this.restoreQueue = holdLegacyDuplicateAfterClose(this.restoreQueue, this.savedWindows, knownKey, url);
                    else this.restoreQueue = holdUnboundLegacyDuplicateAfterClose(this.restoreQueue, this.savedWindows,
                        info.windowId, this.legacyCloseEpoch, url, this.restoreWindowKeys);
                }
            };
            // Quarantine before an older queued operation can read the now
            // compacted strip. The normal serialized checkpoint persists it.
            if (duplicateClose) guardAtEvent(holdUnresolvedDuplicate);
            this.transientWindows?.observeRemoved?.(id);
            // Cleanup must not depend on initialization succeeding: the creation
            // operation may still be blocked before it consumes this exact ID.
            this.pendingCreations.delete(id);
            return handle(() => {
                holdUnresolvedDuplicate();
                const record = this.snapshotByTab.get(id);
                if (!this.privateTabIds?.has(id) && !this.privateWindowIds?.has(info?.windowId) && !wasTransient && !this.isTransientTab(id) && !this.isTransientWindow(info?.windowId) && info?.isWindowClosing && record && !layoutContainsCurrent(this,record) && this.spaces.some(s => s.id === record.spaceId)) this.restoreQueue.push(record);
                this.snapshotByTab.delete(id);
                this.provisional.delete(id);
                this.recoveryCandidates.delete(id);
                this.explicitToday?.delete(id);
                this.liveTabs.delete(id);
                for (const space of this.spaces) {
                    for (const key of sections) space[key] = space[key].filter(t => t !== id);
                    if (space.lastTab === id) delete space.lastTab;
                }
            });
        });
        chrome.tabs.onReplaced.addListener((added, removed) => {
            observePinDeparture(this, removed, added);
            const pending = captureReplacedPin(this, added, removed);
            pendingCloseViews.delete(removed);
            this.invalidateRestoreView();
            invalidateDurableCloseEvidence(this,added,removed);
            this.layoutObservedCreations?.delete(removed);this.layoutObservedCreations?.delete(added);
            this.explicitToday?.delete(removed);
            this.explicitToday?.delete(added);
            this.transientWindows?.observeReplacement?.(added, removed);
            // Native replacement is an adoption, not a new creation gesture.
            this.pendingCreations.delete(removed);
            return handle(async () => {
                if (this.transientWindows && chrome.tabs.get) {
                    try { this.observeTab(await chrome.tabs.get(added)); } catch { /* Gone before replacement processing. */ }
                    await this.transientWindows.flushObservedUnlocked();
                }
                if (this.isTransientTab(removed) || this.isTransientTab(added)) {
                    this.forgetTab(removed); this.forgetTab(added);
                    this.liveTabs.delete(removed);
                    return;
                }
                if (pending) await transferReplacedPin(this, pending).catch(console.error);
                for (const ids of [this.provisional, this.recoveryCandidates]) {
                    if (ids.delete(removed)) ids.add(added);
                }
                for (const space of this.spaces) {
                    for (const key of sections) space[key] = space[key].map(id => id === removed ? added : id);
                    if (space.lastTab === removed) space.lastTab = added;
                }
            }).finally(() => {
                if (pending && this.pendingPinReplacements.get(removed) === pending) this.pendingPinReplacements.delete(removed);
            });
        });
        chrome.tabs.onActivated.addListener(info => handle(() => {
            const space = this.isGlobalTab(info.tabId) || this.isTransientTab(info.tabId) || this.isTransientWindow(info.windowId) ? null : ownerOf(this.spaces, info.tabId);
            if (space) { space.lastTab = info.tabId; this.active[info.windowId] = space.id; }
        }));
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && (changes.pinnedTabStatesById || changes.tabNameOverridesById)) handle(() => {});
            if (area === 'sync' && changes.syncTabGroups) handle(() => {});
            if (area === 'sync' && changes.defaultSpaceName) handle(() => { this.defaultSpaceName = changes.defaultSpaceName.newValue || 'Home'; });
        });
        // Refresh restoration positions after native moves without changing space
        // membership. The projection is idempotent, so its follow-up event settles.
        let syncTimer;
        const scheduleSync = () => {
            // Expire at observation, not when delayed projection bookkeeping runs.
            // Events generated by the committing action precede its new receipt;
            // later user/native events still invalidate that receipt immediately.
            invalidateGeneralUndo(this);
            clearTimeout(syncTimer);
            syncTimer = setTimeout(() => this.run(() => this.persist({ undoInvalidatedAtEvent: true })).catch(console.error), 200);
        };
        chrome.tabs.onMoved.addListener(id => { this.invalidateRestoreView(); invalidateDurableCloseEvidence(this,id); scheduleSync(); });
        chrome.tabs.onAttached?.addListener((tabId, info) => {
            guardAtEvent(() => { this.restoreQueue = moveLegacyDuplicateCloseHolds(this.restoreQueue, this.legacyCloseEpoch,
                tabId, {to:info?.newWindowId}); });
            this.invalidateRestoreView();
            invalidateDurableCloseEvidence(this,tabId);
            this.layoutObservedCreations?.delete(tabId);
            this.observeTab({ id: tabId, windowId: info?.newWindowId });
            return handle(async () => {
                // Native attachment can race a Favorite release. Re-track the exact
                // survivor, rather than only persisting its now-empty old ownership.
                this.track(this.observeTab(await chrome.tabs.get(tabId)));
            });
        });
        chrome.tabs.onDetached?.addListener((tabId, info) => {
            const from = info?.oldWindowId, view = pendingCloseViews.get(tabId), cached = this.liveTabs?.get(tabId);
            const urls = new Set([...(view?.tab.windowId === from ? view.urls : []), ...(cached?.windowId === from ? urlsOf(cached) : [])]);
            pendingCloseViews.delete(tabId);
            guardAtEvent(() => { this.restoreQueue = moveLegacyDuplicateCloseHolds(this.restoreQueue, this.legacyCloseEpoch,
                tabId, {from, urls:urls.size ? urls : null}); });
            this.invalidateRestoreView();
            invalidateDurableCloseEvidence(this,tabId);
            this.layoutObservedCreations?.delete(tabId);
            this.transientWindows?.observeDetached?.(tabId, info?.oldWindowId);
            scheduleSync();
        });
        chrome.tabs.onUpdated.addListener((id, change) => { if (change.groupId !== undefined || change.splitViewId !== undefined) scheduleSync(); });
        chrome.tabGroups.onRemoved.addListener(scheduleSync);
        chrome.tabGroups.onUpdated.addListener(scheduleSync);
        this.run(() => {}).catch(console.error);
    }
}
