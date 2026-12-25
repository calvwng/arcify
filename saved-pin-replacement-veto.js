// A replacement without a verified binding can veto both a second open and
// startup URL inference. It cannot authorize an assignment or an activation.
// Tab IDs expire with the browser session. Keep no URLs, titles or aliases.
export const PIN_REPLACEMENTS_KEY = 'spaceUnconfirmedPinReplacements';

const nativeId = id => Number.isSafeInteger(id) && id > 0;
const savedId = id => typeof id === 'string' && id.length > 0;

export function readPinReplacementVetoes(session) {
    const rows = session?.[PIN_REPLACEMENTS_KEY], vetoes = new Map();
    if (session?.spaceSession !== true || !Array.isArray(rows)) return vetoes;
    for (const row of rows) {
        if (!nativeId(row?.tabId) || !nativeId(row.windowId) ||
            !savedId(row.spaceId) || !savedId(row.bookmarkId)) continue;
        const { tabId, windowId, spaceId, bookmarkId } = row;
        vetoes.set(tabId, { windowId, spaceId, bookmarkId });
    }
    return vetoes;
}

// A replacement can wake the worker before it has read session storage.
// A previous exact checkpoint permits only a veto, never a transfer.
function priorPin(store, row) {
    if (row?.section !== 'spaceBookmarks' || !row.windowKey ||
        !savedId(row.spaceId) || !savedId(row.pinnedState?.bookmarkId)) return;
    const windows = [...store.windowKeys].filter(([, key]) => key === row.windowKey);
    if (windows.length !== 1 || !nativeId(windows[0][0])) return;
    return { windowId:windows[0][0], spaceId:row.spaceId, bookmarkId:row.pinnedState.bookmarkId };
}

export function observePinDeparture(store, removed, added = null) {
    const vetoes = store.unconfirmedPinReplacements;
    if (!vetoes) {
        (store.earlyPinDepartures ||= []).push([removed, added]);
        return;
    }
    const previous = vetoes.get(removed);
    vetoes.delete(removed);
    if (!nativeId(added)) return;
    // The first transfer may have finished its binding write while the
    // successor has yet to enter the new Space checkpoint.
    const pending = [...(store.pendingPinReplacements?.values() || [])].find(entry => entry.added === removed);
    // Even a warm worker can see the new strip before onReplaced, or
    // withhold a transfer during recovery. The last same-session checkpoint
    // can still block opening a second copy. It cannot establish ownership.
    const prior = pending?.record || store.snapshotByTab?.get(removed);
    const pin = previous || priorPin(store, prior);
    if (pin) vetoes.set(added, pin);
}

export function restorePinReplacementVetoes(store, session, live) {
    if (store.unconfirmedPinReplacements) return;
    const vetoes = store.unconfirmedPinReplacements = readPinReplacementVetoes(session);
    store.savedPinVetoes = session[PIN_REPLACEMENTS_KEY] ?? [];
    // An event may postdate the native sample. Prune only previously
    // stored IDs and preserve their veto until all departures have replayed.
    const ids = new Set(live.map(tab => tab.id));
    for (const [removed] of store.earlyPinDepartures || []) ids.add(removed);
    for (const id of vetoes.keys()) if (!ids.has(id)) vetoes.delete(id);
    if (session.spaceSession === true) {
        for (const args of store.earlyPinDepartures || []) observePinDeparture(store, ...args);
    }
    store.earlyPinDepartures = [];
}

// Publish the veto before making an unbound successor visible to a panel.
// All writes use the SpaceStore queue. An event arriving during a write
// gets its own subsequent pass, including retirement when the tab closes.
export async function checkpointPinReplacementVetoes(store) {
    const vetoes = store.unconfirmedPinReplacements;
    if (!vetoes) return;
    for (const id of vetoes.keys()) if (store.privateTabIds?.has(id)) vetoes.delete(id);
    const rows = [...vetoes].map(([tabId, pin]) => ({ tabId, ...pin }));
    if (JSON.stringify(rows) === JSON.stringify(store.savedPinVetoes)) return;
    await chrome.storage.session.set({ [PIN_REPLACEMENTS_KEY]:rows });
    store.savedPinVetoes = rows;
}
