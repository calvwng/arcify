import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
import {createLayoutTransitionObserver, decodeTransitionSummary, readLayoutTransitionBoundary} from '../../scripts/paired-chrome-layout-transition.mjs';
import {installLayoutTransitionProbe, stopLayoutTransitionProbe} from '../../scripts/paired-chrome-layout-transition-page.mjs';

const extensionId='abcdefghijklmnopabcdefghijklmnop', url='chrome-extension://'+extensionId+'/options.html';
const fixture={base:'http://127.0.0.1:45678',windowA:17,duplicateTabs:[21,22],
    bookmarks:{one:'secret-bookmark-1',two:'secret-bookmark-2'},spaces:{work:'secret-space'}};
const token='a'.repeat(32);
const scope={extensionId,windowId:fixture.windowA,pinTabIds:fixture.duplicateTabs,fixtureOrigin:fixture.base,token};
const plain={slots:7,placed:5,epoch:'browser',knownSeven:true,overrides:0,successors:0,prefix:null};
const observed={schemaVersion:2,revisionChange:'advanced',oldContext:plain,newContext:plain,bindingUnchanged:true,signatureUnchanged:false,placementsUnchanged:true,
    oldSeal:'digest-match',newSeal:'unknown',oldPinPrefix:'matched',newPinPrefix:'unknown',
    oldStampVsLocalReceipt:'agrees',newStampVsLocalReceipt:'unknown',peerReceipt:'not-observed',workerRecovery:'not-observed',
    originalSlotsPresent:7,extraSlots:2,extraOwnExtension:1,extraFixtureOrigin:0,extraOther:1,extraCreatedObserved:1,currentPinMapMatches:2};
const inv={extras:2,fixture:0,ownExtension:1,other:1,bothSeedPinsPresent:true};
const old={kind:'ordinary',key:'0'.repeat(64),epochKey:'1'.repeat(64),revision:12,inventory:inv};
const next={...old,kind:'subset',revision:13};
const tick=()=>new Promise(r=>setImmediate(r));
class Page extends EventEmitter {
    constructor(href=url){super();this.href=href;this.calls=[];this.boundaries=[];this.active=null;}
    url(){return this.href;} isClosed(){return this.closed||false;}
    async evaluate(fn,arg) {
        if(fn===installLayoutTransitionProbe){this.calls.push(['install',arg.token]); const result=await this.pauseInstall?.();
            if(this.active && this.active!==arg.token)return 'unavailable';
            this.active=arg.token; return result||'installed';}
        if(fn===stopLayoutTransitionProbe){this.calls.push(['stop',arg]);if(this.active===arg)this.active=null;return;}
        if(fn===readLayoutTransitionBoundary){this.calls.push(['boundary',arg.token]);const v=this.boundaries.shift();if(v instanceof Error)throw v;return v;}
        throw new Error('unexpected browser evaluation');
    }
    send(value,nonce=this.active,type='debug'){
        this.emit('console',{type:()=>type,text:()=>`arcify-layout-transition-v2:${nonce} ${JSON.stringify(value)}`});
    }
    document(){this.active=null;this.emit('domcontentloaded');}
}
const observe=(extra={})=>createLayoutTransitionObserver({extensionId,fixture,getCaseIndex:()=>26,token,timeoutMs:150,...extra});

test('only full, already-open Arcify Options gets the observer after trusted two-pin fixture setup',async()=>{
    const page=new Page(), bad=new Page('chrome-extension://other/options.html'), closed=new Page();closed.closed=true;
    const obs=observe(); await obs.bind(bad);await obs.bind(closed);assert.equal(bad.calls.length+closed.calls.length,0);
    await obs.bind(page); await obs.bind(page); assert.equal(obs.report.successfulInstalls,1);
    assert.equal(page.listenerCount('console'),1);assert.equal(page.listenerCount('domcontentloaded'),1);
    assert.throws(()=>observe({fixture:{...fixture,base:'https://real.example'}}));assert.throws(()=>observe({fixture:{...fixture,duplicateTabs:[21,21]}}));
    assert.throws(()=>observe({fixture:{...fixture,bookmarks:{one:'same',two:'same'}}}));assert.throws(()=>observe({extensionId:'invalid'}));
    await obs.stop();assert.equal(page.active,null);assert.equal(page.listenerCount('console')+page.listenerCount('domcontentloaded'),0);
    const script=await readFile(new URL('../../scripts/paired-chrome-smoke.mjs',import.meta.url),'utf8');
    assert.match(script,/fixture\.duplicateTabs = opened\.slice\(0, 2\)/);
    const save=script.slice(script.indexOf('async function saveReport()'),script.indexOf('async function saveReport()')+1450);
    assert.match(save,/report\.runMode === 'full'.*Array\.isArray\(report\.checks\)/);
    assert.match(save,/c\.caseIndex === 4 && c\.status === 'passed'[\s\S]{0,450}layoutTransition = createLayoutTransitionObserver/);
    assert.match(save,/c\.status === 'failed' \|\| c\.caseIndex === 41 && c\.status === 'passed'/);
    assert.match(save,/if \(finished\) \{\s*void layoutTransition\?\.stop\(\)\.catch/);
    assert.match(script,/if \(name === 'arcify'\) void layoutTransition\?\.beforeReload\(page\)\.catch\(\(\) => \{\}\);\s*const original = await reloadObservedExtension/);
    assert.match(script,/arcifyOptions = reopened; else spotlightOptions = reopened;\s*if \(name === 'arcify'\) void layoutTransition\?\.afterReload\(reopened\)\.catch/);
});
test('existing report boundaries start only after actual fixture success and stop on failure without mutating case state',async()=>{
    const raw=await readFile(new URL('../../scripts/paired-chrome-smoke.mjs',import.meta.url),'utf8');
    const start=raw.indexOf('async function saveReport()'), end=raw.indexOf('\n}',start)+2;
    const make=(runMode,checks)=>{
        const calls=[], report={runMode,checks}, controller={report:{status:'not-observed'},bind:async()=>calls.push('bind'),stop:async()=>calls.push('stop')};
        const ctx=vm.createContext({report,writeFile:async()=>calls.push('write'),resolve:()=>'',OUTPUT:'',fixture,arcifyId:extensionId,spotlightId:'b'.repeat(32),arcifyOptions:{},
            createLayoutTransitionObserver:()=>{calls.push('create');return controller;}});
        const save=vm.runInContext('let layoutTransition;('+raw.slice(start,end)+')',ctx);
        return {calls,report,save};
    };
    for (const mode of ['native-split','move-drag','archive-actions']){const s=make(mode,[{caseIndex:4,status:'passed'}]);await s.save();assert.deepEqual(s.calls,['write']);}
    const early=make('full',[{caseIndex:4,status:'running'}]);await early.save();early.report.checks[0].status='failed';await early.save();
    assert.deepEqual(early.calls,['write','write']);assert.equal(early.report.firstLayoutTransition,undefined);
    const good=make('full',[{caseIndex:4,status:'passed'}]);await good.save();await good.save();assert.deepEqual(good.calls,['create','bind','write','write']);
    good.report.checks.push({caseIndex:41,status:'running'});await good.save();good.report.checks[1].status='failed';await good.save();
    assert.deepEqual(good.calls.slice(-3),['write','stop','write']);assert.equal(good.report.checks[1].status,'failed');
    for (const done of [{caseIndex:41,status:'passed'},{caseIndex:23,status:'failed'}]){const s=make('full',[{caseIndex:4,status:'passed'}]);await s.save();s.report.checks.push(done);
        await s.save();assert.deepEqual(s.calls.slice(-2),['stop','write']);assert.deepEqual(s.report.checks[1],done);}
});
test('only fixed schema from active document is recorded, once, with receipt-time not event-time attribution',async()=>{
    const page=new Page(), obs=observe(); await obs.bind(page); const first=page.active;assert.match(first,/^[0-9a-f]{32}$/); assert.notEqual(first,token);
    page.send(observed,'invented'); page.send(observed,first,'error');page.send({...observed,privateUrl:'unknown.invalid'});
    page.send({...observed,newSeal:'user string'});page.send({...observed,extraFixtureOrigin:1});page.send({...observed,workerRecovery:'verified'});
    assert.equal(obs.report.observation,null); assert.equal(obs.report.status,'not-observed');
    page.send(observed); await tick(); assert.deepEqual(obs.report.observation,{kind:'storage-change',receiptCaseIndex:26,...observed});
    assert.equal(obs.report.status,'observed');assert.equal(page.listenerCount('console'),0);const frozen=JSON.stringify(obs.report);
    page.send({...observed,currentPinMapMatches:0},first);await obs.afterReload(new Page()); assert.equal(JSON.stringify(obs.report),frozen);
    assert.ok(!frozen.includes(first)); assert.ok(!frozen.includes(fixture.base)); assert.ok(!frozen.includes('secret-'));
});
test('nonce rotates across documents, including installations overlapping document change',async()=>{
    const page=new Page(),obs=observe(); let finish;
    page.pauseInstall=()=>new Promise(resolve=>{finish=resolve;});
    const initial=obs.bind(page);await tick();const prev=page.calls[0][1];
    page.document(); page.send(observed,prev); assert.equal(obs.report.observation,null);
    page.pauseInstall=null;finish();await initial;for(let i=0;i<5 && !page.active;i++)await tick();
    assert.ok(page.active);assert.notEqual(page.active,prev);assert.equal(obs.report.successfulInstalls,1);
    page.send(observed,prev); assert.equal(obs.report.observation,null);
    page.send(observed);await tick();assert.equal(obs.report.status,'observed');await obs.stop();
});
test('bounded delayed install on a stale document cannot publish or remove a new registration',async()=>{
    const p=new Page(), q=new Page(), obs=observe({timeoutMs:12});let finish;
    p.pauseInstall=()=>new Promise(resolve=>{finish=resolve;});await obs.bind(p);assert.equal(obs.report.unavailableInstalls,1);
    const stale=p.calls[0][1]; await obs.bind(q);const fresh=q.active;finish();await tick();
    p.send(observed,stale);assert.equal(obs.report.observation,null);assert.equal(q.active,fresh);
    q.send(observed);await tick();assert.equal(obs.report.status,'observed');
});
test('matched pre/post reload geometry is only a bracket, never event-time pin or worker proof',async()=>{
    const p=new Page(),q=new Page();const obs=observe({getCaseIndex:()=>{throw Error('unavailable')}});await obs.bind(p);
    p.boundaries.push({...old,privateData:'not-public',inventory:{...inv,privateUrl:'do-not-copy'}});
    q.boundaries.push({...next,epochKey:'2'.repeat(64)});await obs.beforeReload(p);await obs.afterReload(q);
    assert.equal(obs.report.boundaryPairs,1);assert.equal(obs.report.unmatchedGaps,0);assert.equal(obs.report.status,'bracketed-only');
    assert.deepEqual(obs.report.observation,{kind:'across-reload-only',receiptCaseIndex:null,exactEventObserved:false,bindingEpoch:'changed',
        revisionChange:'advanced',ledgerSeal:'not-validated',before:inv,after:inv,pinStampAtChange:'unknown',workerDecision:'not-observed'});
    const out=JSON.stringify(obs.report);for(const s of ['not-public','do-not-copy',old.key,old.epochKey,token])assert.ok(!out.includes(s));
});
test('equal revision on opposite sides of reload is only a bracket, never an observed write',async()=>{
    const p=new Page(),q=new Page(),obs=observe();await obs.bind(p);
    p.boundaries.push(old);q.boundaries.push({...next,revision:old.revision});
    await obs.beforeReload(p);await obs.afterReload(q);
    assert.equal(obs.report.status,'bracketed-only');
    assert.deepEqual(obs.report.observation,{kind:'across-reload-only',receiptCaseIndex:26,exactEventObserved:false,
        revisionChange:'unchanged',bindingEpoch:'unchanged',ledgerSeal:'not-validated',before:inv,after:inv,
        pinStampAtChange:'unknown',workerDecision:'not-observed'});
});
test('missing, ambiguous, renamed geometry, invalid counts and decreasing revisions stay unknown',async()=>{
    for(const after of [new Error('raw secret'),{kind:'ambiguous'},{kind:'unavailable'},undefined,
        {...next,key:'b'.repeat(64)},{...next,epochKey:'bad'},
        {...next,revision:old.revision-1},{...next,inventory:{...inv,extras:3}},{...next,kind:'ordinary'}]){
        const p=new Page(),q=new Page(),obs=observe();await obs.bind(p);p.boundaries.push(old);q.boundaries.push(after);
        await obs.beforeReload(p);await obs.afterReload(q);assert.equal(obs.report.status,'not-observed');assert.equal(obs.report.unmatchedGaps,1);
        assert.equal(obs.report.observation,null);assert.ok(!JSON.stringify(obs.report).includes('raw secret'));await obs.stop();
    }
});
test('non-applicable/unknown counters reject free-form or inconsistent console payload',()=>{
    assert.equal(decodeTransitionSummary(null),null);assert.equal(decodeTransitionSummary([]),null);
    for(const bad of [{originalSlotsPresent:8},{currentPinMapMatches:3},{extraSlots:-1},{extraCreatedObserved:3},{peerReceipt:'agrees'},
        {originalSlotsPresent:0.5},{schemaVersion:3},{revisionChange:'decreased'},{newPinPrefix:'proved'},{extraSlots:null},{extraSlots:129}])
        assert.equal(decodeTransitionSummary({...observed,...bad}),null);
    const mostlyUnknown={...observed,originalSlotsPresent:null,extraSlots:null,extraOwnExtension:null,extraFixtureOrigin:null,
        extraOther:null,extraCreatedObserved:null,currentPinMapMatches:null};
    assert.deepEqual(decodeTransitionSummary(mostlyUnknown),mostlyUnknown);
});
function boundaryHarness() {
    const calls=[], liveIds=[21,22,31,32,33,34,35], paths=['/duplicate','/duplicate','/current-navigation','/sync-off-open','/journal-open','/alpha','/helper-open'];
    const c={id:'test-cohort-only',binding:{windowId:17,epoch:{kind:'browser',epoch:'local-test-epoch',generation:'local-test-generation'},tabIds:liveIds.slice()},
        signature:paths.map((v,index)=>({index,url:fixture.base+v,pinned:false})),placements:[2,3,4,5,6].map((index,order)=>({index,spaceId:'test-space',bookmarkFolderId:'test-folder',order}))};
    const initial={version:4,revision:7,cohorts:[c],retirements:[]};const tabs=liveIds.map((id,i)=>({id,windowId:17,url:fixture.base+paths[i],pinned:false,incognito:false}));
    tabs.push({id:91,windowId:17,url:url,pinned:false,incognito:false},{id:92,windowId:17,url:fixture.base+'/long-lived-control',pinned:false,incognito:false},
        {id:93,windowId:17,url:'chrome-extension://another/unknown.html',pinned:false,incognito:false});
    const ctx=vm.createContext({chrome:{runtime:{id:extensionId},storage:{local:{get:async k=>{calls.push('get:'+k);return {spaceDurableTodayLayout:initial}}}},
        tabs:{query:async q=>{calls.push('tabs:'+q.windowId);return tabs;}}},URL,TextEncoder,crypto:webcrypto,location:{href:url}});
    vm.runInContext('globalThis.window=globalThis.top=globalThis;',ctx);
    const read=vm.runInContext('('+readLayoutTransitionBoundary.toString()+')',ctx);
    return {c,initial,ctx,tabs,calls,run:async (s=scope)=>JSON.parse(JSON.stringify(await read(s)))};
}
test('actual serialized boundary uses only exact seeded ledger and target-window native query; ordinary control is untouched',async()=>{
    const f=boundaryHarness();const before=await f.run();assert.equal(before.kind,'ordinary');assert.match(before.key,/^[a-f0-9]{64}$/);
    assert.match(before.epochKey,/^[a-f0-9]{64}$/);assert.equal(before.revision,7);
    assert.deepEqual(before.inventory,{extras:3,fixture:1,ownExtension:1,other:1,bothSeedPinsPresent:true});
    assert.deepEqual(f.calls,['get:spaceDurableTodayLayout','tabs:17']);assert.equal(f.tabs[8].url,fixture.base+'/long-lived-control');
    f.c.contextSubset=true; f.initial.revision++;const after=await f.run();assert.equal(after.kind,'subset');assert.equal(before.key,after.key);assert.equal(before.epochKey,after.epochKey);
    f.c.binding.epoch.generation='changed';const newEpoch=await f.run();assert.notEqual(newEpoch.epochKey,before.epochKey);assert.equal(newEpoch.key,before.key);
    f.tabs[7].pendingUrl=fixture.base+'/navigation-in-flight';const withPending=await f.run();
    assert.deepEqual(withPending.inventory,{...before.inventory,ownExtension:0,other:2});
    const otherRun=await f.run({...scope,token:'b'.repeat(32)});assert.notEqual(otherRun.key,before.key);assert.notEqual(otherRun.epochKey,newEpoch.epochKey);
});
test('actual boundary refuses malformed/replaced fixture, ambiguous, retired, wrong document and wrong window',async()=>{
    for(const [mutate,kind] of [
        [f=>f.initial.cohorts.push(f.c),'ambiguous'],[f=>f.initial.retirements.push({cohortId:f.c.id}),'ambiguous'],
        [f=>{f.c.signature[0].url=fixture.base+'/other';},'absent'],[f=>{f.c.signature[0].pinned=true;},'absent'],
        [f=>{f.c.binding.tabIds[1]=41;},'absent'],[f=>{f.c.explicitOnly=true;},'absent'],
        [f=>{f.c.signature[2]=null;},'absent'],[f=>{delete f.c.placements[4];},'absent'],
        [f=>{f.c.binding.epoch.secret='bad';},'absent'],[f=>{f.c.contextSubset='yes';},'unavailable'],
        [f=>{f.initial.retirements=Array(257).fill({});},'unavailable'],[f=>{f.initial.cohorts=Array(257).fill(f.c);},'unavailable'],
        [f=>{f.ctx.location.href='https://real.example';},'unavailable'],[f=>{f.c.binding.windowId=8;},'absent'],
        [f=>{f.tabs[2].incognito=true;},'unavailable'],[f=>{f.tabs[2].id=f.tabs[1].id;},'unavailable']
    ]){const f=boundaryHarness();mutate(f);const res=await f.run();assert.equal(res.kind,kind);assert.ok(!('key' in res));}
    const f=boundaryHarness();assert.deepEqual(await f.run({...scope,pinTabIds:[21,21]}),{kind:'unavailable'});assert.deepEqual(f.calls,[]);
});

test('ordinary control rows never preempt the first transition or cross document and case limits', async () => {
    const page=new Page(); let which=9;
    const obs=observe({peerId:'b'.repeat(32),getCaseIndex:()=>which});
    await obs.bind(page);
    const side={value:plain,pins:'unknown',boundToStamp:null,hasPeer:false,hasChrome:false};
    const sample={sample:1,old:side,next:side,sameEpoch:true};
    const send=(data,nonce=page.active)=>page.emit('console',{type:()=>'debug',
        text:()=>'arcify-ordinary-control:'+nonce+' '+JSON.stringify(data)});
    const first=page.active; send(sample); which=39;send(sample); which=14;
    send(sample,'invalid'); send({...sample,secret:'never'}); assert.equal(obs.report.ordinaryControls,undefined);
    send(sample);assert.equal(obs.report.ordinaryControls.length,1);
    assert.equal(obs.report.ordinaryControls[0].receiptCaseIndex,14);assert.equal(obs.report.observation,null);
    page.document();await tick();send(sample,first);assert.equal(obs.report.ordinaryControls.length,1);
    for(let i=0;i<85;i++) send(sample);
    assert.equal(obs.report.ordinaryControls.length,80);
    page.send(observed); await tick(); assert.equal(obs.report.status,'observed');
    assert.equal(page.listenerCount('console'),0);
});

test('only the six bounded case 35 browser event summaries enter the isolated report',async()=>{
    const page=new Page();let which=34;
    const obs=observe({peerId:'b'.repeat(32),getCaseIndex:()=>which});
    await obs.bind(page);const old=page.active;
    const send=(rows,nonce=page.active)=>page.emit('console',{type:()=>'debug',
        text:()=>'arcify-seed-loading:'+nonce+' '+JSON.stringify(rows)});
    const seed=[['created','seed','same','loading'],['status','seed','empty','complete']];
    send(seed);which=36;send(seed);which=35;page.document();await tick();send(seed,old);
    for(const invalid of [null,[],[seed[1]],['private'],[...seed,['snapshot','seed','other','complete']],
        [seed[0],['status','private','empty','complete']],Array.from({length:14},(_,i)=>seed[i?1:0]),
        [['created','blank','empty','unknown']],[[...seed[0],88]]])send(invalid);
    assert.equal(obs.report.seedLoading,undefined);
    for(let i=0;i<10;i++)send(seed);
    assert.equal(obs.report.seedLoading.length,6);assert.deepEqual(obs.report.seedLoading[0].events,seed);
    assert.equal(obs.report.observation,null);page.send(observed);await tick();
    assert.equal(obs.report.status,'observed');assert.equal(page.listenerCount('console'),0);
});
