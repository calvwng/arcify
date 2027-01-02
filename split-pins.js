import { captureFocusConfirmationIntent, confirmSplitFocus, invalidateFocusConfirmation } from './split-focus-confirmation.js';
import { SPLIT_PIN_FOCUS_LINKS_KEY, linkedSplitIndicatorFromSnapshot, readSplitPinFocusLinks, runSplitFocusAction, focusLinkedPair, prepareSplitPinOpen, acceptSplitPinOpenNew, focusTarget, sameFocusValue, conflictsWithFocusLink, splitPaneInRecovery } from './split-pin-focus-links.js';
export { SPLIT_PIN_FOCUS_LINKS_KEY };
import { enqueueBookmarkOperation } from './bookmark-writer.js';
import { SAVED_SPLITS_KEY, readSavedSplitRecipes, runSavedSplitActionCore } from './saved-splits.js';
import { getSpaceBookmarkById, getSpaceBookmarkFolder, getSpaceBookmarkTree, observeSpaceBookmarkRemoval } from './space-bookmarks.js';
import { splitPinUrl } from './split-pin-identity.js';
import { Utils } from './utils.js';
import { assertNativeSplitMembershipPreserved } from './native-split-safety.js';
import { layoutCandidate } from './durable-today-layout.js';

export const SPLIT_PINS_KEY = 'splitPinsV1';
export const SPLIT_PIN_SESSION_KEY = 'splitPinInstancesV1';
let treeRevision = 0, treeCacheEnabled = false;
const treeCache = new Map();
async function presentationTree(space) {
    if (treeCacheEnabled && treeCache.has(space.bookmarkFolderId)) return treeCache.get(space.bookmarkFolderId);
    const revision = treeRevision, tree = await getSpaceBookmarkTree(space);
    if (treeCacheEnabled && treeRevision === revision) treeCache.set(space.bookmarkFolderId, tree);
    return tree;
}
const stale = () => new Error('This Split View pin or its Space changed. Refresh the sidebar before trying again.');
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
export function validSplitPinState(value) {
    if (!exact(value, ['version', 'destination', 'pins']) || value.version !== 1 || !id(value.destination) ||
        !Array.isArray(value.pins) || value.pins.length > 100) return false;
    const markers = value.pins.filter(p => p?.phase === 'committed').map(p => p.bookmarkId);
    return new Set(markers).size === markers.length &&
        new Set(value.pins.map(p => p?.recipeId)).size === value.pins.length && value.pins.every(p =>
            exact(p, ['recipeId', 'parentId', 'bookmarkId', 'phase']) && id(p.recipeId) && id(p.parentId) &&
            (['pending', 'deferred'].includes(p.phase) && p.bookmarkId === null || p.phase === 'committed' && id(p.bookmarkId)));
}
async function readState() {
    const state = (await chrome.storage.local.get(SPLIT_PINS_KEY))[SPLIT_PINS_KEY];
    if (state !== undefined && !validSplitPinState(state)) throw new Error('Split View pin metadata is invalid. No saved data was changed.');
    return state;
}
async function context(store, request) {
    const window = await chrome.windows.get(request.windowId);
    const space = store.spaces.find(s => s.id === request.spaceId);
    if (!window || window.id !== request.windowId || window.incognito || window.type !== 'normal' || !space ||
        store.spaces.some(s => s !== space && (s.id === space.id || s.bookmarkFolderId === space.bookmarkFolderId)) ||
        space.bookmarkFolderId !== request.bookmarkFolderId || store.active[window.id] !== space.id || store.transientWindows?.isTransientWindow?.(window.id)) throw stale();
    await getSpaceBookmarkFolder(space);
    if (store.active[window.id] !== space.id || !store.spaces.includes(space)) throw stale();
    return space;
}
async function resolve(store, request, state, recipes, path) {
    const space = await context(store, request);
    const pin = state?.pins.find(p => p.phase === 'committed' && p.bookmarkId === request.bookmarkId);
    const recipe = pin && recipes.find(r => r.id === pin.recipeId);
    const bookmark = pin && await getSpaceBookmarkById(space, pin.bookmarkId, path);
    if (!recipe || !bookmark || bookmark.url !== splitPinUrl(recipe.id)) throw stale();
    await context(store, request);
    return { pin, recipe, bookmark, space };
}
// Session-only witnesses never bind the pages as ordinary one-tab bookmarks.
// Lost or partial witnesses reveal the original Today rows, not guessed matches.
// A rename or folder move within the same Space keeps the same saved identity.
const witnessTarget = ({ pin, recipe, space }) => ({ pin, recipe, bookmarkFolderId: space.bookmarkFolderId });
function eligiblePane(store, space, tab, bindings) {
    if (!tab || tab.incognito !== false || tab.pinned !== false || bindings[tab.id]?.bookmarkId ||
        !Number.isSafeInteger(tab.index) || tab.index < 0 || !Number.isSafeInteger(tab.groupId) || tab.groupId < -1 ||
        store.isGlobalTab?.(tab.id) || store.isTransientTab?.(tab) || store.transientWindows?.isTransientTab?.(tab.id) ||
        splitPaneInRecovery(store, tab)) return false;
    const owners = store.spaces.flatMap(s => ['temporaryTabs', 'spaceBookmarks'].flatMap(section =>
        (s[section] || []).filter(id => id === tab.id).map(() => [s.id, section])));
    return owners.length === 1 && owners[0][0] === space.id && owners[0][1] === 'temporaryTabs';
}
async function witness(store, request, target, observation = null) {
    const value = observation?.session || (await chrome.storage.session.get(SPLIT_PIN_SESSION_KEY))[SPLIT_PIN_SESSION_KEY] || {};
    const key = `${request.windowId}:${target.bookmark.id}`;
    const item = value[key];
    if (!item || item.bookmarkId !== target.bookmark.id || item.spaceId !== target.space.id || item.windowId !== request.windowId ||
        !Array.isArray(item.tabIds) || item.tabIds.length !== 2 || new Set(item.tabIds).size !== 2 ||
        !item.tabIds.every(id => Number.isSafeInteger(id) && id > 0) || !Number.isSafeInteger(item.splitViewId) || item.splitViewId < 0 ||
        Object.entries(value).some(([k, other]) => k !== key && (!Array.isArray(other?.tabIds) ||
            other.tabIds.some(id => item.tabIds.includes(id))))) return null;
    // Existing unversioned session receipts retain their original behavior,
    // but cannot supply the new saved-identity indicator.
    const legacy = exact(item, ['bookmarkId','spaceId','windowId','tabIds','splitViewId']);
    if (!legacy && (item.version !== 2 || !sameFocusValue(item.target, witnessTarget(target)))) return null;
    const bindings = observation?.bindings || await Utils.getPinnedTabStates();
    const tabs = observation?.tabs || await chrome.tabs.query({ windowId: request.windowId });
    const members = tabs.filter(t => t.splitViewId === item.splitViewId).sort((a,b) => a.index - b.index);
    if (members.length !== 2 || members[0].groupId !== members[1].groupId || members[1].index !== members[0].index + 1 ||
        members.some((tab, i) => tab.id !== item.tabIds[i] || tab.windowId !== request.windowId ||
            !eligiblePane(store, target.space, tab, bindings))) return null;
    // The same marker can acquire a new, equally valid pair while a close
    // waits in the queue. Only the two panes displayed at the click qualify.
    if (request.action === 'close' && (!sameFocusValue(members.map(tabEntry), request.entries) ||
        members.some(tab => !tab.url || tab.pendingUrl !== undefined && tab.pendingUrl !== tab.url))) return null;
    return item;
}
async function remember(store, request, target, tabIds, expectedSplitId, checkSpace) {
    const route = { ...request, bookmarkId: target.bookmark.id };
    const current = async path => resolve(store, route, await readState(), await readSavedSplitRecipes(), path);
    const read = async () => (await chrome.storage.session.get(SPLIT_PIN_SESSION_KEY))[SPLIT_PIN_SESSION_KEY] || {};
    const state = await read();
    const key = `${request.windowId}:${target.bookmark.id}`;
    const receipt = { version: 2, bookmarkId: target.bookmark.id, spaceId: target.space.id, windowId: request.windowId,
        tabIds, splitViewId: expectedSplitId, target: witnessTarget(target) };
    // Only fresh opens supply a Space observer here. Pinning an already live
    // pair must never defer or use the recipe to establish its identity.
    const opening = checkSpace && focusTarget(target);
    async function publish(session, guard) {
        const resolved = await current(guard?.path);
        if (opening && !sameFocusValue(focusTarget(resolved), opening)) throw stale();
        const next = { ...session, [key]: receipt };
        const bindings = await Utils.getPinnedTabStates();
        const tabs = await chrome.tabs.query({ windowId: request.windowId });
        const proof = await witness(store, request, resolved, { session: next, bindings, tabs });
        // Creation and URL events can queue behind us while an old layout
        // protects both staging blanks. Decide after the reads, since even
        // onCreated can arrive during the native query.
        if (opening && !guard && tabIds.some(id => store.pendingCreations?.has(id) || store.layoutProvisional?.has(id))) {
            return afterEvents;
        }
        if (!proof) throw stale();
        if (opening) {
            for (const [i, id] of tabIds.entries()) {
                const tab = tabs.find(t => t.id === id), url = opening.recipe.pages[i].url;
                // A pending navigation can temporarily drop out of recovery.
                // Check its destination as a veto only, never to find a pane.
                if (guard && !openingDestination(tab, url) ||
                    layoutCandidate(store, { ...tab, url, pendingUrl: undefined })) throw stale();
            }
            checkSpace();
            guard?.check(target.recipe.id);
        }
        await chrome.storage.session.set({ [SPLIT_PIN_SESSION_KEY]: next });
        if (!sameFocusValue(await witness(store, request, await current()), receipt)) throw stale();
    }
    async function afterEvents() {
        checkSpace();
        const entries = tabIds.map((tabId, i) => ({ tabId, splitViewId: expectedSplitId, url: opening.recipe.pages[i].url }));
        const guard = observeSplitPair(store, { ...route, entries }, true);
        try {
            const session = await read();
            if (!sameFocusValue(session[key], state[key]) ||
                conflictsWithFocusLink(await readSplitPinFocusLinks(), tabIds, key)) throw stale();
            await publish(session, guard);
        } finally { guard.stop(); }
    }
    return publish(state);
}
function openingDestination(tab, url) {
    return tab && (!tab.pendingUrl || tab.pendingUrl === url) &&
        (tab.url === url || tab.url === 'about:blank' && tab.pendingUrl === url);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const entryKeys = ['tabId', 'url', 'index', 'groupId', 'pinned', 'splitViewId'];
const tabEntry = t => ({ tabId: t.id, url: t.url, index: t.index, groupId: t.groupId, pinned: t.pinned, splitViewId: t.splitViewId });
async function exactPair(store, request) {
    const space = await context(store, request), bindings = await Utils.getPinnedTabStates();
    const tabs = await chrome.tabs.query({ windowId: request.windowId });
    return exactPairFromObservation(store,space,request.entries,bindings,tabs,request.alignLinkedPair);
}
function exactPairFromObservation(store, space, entries, bindings, tabs, linked = false) {
    if (!Array.isArray(entries) || entries.length !== 2 || entries[0]?.tabId === entries[1]?.tabId) throw stale();
    // A previously confirmed link can shift as a unit while the browser
    // restores other tabs. All chooser/action snapshots remain absolute.
    const offset = linked ? tabs.find(t => t.id === entries[0]?.tabId)?.index - entries[0].index : 0;
    const pair = entries.map(e => {
        const tab = tabs.find(t => t.id === e?.tabId);
        if (!exact(e, entryKeys) || !eligiblePane(store, space, tab, bindings) ||
            tab.pendingUrl && tab.pendingUrl !== tab.url || !Number.isSafeInteger(e.index) ||
            !sameFocusValue(tabEntry(tab), { ...e, index: e.index + offset })) throw stale();
        return tab;
    }).sort((a,b) => a.index - b.index);
    if (!Number.isSafeInteger(pair[0].splitViewId) || pair[0].splitViewId < 0 || pair[0].splitViewId !== pair[1].splitViewId || pair[0].groupId !== pair[1].groupId || pair[1].index !== pair[0].index + 1 || tabs.filter(t => t.splitViewId === pair[0].splitViewId).length !== 2) throw stale();
    return pair;
}
async function validateDestination(store, request, parentId) {
    const owner = request.destination ? await context(store, request) : store.spaces.find(s => s.bookmarkFolderId === parentId);
    if (!owner) throw stale();
    if (!request.destination) { await getSpaceBookmarkFolder(owner); return (await chrome.bookmarks.getChildren(parentId)).map(n => n.id); }
    const tree = await getSpaceBookmarkTree(owner);
    const find = n => n.id === parentId ? n : (n.children || []).map(find).find(Boolean);
    const folder = find(tree);
    if (!folder || folder.url) throw stale();
    const ids = folder.children.map(n => n.id);
    if (request.destination) {
        const d = request.destination;
        if (!exact(d, ['parentId', 'expectedCanonicalIds', 'beforeId']) || d.parentId !== parentId || !same(ids, d.expectedCanonicalIds) || d.beforeId !== null && !ids.includes(d.beforeId)) throw stale();
        await exactPair(store, request);
    }
    return ids;
}
// An intent is durable BEFORE bookmark creation. A crash/uncertain response is
// never repeated blindly or matched by page URL. Only returned creation IDs
// authorize binding; unreceipted markers stay unclaimed.
async function ensureBookmark(store, request, state, recipe, parentId, validateSources, priorRecipes, checkSpace) {
    let pin = state.pins.find(p => p.recipeId === recipe.id);
    if (pin?.phase === 'committed' || pin?.phase === 'deferred') return pin; // Removed pins are never resurrected.
    if (pin) throw new Error('A prior Split View pin creation is unconfirmed. Saved recipes are retained. No bookmark was retried or adopted.');
    if ((await chrome.bookmarks.search({ url: splitPinUrl(recipe.id) })).length) throw new Error('An existing Split View marker has no trusted creation receipt. No bookmark was adopted.');
    const ids = await validateDestination(store, request, parentId);
    const desired = [...ids];
    desired.splice(request.destination?.beforeId == null ? desired.length : desired.indexOf(request.destination.beforeId), 0, '$new');
    await context(store, request);
    checkSpace?.();
    pin = { recipeId: recipe.id, parentId, bookmarkId: null, phase: 'pending' };
    state.pins.push(pin);
    await chrome.storage.local.set({ [SPLIT_PINS_KEY]: state, ...(priorRecipes ? { [SAVED_SPLITS_KEY]: [...priorRecipes,recipe] } : {}) });
    let createdId;
    try {
        const result = await enqueueBookmarkOperation({ parents: [{ parentId: pin.parentId, expectedCanonicalIds: ids, desiredCanonicalIds: desired }],
            relocation: { kind: 'create', parentId: pin.parentId, title: recipe.name, url: splitPinUrl(recipe.id) } }, { beforeWrite: async () => {
                await validateDestination(store, request, parentId); await context(store, request);
                if ((await chrome.bookmarks.search({ url: splitPinUrl(recipe.id) })).length) throw stale();
                await validateSources?.();
            } });
        createdId = result.createdId;
    } catch (error) {
        if (!error.moved && !error.createdId) {
            state.pins = state.pins.filter(p => p !== pin);
            await chrome.storage.local.set({ [SPLIT_PINS_KEY]: state, ...(priorRecipes ? { [SAVED_SPLITS_KEY]: priorRecipes } : {}) });
            throw error;
        }
        if (error.createdId) {
            pin.bookmarkId = error.createdId; pin.phase = 'committed';
            await chrome.storage.local.set({ [SPLIT_PINS_KEY]: state });
        }
        throw new Error('Split View pin creation was not fully confirmed. Saved recipes were retained. No bookmark was retried or adopted.');
    }
    // Persist a confirmed identity before any subsequent read can fail.
    pin.bookmarkId = createdId; pin.phase = 'committed';
    await chrome.storage.local.set({ [SPLIT_PINS_KEY]: state });
    const [bookmark] = await chrome.bookmarks.get(createdId);
    if (!bookmark?.id || bookmark.url !== splitPinUrl(recipe.id) || bookmark.parentId !== pin.parentId) throw stale();
    pin.bookmarkId = bookmark.id; pin.phase = 'committed';
    await chrome.storage.local.set({ [SPLIT_PINS_KEY]: state });
    return pin;
}
// Keep the reads valid through tabs.remove or publication of a delayed
// receipt. Only a freshly opened pair may still be navigating to its pages.
function observeSplitPair(store, request, opening = false) {
    if (!Array.isArray(request.entries) || request.entries.length !== 2) throw stale();
    const panes = new Set(request.entries.map(e => e?.tabId));
    const split = request.entries[0]?.splitViewId;
    if (panes.size !== 2 || !Number.isSafeInteger(split) || split < 0 ||
        !request.entries.every(e => Number.isSafeInteger(e?.tabId) && e.tabId > 0 && e.splitViewId === split)) throw stale();
    const path = new Set([request.bookmarkId, request.bookmarkFolderId]), changedBookmarks = new Set();
    const recipeChanges = [];
    const pins = state => Array.isArray(state?.pins) && state.pins.filter(pin => pin?.bookmarkId === request.bookmarkId);
    const receiptKey = `${request.windowId}:${request.bookmarkId}`;
    const receipts = records => Object.fromEntries(Object.entries(records || {}).filter(([key, value]) =>
        key === receiptKey || !Array.isArray(value?.tabIds) ||
        value.tabIds.some(id => panes.has(id))));
    const owns = spaces => {
        if (!Array.isArray(spaces) || spaces.some(s => !Array.isArray(s?.temporaryTabs) || !Array.isArray(s?.spaceBookmarks))) return false;
        const owners = spaces.filter(s => s.id === request.spaceId || s.bookmarkFolderId === request.bookmarkFolderId);
        return owners.length === 1 && owners[0].id === request.spaceId && owners[0].bookmarkFolderId === request.bookmarkFolderId &&
            request.entries.every(e => owners[0].temporaryTabs.filter(id => id === e.tabId).length === 1 &&
                !spaces.some(s => s.spaceBookmarks.includes(e.tabId) || s !== owners[0] && s.temporaryTabs.includes(e.tabId)));
    };
    const claimsPane = records => records != null && (!Array.isArray(records) ||
        records.some(item => panes.has(item?.tabId) && item.windowId === request.windowId));
    let interrupted = false;
    const paneChanged = id => { if (panes.has(id)) interrupted = true; };
    const bookmarkChanged = id => changedBookmarks.add(id);
    const observers = [
        [chrome.tabs.onRemoved, paneChanged], [chrome.tabs.onMoved, paneChanged],
        [chrome.tabs.onDetached, paneChanged], [chrome.tabs.onAttached, paneChanged],
        [chrome.tabs.onReplaced, (added, removed) => { paneChanged(added); paneChanged(removed); }],
        [chrome.tabs.onCreated, tab => {
            if (tab.windowId === request.windowId && tab.splitViewId === split) interrupted = true;
        }],
        [chrome.tabs.onUpdated, (id, change, tab) => {
            if (opening && panes.has(id) && openingDestination(tab, request.entries.find(e => e.tabId === id).url) &&
                !['pinned','groupId','splitViewId'].some(k => k in change)) return;
            if (change.splitViewId === split && tab?.windowId === request.windowId) interrupted = true;
            if (change.status === 'loading' || ['url','pendingUrl','pinned','groupId','splitViewId'].some(k => k in change)) paneChanged(id);
        }],
        [chrome.windows.onRemoved, id => { if (id === request.windowId) interrupted = true; }],
        [chrome.bookmarks.onRemoved, bookmarkChanged], [chrome.bookmarks.onMoved, bookmarkChanged],
        [chrome.bookmarks.onChanged, bookmarkChanged],
        [chrome.storage.onChanged, (changes, area) => {
            if (!changes || typeof changes !== 'object') { interrupted = true; return; }
            const changed = (key, select = value => value) => changes[key] &&
                !sameFocusValue(select(changes[key].oldValue), select(changes[key].newValue));
            if (area === 'local') {
                if (SAVED_SPLITS_KEY in changes) {
                    if (!Array.isArray(changes[SAVED_SPLITS_KEY]?.newValue)) interrupted = true;
                    else recipeChanges.push(changes[SAVED_SPLITS_KEY]);
                }
                if (SPLIT_PINS_KEY in changes && (!validSplitPinState(changes[SPLIT_PINS_KEY]?.newValue) ||
                    changed(SPLIT_PINS_KEY, pins)) || 'spaces' in changes && !owns(changes.spaces?.newValue)) interrupted = true;
                const bindings = changes.pinnedTabStatesById;
                if (bindings) for (const id of panes) {
                    if (!sameFocusValue(bindings.oldValue?.[id], bindings.newValue?.[id])) interrupted = true;
                }
            }
            if (area === 'session') {
                if (opening && changed(SPLIT_PIN_FOCUS_LINKS_KEY)) interrupted = true;
                const { activeSpaces, spaceRecoveryCandidates } = changes;
                const favorites = changes.favoriteSession?.newValue, recovery = changes.favoriteRestartRecovery?.newValue;
                if (SPLIT_PIN_SESSION_KEY in changes && !changes[SPLIT_PIN_SESSION_KEY]?.newValue?.[receiptKey] ||
                    changed(SPLIT_PIN_SESSION_KEY, receipts) || changed('spaceSession') ||
                    claimsPane(favorites?.bindings) || claimsPane(favorites?.attempts) ||
                    claimsPane(recovery?.entries) || claimsPane(recovery?.protectedTabs) ||
                    activeSpaces?.oldValue?.[request.windowId] !== activeSpaces?.newValue?.[request.windowId] ||
                    spaceRecoveryCandidates && (!Array.isArray(spaceRecoveryCandidates.newValue) ||
                        spaceRecoveryCandidates.newValue.some(id => panes.has(id)))) interrupted = true;
            }
        }]
    ];
    if (observers.some(([event]) => !event?.addListener || !event.removeListener)) throw stale();
    const stop = () => { for (const [event, listener] of observers) event.removeListener(listener); };
    try { for (const [event, listener] of observers) event.addListener(listener); }
    catch { stop(); throw stale(); }
    return {
        path, stop,
        check(recipeId) {
            // The marker's recipe is resolved inside the queue. Retain its
            // changes from before admission, including edits reverted later.
            const recipe = values => Array.isArray(values) && values.filter(r => r?.id === recipeId);
            if (interrupted || [...path].some(id => changedBookmarks.has(id)) ||
                recipeId && recipeChanges.some(change => !sameFocusValue(recipe(change.oldValue), recipe(change.newValue))) ||
                store.active[request.windowId] !== request.spaceId || !owns(store.spaces)) throw stale();
        }
    };
}
export function runSplitPinAction(store, request) {
    if (request?.type === 'splitPinAction' && request.action === 'confirmFocus') {
        if (!exact(request,['type','action','windowId','spaceId','bookmarkFolderId','bookmarkId','confirmationToken']) ||
            !id(request.confirmationToken)) return Promise.resolve({confirmed:false});
        return confirmSplitFocus(store,request);
    }
    if (request?.type === 'splitPinAction' && ['activate','focusExisting','openNew','pin','close','recover','defer','release','attach','unlinkFocus','migrate'].includes(request.action)) invalidateFocusConfirmation(store);
    const currentIntent = request?.deferFocusConfirmation === true ? captureFocusConfirmationIntent(store) : undefined;
    // Observe a newer Space choice before queue admission. The activation's
    // session write waits behind this action and cannot veto it in time.
    if (request?.type === 'splitPinAction' && (store.watchWindowSpace || request.action === 'close') &&
        ['activate','focusExisting','openNew','close','saveFromBookmarks'].includes(request.action)) {
        return runObservedAction(store, request, currentIntent);
    }
    return runQueuedAction(store, request, currentIntent, () => {});
}
async function runObservedAction(store, request, currentIntent) {
    const route = store.watchWindowSpace?.(request.windowId, request.spaceId);
    let close;
    const checkSpace = () => { if (route && !route.isCurrent()) throw stale(); };
    try {
        if (request.action === 'close') close = observeSplitPair(store, request);
        return await runQueuedAction(store, request, currentIntent, checkSpace, close);
    } finally { route?.stop(); close?.stop(); }
}
async function runQueuedAction(store, request, currentIntent, checkSpace, close) {
    let finishCreation;
    const response = await store.run(async () => {
        checkSpace();
        if (!exact(request, ['type', 'action', 'windowId', 'spaceId', 'bookmarkFolderId', 'bookmarkId', 'entries', 'recipe', 'candidate', 'destination', 'bookmark', 'today', 'candidateToken', 'deferFocusConfirmation']) || request.type !== 'splitPinAction' ||
            (request.deferFocusConfirmation !== undefined && (!['activate','focusExisting'].includes(request.action) || request.deferFocusConfirmation !== true)) ||
            !['migrate', 'list', 'pin', 'saveFromBookmarks', 'activate', 'close', 'recoveryList', 'recover', 'defer', 'release', 'attachCandidates', 'attach', 'focusExisting', 'openNew', 'unlinkFocus'].includes(request.action) || !Number.isSafeInteger(request.windowId) || request.windowId <= 0 || !id(request.spaceId) || !id(request.bookmarkFolderId)) throw stale();
        const space = await context(store, request);
        let state = await readState();
        let recipes = await readSavedSplitRecipes();
        if (request.action === 'saveFromBookmarks') {
            const entries = request.entries;
            if (!exact(request, ['type', 'action', 'windowId', 'spaceId', 'bookmarkFolderId', 'entries']) ||
                !Array.isArray(entries) || entries.length !== 2 || new Set(entries.map(e => e?.bookmarkId)).size !== 2 ||
                !entries.every(e => exact(e, ['bookmarkId','parentId','title','url']) && id(e.bookmarkId) && id(e.parentId) &&
                    typeof e.title === 'string' && typeof e.url === 'string' && e.url.length <= 16384 &&
                    /^https?:\/\//i.test(e.url))) throw stale();
            const validateSources = async prior => {
                // A source or ancestor can move while the other path is read.
                // Observe through the final Space check, including at the writer.
                const observation = observeSpaceBookmarkRemoval();
                try {
                    const owner = await context(store, request);
                    if (store.spaces.filter(s => s.id === owner.id || s.bookmarkFolderId === owner.bookmarkFolderId).length !== 1) throw stale();
                    if (prior) await resolve(store, { ...request, bookmarkId: prior.bookmarkId }, state, recipes);
                    for (const e of entries) {
                        const node = await getSpaceBookmarkById(owner, e.bookmarkId);
                        if (!node || node.id !== e.bookmarkId || node.parentId !== e.parentId ||
                            node.title !== e.title || node.url !== e.url || !['http:', 'https:'].includes(new URL(node.url).protocol)) throw stale();
                    }
                    await context(store, request);
                    checkSpace();
                    try { observation.assertUnchanged(); } catch { throw stale(); }
                } finally { observation.stop(); }
            };
            await validateSources();
            state ||= { version: 1, destination: space.bookmarkFolderId, pins: [] };
            if (!validSplitPinState(state)) throw stale();
            // Stable identity is the exact source bookmarks plus their saved pages,
            // not URL resemblance. Repeated or reversed submissions reuse one pin.
            const key = JSON.stringify([space.bookmarkFolderId, entries.map(e => [e.bookmarkId,e.url]).sort((a,b) => a[0] < b[0] ? -1 : 1)]);
            const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
            const recipeId = 'picked-' + [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2,'0')).join('');
            const prior = state.pins.find(p => p.recipeId === recipeId);
            let recipe = recipes.find(r => r.id === recipeId);
            if (recipe) {
                const urls = recipe.pages.map(p => p.url);
                const requested = entries.map(e => e.url);
                if (!same(urls, requested) && !same(urls, requested.reverse())) throw stale();
            }
            if (prior) {
                if (prior.phase !== 'committed') throw new Error('An earlier save is unconfirmed. Nothing was retried.');
                await validateSources(prior);
                return { bookmarkId: prior.bookmarkId, reused: true };
            }
            if (state.pins.length >= 100 || state.pins.some(p => p.phase === 'pending'))
                throw new Error('Resolve unconfirmed Split View saves or remove a saved Split View first.');
            const priorRecipes = recipe ? undefined : recipes;
            if (!recipe) {
                if (recipes.length >= 100) throw new Error('Remove a saved Split View before saving another (limit 100).');
                const pages = entries.map(e => ({ url:e.url, title:(e.title || new URL(e.url).hostname).slice(0,160) }));
                recipe = { id:recipeId, name:pages.map(p => p.title).join(' + ').slice(0,160), pages };
            }
            await validateSources();
            const pin = await ensureBookmark(store, request,state,recipe,space.bookmarkFolderId,validateSources,priorRecipes,checkSpace);
            return { bookmarkId:pin.bookmarkId };
        }
        const focusDeps = { checkSpace, resolve: async () => resolve(store, request, await readState(), await readSavedSplitRecipes()), exactPair: r => exactPair(store, r), live: async () => witness(store,request,await focusDeps.resolve()) };
        if (['attachCandidates','attach','focusExisting','unlinkFocus'].includes(request.action)) return runSplitFocusAction(store,request,focusDeps,currentIntent);
        // Recovery is an explicit association chosen in a review dialog, never
        // automatic adoption based on a matching marker URL. No tabs are reused.
        if (request.action === 'recoveryList') {
            const items = [];
            for (const pin of state?.pins || []) {
                if (!['pending', 'deferred'].includes(pin.phase)) continue;
                const recipe = recipes.find(r => r.id === pin.recipeId);
                if (!recipe) continue;
                const candidates = [];
                for (const match of await chrome.bookmarks.search({ url: splitPinUrl(recipe.id) })) {
                    if (state.pins.some(p => p.phase === 'committed' && p.bookmarkId === match.id)) continue;
                    for (const owner of store.spaces) {
                        if (!owner.bookmarkFolderId) continue;
                        const bookmark = await getSpaceBookmarkById(owner, match.id);
                        if (!bookmark || bookmark.url !== splitPinUrl(recipe.id)) continue;
                        const [parent] = await chrome.bookmarks.get(bookmark.parentId);
                        candidates.push({ bookmarkId: bookmark.id, parentId: bookmark.parentId, title: bookmark.title,
                            spaceId: owner.id, bookmarkFolderId: owner.bookmarkFolderId, spaceName: owner.name || parent?.title || owner.id,
                            parentName: parent?.title || bookmark.parentId });
                    }
                }
                items.push({ recipe, phase: pin.phase, candidates });
            }
            await context(store, request);
            return { items };
        }
        if (['recover', 'defer'].includes(request.action)) {
            const recipe = recipes.find(r => r.id === request.recipe?.id);
            const pin = state?.pins.find(p => p.recipeId === recipe?.id && ['pending', 'deferred'].includes(p.phase));
            if (!recipe || !pin || JSON.stringify(recipe) !== JSON.stringify(request.recipe)) throw stale();
            const before = structuredClone(state);
            const priorBackup = await chrome.storage.local.get('splitPinRecoveryBeforeV1');
            const persistRecovery = () => chrome.storage.local.set({ [SPLIT_PINS_KEY]: state,
                ...(!priorBackup.splitPinRecoveryBeforeV1 ? { splitPinRecoveryBeforeV1: { pins: before, recipes } } : {}) });
            if (request.action === 'defer') {
                await context(store, request);
                pin.phase = 'deferred';
                await persistRecovery();
                return { deferred: true };
            }
            const selected = request.candidate;
            if (!exact(selected, ['bookmarkId', 'parentId', 'title', 'spaceId', 'bookmarkFolderId', 'spaceName', 'parentName'])) throw stale();
            const owner = store.spaces.find(s => s.id === selected.spaceId && s.bookmarkFolderId === selected.bookmarkFolderId);
            if (!owner || state.pins.some(p => p.phase === 'committed' && p.bookmarkId === selected.bookmarkId)) throw stale();
            const validate = async () => {
                await context(store, request);
                if (!store.spaces.includes(owner)) throw stale();
                const bookmark = await getSpaceBookmarkById(owner, selected.bookmarkId);
                if (!bookmark || bookmark.url !== splitPinUrl(recipe.id) || bookmark.title !== selected.title || bookmark.parentId !== selected.parentId) throw stale();
                const [parent] = await chrome.bookmarks.get(bookmark.parentId);
                if (parent?.title !== selected.parentName || (owner.name || parent?.title || owner.id) !== selected.spaceName) throw stale();
                const sessions = (await chrome.storage.session.get(SPLIT_PIN_SESSION_KEY))[SPLIT_PIN_SESSION_KEY] || {};
                if (Object.values(sessions).some(item => item?.bookmarkId === selected.bookmarkId)) throw stale();
                return bookmark;
            };
            await validate();
            // Revalidate immediately before the sole durable mutation. Selection
            // authorizes this exact bookmark; duplicates are left untouched.
            const bookmark = await validate();
            pin.bookmarkId = bookmark.id; pin.parentId = bookmark.parentId; pin.phase = 'committed';
            await persistRecovery();
            return { bookmarkId: bookmark.id };
        }
        if (state && ['migrate', 'pin'].includes(request.action)) {
            const removed = [];
            for (const pin of state.pins.filter(p => p.phase === 'committed')) {
                const matches = await chrome.bookmarks.search({ url: splitPinUrl(pin.recipeId) });
                if (!matches.some(n => n.id === pin.bookmarkId)) removed.push(pin.recipeId);
            }
            if (removed.length) {
                await context(store, request);
                state.pins = state.pins.filter(p => !removed.includes(p.recipeId));
                recipes = recipes.filter(r => !removed.includes(r.id));
                await chrome.storage.local.set({ [SPLIT_PINS_KEY]: state, [SAVED_SPLITS_KEY]: recipes });
                const session = (await chrome.storage.session.get(SPLIT_PIN_SESSION_KEY))[SPLIT_PIN_SESSION_KEY] || {};
                const keep = new Set(state.pins.map(p => p.bookmarkId));
                await chrome.storage.session.set({ [SPLIT_PIN_SESSION_KEY]: Object.fromEntries(Object.entries(session).filter(([, v]) => keep.has(v?.bookmarkId))) });
            }
        }
        if (request.action === 'migrate' || request.action === 'pin') {
            // Legacy global recipes have no Space provenance. Select the first
            // stable Space ID once, persist it, and preserve every source recipe.
            state ||= { version: 1, destination: [...store.spaces].filter(s => s.bookmarkFolderId).sort((a, b) => a.id.localeCompare(b.id))[0]?.bookmarkFolderId, pins: [] };
            if (!validSplitPinState(state)) throw stale();
            if (request.action === 'migrate') {
                const backup = await chrome.storage.local.get('savedSplitRecipesBeforePinsV1');
                if (!backup.savedSplitRecipesBeforePinsV1) await chrome.storage.local.set({ savedSplitRecipesBeforePinsV1: recipes });
                const previous = new Set(state.pins.map(p => p.recipeId));
                const errors = [];
                for (const recipe of recipes) {
                    try { await ensureBookmark(store, request, state, recipe, state.destination); }
                    catch (error) { errors.push({ recipeId: recipe.id, name: recipe.name, message: error.message }); }
                }
                return { migrated: state.pins.filter(p => p.phase === 'committed' && !previous.has(p.recipeId)).length, destination: state.destination, errors };
            }
            if (state.pins.some(p => p.phase === 'pending')) throw new Error('A previous Split View pin creation is unconfirmed. Resolve it before pinning another pair; no save was retried.');
            // Two sidebars can submit the same pair while one save is queued.
            // Reuse only its complete exact witness, never equal page URLs.
            for (const pin of state.pins.filter(p => p.phase === 'committed')) {
                let target;
                try { target = await resolve(store, { ...request, bookmarkId: pin.bookmarkId }, state, recipes); } catch { continue; }
                const live = await witness(store, request, target);
                if (!live || !Array.isArray(request.entries) || request.entries.length !== 2 || new Set(request.entries.map(e => e?.tabId)).size !== 2 ||
                    !request.entries.every(e => live.tabIds.includes(e?.tabId))) continue;
                const tabs = await Promise.all(live.tabIds.map(id => chrome.tabs.get(id)));
                if (!request.entries.every(e => exact(e, ['tabId', 'url', 'index', 'groupId', 'pinned', 'splitViewId']) &&
                    ['url', 'index', 'groupId', 'pinned', 'splitViewId'].every(k => tabs.find(t => t.id === e.tabId)?.[k] === e[k]))) throw stale();
                await resolve(store, { ...request, bookmarkId: pin.bookmarkId }, state, recipes);
                if (request.destination) throw new Error('This exact pair is already pinned. Refresh the sidebar before moving its saved pin.');
                return { bookmarkId: pin.bookmarkId, reused: true };
            }
            if (request.destination) await validateDestination(store, request, request.destination.parentId);
            else await exactPair(store, request);
            const result = await runSavedSplitActionCore(store, { type: 'savedSplitAction', action: 'save', windowId: request.windowId, spaceId: request.spaceId, bookmarkFolderId: request.bookmarkFolderId, entries: request.entries });
            let pin;
            try { pin = await ensureBookmark(store, request, state, result.recipe, request.destination?.parentId || space.bookmarkFolderId); }
            catch (error) {
                // No journal entry means validation proved bookmark creation was
                // never attempted. Remove only this new operation's recipe so an
                // explicit retry cannot silently accumulate duplicate saved pairs.
                if (!state.pins.some(p => p.recipeId === result.recipe.id)) {
                    const current = await readSavedSplitRecipes();
                    await chrome.storage.local.set({ [SAVED_SPLITS_KEY]: current.filter(r => r.id !== result.recipe.id) });
                }
                throw error;
            }
            recipes = await readSavedSplitRecipes();
            const target = await resolve(store, { ...request, bookmarkId: pin.bookmarkId }, state, recipes);
            const ordered = [...request.entries].sort((a,b) => a.index - b.index);
            await remember(store, request, target, ordered.map(e => e.tabId), ordered[0].splitViewId);
            return { bookmarkId: pin.bookmarkId };
        }
        if (request.action === 'list') {
            const pins = [], linkedSplitIndicators = [];
            const focusLinks = await readSplitPinFocusLinks();
            const tree = await presentationTree(space), bookmarks = new Map();
            const visit = node => { bookmarks.set(node.id, node); for (const child of node.children || []) visit(child); }; visit(tree);
            const observation = { session: (await chrome.storage.session.get(SPLIT_PIN_SESSION_KEY))[SPLIT_PIN_SESSION_KEY] || {},
                bindings: await Utils.getPinnedTabStates(), tabs: await chrome.tabs.query({ windowId: request.windowId }) };
            const visibleMarkers = new Set((state?.pins || []).filter(p => p.phase === 'committed' && bookmarks.has(p.bookmarkId)).map(p => p.bookmarkId));
            const otherInstances = Object.values(observation.session).filter(item => item?.windowId !== request.windowId && visibleMarkers.has(item?.bookmarkId));
            const allTabs = otherInstances.length ? await chrome.tabs.query({}) : [];
            const blockedRelease = new Set(otherInstances.filter(item => item.tabIds?.some(id => allTabs.some(tab => tab.id === id))).map(item => item.bookmarkId));
            let displayGlobalTabs, displayCensusAttempted = false;
            for (const pin of state?.pins || []) {
                if (pin.phase !== 'committed') continue;
                const recipe = recipes.find(r => r.id === pin.recipeId), bookmark = bookmarks.get(pin.bookmarkId);
                if (!recipe || !bookmark || bookmark.url !== splitPinUrl(recipe.id)) continue;
                const live = await witness(store, request, { recipe, bookmark, pin, space }, observation);
                pins.push({ focusLinkPresent: Object.prototype.hasOwnProperty.call(focusLinks, `${request.windowId}:${pin.bookmarkId}`), bookmarkId: pin.bookmarkId, name: bookmark.title, tabIds: live?.tabIds || [], splitViewId: live?.splitViewId ?? null, releaseAllowed: Boolean(live) && !blockedRelease.has(pin.bookmarkId), entries: live ? observation.tabs.filter(t => live.tabIds.includes(t.id)).sort((a,b) => a.index - b.index).map(tabEntry) : [] });
                if (live?.version === 2 && !conflictsWithFocusLink(focusLinks, live.tabIds, `${request.windowId}:${pin.bookmarkId}`)) {
                    linkedSplitIndicators.push({ bookmarkId: pin.bookmarkId, paneIds: live.tabIds, live: true });
                } else if (!live) {
                    const key = `${request.windowId}:${pin.bookmarkId}`, staleReceipt = observation.session[key];
                    // Only the rare closed strong receipt + actual advisory link
                    // requires the complete read-only global native inventory.
                    if (!displayCensusAttempted && focusLinks[key]?.phase === 'linked' && staleReceipt?.version === 2 &&
                        Array.isArray(staleReceipt.tabIds) && staleReceipt.tabIds.length === 2 &&
                        staleReceipt.tabIds.every(id=>!observation.tabs.some(t=>t.id===id))) {
                        displayCensusAttempted = true;
                        try { displayGlobalTabs = await chrome.tabs.query({}); } catch { /* omit uncertain display only */ }
                    }
                    const indicator = linkedSplitIndicatorFromSnapshot({
                        request:{...request,bookmarkId:pin.bookmarkId}, target:{pin,recipe,bookmark,space},
                        links:focusLinks, witnesses:observation.session,
                        observedTabs:observation.tabs, globalTabs:displayGlobalTabs,
                        exactPair: entries => exactPairFromObservation(store,space,entries,observation.bindings,observation.tabs,true),
                        isTransient: tabId => store.transientWindows?.isTransientTab?.(tabId)
                    });
                    if (indicator) linkedSplitIndicators.push(indicator);
                }
            }
            await context(store, request);
            const active = observation.tabs.filter(tab => tab.active === true);
            return { pins, ...(linkedSplitIndicators.length ? {
                linkedSplitIndicators, activePaneId:active.length === 1 ? active[0].id : null
            } : {}) };
        }
        const target = await resolve(store, request, state, recipes, close?.path);
        const live = await witness(store, request, target);
        if (request.action === 'release') {
            if (!live || !exact(request.bookmark, ['parentId', 'url', 'title']) || !exact(request.today, ['expectedCanonicalIds', 'beforeId'])) throw stale();
            const before = [...space.temporaryTabs], pairIds = live.tabIds;
            const desired = before.filter(id => !pairIds.includes(id));
            if (!same(before, request.today.expectedCanonicalIds) || request.today.beforeId !== null && !desired.includes(request.today.beforeId)) throw stale();
            desired.splice(request.today.beforeId === null ? desired.length : desired.indexOf(request.today.beforeId), 0, ...before.filter(id => pairIds.includes(id)));
            const positions = pairIds.map(id => desired.indexOf(id));
            if (Math.abs(positions[0] - positions[1]) !== 1) throw stale();
            const orderBaseline = structuredClone(store.spaces);
            const orderCandidate = structuredClone(orderBaseline);
            orderCandidate.find(s => s.id === space.id).temporaryTabs = [...desired];
            let expected = before;
            const guard = async (bookmarkRequired = true) => {
                await context(store, request);
                const pair = await exactPair(store, request);
                if (!pair.every(t => pairIds.includes(t.id)) || !same(space.temporaryTabs, expected)) throw stale();
                const session = (await chrome.storage.session.get(SPLIT_PIN_SESSION_KEY))[SPLIT_PIN_SESSION_KEY] || {};
                const tabs = await chrome.tabs.query({});
                if (Object.values(session).some(item => item?.bookmarkId === request.bookmarkId && item.windowId !== request.windowId && item.tabIds?.some(id => tabs.some(t => t.id === id)))) throw new Error('This pin is open in another window. Close that instance before moving it to Today.');
                if (bookmarkRequired) {
                    const current = await resolve(store, request, await readState(), await readSavedSplitRecipes());
                    if (!['parentId', 'url', 'title'].every(k => current.bookmark[k] === request.bookmark[k]) || !sameFocusValue(await witness(store, request, current), live)) throw stale();
                }
                // A destination pair can form while persistence or bookmark
                // reads await. Recheck the entire partition at every write
                // fence against the original order, not the optimistic order.
                const currentTabs = await chrome.tabs.query({});
                assertNativeSplitMembershipPreserved(orderBaseline, orderCandidate, currentTabs);
                if (!same(space.temporaryTabs, expected) || request.entries.some(e => {
                    const tab = currentTabs.find(t => t.id === e.tabId);
                    return !tab || tab.windowId !== request.windowId || entryKeys.some(k => (k === 'tabId' ? tab.id : tab[k]) !== e[k]);
                })) throw stale();
            };
            await guard();
            // Preserve the complete native partition; only presentation ranks
            // change, while the exact pin remains until that write succeeds.
            if (!same(before, desired)) {
                space.temporaryTabs = [...desired]; expected = [...desired];
                store.rebaseSectionRanks?.(space, 'temporaryTabs', before);
                try { await store.persist({ skipGroupSync: true, preserveRecoveryQueue: true, beforeWrite: guard }); }
                catch (error) { store.initialized = false; throw new Error(`Today placement could not be confirmed; the pin and both panes were retained. ${error.message}`); }
            }
            const observation = observeSpaceBookmarkRemoval();
            try {
                await guard(); observation.assertUnchanged(); await chrome.bookmarks.remove(target.bookmark.id);
                if ((await chrome.bookmarks.search({ url: target.bookmark.url })).some(n => n.id === target.bookmark.id)) throw new Error('The exact saved bookmark is still present.');
            }
            catch (error) { throw new Error(`Pin removal could not be confirmed. Both panes were left open; refresh before retrying. ${error.message}`); }
            finally { observation.stop(); }
            try {
                await guard(false);
                state = await readState(); recipes = await readSavedSplitRecipes();
                if (!state || !sameFocusValue(state.pins.find(p => p.recipeId === target.recipe.id), target.pin) || !sameFocusValue(recipes.find(r => r.id === target.recipe.id), target.recipe)) throw stale();
                state.pins = state.pins.filter(p => p.recipeId !== target.recipe.id);
                recipes = recipes.filter(r => r.id !== target.recipe.id);
                await guard(false);
                await chrome.storage.local.set({ [SPLIT_PINS_KEY]: state, [SAVED_SPLITS_KEY]: recipes });
                const session = (await chrome.storage.session.get(SPLIT_PIN_SESSION_KEY))[SPLIT_PIN_SESSION_KEY] || {};
                await chrome.storage.session.set({ [SPLIT_PIN_SESSION_KEY]: Object.fromEntries(Object.entries(session).filter(([, item]) => item?.bookmarkId !== target.bookmark.id)) });
            } catch (error) { throw new Error(`The pin was removed and both panes remain open, but metadata cleanup was not confirmed. Refresh before retrying. ${error.message}`); }
            return { bookmarkId: target.bookmark.id, tabIds: pairIds };
        }
        if (request.action === 'close') {
            if (!live) throw new Error('The live pair changed. Its remaining tabs were left open.');
            const current = await resolve(store, request, await readState(), await readSavedSplitRecipes(), close.path);
            if (!sameFocusValue(await witness(store, request, current), live)) throw stale();
            checkSpace();
            close.check(current.recipe.id);
            await chrome.tabs.remove(live.tabIds);
            return {};
        }
        if (live && request.action === 'openNew') throw stale();
        if (live) {
            const current = await resolve(store, request, await readState(), await readSavedSplitRecipes());
            if (!sameFocusValue(await witness(store, request, current), live)) throw stale();
            checkSpace();
            await chrome.tabs.update(live.tabIds[0], { active: true });
            return { tabIds: live.tabIds, reused: true };
        }
        const focusLinks = await readSplitPinFocusLinks(), focusKey = `${request.windowId}:${request.bookmarkId}`;
        if (Object.prototype.hasOwnProperty.call(focusLinks,focusKey) && request.action === 'openNew') throw stale();
        if (Object.prototype.hasOwnProperty.call(focusLinks,focusKey)) return focusLinkedPair(store,request,focusDeps,focusLinks[focusKey],currentIntent);
        const decision = request.action === 'openNew'
            ? {beforeFirstCreate:await acceptSplitPinOpenNew(store,request,focusDeps)}
            : await prepareSplitPinOpen(store,request,focusDeps,target);
        checkSpace();
        if (decision.openReview) return decision;
        const beforeFirstCreate = async () => { await decision.beforeFirstCreate(); checkSpace(); };
        const result = await runSavedSplitActionCore(store, { type: 'savedSplitAction', action: 'open', windowId: request.windowId, spaceId: request.spaceId, bookmarkFolderId: request.bookmarkFolderId, recipeId: target.recipe.id }, beforeFirstCreate);
        await resolve(store, request, await readState(), await readSavedSplitRecipes());
        finishCreation = await remember(store, request, target, result.tabIds, result.splitViewId, checkSpace);
        return result;
    });
    // Never wait on a nested store.run or retry creation. The original Space
    // observer stays live across the single follow-up turn.
    if (finishCreation) await store.run(finishCreation);
    return response;
}
export function registerSplitPinMessages(store) {
    const events = ['onCreated', 'onChanged', 'onMoved', 'onRemoved', 'onChildrenReordered', 'onImportEnded'].map(k => chrome.bookmarks?.[k]);
    treeCacheEnabled = events.every(e => e?.addListener);
    if (treeCacheEnabled) for (const event of events) event.addListener(() => { treeRevision++; treeCache.clear(); });
    chrome.runtime.onMessage.addListener((request, sender, respond) => {
        if (request?.type !== 'splitPinAction') return;
        const own = chrome.runtime.getURL('');
        if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(own) || sender.incognito || sender.tab?.incognito ||
            sender.origin && sender.origin !== own.replace(/\/$/, '') || sender.tab && sender.tab.windowId !== request.windowId) {
            respond({ success: false, error: 'Invalid Split View pin sender.' }); return;
        }
        runSplitPinAction(store, request).then(result => respond({ success: true, ...result }), error => respond({ success: false, error: error.message }));
        return true;
    });
}
