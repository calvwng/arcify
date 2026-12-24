import test from 'node:test';
import assert from 'node:assert/strict';
import { target, pinned, today, baseIds, makeTab, baseline, reload, events, opened, pinKeys, owns } from '../fixtures/group-history-interleaving.js';
import { explicitTodayEpochs } from '../../explicit-today-ownership.js';
import { DURABLE_LAYOUT_KEY, pendingLayoutWindowIds, readDurableLayout } from '../../durable-today-layout.js';
import { moveTodayTabsToSpace } from '../../today-move-store.js';

// Opt-in historical characterization. This freezes the observed sticky/mixed
// behavior for investigation; preventing it safely may invalidate these expectations.
const stored = f => f.local[DURABLE_LAYOUT_KEY];
const cohort = (f, id) => stored(f).cohorts.find(c => c.id === id);
function nextCohort(f,id,spaceId) {
    return stored(f).cohorts.filter(c=>c.binding?.windowId===target
        &&c.placements.some(p=>c.binding.tabIds[c.signature.findIndex(t=>t.index===p.index)]===id && p.spaceId===spaceId))
        .sort((a,b)=>(b.choiceRevision||0)-(a.choiceRevision||0))[0];
}

for (const timing of ['stable','extra-during-warm-reload']) test('one warm layout read controls ordinary vs mixed subset capture: '+timing,async()=>{
    const f=await baseline(), extra=makeTab(199,7,'unrelated-temporary-page');
    assert.deepEqual(await readDurableLayout(stored(f)),stored(f));
    f.base = structuredClone(stored(f).cohorts.find(c=>c.binding.windowId===target));
    f.other = structuredClone(stored(f).cohorts.find(c=>c.binding.windowId===20));
    assert.deepEqual(f.base.binding.tabIds,baseIds);
    assert.equal(f.base.placements.length,5);
    assert.equal(f.base.contextSubset,undefined);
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
