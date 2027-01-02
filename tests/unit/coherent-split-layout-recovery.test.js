import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './today-recovery-fixture.js';
import {coherentSplitLayout,layoutEvidence,layoutWindows,layoutMappedTabs,DURABLE_LAYOUT_KEY,sealDurableLayout,restoreDurableLayout} from '../../durable-today-layout.js';

async function setup(){
    const f=fixture(),s=f.store,space=s.spaces[0];
    const urls=['neutral','left','right','left','right'];
    f.tabs.splice(0,f.tabs.length,...urls.map((u,i)=>({id:i+101,index:i,windowId:20,incognito:false,pinned:false,groupId:-1,splitViewId:[-1,70,70,71,71][i],status:'complete',discarded:false,url:'https://fixture.test/'+u})));
    space.temporaryTabs=[105,103,101,102,104];space.spaceBookmarks=[];
    for(const other of s.spaces.slice(1)){other.temporaryTabs=[];other.spaceBookmarks=[];}
    const c={id:'history',signature:f.tabs.map(({index,url,pinned})=>({index,url,pinned})),
        placements:f.tabs.map(({index})=>({index,order:index,spaceId:space.id,bookmarkFolderId:space.bookmarkFolderId})),
        binding:{epoch:{kind:'session',epoch:'old'},windowId:10,tabIds:[1,2,3,4,5]},overrides:[]};
    s.durableLayout=await sealDurableLayout(2,[c]);f.local[DURABLE_LAYOUT_KEY]=structuredClone(s.durableLayout);
    s.layoutPending=new Set([c.id]);s.layoutProvisional=new Set(f.tabs.map(t=>t.id));
    s.layoutObservedCreations=new Map();s.layoutRestored=new Set();s.layoutRemovedIds=new Set();
    s.pendingCreations=new Set();s.provisional=new Set();s.recoveryCandidates=new Set();s.restoreQueue=[];
    s.explicitToday=new Map();s.explicitTodayEpochs=[{kind:'session',epoch:'new'}];s.explicitTodayEpoch=s.explicitTodayEpochs[0];
    f.session.spaceExplicitTodayEpoch='new';s.restoredRanks=new Map();
    s.favoriteStore={recovery:{protects:()=>false}};
    return{f,s,c,space};
}
const check=({f,s,c})=>{const w=layoutWindows(s,f.tabs)[0];return coherentSplitLayout(s,c,w,layoutMappedTabs(c,w),f.tabs);};
test('exact coherent cohort resolves Today proof without reordering or changing native state',async()=>{
    const {f,s,c,space}=await setup(),order=[...space.temporaryTabs],native=structuredClone(f.tabs),old=structuredClone(f.local[DURABLE_LAYOUT_KEY]);
    assert.equal(check({f,s,c}),true);
    await restoreDurableLayout(s,structuredClone(f.tabs));
    await s.layoutWriteFence();
    assert.deepEqual(space.temporaryTabs,order);assert.deepEqual(f.tabs,native);
    assert.deepEqual(f.local[DURABLE_LAYOUT_KEY],old);assert.deepEqual([...s.layoutProvisional],[]);
    assert.deepEqual([...s.explicitToday.keys()].sort((a,b)=>a-b),[101,102,103,104,105]);
    assert.deepEqual([...s.restoredRanks].sort((a,b)=>a[1]-b[1]).map(([id])=>id),order);
    assert.deepEqual(f.effects,[]);
});
const negatives=[
 ['same-URL historical rival',({s,c})=>s.durableLayout.cohorts.push({...structuredClone(c),id:'rival'})],
 ['legacy alias',({s,c})=>s.restoreQueue.push({url:c.signature[1].url,spaceId:'other'})],
 ['legacy same-Space history',({s,space})=>s.restoreQueue.push({url:'https://other.test/',spaceId:space.id})],
 ['foreign Current owner',({s,space})=>{space.temporaryTabs=space.temporaryTabs.filter(id=>id!==102);s.spaces[1].temporaryTabs=[102];}],
 ['duplicate Current owner',({s})=>s.spaces[1].temporaryTabs=[102]],
 ['missing Current owner',({space})=>{space.temporaryTabs=space.temporaryTabs.filter(id=>id!==102);}],
 ['unrelated root member',({space})=>space.temporaryTabs.push(999)],
 ['pending native creation',({s})=>s.pendingCreations.add(102)],
 ['pending archive reopen',({s})=>s.archiveStore.pendingCreatedIds.add(102)],
 ['pending pin replacement',({s})=>s.pendingPinReplacements=new Map([[999,{}]])],
 ['unconfirmed pin replacement',({s})=>s.unconfirmedPinReplacements=new Map([[102,{}]])],
 ['observed creation',({s})=>s.layoutObservedCreations.set(102,{})],
 ['legacy recovery candidate',({s})=>s.recoveryCandidates.add(102)],
 ['unknown provenance',({s})=>s.provisional.add(102)],
 ['Favorite recovery',({s})=>s.favoriteStore.recovery.protects=t=>t.id===102],
 ['global member',({f})=>f.globals.add(102)],
 ['bad native pair group',({f})=>f.tabs[2].groupId=4],
 ['pending navigation',({f})=>f.tabs[2].pendingUrl='https://pending.test/'],
 ['unsettled native',({f})=>f.tabs[2].status='unloaded'],
 ['discarded native',({f})=>f.tabs[2].discarded=true],
 ['mixed prior ownership',({s,space})=>s.explicitToday.set(102,{version:1,epoch:{kind:'session',epoch:'new'},incarnation:'i',transaction:'t',windowId:20,spaceId:space.id,bookmarkFolderId:space.bookmarkFolderId})]
];
for(const [label,mutate] of negatives)test('coherent proof refuses '+label,async()=>{const x=await setup();mutate(x);assert.equal(check(x),false);});
for(const [label,mutate] of [['membership changed',({f})=>f.tabs[2].splitViewId=-1],['owner changed',({s,space})=>{space.temporaryTabs=space.temporaryTabs.filter(id=>id!==102);s.spaces[1].temporaryTabs=[102];}],['current order changed',({space})=>space.temporaryTabs.reverse()],['Favorite protection appeared',({s})=>s.favoriteStore.recovery.protects=t=>t.id===102],['archive claim appeared',({s})=>s.archiveStore.pendingCreatedIds.add(102)],['pin replacement appeared',({s})=>s.unconfirmedPinReplacements=new Map([[102,{}]])],['partner became pending',({f})=>f.tabs[2].pendingUrl='https://pending.test/']]){
    test('coherent recovery refuses pre-stage race: '+label,async()=>{
       const x=await setup(),old=structuredClone(x.f.local[DURABLE_LAYOUT_KEY]);let once=false;
       x.f.hooks.query=()=>{if(!once){once=true;mutate(x);}};
       await assert.rejects(restoreDurableLayout(x.s,structuredClone(x.f.tabs)),/Native layout changed/);
       assert.deepEqual(x.f.local[DURABLE_LAYOUT_KEY],old);assert.equal(x.s.explicitToday.size,0);assert.deepEqual(x.f.effects,[]);
    });
    test('coherent recovery final write fence refuses race: '+label,async()=>{
       const x=await setup(),old=structuredClone(x.f.local[DURABLE_LAYOUT_KEY]);
       await restoreDurableLayout(x.s,structuredClone(x.f.tabs));mutate(x);
       await assert.rejects(x.s.layoutWriteFence(),/Native layout changed/);
       assert.deepEqual(x.f.local[DURABLE_LAYOUT_KEY],old);assert.deepEqual(x.f.effects,[]);
    });
}

test('same-epoch moved window is not a new cold recovery authority',async()=>{
 const {f,s,c}=await setup(),before=structuredClone(f.local[DURABLE_LAYOUT_KEY]);
 s.explicitTodayEpochs=[c.binding.epoch];s.explicitTodayEpoch=c.binding.epoch;f.session.spaceExplicitTodayEpoch=c.binding.epoch.epoch;
 await restoreDurableLayout(s,structuredClone(f.tabs));
 assert.ok(s.layoutPending.has(c.id));assert.equal(s.explicitToday.size,0);
 assert.deepEqual(f.local[DURABLE_LAYOUT_KEY],before);assert.deepEqual(f.effects,[]);
});

test('partial-handoff with grouping enabled stays deferred through real persistence/projection',async()=>{
    const {f,s,c,space}=await setup(),native=structuredClone(f.tabs);
    space.temporaryTabs=[101];s.active={20:space.id};f.sync.syncTabGroups=true;
    await s.persist();
    assert.deepEqual(f.tabs,native);
    assert.ok(s.layoutPending.has(c.id));assert.equal(s.explicitToday.size,0);
    assert.deepEqual(s.durableLayout.cohorts.find(x=>x.id===c.id).binding,c.binding);
    assert.deepEqual(space.temporaryTabs,[101]);
    assert.ok(f.effects.some(([area,value])=>area==='local'&&value[DURABLE_LAYOUT_KEY]));
    assert.deepEqual(f.effects.filter(([area])=>['group','groupMove','groupUpdate','move','ungroup'].includes(area)),[]);
});
