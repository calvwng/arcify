import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {installLayoutTransitionProbe, stopLayoutTransitionProbe} from '../../scripts/paired-chrome-layout-transition-page.mjs';
import {sealDurableLayout} from '../../durable-today-layout.js';
import {decodeTransitionSummary,decodeOrdinaryControl} from '../../scripts/paired-chrome-layout-transition.mjs';
import {createSpaceContinuityStamp,createSpaceRankCheckpoint} from '../../space-continuity.js';

const plain={slots:7,placed:5,epoch:'browser',knownSeven:true,overrides:0,successors:0,prefix:null};
const ext='abcdefghijklmnopabcdefghijklmnop', fixtureOrigin='http://127.0.0.1:40123';
const s={extensionId:ext,windowId:56,pinTabIds:[16,17],bookmarkIds:['bookmark-secret-1','bookmark-secret-2'],spaceId:'work',fixtureOrigin,token:'a'.repeat(32)};
const epoch='test-browser-epoch-q', generation='test-writer-generation';
const mkEvent=()=>{const ls=new Set();return {addListener:f=>ls.add(f),removeListener:f=>ls.delete(f),queued:()=>[...ls],emit:(...args)=>[...ls].forEach(f=>f(...args)),get count(){return ls.size;}};};
const row = (id,i) => ({tabId:id,tabIndex:i,spaceId:s.spaceId,section:'spaceBookmarks',
    url:fixtureOrigin+'/duplicate',pinnedState:{bookmarkId:s.bookmarkIds[i],pinnedUrl:fixtureOrigin+'/duplicate'}});
const placedPaths=['/current-navigation','/sync-off-open','/journal-open','/alpha','/helper-open'];
function record() {
    return {id:'cohort-secret',signature:[11,12,13,14,15,16,17].map((_,index)=>({index,url:fixtureOrigin+(index<5?placedPaths[index]:'/duplicate'),pinned:false})),
        placements:[0,1,2,3,4].map(index=>({index,spaceId:'other-space',bookmarkFolderId:'secret-folder',order:index})),
        binding:{windowId:56,epoch:{kind:'browser',epoch,generation},tabIds:[11,12,13,14,15,16,17]},overrides:[]};
}
async function delta(mutate=()=>{}) {
    const before=record(),after={...structuredClone(before),contextSubset:true};
    const a=[before],b=[after]; mutate(a,b);
    const rows=s.pinTabIds.map(row);
    const stamp=await createSpaceContinuityStamp({epoch,generation},rows);
    return {spaceDurableTodayLayout:{oldValue:await sealDurableLayout(1,a),newValue:await sealDurableLayout(2,b)},
        spaceTabSnapshot:{oldValue:rows,newValue:structuredClone(rows)},
        spaceContinuityStamp:{oldValue:stamp,newValue:structuredClone(stamp)}};
}
function fixture(opts={}) {
    const logs=[],calls=[],timers=[]; const storage=mkEvent(),created=mkEvent(),updated=mkEvent(),removed=mkEvent(),replaced=mkEvent();
    const api={
        runtime:{id:ext,sendMessage(){throw Error('must not wake a worker');}},
        storage:{onChanged:storage,local:{async get(k){calls.push(['local',k]);return opts.pins??{pinnedTabStatesById:Object.fromEntries(s.pinTabIds.map((n,i)=>[n,row(n,i).pinnedState]))};}},
            session:{async get(k){calls.push(['session',k]);return opts.receipt??{favoriteContinuityReceipt:{version:1,schema:'exact-global-favorites-v2',
                epoch,generation,revision:0,fingerprint:'f'.repeat(64)}};}}},
        tabs:{onCreated:created,onUpdated:updated,onRemoved:removed,onReplaced:replaced,async query(q){calls.push(['tabs',q.windowId]);
            return opts.query?opts.query():nativeTabs;}}};
    const tab=(id,url,windowId=56)=>({id,url,windowId,incognito:false});
    const nativeTabs=[11,12,13,14,15,16,17].map(n=>tab(n,fixtureOrigin+'/duplicate'));
    nativeTabs.push(tab(90,'chrome-extension://'+ext+'/options.html'),tab(91,fixtureOrigin+'/long-lived-ordinary'),tab(92,'https://unknown.invalid/private'));
    const captured=vm.createContext({URL,TextEncoder,crypto:webcrypto,chrome:api,location:{href:'chrome-extension://'+ext+'/options.html'},
        console:{debug:x=>logs.push(x)},
        clearTimeout:t=>{const entry=timers.find(item=>item.t===t);if(entry)entry.cleared=true;clearTimeout(t);},
        setTimeout:(f,ms)=>{const t=opts.manual && ms===1000 ? {} : setTimeout(f,ms);timers.push({f,ms,t});return t;}});
    vm.runInContext('globalThis.top=globalThis.self=globalThis',captured);
    const install=vm.runInContext('('+installLayoutTransitionProbe.toString()+')',captured);
    const stop=vm.runInContext('('+stopLayoutTransitionProbe.toString()+')',captured);
    const finding=async()=>{for(let i=0;i<100&&!logs.length;i++) await new Promise(r=>setTimeout(r,10));
        assert.equal(logs.length,1); const prefix='arcify-layout-transition-v2:'+s.token+' ';
        assert.ok(logs[0].startsWith(prefix)); return JSON.parse(logs[0].slice(prefix.length));};
    return {install,stop,captured,storage,created,updated,removed,replaced,calls,logs,timers,nativeTabs,tab,finding,
        clean:()=>{stop();timers.forEach(({t})=>clearTimeout(t));}};
}
test('serializable passive observation runs once; native ordinary extra remains untouched',async t=>{
    const f=fixture();t.after(f.clean);assert.equal(f.install(s),'installed');assert.equal(f.install(s),'existing');
    const ev=await delta(); f.created.emit(f.tab(90,'private-unsaved'));f.created.emit(f.tab(91,'private-unsaved',123));
    f.created.emit(f.tab(92,'private-unsaved'));f.removed.emit(92);f.replaced.emit(500,92);
    const lateBirth=f.created.queued()[0], lateRemoval=f.removed.queued()[0];
    f.storage.emit(ev,'local');f.storage.emit(ev,'local');
    // Chrome may have queued another listener before teardown; it must not revise
    // the pre-transition observer snapshot used by the delayed native query.
    lateBirth(f.tab(92,'private-late'));lateRemoval(90);const out=await f.finding();
    assert.deepEqual(out,{schemaVersion:2,revisionChange:'advanced',oldContext:plain,newContext:plain,bindingUnchanged:true,signatureUnchanged:true,placementsUnchanged:true,
        oldSeal:'digest-match',newSeal:'digest-match',oldPinPrefix:'matched',newPinPrefix:'matched',
        oldStampVsLocalReceipt:'agrees',newStampVsLocalReceipt:'agrees',peerReceipt:'not-observed',
        originalSlotsPresent:7,extraSlots:3,extraOwnExtension:1,extraFixtureOrigin:1,extraOther:1,extraCreatedObserved:1,
        currentPinMapMatches:2,workerRecovery:'not-observed'});
    assert.deepEqual(f.calls.sort(),[['local','pinnedTabStatesById'],['session','favoriteContinuityReceipt'],['tabs',56]]);
    assert.equal(f.nativeTabs.find(t=>t.id===91).url,fixtureOrigin+'/long-lived-ordinary');
    assert.equal(f.storage.count+f.created.count+f.removed.count+f.replaced.count,0);
    for(const secret of [fixtureOrigin,'work"','cohort-secret','abcdefghijklmnop','bookmark-secret','secret-folder','unknown.invalid',epoch]) assert.ok(!f.logs[0].includes(secret));
});
test('observes a sealed same-revision restore transition and ignores a decreasing revision',async t=>{
    const f=fixture();t.after(f.clean);f.install(s);
    const ev=await delta(), change=ev.spaceDurableTodayLayout;
    change.newValue=await sealDurableLayout(0,change.newValue.cohorts);
    f.storage.emit(ev,'local');
    assert.equal(f.storage.count,1);
    assert.deepEqual(f.calls,[]);
    change.newValue=await sealDurableLayout(1,change.newValue.cohorts);
    assert.equal(change.oldValue.revision,change.newValue.revision);
    assert.notEqual(change.oldValue.fingerprint,change.newValue.fingerprint);
    f.storage.emit(ev,'local');
    const out=await f.finding();
    assert.equal(out.revisionChange,'unchanged');
    assert.equal(out.oldSeal,'digest-match');assert.equal(out.newSeal,'digest-match');
    assert.deepEqual(decodeTransitionSummary(out),out);
});
test('ignores wrong area, explicit choices, wrong window/pin geometry, ambiguous duplicate records',async t=>{
    const f=fixture();t.after(f.clean);f.install(s);
    const pristine=await delta();f.storage.emit(pristine,'sync');f.storage.emit({other:{}},'local');
    for(const mutate of [
        (a,b)=>{a[0].explicitOnly=true;a[0].choiceRevision=1;},
        (a,b)=>{b[0].binding.windowId++;},
        (a,b)=>{a[0].binding.tabIds[6]=99;},
        (a,b)=>{b[0].placements[0].index=5;},
        (a,b)=>{b.push(structuredClone(b[0]));},
        (a,b)=>{a.push({...structuredClone(a[0]),id:'second'});b.push({...structuredClone(b[0]),id:'second'});},
        (a,b)=>{b[0].id+='other';},
        (a,b)=>{a[0].contextSubset=true;},
        (a,b)=>{b[0].explicitOnly=true;},
        (a,b)=>{b[0].choiceRevision=17;},
        (a,b)=>{a[0].signature[5].url=fixtureOrigin+'/navigated';},
        (a,b)=>{b[0].signature[6].url=fixtureOrigin+'/duplicate?reused';},
        (a,b)=>{a[0].signature[1].pinned=true;},
        (a,b)=>{b[0].signature[5].pinned=true;},
        (a,b)=>{b[0].placements[1].index=99;}
    ]) f.storage.emit(await delta(mutate),'local');
    const terminal=await delta(); terminal.spaceDurableTodayLayout.newValue.version=4;
    terminal.spaceDurableTodayLayout.newValue.retirements=[{cohortId:record().id}];f.storage.emit(terminal,'local');
    assert.deepEqual(f.calls,[]);assert.deepEqual(f.logs,[]);assert.equal(f.storage.count,1);
    // A later in-scope old record still produces one observation, even if the
    // five placed paths occur in a different order.
    const later=await delta((a,b)=>{
        for(const c of [a[0],b[0]]) [c.signature[0].url,c.signature[1].url]=[c.signature[1].url,c.signature[0].url];
    });
    f.storage.emit(later,'local');assert.equal((await f.finding()).signatureUnchanged,true);
});
test('same cohort id can change geometry; reports change, never upgrades unverifiable same-event stamps',async t=>{
    const f=fixture({receipt:{},pins:{},query:()=>[]});t.after(f.clean);f.install(s);
    const ev=await delta((_a,b)=>{b[0].signature[0].url='https://new.invalid/';b[0].binding.epoch.generation='other-generation-value';b[0].placements[0].order=15;});
    ev.spaceTabSnapshot.oldValue[0].pinnedState.bookmarkId='stale';
    delete ev.spaceContinuityStamp.newValue;
    ev.spaceDurableTodayLayout.newValue.fingerprint='0'.repeat(64);f.storage.emit(ev,'local'); const out=await f.finding();
    assert.deepEqual([out.bindingUnchanged,out.signatureUnchanged,out.placementsUnchanged],[false,false,false]);
    assert.deepEqual([out.oldSeal,out.newSeal],['digest-match','digest-mismatch']);
    for(const k of ['oldPinPrefix','newPinPrefix','oldStampVsLocalReceipt','newStampVsLocalReceipt']) assert.equal(out[k],'unknown');
    assert.equal(out.currentPinMapMatches,null);
});
test('only signed live prefix counts; suffix, mismatched bookmark, and local receipt disagreement stay distinct',async t=>{
    const f=fixture({receipt:{favoriteContinuityReceipt:{version:1,schema:'exact-global-favorites-v2',epoch,generation:'other-generation-value',revision:0,fingerprint:'f'.repeat(64)}}});
    t.after(f.clean);f.install(s);const ev=await delta();const rows=s.pinTabIds.map(row);
    ev.spaceContinuityStamp.oldValue=await createSpaceContinuityStamp({epoch,generation},rows.slice(0,1));
    rows[1].pinnedState.bookmarkId='changed'; ev.spaceTabSnapshot.newValue=rows;
    ev.spaceContinuityStamp.newValue=await createSpaceContinuityStamp({epoch,generation},rows);
    f.storage.emit(ev,'local');const out=await f.finding();
    assert.deepEqual([out.oldPinPrefix,out.newPinPrefix,out.oldStampVsLocalReceipt,out.newStampVsLocalReceipt],['not-matched','not-matched','differs','differs']);
});
test('invalid scope/foreign documents rejected without listeners; bounded lifecycle and token-safe stop',()=>{
    const f=fixture();try {
        for(const change of [{extensionId:'b'.repeat(32)},{token:'bad'},{pinTabIds:[7,7]},{fixtureOrigin:'https://example.test'},
            {fixtureOrigin:'http://127.0.0.1:1/private'},{spaceId:''},{bookmarkIds:['same','same']}])assert.equal(f.install({...s,...change}),'unavailable');
        f.captured.location.href+='?query';assert.equal(f.install(s),'unavailable');f.captured.location.href=f.captured.location.href.split('?')[0];
        vm.runInContext('globalThis.top={}',f.captured);assert.equal(f.install(s),'unavailable');vm.runInContext('globalThis.top=globalThis.self',f.captured);
        assert.equal(f.storage.count,0);assert.equal(f.install(s),'installed');
        assert.equal(f.install({...s,token:'b'.repeat(32)}),'unavailable');f.stop('b'.repeat(32));assert.equal(f.storage.count,1);
        const expiry=f.timers.find(({ms})=>ms===30*60*1000);assert.ok(expiry);expiry.f();assert.equal(f.storage.count+f.created.count+f.removed.count+f.replaced.count,0);
    }finally{f.clean();}
});
test('teardown while reads pending silences late observations',async t=>{
    let release;const f=fixture({query:()=>new Promise(r=>{release=r;})});t.after(f.clean);f.install(s);f.storage.emit(await delta(),'local');
    await new Promise(r=>setImmediate(r));assert.equal(typeof release,'function');f.stop(s.token);release([]);
    await new Promise(r=>setTimeout(r,20));assert.deepEqual(f.logs,[]);
});
test('invalid or excessive native samples, oversized digest and missing bindings fail closed',async t=>{
    const f=fixture({query:()=>Array.from({length:129},(_,i)=>({id:i+1,windowId:56,incognito:false})),pins:{}});t.after(f.clean);f.install(s);
    const ev=await delta();ev.spaceDurableTodayLayout.oldValue.snapshotProof={a:'x'.repeat(512001)};
    delete ev.spaceTabSnapshot; f.storage.emit(ev,'local');const out=await f.finding();
    assert.equal(out.oldSeal,'unknown');assert.equal(out.oldPinPrefix,'unknown');
    for(const k of ['originalSlotsPresent','extraSlots','extraOwnExtension','extraFixtureOrigin','extraOther','extraCreatedObserved','currentPinMapMatches'])assert.equal(out[k],null);
});

test('a hung native query times out without suppressing the sealed, independent evidence',async t=>{
    const f=fixture({manual:true,query:()=>new Promise(()=>{}),pins:{pinnedTabStatesById:{16:{unexpected:true}}}});t.after(f.clean);
    f.install(s);f.storage.emit(await delta(),'local');
    // Simulate only the hung operation's deadline. Firing the other clocks
    // before WebCrypto resolves can erase the very evidence being tested.
    const pending=()=>f.timers.filter(timer=>timer.ms===1000&&!timer.cleared);
    assert.equal(pending().length,7);
    for(let i=0;i<100&&pending().length>1;i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(pending().length,1);
    assert.equal(f.logs.length,0);
    pending()[0].f();
    const out=await f.finding();assert.equal(out.oldSeal,'digest-match');assert.equal(out.newPinPrefix,'matched');
    assert.equal(out.originalSlotsPresent,null);assert.equal(out.extraCreatedObserved,null);assert.equal(out.currentPinMapMatches,null);
});

test('outer candidate scan refuses over-budget ledgers, row lengths, and malformed sparse rows',async t=>{
    const f=fixture();t.after(f.clean);f.install(s);
    // No digest read or native query when a ledger or target exceeds its outer shape budget.
    for(const mutate of [
        ev=>ev.spaceDurableTodayLayout.oldValue.cohorts.length=257,
        ev=>ev.spaceDurableTodayLayout.newValue.cohorts.length=257,
        ev=>ev.spaceDurableTodayLayout.oldValue.cohorts[0].signature.length=8,
        ev=>ev.spaceDurableTodayLayout.newValue.cohorts[0].placements.length=6,
        ev=>ev.spaceDurableTodayLayout.oldValue.cohorts[0].binding.tabIds.length=8,
        ev=>delete ev.spaceDurableTodayLayout.newValue.cohorts[0].signature[3],
        ev=>delete ev.spaceDurableTodayLayout.oldValue.cohorts[0].placements[2],
        ev=>ev.spaceDurableTodayLayout.oldValue.cohorts[0].binding.epoch.unexpected=true
    ]) {const ev=await delta();mutate(ev);f.storage.emit(ev,'local');}
    assert.deepEqual(f.calls,[]);assert.deepEqual(f.logs,[]);assert.equal(f.storage.count,1);
});

const peerId='p'.repeat(32);
async function rankEvent() {
    const before=record(), after={...structuredClone(before),contextSubset:true};
    const makeRows = c => c.signature.map(({url,index})=>{
        const p=c.placements.find(p=>p.index===index), tabId=c.binding.tabIds[index];
        const common={tabId,tabIndex:index,windowKey:'private-window-key',order:index,url};
        return p ? {...common,spaceId:p.spaceId,section:'temporaryTabs',currentOwnership:{version:1,
            incarnation:'secret-incarnation',transaction:'secret-transaction',windowId:c.binding.windowId,
            epoch:c.binding.epoch,spaceId:p.spaceId,bookmarkFolderId:p.bookmarkFolderId}} :
            {...row(tabId,index-5),...common};
    });
    const ev={spaceTabSnapshot:{},spaceRankCheckpoint:{},spaceDurableTodayLayout:{}};
    for(const [side,c,revision] of [['oldValue',before,1],['newValue',after,2]]) {
        const rows=makeRows(c);
        if(revision===2) {
            rows[0].currentOwnership={...rows[0].currentOwnership,epoch:{kind:'session',epoch:'other-secret'}};
            delete rows[1].currentOwnership;
            rows[2].order=10;
            const urls=['chrome-extension://'+peerId+'/newtab.html','chrome://newtab/',fixtureOrigin+'/private',
                'chrome-extension://'+ext+'/sidebar.html','https://private.invalid/'];
            for(const [i,url] of urls.entries())rows.push({...rows[1],url,tabId:90+i,tabIndex:7+i});
            rows.push({...rows[1],tabId:96,windowKey:'other-secret-window'});
        }
        const liveCount=rows.length;
        rows.push({...rows[0],tabId:95,url:fixtureOrigin+'/private-suffix'});
        const rank=await createSpaceRankCheckpoint([],rows);
        ev.spaceTabSnapshot[side]=rows;
        ev.spaceRankCheckpoint[side]=rank;
        ev.spaceDurableTodayLayout[side]=await sealDurableLayout(revision,[c],{liveCount,rankFingerprint:rank.fingerprint});
    }
    return ev;
}
test('digest-linked live rows distinguish exact pins, same-epoch placements, and the observed temporary extra',async t=>{
    const f=fixture();t.after(f.clean);f.install({...s,peerId});
    f.created.emit(f.tab(90,'private'));f.created.emit(f.tab(96,'secret'));
    f.storage.emit(await rankEvent(),'local');const out=await f.finding();
    assert.deepEqual(decodeTransitionSummary(out),out);
    assert.deepEqual(out.oldContext.prefix,{source:'event',matchedPins:2,exactSlots:7,matchingSpaceAndRank:5,
        placedWitness:5,placedRootAndEpoch:5,extras:0,extraWitness:0,extraFixture:0,extraOwnExtension:0,
        extraPeerNewTab:0,extraChromeNewTab:0,extraOther:0,extraCreationSeen:0});
    assert.deepEqual(out.newContext.prefix,{source:'event',matchedPins:2,exactSlots:7,matchingSpaceAndRank:4,
        placedWitness:4,placedRootAndEpoch:3,extras:5,extraWitness:0,extraFixture:1,extraOwnExtension:1,
        extraPeerNewTab:1,extraChromeNewTab:1,extraOther:1,extraCreationSeen:1});
    assert.equal(out.oldPinPrefix,'unknown','continuity stamp was absent even though the local rank digest matched');
    assert.equal(out.extraSlots,3,'later native sample is distinct from event-time commit');
    for(const secret of [fixtureOrigin,peerId,'private','secret',epoch,generation])assert(!f.logs[0].includes(secret));
    for(const change of [{secret:'bad'},{extraOther:0},{extraCreationSeen:6},{placedRootAndEpoch:5},
        {source:fixtureOrigin},{matchedPins:3},{extraWitness:-1},{exactSlots:8}]) {
        const modified=structuredClone(out); Object.assign(modified.newContext.prefix,change);
        assert.equal(decodeTransitionSummary(modified),null);
    }
    assert.equal(decodeTransitionSummary({...out,oldSeal:'unknown'}),null);
    assert.equal(decodeTransitionSummary({...out,oldContext:{...out.oldContext,epoch:'private'}}),null);
    assert.equal(decodeTransitionSummary({...out,oldContext:{...out.oldContext,incarnation:'private'}}),null);
});
test('omitted keys only contribute through matching exact original ledger digests',async t=>{
    const ev=await rankEvent(),later={spaceRankCheckpoint:ev.spaceRankCheckpoint.newValue,spaceTabSnapshot:ev.spaceTabSnapshot.newValue};
    const f=fixture({pins:later});t.after(f.clean);f.install({...s,peerId});
    delete ev.spaceRankCheckpoint;delete ev.spaceTabSnapshot;f.storage.emit(ev,'local');
    const out=await f.finding();
    assert.equal(out.oldContext.prefix,null);
    assert.equal(out.newContext.prefix.source,'digest-linked-read');
    assert.equal(out.newContext.prefix.extraPeerNewTab,1);
    assert.deepEqual(decodeTransitionSummary(out),out);
});
test('malformed or ambiguous live rows never certify a prefix',async t=>{
    const ev=await rankEvent(), f=fixture();t.after(f.clean);f.install(s);
    ev.spaceTabSnapshot.oldValue[1].order=55;
    const rows=ev.spaceTabSnapshot.newValue;
    rows[2].tabId=rows[1].tabId;
    const rank=await createSpaceRankCheckpoint([],rows);
    ev.spaceRankCheckpoint.newValue=rank;
    ev.spaceDurableTodayLayout.newValue=await sealDurableLayout(2,ev.spaceDurableTodayLayout.newValue.cohorts,
        {liveCount:rows.length-1,rankFingerprint:rank.fingerprint});
    f.storage.emit(ev,'local');const out=await f.finding();
    assert.equal(out.oldContext.prefix,null);assert.equal(out.newContext.prefix,null);
    assert.deepEqual(decodeTransitionSummary(out),out);
});
test('first earlier mixed transition is observed even before all seven survivors were created',async t=>{
    const f=fixture();t.after(f.clean);f.install(s);
    const ev=await delta((a,b)=>{
        for(const c of [a[0],b[0]]) {
            c.signature.shift(); c.binding.tabIds.shift(); c.placements.shift();
            c.signature[0].url=fixtureOrigin+'/before-journal';
            c.binding.epoch={kind:'session',epoch:'secret-session'};
        }
    });
    f.storage.emit(ev,'local');f.storage.emit(await delta(),'local');
    const out=await f.finding();
    assert.deepEqual(out.oldContext,{...plain,slots:6,placed:4,knownSeven:false,epoch:'session'});
    assert.equal(out.originalSlotsPresent,6);
    assert.equal(out.extraSlots,4);
    assert.deepEqual(decodeTransitionSummary(out),out);
});

test('ordinary controls use only available event values, with no API calls, free text or secrets', async t => {
    const f=fixture(); t.after(f.clean);
    f.install({...s,peerId,sampleControls:true});
    const ev=await rankEvent(), values=ev.spaceDurableTodayLayout;
    const c=structuredClone(values.newValue.cohorts[0]);
    delete c.contextSubset;
    c.binding.epoch={kind:'session',epoch:'a-private-session-identifier'};
    values.newValue=await sealDurableLayout(2,[c],values.newValue.snapshotProof);
    ev.spaceContinuityStamp={oldValue:await createSpaceContinuityStamp({epoch,generation},ev.spaceTabSnapshot.oldValue.slice(0,-1))};
    f.storage.emit(ev,'sync');
    f.storage.emit(ev,'local');
    for(let i=0;i<50&&!f.logs.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.deepEqual(f.calls,[]);assert.equal(f.logs.length,1);
    const mark='arcify-ordinary-control:'+s.token+' ';
    assert(f.logs[0].startsWith(mark));
    for(const secret of [fixtureOrigin,peerId,'private','secret',epoch,generation])assert(!f.logs[0].includes(secret));
    const record=JSON.parse(f.logs[0].slice(mark.length));
    assert.deepEqual(decodeOrdinaryControl(record),record);
    assert.equal(record.old.value.prefix.matchedPins,2);
    assert.equal(record.old.boundToStamp,true); assert.equal(record.next.boundToStamp,null);
    assert.equal(record.next.pins,'unknown'); assert.equal(record.sameEpoch,false);
    assert.equal(record.next.value.prefix.placedWitness,4); assert.equal(record.next.value.prefix.placedRootAndEpoch,0);
    for (const mutation of [{extra:'secret'},{sample:81},{sameEpoch:true},{old:{...record.old,pins:'secret'}},
            {next:{...record.next,boundToStamp:true}},{next:{...record.next,value:{...record.next.value,secret:1}}}])
        assert.equal(decodeOrdinaryControl({...record,...mutation}),null);
    const broken=structuredClone(ev);broken.spaceDurableTodayLayout.oldValue.fingerprint='a'.repeat(64);
    f.storage.emit(broken,'local');
    f.storage.emit(ev,'local');f.stop();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.logs.length,1);assert.deepEqual(f.calls,[]);
});

test('selection navigation records only local event order and field presence, with no new reads', t => {
    const f=fixture(); t.after(f.clean); assert.equal(f.install({...s,sampleControls:true}),'installed');
    const url=fixtureOrigin+'/today-selection-one', initial={...f.tab(88,'about:blank'),pinned:false,status:'loading'};
    f.created.emit(initial);
    f.updated.emit(88,{status:'loading'},{...initial,pendingUrl:url});
    f.storage.emit({spaceTabSnapshot:{newValue:[{section:'temporaryTabs',tabId:88,url:'about:blank'}]}},'local');
    f.updated.emit(88,{url},{...initial,url});
    f.updated.emit(88,{status:'complete'},{...initial,url,status:'complete'});
    const change={spaceTabSnapshot:{newValue:[{section:'temporaryTabs',tabId:88,url,currentOwnership:{incarnation:'private-marker'}}]}};
    f.storage.emit(change,'local');f.storage.emit(change,'local');
    assert.equal(f.logs.length,0);
    f.removed.emit(88); f.removed.emit(88);
    assert.deepEqual(f.logs,['arcify-seed-loading:'+s.token+' '+JSON.stringify([
        ['created','blank','empty','loading'],['status','blank','seed','loading'],['snapshot','blank','empty','unknown'],
        ['url','seed','empty','loading'],['status','seed','empty','complete'],['witness-field','seed','empty','unknown']])]);
    assert.deepEqual(f.calls,[]);
    f.stop(); assert.equal(f.updated.count,0);
});

test('selection navigation discards unobserved, unrelated, private, moved and replaced tabs and caps each sequence',t=>{
    const f=fixture();t.after(f.clean);f.install({...s,sampleControls:true});
    const seed={...f.tab(91,fixtureOrigin+'/today-selection-one'),status:'complete',pinned:false};
    for(const tab of [{...seed,incognito:true},{...seed,pinned:true},{...seed,windowId:77},{...seed,url:seed.url+'?private'}]){
        f.created.emit(tab);f.removed.emit(91);
    }
    f.updated.emit(91,{url:seed.url},seed);f.removed.emit(91);
    f.created.emit(seed);f.updated.emit(91,{status:'complete'},{...seed,windowId:77});f.removed.emit(91);
    f.created.emit(seed);f.replaced.emit(92,91);f.removed.emit(91);
    assert.deepEqual(f.logs,[]);
    for(let i=0;i<9;i++){
        const tab={...seed,id:200+i};
        f.created.emit(tab);
        for(let j=0;j<20;j++)f.updated.emit(tab.id,{status:'complete'},tab);
        f.removed.emit(tab.id);
    }
    assert.equal(f.logs.length,6);
    for(const line of f.logs)assert.equal(JSON.parse(line.split(' ')[1]).length,12);
    assert.deepEqual(f.calls,[]);
});

test('an unavailable navigation log cannot prevent the first layout transition receipt', async t => {
    const f=fixture();t.after(f.clean);f.install({...s,sampleControls:true});
    f.created.emit({...f.tab(90,fixtureOrigin+'/today-selection-four'),pinned:false});
    const late=f.created.queued()[0];
    f.captured.console.debug = line => {
        if(line.startsWith('arcify-seed-loading:'))throw Error('optional log unavailable');
        f.logs.push(line);
    };
    f.storage.emit(await delta(),'local');
    late({...f.tab(91,fixtureOrigin+'/today-selection-five'),pinned:false});
    const first=await f.finding();
    assert.equal(first.oldSeal,'digest-match');assert.equal(first.extraCreatedObserved,1);
    assert.equal(f.updated.count,0);
});
