import { watchFocusConfirmation } from './split-focus-confirmation.js';
import { sameFocusValue } from './split-focus-value.js';
// Advisory session links only. Never read by strong witness, hide, close, release,
// grouping or recovery code. storage.session survives worker suspension, not cold restart.
export const SPLIT_PIN_FOCUS_LINKS_KEY = 'splitPinFocusLinksV1';
const managers = new WeakMap();
const clone = value => structuredClone(value);
export { sameFocusValue } from './split-focus-value.js';
const same = sameFocusValue;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const changed = () => new Error('This pair or saved pin changed. Reopen Attach open Split View to choose again. No fresh pair was opened.');
const keyOf = r => `${r.windowId}:${r.bookmarkId}`;
const entry = t => ({ tabId: t.id, url: t.url, index: t.index, groupId: t.groupId, pinned: t.pinned, splitViewId: t.splitViewId });
export const focusTarget = t => ({ pin: clone(t.pin), recipe: clone(t.recipe), bookmark: Object.fromEntries(['id','parentId','title','url'].map(k => [k,t.bookmark[k]])), space: { id: t.space.id, bookmarkFolderId: t.space.bookmarkFolderId } });
// There is one current chooser per worker/store. Starting another one retires
// all earlier tokens and in-flight checks; strict Attach has no cosmetic exemption.
function resetChoices(m, reviewPaneIds = null) {
    m.choices.clear();
    m.reviewPaneIds = reviewPaneIds;
    return ++m.revision;
}
function manager(store) {
    if (managers.has(store)) return managers.get(store);
    const m = { revision: 0, focusRevision: 0, loadingRevision: 0, choices: new Map(), reviewPaneIds: null };
    for (const [api, names] of [[chrome.tabs,['onUpdated','onRemoved','onReplaced','onAttached','onDetached','onMoved']], [chrome.bookmarks,['onChanged','onMoved','onRemoved']]]) {
        for (const name of names) {
            if (!api?.[name]?.addListener) throw new Error('Native lifecycle observation unavailable. No link changed.');
            api[name].addListener((tabId, change) => {
                const keys = object(change) ? Object.keys(change) : [];
                const knownUpdate = api === chrome.tabs && name === 'onUpdated' &&
                    Number.isSafeInteger(tabId) && tabId > 0 && keys.length > 0 &&
                    keys.every(k => ['title', 'favIconUrl', 'status'].includes(k)) &&
                    keys.every(k => k === 'status' ? ['loading', 'complete'].includes(change[k]) : typeof change[k] === 'string');
                // A title/favicon-only change on a tab outside every candidate
                // cannot alter the normal-click choice. Status (including ABA),
                // structural or unknown events, and changes to a displayed row
                // still retire both buttons. Action-time checks are unchanged.
                if (!(m.reviewPaneIds && knownUpdate && !own(change, 'status') && !m.reviewPaneIds.has(tabId)))
                    resetChoices(m);
                if (!knownUpdate) m.focusRevision++;
                else if (own(change, 'status')) m.loadingRevision++;
                // Only documented cosmetic strings are immaterial to focus. Status
                // events retain uncertainty, including a loading→complete ABA cycle.
            });
        }
    }
    managers.set(store, m); return m;
}
async function read() {
    const value = (await chrome.storage.session.get(SPLIT_PIN_FOCUS_LINKS_KEY))[SPLIT_PIN_FOCUS_LINKS_KEY];
    if (value === undefined) return {};
    if (!object(value)) throw new Error('Focus link storage is invalid. No fresh pair was opened.');
    return value;
}
export async function readSplitPinFocusLinks() { return read(); }
function valid(v, key) {
    return object(v) && v.version === 1 && ['pending','linked'].includes(v.phase) && typeof v.token === 'string' &&
        Number.isSafeInteger(v.windowId) && v.windowId > 0 && typeof v.spaceId === 'string' && typeof v.bookmarkId === 'string' &&
        key === keyOf(v) && object(v.target) && v.target.space?.id === v.spaceId && v.target.bookmark?.id === v.bookmarkId &&
        Array.isArray(v.entries) && v.entries.length === 2 && new Set(v.entries.map(e => e?.tabId)).size === 2 &&
        v.entries.every(e => object(e) && Number.isSafeInteger(e.tabId) && e.tabId > 0 && Number.isSafeInteger(e.splitViewId) && e.splitViewId >= 0 &&
            Number.isSafeInteger(e.index) && e.index >= 0 && Number.isSafeInteger(e.groupId) && e.groupId >= -1 && e.pinned === false) &&
        v.entries[0].index + 1 === v.entries[1].index;
}
function issue(m, proof) {
    const token = crypto.randomUUID();
    m.choices.set(token, { ...clone(proof), revision: m.revision, expires: Date.now() + 120000 }); return token;
}
function choice(m, token, kind, request) {
    const p = m.choices.get(token);
    if (!p || p.kind !== kind || p.expires < Date.now() || p.revision !== m.revision || !['windowId','spaceId','bookmarkId','bookmarkFolderId'].every(k => p.request[k] === request[k])) throw changed();
    return p;
}
function fence(m, revision) { if (m.revision !== revision) throw changed(); }
async function orphan(store, record, tabs) {
    if (record.entries.some(e => !tabs.some(t => t.id === e.tabId && t.windowId === record.windowId))) return true;
    if (!store.spaces.some(s => s.id === record.spaceId && s.bookmarkFolderId === record.target.space.bookmarkFolderId)) return true;
    const data = await chrome.storage.local.get(['splitPinsV1','savedSplitRecipesV1']);
    if (!data.splitPinsV1?.pins?.some(p => same(p,record.target.pin)) || !data.savedSplitRecipesV1?.some(r => same(r,record.target.recipe))) return true;
    return !(await chrome.bookmarks.search({ url: record.target.bookmark.url })).some(b => b.id === record.bookmarkId);
}
// Called on the same SpaceStore queue as all split actions. No storage CAS or
// native+storage transaction is claimed; concurrent native events fail closed.
async function guard(store, request, proof, deps, expected, postFocus = false, stillCurrent) {
    if (stillCurrent && !stillCurrent()) throw changed();
    const target = await deps.resolve();
    if (!same(focusTarget(target), proof.target)) throw changed();
    if (stillCurrent && !stillCurrent()) throw changed();
    const pair = await deps.exactPair({ ...request, entries: proof.entries, alignLinkedPair: proof.alignLinkedPair });
    // A restored pane may report its exact committed URL as pending after activation.
    if (pair.some(t => t.windowId !== request.windowId || (t.pendingUrl !== undefined && (!postFocus || t.pendingUrl !== t.url)) || !/^https?:/.test(t.url) || store.transientWindows?.isTransientTab?.(t.id))) throw changed();
    const loading = pair.some(t => t.status === 'loading');
    const shifted = proof.alignLinkedPair && pair[0].index !== proof.entries[0].index;
    if (!postFocus && (loading || (shifted || request.action === 'focusExisting') && !settled(pair))) throw changed();
    if (stillCurrent && !stillCurrent()) throw changed();
    const links = await read(), key = keyOf(request);
    if (expected ? !same(links[key], expected) : own(links,key) !== proof.priorPresent || !same(links[key],proof.prior)) throw changed();
    if (stillCurrent && !stillCurrent()) throw changed();
    const allTabs = await chrome.tabs.query({});
    for (const [otherKey, v] of Object.entries(links)) {
        if (otherKey === key) continue;
        if (!valid(v, otherKey)) throw changed();
        if (stillCurrent && !stillCurrent()) throw changed();
        if (v.entries.some(e => pair.some(t => t.id === e.tabId)) && !await orphan(store, v, allTabs)) throw changed();
    }
    if (stillCurrent && !stillCurrent()) throw changed();
    const witnesses = (await chrome.storage.session.get('splitPinInstancesV1')).splitPinInstancesV1 || {};
    if (!object(witnesses)) throw changed();
    for (const [wkey,w] of Object.entries(witnesses)) {
        if (!object(w) || wkey !== `${w.windowId}:${w.bookmarkId}` || !Number.isSafeInteger(w.windowId) || w.windowId <= 0 || !Array.isArray(w.tabIds) || w.tabIds.length !== 2 || !w.tabIds.every(Number.isSafeInteger) || new Set(w.tabIds).size !== 2 || !Number.isSafeInteger(w.splitViewId) || w.splitViewId < 0) throw changed();
        if (w.tabIds.some(id => pair.some(t => t.id === id)) || wkey === key && w.tabIds.some(id => allTabs.some(t => t.id === id))) throw changed();
    }
    if (stillCurrent && !stillCurrent()) throw changed();
    if (!same(focusTarget(await deps.resolve()),proof.target)) throw changed();
    if (stillCurrent && !stillCurrent()) throw changed();
    return postFocus ? { pair, loading } : pair;
}
// Do not mark a live pin when any advisory link could also claim it.
export function conflictsWithFocusLink(links, tabIds, key) {
    return Object.entries(links).some(([otherKey, other]) => otherKey === key || !valid(other,otherKey) ||
        other.entries.some(entry => tabIds.includes(entry.tabId)));
}
// The old same-key strong receipt can remain after both native panes close.
// It is harmless for display ONLY when its exact versioned target is unchanged,
// both IDs are absent throughout a complete current native census, and the
// window observation agrees with that census. Never delete or adopt a receipt.
function absentSameKeyDisplayWitness({request,target,witness,witnesses,key,observedTabs,globalTabs}) {
    if (witness.version !== 2 || !same(Object.keys(witness).sort(),
        ['bookmarkId','spaceId','splitViewId','tabIds','target','version','windowId']) ||
        witness.windowId !== request.windowId || witness.spaceId !== request.spaceId || witness.bookmarkId !== request.bookmarkId ||
        !same(witness.target,{pin:target.pin,recipe:target.recipe,bookmarkFolderId:target.space.bookmarkFolderId}) ||
        !witness.tabIds.every(id=>Number.isSafeInteger(id)&&id>0) ||
        !Array.isArray(observedTabs) || !Array.isArray(globalTabs) || !globalTabs.length ||
        !globalTabs.every(tab=>object(tab)&&Number.isSafeInteger(tab.id)&&tab.id>0&&Number.isSafeInteger(tab.windowId)&&tab.windowId>0) ||
        new Set(globalTabs.map(t=>t.id)).size!==globalTabs.length) return false;
    const current = globalTabs.filter(t=>t.windowId===request.windowId).sort((a,b)=>a.index-b.index);
    if (!same(current,[...observedTabs].sort((a,b)=>a.index-b.index)) ||
        witness.tabIds.some(id=>globalTabs.some(t=>t.id===id))) return false;
    return !Object.entries(witnesses).some(([otherKey,other])=>otherKey!==key&&
        (!Array.isArray(other?.tabIds)||other.tabIds.some(id=>witness.tabIds.includes(id))));
}
// Display only. The list's native and receipt observation is never an action
// witness. If another record might claim either pane, omit the indicator.
export function linkedSplitIndicatorFromSnapshot({request, target, links, witnesses, exactPair, isTransient, observedTabs, globalTabs}) {
    const key = keyOf(request), record = links[key];
    if (!valid(record,key) || record.phase !== 'linked' || record.spaceId !== request.spaceId ||
        !object(witnesses)) return null;
    try {
        if (!same(focusTarget(target),record.target)) return null;
        const pair = exactPair(record.entries), ids = new Set(pair.map(tab => tab.id));
        if (!settled(pair) || !pair.every(tab => tab.windowId === request.windowId &&
            /^https?:/.test(tab.url) && !isTransient(tab.id))) return null;
        if (Object.entries(links).some(([otherKey, other]) =>
            otherKey !== key && (!valid(other,otherKey) || other.entries.some(entry => ids.has(entry.tabId))))) return null;
        if (Object.entries(witnesses).some(([otherKey,witness]) => !object(witness) ||
            otherKey !== keyOf(witness) ||
            !Number.isSafeInteger(witness.windowId) || witness.windowId <= 0 ||
            !Number.isSafeInteger(witness.splitViewId) || witness.splitViewId < 0 ||
            !Array.isArray(witness.tabIds) || witness.tabIds.length !== 2 ||
            !witness.tabIds.every(Number.isSafeInteger) || new Set(witness.tabIds).size !== 2 ||
            witness.tabIds.some(id => ids.has(id)) || otherKey === key &&
            !absentSameKeyDisplayWitness({request,target,witness,witnesses,key,observedTabs,globalTabs}))) return null;
        return { bookmarkId:request.bookmarkId, paneIds:[...ids] };
    } catch { return null; }
}
export function splitPaneInRecovery(store, tab) {
    return store.pendingCreations?.has(tab.id) || store.layoutObservedCreations?.has(tab.id) ||
        store.provisional?.has(tab.id) || store.recoveryCandidates?.has(tab.id) ||
        store.layoutProvisional?.has(tab.id) || store.favoriteStore?.recovery?.protects?.(tab);
}
// URL resemblance triggers *review*, never authority to adopt, hide or mutate a pair.
async function plausiblePairs(store, request, target) {
    const { splitPinInstancesV1: receipts = {} } = await chrome.storage.session.get('splitPinInstancesV1');
    if (!object(receipts)) throw changed();
    const receipt = receipts[keyOf(request)];
    if (receipt !== undefined && (!object(receipt) || receipt.windowId !== request.windowId ||
        typeof receipt.spaceId !== 'string' || !receipt.spaceId || receipt.spaceId.length > 256 ||
        !Number.isSafeInteger(receipt.splitViewId) || receipt.splitViewId < 0 ||
        receipt.bookmarkId !== request.bookmarkId || !Array.isArray(receipt.tabIds) || receipt.tabIds.length !== 2 ||
        new Set(receipt.tabIds).size !== 2 || !receipt.tabIds.every(id => Number.isSafeInteger(id) && id > 0))) throw changed();
    const groups = new Map(), tabs = await chrome.tabs.query({windowId:request.windowId});
    if (!Array.isArray(tabs) || !tabs.length) throw changed();
    const ids = new Set();
    for (const tab of tabs) {
        if (!tab || !Number.isSafeInteger(tab.id) || tab.id <= 0 || ids.has(tab.id) ||
            tab.windowId !== request.windowId || tab.incognito !== false ||
            !Number.isSafeInteger(tab.splitViewId) || tab.splitViewId < -1) throw changed();
        ids.add(tab.id);
        if (tab.splitViewId < 0) continue;
        if (!groups.has(tab.splitViewId)) groups.set(tab.splitViewId, []);
        groups.get(tab.splitViewId).push(tab);
    }
    const urls = target.recipe.pages.map(page => page.url);
    const couldBe = (tab, url) => tab.url === url || tab.pendingUrl === url ||
        !tab.url || tab.url === 'about:blank' && (tab.status !== 'complete' || tab.discarded === true);
    // A failed native witness can still name surviving session panes after
    // navigation or a split change. Keep this evidence private to the worker.
    // It can require review, never identify a focus candidate or grant ownership.
    const local = new Set(store.spaces.find(s => s.id === request.spaceId)?.temporaryTabs || []);
    const surviving = receipt ? tabs.filter(t => receipt.tabIds.includes(t.id) &&
        (receipt.spaceId === request.spaceId || local.has(t.id))) : [];
    const excluded = t => t.pinned || store.isGlobalTab?.(t.id) || store.isTransientTab?.(t) ||
        store.transientWindows?.isTransientTab?.(t.id) || store.spaces.some(s =>
            (s.spaceBookmarks || []).includes(t.id) || s.id !== request.spaceId && (s.temporaryTabs || []).includes(t.id));
    const uncertain = t => !local.has(t.id) || excluded(t) || splitPaneInRecovery(store, t);
    const matches = [...groups.values()].filter(group => {
        // Ignore foreign pairs. When a local Today pane has a partner with
        // conflicting ownership, require review without revealing either pane.
        if (!group.some(t => local.has(t.id)) && group.some(excluded)) return false;
        // One known page plus an unsettled partner can still be restoring.
        // Unsettled pages and uncertain owners never supply focus choices.
        if (group.length === 2 && group.some((tab, i) => {
            const other = group[1 - i];
            return urls.some(url => tab.url === url || tab.pendingUrl === url) &&
                (other.status !== 'complete' || other.discarded === true || other.pendingUrl !== undefined || uncertain(other));
        })) return true;
        return group.length === 2
            ? [urls, [urls[1], urls[0]]].some(pair => group.every((t,i) => couldBe(t,pair[i])))
            : group.some(t => urls.some(url => couldBe(t,url)));
    }).map(group => group.sort((a,b) => a.index-b.index)).sort((a,b) => a[0].id-b[0].id);
    const uncertainIds = [...new Set([...matches.flat(), ...surviving].filter(uncertain).map(t => t.id))];
    return { groups: matches, surviving, receipt, uncertainIds };
}
const paneSnapshot = t => ({ ...entry(t), status:t.status, pendingUrl:t.pendingUrl, discarded:t.discarded === true });
const pairSnapshot = ({ groups, surviving, receipt, uncertainIds }) => ({
    groups: groups.map(group => group.map(paneSnapshot)),
    surviving: surviving.map(paneSnapshot), receipt, uncertainIds
});
const scopeOf = r => Object.fromEntries(['windowId','spaceId','bookmarkFolderId','bookmarkId'].map(k => [k,r[k]]));
const settled = group => group.length === 2 && group.every(t => t.status === 'complete' && t.discarded !== true && t.pendingUrl === undefined);

export async function prepareSplitPinOpen(store, request, deps, target) {
    const baseline = focusTarget(target), observed = await plausiblePairs(store,request,target);
    const { groups, surviving } = observed;
    const snapshot = pairSnapshot(observed);
    if (!groups.length && !surviving.length) return { beforeFirstCreate:async() => {
        if (!same(focusTarget(await deps.resolve()),baseline) || own(await read(),keyOf(request)) ||
            await deps.live() || !same(snapshot,pairSnapshot(await plausiblePairs(store,request,target)))) throw changed();
    } };
    const m = manager(store), review = crypto.randomUUID();
    const revision = resetChoices(m, new Set(groups.flatMap(group => group.map(tab => tab.id))));
    const base = { request:scopeOf(request), target:baseline, priorPresent:false, review };
    const candidates = [];
    for (const group of groups.slice(0,99)) {
        if (!settled(group) || group.some(tab => observed.uncertainIds.includes(tab.id))) continue;
        const proof = {...base, kind:'focusExisting', entries:group.map(entry)};
        try { await guard(store,request,proof,deps); } catch { continue; }
        fence(m,revision);
        candidates.push({candidateToken:issue(m,proof),entries:group.map(t=>({...entry(t),title:t.title}))});
    }
    if (!same(focusTarget(await deps.resolve()),base.target) || own(await read(),keyOf(request)) || await deps.live()) throw changed();
    if (!same(snapshot,pairSnapshot(await plausiblePairs(store,request,target)))) throw changed();
    fence(m,revision);
    return { openReview:true, candidates, unavailable:surviving.length > 0 || groups.length!==candidates.length,
        openNewToken:issue(m,{...base,kind:'openNew',snapshot}) };
}
function consumeReview(m, proof) {
    for (const [token, other] of m.choices) if (other.review === proof.review) m.choices.delete(token);
}
export async function acceptSplitPinOpenNew(store, request, deps) {
    const m = manager(store), proof = choice(m,request.candidateToken,'openNew',request);
    consumeReview(m,proof); // burn all sibling choices even on failure or a lost reply
    const beforeFirstCreate = async () => {
        fence(m,proof.revision);
        const target = await deps.resolve();
        if (!same(focusTarget(target),proof.target) || own(await read(),keyOf(request)) || await deps.live() ||
            !same(proof.snapshot,pairSnapshot(await plausiblePairs(store,request,target)))) throw changed();
        fence(m,proof.revision);
        if (Date.now() >= proof.expires) throw changed();
    };
    await beforeFirstCreate();
    return beforeFirstCreate;
}
export async function runSplitFocusAction(store, request, deps, currentIntent) {
    const m = manager(store), key = keyOf(request);
    if (request.action === 'attachCandidates') {
        const revision = resetChoices(m);
        const target = focusTarget(await deps.resolve()), links = await read();
        const base = { request: Object.fromEntries(['windowId','spaceId','bookmarkFolderId','bookmarkId'].map(k => [k,request[k]])), target, priorPresent: own(links,key), prior: links[key] };
        const tabs = await chrome.tabs.query({windowId:request.windowId}), pairs = new Map(), candidates = [];
        for (const t of tabs) if (Number.isSafeInteger(t.splitViewId) && t.splitViewId >= 0) pairs.set(t.splitViewId, [...(pairs.get(t.splitViewId)||[]),t]);
        for (const pair of pairs.values()) {
            if (pair.length !== 2 || candidates.length >= 99) continue;
            const entries = pair.sort((a,b) => a.index-b.index).map(entry), proof = { ...base, kind:'attach', entries };
            try { await guard(store,request,proof,deps); } catch { continue; }
            fence(m,revision);
            candidates.push({ candidateToken: issue(m,proof), entries: pair.map(t => ({...entry(t),title:t.title})) });
        }
        fence(m,revision);
        return { candidates, ...(base.priorPresent ? { unlinkToken:issue(m,{...base,kind:'unlink'}) } : {}) };
    }
    const kind = request.action === 'focusExisting' ? 'focusExisting' : request.action === 'unlinkFocus' ? 'unlink' : 'attach';
    const proof = choice(m,request.candidateToken,kind,request), revision = m.revision;
    if (kind === 'unlink') {
        if (!same(focusTarget(await deps.resolve()),proof.target)) throw changed();
        const links = await read();
        if (own(links,key) !== proof.priorPresent || !same(links[key],proof.prior)) throw changed();
        fence(m,revision); m.choices.delete(request.candidateToken); delete links[key];
        await chrome.storage.session.set({[SPLIT_PIN_FOCUS_LINKS_KEY]:links});
        if (own(await read(),key)) throw new Error('Link removal was not confirmed. Keep the panes and review again before opening fresh.');
        return { unlinked:true };
    }
    if (kind === 'focusExisting') {
        consumeReview(m,proof);
        const pair = await deps.exactPair({...request,entries:proof.entries});
        if (!settled(pair)) throw changed();
    }
    await guard(store,request,proof,deps); fence(m,revision);
    m.choices.delete(request.candidateToken);
    const pending = { version:1,phase:'pending',token:request.candidateToken,windowId:request.windowId,spaceId:request.spaceId,bookmarkId:request.bookmarkId,target:proof.target,entries:proof.entries };
    const linked = {...pending,phase:'linked'};
    try {
        const links = await read(); fence(m,revision);
        if (own(links,key) !== proof.priorPresent || !same(links[key],proof.prior)) throw changed();
        deps.checkSpace?.();
        await chrome.storage.session.set({[SPLIT_PIN_FOCUS_LINKS_KEY]:{...links,[key]:pending}});
        await guard(store,request,proof,deps,pending); fence(m,revision);
        const current = await read(); fence(m,revision);
        if (!same(current[key],pending)) throw changed();
        deps.checkSpace?.();
        await chrome.storage.session.set({[SPLIT_PIN_FOCUS_LINKS_KEY]:{...current,[key]:linked}});
        await guard(store,request,proof,deps,linked); fence(m,revision);
        deps.checkSpace?.();
        if (kind !== 'focusExisting') return { linked:true,focusOnly:true };
    } catch (error) {
        try {
            const current = await read();
            if (same(current[key],pending) || same(current[key],linked)) {
                if (proof.priorPresent) current[key] = proof.prior; else delete current[key];
                await chrome.storage.session.set({[SPLIT_PIN_FOCUS_LINKS_KEY]:current});
            }
        } catch { /* Advisory receipt may remain; never ownership or confirmed success. */ }
        throw new Error(`Link was not confirmed. Review before continuing; no tabs were opened or moved. ${error.message}`);
    }
    // Attach succeeded. A later focus failure must not roll back that receipt or
    // fall through to creating tabs, even if activation itself was dispatched.
    try { return await focusLinkedPair(store,request,deps,linked,currentIntent); }
    catch (error) { throw new Error(`The focus-only link was saved. ${error.message}`); }
}
export async function focusLinkedPair(store,request,deps,record,currentIntent=()=>false) {
    const key = keyOf(request);
    if (!valid(record,key) || record.phase !== 'linked') throw new Error('This link needs review. Reattach or explicitly remove it before opening fresh. No fresh pair was opened.');
    const m = manager(store), revision = m.focusRevision, loadingRevision = m.loadingRevision;
    const check = () => { if (m.focusRevision !== revision) throw changed(); };
    // Reobserve an existing exact link after surrounding tabs settle. Freeze
    // current absolute positions for every later check, including confirmation.
    const pair = await guard(store,request,{target:record.target,entries:record.entries,alignLinkedPair:true},deps,record); check();
    const proof = {target:record.target,entries:pair.map(entry)};
    await guard(store,request,proof,deps,record); check();
    if (m.loadingRevision !== loadingRevision) throw changed();
    deps.checkSpace?.();
    const watcher = request.deferFocusConfirmation === true && currentIntent() ? watchFocusConfirmation(store,request,pair[0].id) : null;
    let updated;
    try {
        updated = await chrome.tabs.update(pair[0].id,{active:true});
        const observation = await guard(store,request,proof,deps,record,true), after = observation.pair;
        check();
        if (!updated || updated.id !== pair[0].id || updated.windowId !== request.windowId || updated.splitViewId !== pair[0].splitViewId || updated.active !== true || after[0].id !== pair[0].id || after[0].active !== true) throw changed();
        if (observation.loading || m.loadingRevision !== loadingRevision) {
            const pendingMessage = 'Focus verification is pending because page loading changed during activation. The existing link was kept; no second activation or fresh pair was attempted.';
            // Revision-only ABA is still uncertain. Begin only with a known, loading exact pair.
            const recheck = currentIntent() && observation.loading && after.every(t=>['loading','complete'].includes(t.status))
                ? watcher?.offer(async unchanged=>{
                    const loadingAtProof=m.loadingRevision;
                    const current=()=>currentIntent()&&unchanged()&&m.focusRevision===revision&&m.loadingRevision===loadingAtProof;
                    if(!current())return null;
                    const next=await guard(store,request,proof,deps,record,true,current);
                    return current()&&next.pair.every(t=>t.status==='complete')&&next.pair[0].id===pair[0].id&&next.pair[0].active===true?current:null;
                }) : null;
            if(recheck)return {...recheck,pendingMessage,activeTabId:pair[0].id};
        } else {
            return { focused:true,focusOnly:true,tabIds:pair.map(t=>t.id) };
        }
    } catch (error) { throw new Error(`Focus may have changed, but the result could not be confirmed. No fresh pair was opened. ${error.message}`); }
    finally { watcher?.release(); }
    // Do not promise a follow-up when no ticket was offered.
    throw new Error("Couldn't confirm focus on this split. No new tabs were opened.");
}
