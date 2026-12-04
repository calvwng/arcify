import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './today-recovery-fixture.js';
import { explicitTodayEpochs } from '../../explicit-today-ownership.js';
import { initializeDurableLayout, layoutEvidence, pendingLayoutWindowIds, readDurableLayout, sealDurableLayout } from '../../durable-today-layout.js';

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

function settleMissingSlot(f,older,next,{pending=false}={}){
    const slot=older.signature.at(-1);
    assert.equal(slot.url,'https://not-present.test/old-anchor');
    assert.equal(slot.index,next.index);
    // Model the final native delivery: the prior slot appears at its exact
    // position and moves the unrelated new tab to the following position.
    next.index++;
    f.tabs.push({...next,id:88,index:slot.index,url:slot.url,
        ...(pending?{pendingUrl:'https://navigating.test/'}:{}),active:false,groupId:-1});
    f.effects.length=0;
}
const physical=f=>f.tabs.filter(t=>t.windowId===affected).map(t=>[t.id,t.index,t.url,t.active]).sort((a,b)=>a[1]-b[1]);
function affectedNativeWrites(f){
    const tabIds=new Set(f.tabs.filter(x=>x.windowId===affected).map(x=>x.id));
    const groups=new Set(f.groups.filter(g=>g.windowId===affected).map(g=>g.id));
    return f.effects.filter(([kind,arg])=>kind==='group'&&arg.tabIds.some(id=>tabIds.has(id))||
        kind==='move'&&[].concat(arg).some(id=>tabIds.has(id))||
        (kind==='groupUpdate'||kind==='groupMove')&&groups.has(arg));
}

test('one exact late window slot permits normal grouping without editing the held history to force a pass',async()=>{
    const f=fixture();
    const {older,next}=await summary(f,true,true);
    assert.deepEqual(affectedNativeWrites(f),[]);
    assert.equal(next.groupId,-1);
    settleMissingSlot(f,older,next);
    const raw=physical(f);
    await f.store.persist();
    assert.equal(owner(f,next.id),'source');
    assert.equal(next.groupId>=0,true);
    assert.equal(groupCalls(f,next.id).length,1);
    assert.equal(pendingLayoutWindowIds(f.store,f.tabs,await explicitTodayEpochs(f.store)).has(affected),false);
    const committed=await readDurableLayout(f.local.spaceDurableTodayLayout);
    const restored=committed.cohorts.find(c=>c.id===older.id);
    assert(restored,'Do not delete the older record to enable grouping');
    assert(!f.store.layoutPending.has(older.id));
    assert.deepEqual(restored.signature,older.signature);
    assert.equal(raw.find(x=>x[0]===88)[1],older.signature.at(-1).index);
});

test('a pending navigation to the last slot stays deferred and leaves the tested window’s native strip alone',async()=>{
    const f=fixture();
    const {older,next}=await summary(f,true,true);
    settleMissingSlot(f,older,next,{pending:true});
    const before=physical(f);
    await f.store.persist();
    assert.deepEqual(affectedNativeWrites(f),[]);
    assert.deepEqual(physical(f),before);
    assert.equal(owner(f,next.id),'source');
    assert.equal(next.groupId,-1);
    const committed=await readDurableLayout(f.local.spaceDurableTodayLayout);
    assert.deepEqual(committed.cohorts.find(c=>c.id===older.id),older);
});

test('an otherwise ready cold history becomes ambiguous if live projection creates another ordinary durable history',()=>{
    const signature=[
        {index:0,url:'https://synthetic.test/anchor',pinned:false},
        {index:1,url:'https://synthetic.test/overlap',pinned:false},
    ];
    const old={id:'actual-old-history',signature,placements:[{index:1,spaceId:'old',order:0}],
        binding:{epoch:{kind:'session',epoch:'prior'},windowId:9,tabIds:[901,902]},overrides:[]};
    const current={id:'hypothetical-current-window-receipt',signature:structuredClone(signature),
        placements:[{index:1,spaceId:'new',order:0}],
        binding:{epoch:{kind:'session',epoch:'current'},windowId:10,tabIds:[1001,1002]},overrides:[]};
    const nextCold=[{id:11,signature:structuredClone(signature)}];
    const untouched=structuredClone(old);
    assert.equal(layoutEvidence([old],nextCold)[0].status,'ready');
    assert.deepEqual(layoutEvidence([old,current],nextCold).map(result=>result.status),['ambiguous','ambiguous']);
    assert.deepEqual(old,untouched,'the loss of readiness needs no mutation to the old record');
    assert.equal(layoutEvidence([old],nextCold)[0].status,'ready',
        'leaving live projection proof outside cold-participating cohorts preserves the original case');
});
