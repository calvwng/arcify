import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './today-recovery-fixture.js';
import { SpaceStore } from '../../space-store.js';
import { stageCurrentLayoutAuthority } from '../../current-layout-authority.js';
import { explicitTodayEpochs, explicitTodayOwner } from '../../explicit-today-ownership.js';
import { DURABLE_LAYOUT_KEY, pendingLayoutWindowIds, readDurableLayout } from '../../durable-today-layout.js';
import { moveTodayTabsToSpace } from '../../today-move-store.js';

// Same synthetic inventory and initial journal in both arms. Chrome callbacks
// are mocked; the SpaceStore initialization, capture, Move and onCreated paths
// are the production implementations. This is not a trace of a prior worker.
const target = 10;
const pinned = [101, 102], today = [103, 104, 105, 106, 107];
const makeTab = (id, index, slug, windowId = target) => ({
    id, index, windowId, url: 'https://fixture.test/' + slug, status: 'complete',
    active: id === 103 || id === 301, groupId: -1, incognito: false, pinned: false, splitViewId: -1
});
function event() {
    const listeners = new Set();
    return { addListener(fn) { listeners.add(fn); }, removeListener(fn) { listeners.delete(fn); },
        async emit(...args) { await Promise.all([...listeners].map(fn => fn(...args))); } };
}
function events() {
    for (const k of ['onCreated','onRemoved','onUpdated','onActivated','onReplaced','onMoved','onDetached','onAttached']) chrome.tabs[k] = event();
    for (const k of ['onUpdated','onRemoved']) chrome.tabGroups[k] = event();
    chrome.storage.onChanged = event();
    chrome.windows.onRemoved = event();
}
const stored = f => f.local[DURABLE_LAYOUT_KEY];
const cohort = (f, id) => stored(f).cohorts.find(c => c.id === id);
const owns = (s, t) => explicitTodayOwner(s, t);
const baseIds = [...pinned, ...today];
const pinKeys = f => pinned.map(id => f.local.pinnedTabStatesById[id].bookmarkId);

async function baseline() {
    const f = fixture();
    f.identity = {epoch:'browser-session-token',generation:'pair-generation-token'};
    f.favorite = {initialize: async()=>{}, reconcile: async()=>{}, ownsTab:()=>false,
        ownershipPersistence: {browserIdentity: async()=>f.identity}};
    const s = f.store; s.favoriteStore = f.favorite;
    s.spaces[0].spaceBookmarks = [...pinned]; s.spaces[0].temporaryTabs = today.slice(0, 3);
    s.spaces[1].spaceBookmarks = []; s.spaces[1].temporaryTabs = [...today.slice(3), 301];
    f.tabs.splice(0, f.tabs.length, ...['same-pin','same-pin','one','two','three','four','five']
        .map((slug, i) => makeTab(baseIds[i], i, slug)), makeTab(301,0,'other-window',20));
    s.restoredRanks = new Map(); s.liveTabs = new Map(f.tabs.map(t=>[t.id,t]));
    f.local.pinnedTabStatesById = Object.fromEntries(pinned.map(id=>[id,{bookmarkId:'bookmark-'+id,pinnedUrl:f.tabs[0].url}]));
    f.local.tabNameOverridesById = {};
    f.nodes.push(...pinned.map(id=>({id:'bookmark-'+id,parentId:'source-root',title:'Saved '+id,url:f.tabs[0].url})));
    const records = s.spaces.flatMap(sp=>sp.temporaryTabs.map(tabId=>({tabId,spaceId:sp.id,section:'temporaryTabs'})));
    await stageCurrentLayoutAuthority(s,records,f.tabs,(await explicitTodayEpochs(s))[0]);
    await s.persist();
    assert.deepEqual(await readDurableLayout(stored(f)),stored(f));
    f.base = structuredClone(stored(f).cohorts.find(c=>c.binding.windowId===target));
    f.other = structuredClone(stored(f).cohorts.find(c=>c.binding.windowId===20));
    assert.deepEqual(f.base.binding.tabIds,baseIds);
    assert.equal(f.base.placements.length,5); assert.equal(f.base.contextSubset,undefined);
    return f;
}
async function reload(f) {
    const s = new SpaceStore(); s.discoverBookmarkSpaces=async()=>false; s.favoriteStore=f.favorite;
    await s.initialize(); return s;
}
async function opened(f,s,id,slug) {
    const t=makeTab(id,Math.max(...f.tabs.filter(t=>t.windowId===target).map(t=>t.index))+1,slug);
    f.tabs.push(t); await chrome.tabs.onCreated.emit(t); await s.chain;
    assert(owns(s,t),'worker observed and committed this specific creation');
    return t;
}
function nextCohort(f,id,spaceId) {
    return stored(f).cohorts.filter(c=>c.binding?.windowId===target
        &&c.placements.some(p=>c.binding.tabIds[c.signature.findIndex(t=>t.index===p.index)]===id && p.spaceId===spaceId))
        .sort((a,b)=>(b.choiceRevision||0)-(a.choiceRevision||0))[0];
}

for (const timing of ['stable','extra-during-warm-reload']) test('one warm layout read controls ordinary vs mixed subset capture: '+timing,async()=>{
    const f=await baseline(), extra=makeTab(199,7,'unrelated-temporary-page');
    if(timing==='extra-during-warm-reload')f.tabs.push(extra);
    const warm=await reload(f);
    assert.deepEqual(f.tabs.filter(t=>today.includes(t.id)&&owns(warm,t)).map(t=>t.id),today);
    assert.deepEqual(pinKeys(f),['bookmark-101','bookmark-102']);
    assert.deepEqual(warm.spaces[0].spaceBookmarks,pinned);
    const first=cohort(f,f.base.id);
    assert.deepEqual(first.binding,f.base.binding);
    assert.deepEqual(first.signature,f.base.signature);
    assert.deepEqual(first.placements,f.base.placements);
    assert.equal(first.contextSubset,timing==='stable'?undefined:true);
    if(timing!=='stable') {
        assert(!owns(warm,extra),'initial enumeration is not a witnessed creation');
        f.tabs.splice(f.tabs.findIndex(t=>t.id===extra.id),1);
    }
    const s=await reload(f);
    assert.equal(cohort(f,f.base.id).contextSubset,timing==='stable'?undefined:true);
    events();s.install();
    const active=await opened(f,s,201,'will-move');
    const firstCapture=nextCohort(f,active.id,'source');
    if(timing==='stable') {
        assert.equal(firstCapture.id,f.base.id);
        assert.deepEqual(firstCapture.binding.tabIds,[...baseIds,active.id]);
        assert.equal(firstCapture.contextSubset,undefined);
        assert.equal(firstCapture.placements.length,6);
        assert.equal(firstCapture.blockedBy,undefined);
    }else{
        assert.notEqual(firstCapture.id,f.base.id);
        assert(firstCapture.explicitOnly && firstCapture.contextSubset);
        assert.deepEqual(firstCapture.binding.tabIds,[...today,active.id]);
        assert.equal(firstCapture.placements.length,6);
        assert(cohort(f,f.base.id).blockedBy.includes(firstCapture.id));
    }
    // A second genuine creation leaves the first short history available as
    // a predecessor, as in both negative full-pair receipts.
    const sibling=await opened(f,s,202,'other-created-page');
    const outcome=await moveTodayTabsToSpace(s,{...f.request,entries:[{tabId:active.id,url:active.url}]});
    assert.deepEqual(outcome.completed,[active.id]);
    assert(s.spaces.find(sp=>sp.id==='target').temporaryTabs.includes(active.id));
    assert(!s.spaces.find(sp=>sp.id==='source').temporaryTabs.includes(active.id));
    assert.deepEqual(pinKeys(f),['bookmark-101','bookmark-102']);
    const moved=nextCohort(f,active.id,'target');assert(moved);
    const beforeClose=structuredClone(cohort(f,firstCapture.id));
    if(timing!=='stable'){
        assert.notEqual(moved.id,firstCapture.id);
        assert.equal(nextCohort(f,active.id,'source')?.id,firstCapture.id);
    }
    for (const t of [active,sibling]) {
        f.tabs.splice(f.tabs.findIndex(x=>x.id===t.id),1);
        await chrome.tabs.onRemoved.emit(t.id,{windowId:target,isWindowClosing:false});await s.chain;
    }
    assert.deepEqual(f.tabs.filter(t=>t.windowId===target).map(t=>t.id),baseIds);
    assert.deepEqual(cohort(f,f.base.id).signature,f.base.signature);
    if(timing!=='stable'){
        assert.deepEqual(cohort(f,firstCapture.id),beforeClose);
        assert(!stored(f).retirements?.some(x=>x.cohortId===beforeClose.id),'a single close cannot retire the five surviving tabs');
    } else {
        assert.equal(cohort(f,f.base.id).contextSubset,undefined);
        assert.equal(cohort(f,f.base.id).blockedBy,undefined);
    }
    assert.deepEqual(cohort(f,f.other.id),f.other,'another window never borrows evidence');
    // This deliberately omits the later seven creations, source navigation,
    // override records and browser-epoch sequence present in the full report.
    // This first mixed history alone is NOT sufficient to explain its failure.
    f.identity = {epoch:'rotated-browser-token',generation:'rotated-generation-token'};
    delete f.session.spaceSession;
    const subsequent = await reload(f);
    assert.equal(pendingLayoutWindowIds(subsequent,f.tabs,await explicitTodayEpochs(subsequent)).has(target),false);
    if(timing!=='stable')assert(nextCohort(f,today[0],'source').contextSubset);

    assert.deepEqual(await readDurableLayout(stored(f)),stored(f));
});

test('historical replay accepts four known artifacts only and does not treat arbitrary local JSON as browser evidence', async () => {
    const { compareRecordedHistory } = await import('../../scripts/replay-group-history-checkpoints.mjs');
    await assert.rejects(compareRecordedHistory([]), /all four original ZIPs/);
    const fixture = new URL('../../package.json', import.meta.url);
    await assert.rejects(compareRecordedHistory([fixture, fixture, fixture, fixture]), /Unknown artifact SHA-256/);
});
