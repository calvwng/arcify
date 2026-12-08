// Diagnostic only. A pass receipt lives in this worker, never in a checkpoint.
// Neither reading a receipt nor the absence of one authorizes any native write.
export const GROUP_OBSERVATION_TYPE = 'arcifyWindowGroupingStatus';
const passes = new WeakMap();
const normalId = value => Number.isSafeInteger(value) && value > 0;

export function beginGroupObservation(store) {
    const pass = { windows: null, removed: new Set() };
    passes.set(store, pass); // a skipped, failed or interrupted new pass is unknown
    return decisions => {
        if (passes.get(store) !== pass) return;
        pass.windows = new Map(decisions);
        for (const id of pass.removed) pass.windows.delete(id);
        pass.removed.clear();
    };
}

// Only in the explicitly opted-in diagnostic package. This does not add a
// runtime message, read native state, or change what any grouping pass records.
// It describes the latest retained membership-filter decision, not the current
// setting, action-level history, or whether Chrome actually made a group.
export const GROUP_OBSERVATION_FAILURE_READER = '__arcifyGroupingDecisionReceiptV1';

function readGroupObservationForFailure(store, windowId) {
    const pass = passes.get(store);
    if (!normalId(windowId) || store.initialized !== true || store.privateWindowIds?.has(windowId)
        || store.isTransientWindow?.(windowId) || !pass?.windows?.has(windowId)) return 'unknown';
    return pass.windows.get(windowId) ? 'deferred' : 'not-layout-deferred';
}

export function installGroupObservationFailureReader(store, target = globalThis) {
    // No replacement if a diagnostic worker already owns this name. This is
    // one startup-only registration; the existing Map needs no new writes.
    if (Object.hasOwn(target, GROUP_OBSERVATION_FAILURE_READER)) return false;
    try {
        Object.defineProperty(target, GROUP_OBSERVATION_FAILURE_READER, {
            value: windowId => readGroupObservationForFailure(store, windowId),
            configurable: false, enumerable: false, writable: false
        });
        return true;
    } catch { return false; }
}

export function registerGroupObservation(store, api = chrome) {
    if (typeof __ARCIFY_GROUPING_RECEIPT_DIAGNOSTIC__ !== 'undefined' && __ARCIFY_GROUPING_RECEIPT_DIAGNOSTIC__ === true) installGroupObservationFailureReader(store);
    const url = api.runtime.getURL('options.html');
    const senderAllowed = s => s?.id === api.runtime.id && s.url === url
        && (s.origin === undefined || s.origin === api.runtime.getURL('').slice(0,-1))
        && (s.frameId === undefined || s.frameId === 0)
        && (s.documentLifecycle === undefined || s.documentLifecycle === 'active')
        && s.tab?.incognito === false && normalId(s.tab.id) && normalId(s.tab.windowId);
    async function read(sender) {
        const id = sender.tab.windowId, pass = passes.get(store);
        const [window, setting] = await Promise.all([
            api.windows.get(id, { populate:false }), api.storage.sync.get('syncTabGroups')
        ]);
        const tab = await api.tabs.get(sender.tab.id);
        if (window?.id !== id || window.type !== 'normal' || window.incognito !== false
            || tab?.id !== sender.tab.id || tab.windowId !== id || tab.incognito !== false
            || tab.url !== url || (tab.pendingUrl && tab.pendingUrl !== url)
            || store.isTransientWindow?.(id)) return 'unavailable';
        if (setting.syncTabGroups === undefined || setting.syncTabGroups === false) return 'off';
        if (setting.syncTabGroups !== true || !store.initialized || !pass?.windows?.has(id)
            || passes.get(store) !== pass) return 'unknown';
        return pass.windows.get(id) ? 'deferred' : 'not-deferred';
    }
    const listen = (message, sender, respond) => {
        if (message?.type !== GROUP_OBSERVATION_TYPE) return false;
        if (!senderAllowed(sender) || Object.keys(message).length !== 1) {
            respond({ status:'unavailable' }); return false;
        }
        // Never call store.run, initialize, persist, group, move, or reconcile.
        read(sender).then(status => respond({ status }), () => respond({ status:'unavailable' }));
        return true;
    };
    const settingChanged = (changes, area) => {
        if (area === 'sync' && changes.syncTabGroups) passes.delete(store);
    };
    const removed = id => {
        const pass = passes.get(store);
        if (pass?.windows) pass.windows.delete(id);
        else pass?.removed.add(id);
    };
    api.runtime.onMessage.addListener(listen);
    api.storage.onChanged.addListener(settingChanged);
    api.windows.onRemoved.addListener(removed);
    return () => {
        api.runtime.onMessage.removeListener(listen);
        api.storage.onChanged.removeListener(settingChanged);
        api.windows.onRemoved.removeListener(removed);
        passes.delete(store);
    };
}
