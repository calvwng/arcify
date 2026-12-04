// Chrome tab/window IDs do not survive browser restart. Match windows by their
// saved tab layout, or by URLs unique to both the saved and live windows. Never
// use enumeration order to disambiguate duplicate URLs.
const urlOf = tab => tab.url || tab.pendingUrl || '';
const hasIndices = tabs => tabs.length && tabs.every(t => Number.isInteger(t.index));
const readableStrip = tabs => Array.isArray(tabs) && tabs.every(t => t && typeof t === 'object');
const positioned = tabs => hasIndices(tabs) && tabs.every(t => urlOf(t));
const stableUrl = tab => Boolean(tab.url) && (!tab.pendingUrl || tab.pendingUrl === tab.url);
const committed = tabs => tabs.every(stableUrl);
const mayHaveUrl = (tab, url) => tab.url === url || tab.pendingUrl === url;
const byIndex = tabs => [...tabs].sort((a, b) => a.index - b.index);
const SETUP_URL = 'chrome://setup/';

const nonemptyUrl = value => typeof value === 'string' && value.length > 0;
const rawIndex = index => Number.isSafeInteger(index) && index >= 0;
const unambiguousIndices = tabs => {
    const known = tabs.filter(t => t.index !== undefined).map(t => t.index);
    return known.every(rawIndex) && new Set(known).size === known.length;
};
const exactRawIndices = tabs => readableStrip(tabs) && tabs.length > 0
    && tabs.every(t => rawIndex(t.index)) && unambiguousIndices(tabs);
const committedInventory = tabs => readableStrip(tabs) && tabs.length > 0 && unambiguousIndices(tabs)
    && tabs.every(row => nonemptyUrl(row.url) && stableUrl(row)
        && (row.pendingUrl === undefined || typeof row.pendingUrl === 'string')
        && (row.pinned === undefined || typeof row.pinned === 'boolean'));
const closeHold = 'legacyDuplicateCloseHold';
const hasHold = row => row != null && Object.hasOwn(row, closeHold);
const windowIdOk = id => Number.isSafeInteger(id) && id > 0;
export const validLegacyCloseEpoch = epoch => typeof epoch === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(epoch);
const validIds = ids => Array.isArray(ids) && ids.length > 0 && ids.every(windowIdOk) && new Set(ids).size === ids.length;
const scopedHold = mark => mark && Object.keys(mark).every(k => ['epoch','windowIds','tabIds'].includes(k))
    && validLegacyCloseEpoch(mark.epoch) && validIds(mark.windowIds) && (!Object.hasOwn(mark,'tabIds') || validIds(mark.tabIds));
function mergeHolds(a, b) {
    if (!scopedHold(a) || !scopedHold(b) || a.epoch !== b.epoch) return true;
    const tabIds = [...new Set([...(a.tabIds || []), ...(b.tabIds || [])])];
    return { epoch:a.epoch, windowIds:[...new Set([...a.windowIds, ...b.windowIds])], ...(tabIds.length ? {tabIds} : {}) };
}
function heldForWindow(row, windowId, epoch, peers = []) {
    if (!hasHold(row)) return false;
    const mark = row[closeHold];
    // Numeric window IDs are meaningful only in the browser session that
    // observed the close. A lost/older/malformed checkpoint is a veto, never
    // evidence that this is a different, unaffected window.
    return !scopedHold(mark) || mark.epoch !== epoch || !windowIdOk(windowId) || mark.windowIds.includes(windowId)
        || Boolean(mark.tabIds?.some(id => peers.some(tab => tab.id === id)));
}

// Negative evidence can remain broad, but identity needs one unambiguous
// stored strip. Unknown slots and repeated keys/indices cannot prove uniqueness.
function historicalProofs(savedWindows) {
    const proofs = new Map();
    for (const saved of savedWindows) {
        const key = saved?.key;
        if (typeof key !== 'string' || !key) continue;
        const tabs = saved.tabs;
        proofs.set(key, !proofs.has(key) && saved.recoveryRole === undefined && committedInventory(tabs)
            ? (exactRawIndices(tabs) ? byIndex(tabs) : tabs) : null);
    }
    return proofs;
}

export function holdLegacyDuplicateAfterClose(queue, savedWindows, key, url) {
    const history = historicalProofs(savedWindows).get(key);
    if (!history || history.filter(row => row.url === url).length < 2) return queue;
    return queue.map(row => row?.windowKey === key && row.url === url && row[closeHold] !== true
        ? { ...row, [closeHold]: true } : row);
}

// Until a live window is identified, the observed close disqualifies it as
// an ordinal witness, but says nothing about ownership in other live windows.
export function holdUnboundLegacyDuplicateAfterClose(queue, savedWindows, windowId, epoch, url, boundKeys) {
    const possible = new Set();
    const otherKeys = new Set([...boundKeys].filter(([id]) => id !== windowId).map(([,key]) => key));
    for (const [key, history] of historicalProofs(savedWindows)) {
        if (!otherKeys.has(key) && history?.filter(row => row.url === url).length >= 2) possible.add(key);
    }
    const mark = validLegacyCloseEpoch(epoch) && windowIdOk(windowId) ? {epoch, windowIds:[windowId]} : true;
    return queue.map(row => row?.url === url && possible.has(row.windowKey)
        ? {...row, [closeHold]:hasHold(row) ? mergeHolds(row[closeHold], mark) : mark} : row);
}

// An outbound native tab can carry the compromised ordinal into another
// window. Its ID only spreads an existing veto; it can never bind a history.
export function moveLegacyDuplicateCloseHolds(queue, epoch, id, { from, to, urls } = {}) {
    if (!windowIdOk(id)) return queue;
    return queue.map(row => {
        const mark = row[closeHold];
        if (!scopedHold(mark) || mark.epoch !== epoch) return row;
        if (windowIdOk(from) && mark.windowIds.includes(from) && (!urls || urls.has(row.url)) && !mark.tabIds?.includes(id))
            return {...row, [closeHold]:{...mark, tabIds:[...(mark.tabIds || []),id]}};
        if (windowIdOk(to) && mark.tabIds?.includes(id) && !mark.windowIds.includes(to))
            return {...row, [closeHold]:{...mark, windowIds:[...mark.windowIds,to]}};
        return row;
    });
}

export function bindLegacyDuplicateCloseHolds(queue, key, windowId, epoch) {
    return queue.map(row => row.windowKey === key && scopedHold(row[closeHold]) && heldForWindow(row,windowId,epoch)
        ? {...row,[closeHold]:true} : row);
}

// The canonical local write runs before the same session's checkpoint. An
// interrupted session write must not resurrect the exact local negative proof.
export function retainLegacyDuplicateCloseHolds(queue, snapshot) {
    const identity = row => row && typeof row.windowKey === 'string' && row.windowKey && nonemptyUrl(row.url)
        && Number.isSafeInteger(row.tabId) && row.tabId >= 0 && rawIndex(row.tabIndex)
        ? JSON.stringify([row.windowKey, row.tabId, row.tabIndex, row.url, row.spaceId, row.section]) : null;
    const held = new Map();
    for (const row of snapshot.filter(hasHold)) {
        const id = identity(row);
        if (id) held.set(id, held.has(id) ? mergeHolds(held.get(id), row[closeHold]) : row[closeHold]);
    }
    return held.size ? queue.map(row => {
        const key = identity(row);
        if (!held.has(key)) return row;
        const local = held.get(key);
        return {...row, [closeHold]:hasHold(row) ? mergeHolds(row[closeHold], local) : (scopedHold(local) ? local : true)};
    }) : queue;
}


// The destination must be committed; a rival can match by either observed
// URL at each raw index. A pending match can veto, never grant identity.
function legacyCohortMatches(saved, live, possibleRival = false) {
    if (!saved || !live || (live.length !== saved.length && live.length !== saved.length + 1)) return false;
    // An existing native slot with no URL yet is unknown, not evidence against
    // this window. Only an otherwise compatible rival may use it, never a destination.
    const matchesUrl = (tab, url) => tab.url === url
        || (possibleRival && (tab.pendingUrl === url || (!tab.url && !tab.pendingUrl)));
    if (!saved.every((slot, index) => {
        const tab = live[index];
        return slot.index === tab.index && Boolean(slot.pinned) === Boolean(tab.pinned) && matchesUrl(tab, urlOf(slot));
    })) return false;
    if (saved.length === live.length) return true;

    // Helium's first-run Setup can be one extra last slot. Do not renumber
    // the saved positions or strip a Setup row that was part of the history.
    const last = live.at(-1);
    return !saved.some(tab => urlOf(tab) === SETUP_URL) && !last.pinned && matchesUrl(last, SETUP_URL)
        && last.index === saved.at(-1).index + 1;
}

export function captureWindowTabs(tabs) {
    return tabs.filter(t => !t.incognito).map(t => ({ index: t.index, url: urlOf(t), pinned: Boolean(t.pinned) }));
}

// History outside the remaining queue has no authority to place anything,
// but a durable/empty queue in that other window is not evidence it is absent.
export function keepRestoreEvidenceWindows(savedWindows, queue, boundKeys = [], willRecaptureKeys = []) {
    const keys = new Set([...queue.map(row => row.windowKey), ...boundKeys]);
    const recaptured = new Set(willRecaptureKeys);
    const pendingUrls = new Set(queue.filter(row => row.windowKey && row.url).map(row => row.url));
    return savedWindows.filter(window => window && (keys.has(window.key) || !recaptured.has(window.key)
        && window.recoveryRole !== 'current-only' && readableStrip(window.tabs) && window.tabs.some(row => pendingUrls.has(urlOf(row)))));
}

// Missing native rows may compact indices. This comparison can only veto a
// binding; it cannot nominate a window or grant identity to a tab.
function couldStillBeOtherHistory(saved, live) {
    if (!saved || !live?.length) return false;
    const observed = urlOf(live.at(-1)) === SETUP_URL && !live.at(-1).pinned && !saved.some(row => urlOf(row) === SETUP_URL)
        ? live.slice(0, -1) : live;
    if (!observed.length || observed.length > saved.length) return false;
    let slot = 0;
    for (const row of observed) {
        while (slot < saved.length && (Boolean(row.pinned) !== Boolean(saved[slot].pinned)
            || (urlOf(row) && !mayHaveUrl(row, urlOf(saved[slot]))))) slot++;
        if (slot++ >= saved.length) return false;
    }
    return true;
}

// URL-only proof may lack raw indices on either side. An unpositioned
// competing inventory can veto, but neither native enumeration order nor
// omission of an index may prove that the rival is absent.
function couldBeUnpositionedHistory(saved, live, url) {
    if (!saved.some(row => mayHaveUrl(row, url) || !urlOf(row))) return false;
    const observed = saved.some(row => mayHaveUrl(row, SETUP_URL)) ? live
        : live.filter(row => row.url !== SETUP_URL || row.pinned);
    return observed.length <= saved.length && observed.every(row =>
        saved.some(candidate => Boolean(row.pinned) === Boolean(candidate.pinned)
            && (!urlOf(candidate) || mayHaveUrl(candidate, row.url))));
}

export function matchRestoreRecord(tab, queue, savedWindows, windowKeys, liveTabs, { candidateKeys = null, closeEpoch } = {}) {
    // An in-flight destination is not proof of a saved tab, even when its URL was unique.
    if (tab.incognito || !stableUrl(tab)) return -1;
    liveTabs = liveTabs.filter(tab => !tab.incognito);
    const url = urlOf(tab);
    if (!url || !queue.length) return -1;
    const liveWindows = new Map();
    for (const live of liveTabs) {
        if (!liveWindows.has(live.windowId)) liveWindows.set(live.windowId, []);
        liveWindows.get(live.windowId).push(live);
    }
    // A window snapshot authored beside unresolved recovery tabs describes the
    // current layout, not an independently recovered historical window.
    const evidenceWindows = savedWindows.filter(w => w && w.recoveryRole !== 'current-only' && readableStrip(w.tabs));
    const canNominate = key => !candidateKeys || candidateKeys.has(key);
    const availableSaved = evidenceWindows.filter(w => canNominate(w.key) && ![...windowKeys.values()].includes(w.key));
    const availableLive = [...liveWindows].filter(([id]) => !windowKeys.has(id));
    const liveEvidence = new Map([...liveWindows].map(([id, tabs]) => [id, hasIndices(tabs) ? byIndex(tabs) : null]));
    const savedEvidence = new Map(evidenceWindows.map(w => [w.key, positioned(w.tabs) ? byIndex(w.tabs) : null]));
    const histories = historicalProofs(savedWindows);
    const positiveHistory = new Map([...histories].filter(([, tabs]) => exactRawIndices(tabs)));
    // Unique URL anchors also allow partial restoration and changed tab order.
    // A duplicate in a different saved window is still competing evidence.
    // Do not silently drop that window and promote a different window's singleton.
    const historicalOwner = new Map();
    for (const w of evidenceWindows) for (const row of w.tabs) {
        const url = urlOf(row);
        if (url && url !== SETUP_URL) historicalOwner.set(url, historicalOwner.has(url) ? null : w.key);
    }
    // Pending URLs can veto a unique anchor but never establish one.
    const confirmedOwners = new Map(), possibleOwners = new Map();
    const add = (owners, url, id) => {
        if (!url || url === SETUP_URL) return;
        if (!owners.has(url)) owners.set(url, new Set());
        owners.get(url).add(id);
    };
    for (const [id, rows] of liveWindows) for (const row of rows) {
        add(possibleOwners, row.url, id);
        if (row.pendingUrl !== row.url) add(possibleOwners, row.pendingUrl, id);
        if (stableUrl(row)) add(confirmedOwners, row.url, id);
    }
    const candidates = new Map();
    for (const [url, key] of historicalOwner) {
        const live = confirmedOwners.get(url);
        if (!key || live?.size !== 1 || possibleOwners.get(url)?.size !== 1) continue;
        const id = [...live][0];
        if (!candidates.has(id)) candidates.set(id, new Set());
        candidates.get(id).add(key);
    }
    // Only a *distinct*, fully observed competing strip with its own
    // unique settled anchor can resolve indistinguishable historical prefixes.
    const boundIds = new Map();
    for (const [id, key] of windowKeys) boundIds.set(key, boundIds.has(key) ? null : id);
    const independentlyPresent = new Map();
    for (const [id, keys] of candidates) if (keys.size === 1 && committed(liveWindows.get(id))) {
        const key = [...keys][0], shape = positiveHistory.get(key);
        // A window can navigate to a competitor's full shape. A new shape
        // cannot transfer an already known historical association either way.
        if ((windowKeys.has(id) && windowKeys.get(id) !== key) || (boundIds.has(key) && boundIds.get(key) !== id)) continue;
        if (legacyCohortMatches(shape, liveEvidence.get(id))
            && [...liveEvidence].filter(([, rows]) => legacyCohortMatches(shape, rows, true)).length === 1)
            independentlyPresent.set(key, id);
    }
    const noUnfinishedCompetitor = (key, id) => evidenceWindows.every(other => other.key === key
        || !couldStillBeOtherHistory(savedEvidence.get(other.key), liveEvidence.get(id))
        || (independentlyPresent.has(other.key) && independentlyPresent.get(other.key) !== id));
    // Whole strips identify windows without trusting query/creation order;
    // the absence of a larger but still compatible history is not proof.
    for (const [id, tabs] of availableLive) {
        if (!committed(tabs)) continue;
        const saved = availableSaved.filter(w => legacyCohortMatches(positiveHistory.get(w.key), liveEvidence.get(id)));
        if (saved.length !== 1 || !noUnfinishedCompetitor(saved[0].key, id)) continue;
        const shape = positiveHistory.get(saved[0].key);
        if (availableLive.filter(([id]) => legacyCohortMatches(shape, liveEvidence.get(id), true)).length === 1)
            windowKeys.set(id, saved[0].key);
    }
    for (const [id, keys] of candidates) {
        if (windowKeys.has(id) || keys.size !== 1) continue;
        const key = [...keys][0];
        if (!canNominate(key) || !noUnfinishedCompetitor(key, id)) continue;
        if ([...windowKeys.values()].includes(key)) continue;
        if ([...candidates].some(([other, values]) => other !== id && values.has(key))) continue;
        windowKeys.set(id, key);
    }
    const key = windowKeys.get(tab.windowId);
    const matching = queue.map((record, index) => ({ record, index })).filter(({ record }) => record.url === url);
    const scoped = key && [...windowKeys.values()].filter(candidate => candidate === key).length === 1
        && noUnfinishedCompetitor(key, tab.windowId) ? matching.filter(({ record }) => record.windowKey === key) : [];
    const liveWindow = liveWindows.get(tab.windowId) || [];
    const saved = positiveHistory.get(key);
    const observed = Number.isSafeInteger(tab.id) && tab.id >= 0 && liveWindow.filter(t => t.id === tab.id).length === 1
        && liveWindow.some(t => t.id === tab.id && t.index === tab.index && t.url === tab.url
            && t.pendingUrl === tab.pendingUrl && Boolean(t.pinned) === Boolean(tab.pinned));
    const historicalMatches = histories.get(key)?.filter(row => row.url === url) || [];
    const queuedIndex = scoped[0]?.record.tabIndex;
    const closeHeld = row => heldForWindow(row, tab.windowId, closeEpoch, liveWindow);
    // Missing historical indices cannot disqualify a rival on either the
    // unique-URL or the exact duplicate-slot path.
    const noUnpositionedRival = () => evidenceWindows.every(other => other.key === key
        || (exactRawIndices(other.tabs) && exactRawIndices(liveWindow))
        || !couldBeUnpositionedHistory(other.tabs, liveWindow, url)
        || (independentlyPresent.has(other.key) && independentlyPresent.get(other.key) !== tab.windowId));
    // One row left in the pending queue is not a unique original URL. Missing
    // duplicate neighbours can compact into its raw slot without being it. A
    // genuinely unique URL, unlike a duplicate, doesn't need raw slot identity.
    if (observed && scoped.length === 1 && !closeHeld(scoped[0].record) && historicalMatches.length === 1
        && (queuedIndex === undefined || (rawIndex(queuedIndex)
            && (historicalMatches[0].index === undefined || queuedIndex === historicalMatches[0].index)))
        && committedInventory(liveWindow) && liveWindow.filter(t => t.url === url).length === 1
        && noUnpositionedRival()) return scoped[0].index;
    // Recheck even previously claimed windows: an earlier anchor is not
    // proof of a duplicate strip after a fresh rival appears. A discarded
    // member's known committed URL is still eligible.
    if (observed && exactRawIndices(liveWindow) && committed(liveWindow) && legacyCohortMatches(saved, liveEvidence.get(tab.windowId))
        && [...liveEvidence].every(([id, shape]) => id === tab.windowId || !legacyCohortMatches(saved, shape, true))) {
        const atIndex = scoped.filter(({ record }) => record.tabIndex === tab.index);
        if (atIndex.length === 1 && !closeHeld(atIndex[0].record) && noUnpositionedRival()) return atIndex[0].index;
    }
    // Older snapshots have no window context. Keep their unique-URL recovery,
    // but leave duplicates pending rather than applying arbitrary metadata.
    if (matching.length === 1 && !closeHeld(matching[0].record) && !matching[0].record.windowKey
        && liveTabs.filter(t => mayHaveUrl(t, url)).length === 1) return matching[0].index;
    // Recover only unadorned ordinary membership from explicitly labelled new
    // snapshots, without claiming a window association or applying saved identity.
    const currentOnly = matching.length === 1 && savedWindows.some(w =>
        w?.key === matching[0].record.windowKey && w?.recoveryRole === 'current-only');
    if (currentOnly && !closeHeld(matching[0].record) && matching[0].record.section === 'temporaryTabs'
        && !matching[0].record.pinnedState && !matching[0].record.nameOverride
        && liveTabs.filter(t => mayHaveUrl(t, url)).length === 1) return matching[0].index;
    return -1;
}
