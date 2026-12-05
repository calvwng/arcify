import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { installEarlyAuthorityObserver, readEarlyAuthorityObserver, stopEarlyAuthorityObserver } from '../../scripts/paired-chrome-early-authority-observer.mjs';
import { sealDurableLayout } from '../../durable-today-layout.js';
import { encodeFavoriteContinuityState as encode } from '../../favorite-continuity.js';

const KEY='__arcifyEarlyAuthorityObserver', URL='http://127.0.0.1:35791/';
const OPT='chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html';
const hash=v=>createHash('sha256').update(encode(v)).digest('hex');
const clone=v=>structuredClone(v);
function event() {
    const listeners=new Set();
    return { listeners,addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn),
        emit:(...args)=>{for(const fn of listeners)fn(...args);} };
}
async function fixture() {
    const root={crypto:webcrypto,location:{href:OPT}};
    const spec={windowId:7,spaceId:'private-work-label',bookmarkFolderId:'work-root-secret',savedTabIds:[101,102],
        savedBookmarkIds:['saved-mark-alpha','saved-mark-beta'],todayTabIds:[201,202,203,204,205],
        todayOwners:[201,202,203,204,205].map((tabId,i)=>({tabId,spaceId:['private-work-label','private-work-label','private-work-label','personal-label','empty-label'][i],
            bookmarkFolderId:['work-root-secret','work-root-secret','work-root-secret','personal-root','empty-root'][i]}))};
    const tabs=[...spec.savedTabIds,...spec.todayTabIds].map((id,index)=>({id,index,windowId:7,incognito:false,pinned:false,
        splitViewId:-1,url:URL+(index<2?'duplicate':'page-'+index),title:'not-in-receipt-'+index,status:'complete'}));
    const saved=spec.savedBookmarkIds.map((id,i)=>({id,parentId:spec.bookmarkFolderId,title:'bookmark-title-'+i,url:URL+'duplicate'}));
    const folders=[spec.bookmarkFolderId,'personal-root','empty-root'].map(id=>({id,parentId:'arc-root',title:id}));
    const tree={...folders[0],children:clone(saved)};
    const spaces=[{id:spec.spaceId,bookmarkFolderId:spec.bookmarkFolderId,spaceBookmarks:[101,102],temporaryTabs:[201,202,203]},
        {id:'personal-label',bookmarkFolderId:'personal-root',spaceBookmarks:[],temporaryTabs:[204]},
        {id:'empty-label',bookmarkFolderId:'empty-root',spaceBookmarks:[],temporaryTabs:[205]}];
    const epoch={kind:'session',epoch:'secret-session-token'};
    const cohort={id:'ordinary-cohort-secret',signature:tabs.map(({index,url,pinned})=>({index,url,pinned})),
        placements:spec.todayOwners.map(o=>({index:tabs.find(t=>t.id===o.tabId).index,spaceId:o.spaceId,bookmarkFolderId:o.bookmarkFolderId,
            order:spaces.find(s=>s.id===o.spaceId).temporaryTabs.indexOf(o.tabId)})),
        binding:{epoch,windowId:7,tabIds:tabs.map(t=>t.id)},overrides:[]};
    const local={spaces,pinnedTabStatesById:Object.fromEntries(saved.map((b,i)=>[spec.savedTabIds[i],{bookmarkId:b.id,pinnedUrl:b.url}])),
        tabNameOverridesById:{},persistentFavorites:[],spaceDurableTodayLayout:await sealDurableLayout(1,[cohort],null)};
    const session={spaceSession:true,spaceExplicitTodayEpoch:epoch.epoch,spaceRecoveryCandidates:[],favoriteSession:{version:1,bindings:[],attempts:[]}};
    const allEvents=[], ev=()=>{const e=event();allEvents.push(e);return e;}, writes=[];
    const forbid=(...args)=>{writes.push(args);throw Error('No mutation permitted');};
    const read=(store,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(store,k)).map(k=>[k,clone(store[k])]));
    const api={runtime:{getURL:p=>p==='options.html'?OPT:'chrome-extension://abcdefghijklmnopabcdefghijklmnop/'+p,sendMessage:forbid},
        storage:{local:{get:async keys=>read(local,keys),set:forbid,remove:forbid},session:{get:async keys=>read(session,keys),set:forbid,remove:forbid},onChanged:ev()},
        tabs:{query:async opts=>{assert.deepEqual(opts,{windowId:7});return clone(tabs);},getCurrent:async()=>({id:99,windowId:8,incognito:false,url:OPT}),
            onCreated:ev(),onRemoved:ev(),onAttached:ev(),onDetached:ev(),onReplaced:ev(),onMoved:ev(),onUpdated:ev(),create:forbid,update:forbid,remove:forbid,group:forbid},
        windows:{get:async id=>({id,type:'normal',incognito:false}),onRemoved:ev(),create:forbid,update:forbid},
        bookmarks:{getSubTree:async id=>id===tree.id?[clone(tree)]:[],
            get:async ids=>ids==='arc-root'?[{id:'arc-root',title:'Arcify'}]:clone(folders.filter(f=>ids.includes(f.id))),
            onCreated:ev(),onRemoved:ev(),onMoved:ev(),onChanged:ev(),onChildrenReordered:ev(),create:forbid,remove:forbid,move:forbid}};
    const subset={...clone(cohort),id:'subset-secret',contextSubset:true,explicitOnly:true,choiceRevision:2,
        binding:{...clone(cohort.binding),tabIds:[201]},signature:[clone(cohort.signature[2])],placements:[clone(cohort.placements[0])]};
    const install=()=>installEarlyAuthorityObserver(spec,{root,api});
    const checkpoint=phase=>root[KEY].read(phase||'checkpoint');
    const stop=()=>root[KEY].stop('finish');
    const replaceLayout=async (...entries)=>{const oldValue=local.spaceDurableTodayLayout;local.spaceDurableTodayLayout=await sealDurableLayout(2,entries,null);
        api.storage.onChanged.emit({spaceDurableTodayLayout:{oldValue,newValue:local.spaceDurableTodayLayout}},'local');};
    return {root,spec,tabs,saved,tree,folders,spaces,cohort,subset,local,session,api,allEvents,writes,install,checkpoint,stop,replaceLayout};
}
const last=r=>r.samples.at(-1);

test('exact initial ordinary target with two distinct same-address saved copies and five Today across three Spaces latches once; no raw data or writes',async()=>{
    const f=await fixture(), r=await f.install();
    assert.equal(r.precondition,'matched-full-record');assert.equal(last(r).nativeScope,'exact');
    assert.deepEqual(last(r).counts,{native:7,ordinaryFull:1,incumbentOrdinary:1,subset:0,retired:0,staleOrdinary:0,ordinaryMismatch:0});
    assert.equal(last(r).epochSource,'session-token-match');assert.equal(r.atomic,false);assert.equal(r.observationOnly,true);
    const s=await f.checkpoint('do-not-retain-'+URL+'secret-session-token');
    assert.equal(last(s).phase,'checkpoint');
    const final=await f.stop();assert.equal(final.stopped,true);assert.equal(f.root[KEY],undefined);assert(f.allEvents.every(e=>e.listeners.size===0));
    const encoded=JSON.stringify(final);
    for(const needle of [URL,...f.spec.savedBookmarkIds,f.spec.bookmarkFolderId,'secret-session-token','ordinary-cohort-secret','not-in-receipt-','bookmark-title-','private-work-label','personal-label','empty-label'])assert(!encoded.includes(needle),needle);
    assert.deepEqual(f.writes,[]);
});

test('live-set expansion alone retains incumbent ordinary record; later subset-only persistence is classified separately, not causal',async()=>{
    const f=await fixture();assert.equal((await f.install()).precondition,'matched-full-record');
    f.tabs.push({...f.tabs.at(-1),id:999,index:7,url:URL+'fresh'});f.spaces[0].temporaryTabs.push(999);
    f.api.tabs.onCreated.emit(f.tabs.at(-1));
    const retained=await f.checkpoint();assert.equal(last(retained).nativeScope,'expanded');assert.equal(last(retained).recordStatus,'incumbent-record-retained');
    assert.equal(retained.firstObservedMissingRecord,null);assert.equal(retained.events['native-created'],1);
    await f.replaceLayout(f.subset);const lost=await f.checkpoint();
    assert.equal(last(lost).recordStatus,'subset-only');assert.equal(lost.firstObservedMissingRecord.nativeScope,'expanded');
    assert.equal(lost.firstObservedMissingRecord.recordStatus,'subset-only');assert.equal(lost.firstObservedMissingRecord.counts.incumbentOrdinary,0);
    assert.equal(lost.firstObservedTransition.recordStatus,'incumbent-record-retained');
    assert.deepEqual(f.writes,[]);await f.stop();
});

test('ordinary record recaptured over the expanded strip keeps incumbents, never claims loss',async()=>{
    const f=await fixture();assert.equal((await f.install()).precondition,'matched-full-record');
    f.tabs.push({...f.tabs.at(-1),id:999,index:7,url:URL+'fresh'});f.spaces[0].temporaryTabs.push(999);
    const c=clone(f.cohort);c.binding.tabIds.push(999);c.signature.push({index:7,url:URL+'fresh',pinned:false});
    c.placements.push({index:7,spaceId:f.spec.spaceId,bookmarkFolderId:f.spec.bookmarkFolderId,order:3});
    await f.replaceLayout(c);const result=await f.checkpoint();
    assert.equal(last(result).recordStatus,'matched-full-record');assert.equal(last(result).nativeScope,'expanded');assert.equal(result.firstObservedMissingRecord,null);
    await f.stop();
});

test('a missing ordinary record at exact incumbent scope is an observed transition; late match never rewrites the first receipt',async()=>{
    const f=await fixture();assert.equal((await f.install()).precondition,'matched-full-record');
    await f.replaceLayout();const first=await f.checkpoint();
    assert.equal(last(first).nativeScope,'exact');assert.equal(first.firstObservedMissingRecord.recordStatus,'ordinary-record-missing');
    await f.replaceLayout(f.cohort);const final=await f.checkpoint();
    assert.deepEqual(final.firstObservedMissingRecord,first.firstObservedMissingRecord);assert.equal(last(final).recordStatus,'matched-full-record');await f.stop();
});

for(const [kind,change] of [
    ['missing ordinary header',async f=>{f.local.spaceDurableTodayLayout=await sealDurableLayout(2,[f.subset],null);}],
    ['bad digest',async f=>{f.local.spaceDurableTodayLayout.fingerprint='wrong';}],
    ['same address decoy',async f=>{f.tree.children.push({...f.saved[0],id:'third'});}],
    ['missing owner',async f=>{f.spaces[1].temporaryTabs=[];}],
    ['dual owner',async f=>{f.spaces[0].temporaryTabs.push(204);}],
    ['private tab',async f=>{f.tabs[0].incognito=true;}],
    ['native pinned',async f=>{f.tabs[0].pinned=true;}],
    ['native split',async f=>{f.tabs[0].splitViewId=12;}],
    ['incomplete navigation',async f=>{f.tabs[0].pendingUrl=URL+'other';}],
    ['global favorite',async f=>{f.session.favoriteSession.bindings.push({favoriteId:'global',windowId:7,tabId:101});}],
    ['transient tab',async f=>{f.session.transientWindowSession={version:1,records:[{windowId:7,memberTabIds:[201]}]};}],
    ['recovery candidate',async f=>{f.session.spaceRecoveryCandidates.push(201);}],
    ['stale epoch',async f=>{f.session.spaceExplicitTodayEpoch='stale';}]
])test('left-censored initial '+kind+' never upgrades into an earlier match',async()=>{
    const f=await fixture();await change(f);const initial=await f.install();
    assert.equal(initial.precondition,'left-censored');assert.notEqual(last(initial).recordStatus,'matched-full-record');
    // Later observations cannot retroactively arm an unavailable header.
    const after=await f.checkpoint();assert.equal(after.precondition,'left-censored');assert.equal(after.firstObservedMissingRecord,null);await f.stop();
});

test('browser-kind receipt is only persisted-compatible; wrong generation fails rather than asserting current runtime proof',async()=>{
    const f=await fixture(), c=clone(f.cohort);c.binding.epoch={kind:'browser',epoch:'browser-secret',generation:'generation-secret'};
    f.local.arcifyBridgePairingGeneration='generation-secret';f.local.arcifyBridgePeerId='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    f.session.favoriteContinuityReceipt={version:1,schema:'exact-global-favorites-v2',...c.binding.epoch,revision:1,
        peerId:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',fingerprint:hash(f.session.favoriteSession)};
    delete f.session.spaceExplicitTodayEpoch;
    f.local.spaceDurableTodayLayout=await sealDurableLayout(1,[c],null);
    const initial=await f.install();assert.equal(initial.precondition,'matched-full-record');assert.equal(last(initial).epochSource,'browser-receipt-compatible');
    f.local.arcifyBridgePairingGeneration='new-generation';await f.replaceLayout();const later=await f.checkpoint();
    assert.equal(last(later).recordStatus,'epoch-unavailable-or-changed');assert.equal(later.firstObservedMissingRecord,null);
    assert(!JSON.stringify(later).includes('generation-secret'));await f.stop();
});

test('retired context is counted separately and never treated as active subset authority',async()=>{
    const f=await fixture();assert.equal((await f.install()).precondition,'matched-full-record');
    const c=f.subset, witness={version:1,epoch:c.binding.epoch,incarnation:'closed-incarnation',transaction:'closed-transaction',
        windowId:7,spaceId:c.placements[0].spaceId,bookmarkFolderId:c.placements[0].bookmarkFolderId};
    const retirement={cohortId:c.id,cohortFingerprint:hash(c),reason:'observed-individual-close',revision:2,
        closed:[{index:c.signature[0].index,tabId:c.binding.tabIds[0],witness}]};
    f.local.spaceDurableTodayLayout=await sealDurableLayout(2,[c],null,[retirement]);
    const result=await f.checkpoint();assert.equal(last(result).counts.retired,1);assert.equal(last(result).counts.subset,0);
    assert.equal(last(result).recordStatus,'ordinary-record-missing');await f.stop();
});

test('incumbent lifetime ABA or canonical owner ABA cannot be called ordinary binding loss',async()=>{
    for(const kind of ['native','owner']){
        const f=await fixture();assert.equal((await f.install()).precondition,'matched-full-record');
        if(kind==='native')f.api.tabs.onReplaced.emit(101,101);
        else {
            const oldValue=clone(f.spaces), gone=clone(f.spaces);gone[0].spaceBookmarks=[];
            f.api.storage.onChanged.emit({spaces:{oldValue,newValue:gone}},'local');
            f.api.storage.onChanged.emit({spaces:{oldValue:gone,newValue:oldValue}},'local');
        }
        await f.replaceLayout(f.subset);const result=await f.checkpoint();
        assert.equal(last(result).recordStatus,kind==='native'?'incumbent-native-changed':'incumbent-owner-changed-or-missing');
        assert.equal(result.firstObservedMissingRecord,null);await f.stop();
    }
});

test('unstable async snapshot is recorded as unknown and event coalescing not silently erased',async()=>{
    const f=await fixture();await f.install();const query=f.api.tabs.query;let once=true;
    f.api.tabs.query=async opts=>{if(once){once=false;f.api.tabs.onCreated.emit({windowId:7,id:888});}return query(opts);};
    const r=await f.checkpoint();assert.equal(last(r).recordStatus,'unstable-observation');assert(r.coalescedReads>0);assert(last(r).gapBefore);
    assert.equal(r.firstObservedMissingRecord,null);await f.stop();
});

test('non-Options source and missing realm refuse without any listener or raw error',async()=>{
    const f=await fixture();f.root.location.href=URL+'wrong';
    const r=await f.install();assert.equal(r.unavailable,'not-ordinary-options-control');assert(f.allEvents.every(e=>e.listeners.size===0));
    assert.equal((await readEarlyAuthorityObserver()).unavailable,'observer-realm-lost-or-not-installed');
    assert.equal((await stopEarlyAuthorityObserver()).unavailable,'observer-realm-lost-or-not-installed');
    assert.deepEqual(f.writes,[]);
});

test('a persisted stale ordinary record beside a current subset is not called record disappearance',async()=>{
    const f=await fixture();assert.equal((await f.install()).precondition,'matched-full-record');
    const old=clone(f.cohort);old.binding.epoch={kind:'session',epoch:'stale-token'};
    await f.replaceLayout(old,f.subset);const result=await f.checkpoint();
    assert.equal(last(result).recordStatus,'stale-ordinary-record-present');assert.equal(last(result).counts.staleOrdinary,1);
    assert.equal(last(result).counts.subset,1);assert.equal(result.firstObservedMissingRecord,null);await f.stop();
});
test('malformed delivery data records a gap without raw detail or silently pretending observations were complete',async()=>{
    const f=await fixture();await f.install();
    f.api.storage.onChanged.emit({spaces:{oldValue:[{temporaryTabs:'malformed-secret'}],newValue:f.spaces}},'local');
    const result=await f.checkpoint();assert.equal(result.droppedEvents,1);assert.equal(last(result).gapBefore,true);
    assert(!JSON.stringify(result).includes('malformed-secret'));await f.stop();
});

for(const [kind,change] of [
    ['null Favorite binding',f=>{f.session.favoriteSession.bindings=[null];}],
    ['nonnumeric Favorite binding tab',f=>{f.session.favoriteSession.bindings=[{favoriteId:'global',windowId:17,tabId:'101'}];}],
    ['wrong Favorite attempt window',f=>{f.session.favoriteSession.attempts=[{favoriteId:'global',windowId:'7',tabId:null,url:URL+'x'}];}],
    ['nonnumeric Favorite protected tab',f=>{f.session.favoriteRestartRecovery={version:1,entries:[],protectedTabs:[{windowId:17,tabId:'101'}]};}],
    ['null inferred Favorite entry',f=>{f.session.favoriteRestartRecovery={version:1,entries:[null],protectedTabs:[]};}],
    ['malformed transient membership',f=>{f.session.transientWindowSession={version:1,records:[{token:'0'.repeat(8)+'-0000-0000-0000-'+'0'.repeat(12),
        phase:'ready',originWindowId:17,windowId:18,controllerTabId:88,tabId:89,memberTabIds:[88,89,'101']}]};}],
    ['malformed provisional membership',f=>{f.session.spaceRecoveryCandidates=['101'];}]
])test('initial malformed exclusion is unknown: '+kind,async()=>{
    const f=await fixture();change(f);const r=await f.install();
    assert.equal(r.precondition,'left-censored');assert(['exclusions-unavailable','owner-or-session-unavailable'].includes(last(r).recordStatus));
    assert.equal(r.firstObservedMissingRecord,null);await f.stop();
});

test('valid exact transient and Favorite recovery IDs in the target are exclusions, not malformed empty state',async()=>{
    for(const type of ['transient','recovery']) {
        const f=await fixture();
        if(type==='transient')f.session.transientWindowSession={version:1,records:[{token:'00000000-0000-0000-0000-000000000000',phase:'ready',
            originWindowId:17,windowId:7,controllerTabId:201,tabId:202,memberTabIds:[201,202]}]};
        else f.session.favoriteRestartRecovery={version:1,entries:[],protectedTabs:[{windowId:7,tabId:101}]};
        const r=await f.install();assert.equal(last(r).recordStatus,'global-or-transient-excluded');
        assert.equal(r.precondition,'left-censored');await f.stop();
    }
});

test('same-URL retained binding with wrong native pin state or contradictory saved placement is not coverage',async()=>{
    for(const type of ['pinned','saved-placement']) {
        const f=await fixture();assert.equal((await f.install()).precondition,'matched-full-record');
        const c=clone(f.cohort);
        if(type==='pinned')c.signature[0].pinned=true;
        else c.placements.push({index:0,spaceId:f.spec.spaceId,bookmarkFolderId:f.spec.bookmarkFolderId,order:0});
        await f.replaceLayout(c);
        const r=await f.checkpoint();assert.equal(last(r).recordStatus,'ordinary-record-mismatch');
        assert.equal(last(r).counts.incumbentOrdinary,0);assert.equal(r.firstObservedMissingRecord,null);await f.stop();
    }
});

test('observed nested saved mark ancestor movement away and back invalidates endpoint comparison',async()=>{
    const f=await fixture(), folder={id:'nested-ancestor',parentId:f.tree.id,title:'Folder',children:f.tree.children.map(b=>({...b,parentId:'nested-ancestor'}))};
    f.tree.children=[folder];assert.equal((await f.install()).precondition,'matched-full-record');
    f.api.bookmarks.onMoved.emit(folder.id,{oldParentId:f.tree.id,parentId:'away'});
    f.api.bookmarks.onMoved.emit(folder.id,{oldParentId:'away',parentId:f.tree.id});
    await f.replaceLayout(f.subset);
    const r=await f.checkpoint();assert.equal(last(r).recordStatus,'bookmark-context-changed-or-unavailable');assert.equal(r.firstObservedMissingRecord,null);await f.stop();
});
