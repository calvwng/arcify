import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './today-recovery-fixture.js';
import { explicitTodayEpochs } from '../../explicit-today-ownership.js';
import { initializeDurableLayout, pendingLayoutWindowIds, readDurableLayout, sealDurableLayout } from '../../durable-today-layout.js';

const priorURL='https://same.test/';
const newURL='https://new-safe.test/standalone';
const affected=10, independent=20;
const groupCalls=(f,id)=>f.effects.filter(([op,arg])=>op==='group'&&arg.tabIds.includes(id));
const owner=(f,id)=>f.store.spaces.find(s=>s.temporaryTabs.includes(id))?.id;
const summary=async(f,overlap,partial)=>{
    // The runner leaves normal browser windows/groups open while Arcify's worker
    // reconstructs authority. Start with fully proved current membership.
    for(const tab of f.tabs)if(tab.windowId===independent)tab.url='https://unrelated.test/';
    await f.store.persist();
    const current=f.store.durableLayout.cohorts.find(c=>c.binding?.windowId===affected);
    assert(current&&!current.contextSubset&&!current.explicitOnly);
    const older=structuredClone(current);
    older.id='older-record-from-different-epoch';
    older.binding.epoch={kind:'session',epoch:'old-session'};
    // An extra, still-missing slot keeps this history unresolved rather
    // than permitting recovery of a geometry that happens to match in full.
    const missingIndex=Math.max(...older.signature.map(t=>t.index))+1;
    older.signature.push({index:missingIndex,url:'https://not-present.test/old-anchor',pinned:false});
    older.binding.tabIds.push(12345);
    // Keep a valid historical placement. This is not an abandoned anchor-only
    // slot and changing its URL does not alter any observed live tab.
    if(!overlap)for(const slot of older.signature)slot.url='https://not-present.test/';
    const saved=await sealDurableLayout(f.store.durableLayout.revision+1,
        [older,...f.store.durableLayout.cohorts.filter(c=>!partial||c.binding?.windowId!==affected)],null);
    await initializeDurableLayout(f.store,{spaceDurableTodayLayout:saved,spaceTabSnapshot:f.local.spaceTabSnapshot},f.tabs);
    assert(f.store.layoutPending.has(older.id));
    const next={...f.tabs[0],id:79,index:Math.max(...f.tabs.filter(t=>t.windowId===affected).map(t=>t.index))+1,
        groupId:-1,active:false,status:'complete',url:newURL};
    f.tabs.push(next);
    f.store.track(next,{created:true,nativeTabs:f.tabs.filter(t=>t.windowId===affected)});
    f.effects.length=0;
    f.sync.syncTabGroups=true;
    await f.store.persist();
    return {older,next,windowGate:pendingLayoutWindowIds(f.store,f.tabs,await explicitTodayEpochs(f.store))};
};

test('one pending older collision can withhold grouping from a correctly placed unrelated new Today tab',async()=>{
    const f=fixture();
    const {older,next,windowGate}=await summary(f,true,true);
    assert(next.url!==priorURL);
    assert.equal(owner(f,next.id),'source');
    assert(f.local.spaceTabSnapshot.some(r=>r.tabId===next.id&&r.spaceId==='source'&&r.section==='temporaryTabs'));
    assert(windowGate.has(affected));
    assert.equal(next.groupId,-1);
    assert.equal(groupCalls(f,next.id).length,0,'native grouping was not requested');
    assert.equal(groupCalls(f,9).length,1,'an independent window still receives native grouping');
    const saved=await readDurableLayout(f.local.spaceDurableTodayLayout);
    assert.deepEqual(saved.cohorts.find(c=>c.id===older.id),older);
});

test('an unrelated older layout does not prevent the same new tab from grouping',async()=>{
    const f=fixture();
    const {older,next,windowGate}=await summary(f,false,true);
    assert.equal(owner(f,next.id),'source');
    assert(!windowGate.has(affected));
    assert.equal(groupCalls(f,next.id).length,1);
    assert(next.groupId>=0);
    const saved=await readDurableLayout(f.local.spaceDurableTodayLayout);
    assert.deepEqual(saved.cohorts.find(c=>c.id===older.id),older);
});

test('when the current proved full binding exists, the same pending collision and new tab do not withhold grouping',async()=>{
    const f=fixture();
    const {older,next,windowGate}=await summary(f,true,false);
    assert.equal(owner(f,next.id),'source');
    assert(!windowGate.has(affected));
    assert.equal(groupCalls(f,next.id).length,1);
    assert(next.groupId>=0);
    const saved=await readDurableLayout(f.local.spaceDurableTodayLayout);
    assert.deepEqual(saved.cohorts.find(c=>c.id===older.id),older);
});
