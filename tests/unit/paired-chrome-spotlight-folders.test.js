import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { clickFolderBrowseOnce, assertOwnedFolderTree, assertOwnedEmptySpace, folderBrowseReady, SPOTLIGHT_FOLDER_CASE_NAME } from '../../scripts/paired-chrome-spotlight-folders.mjs';
import { createPairedChromeRunReport, beginPairedChromeCase, assertPairedChromeRunPassed } from '../../scripts/paired-chrome-run-plan.mjs';
const smoke = readFileSync(new URL('../../scripts/paired-chrome-smoke.mjs', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('../../scripts/paired-chrome-spotlight-folders.mjs', import.meta.url), 'utf8');
const names = [...smoke.match(/const stepNames = \[([\s\S]*?)\n\];/)[1].matchAll(/^\s*'([^']*)',?$/gm)].map(m => m[1]);
test('folder acceptance is an independent additive plan and cannot pass incomplete', () => {
    assert.equal(names[56], SPOTLIGHT_FOLDER_CASE_NAME);
    const report = createPairedChromeRunReport(names, 'folder-actions');
    assert.deepEqual(report.expectedCases.map(c => c.caseIndex), [0, 1, 2, 56]);
    assert.match(report.scope, /not overlay, browser-restart or full-suite/);
    assert.throws(() => assertPairedChromeRunPassed(report));
    for (const entry of report.expectedCases) beginPairedChromeCase(report, entry.name).status = 'passed';
    assertPairedChromeRunPassed(report);
});
test('cleanup rejects unowned descendants and bookmark leaves before recursive deletion', () => {
    assertOwnedFolderTree([{ id: '1', children: [{ id: '2', children: [] }] }], ['1', '2']);
    assert.throws(() => assertOwnedFolderTree([{ id: '1', children: [{ id: 'other' }] }], ['1']), /unowned/);
    assert.throws(() => assertOwnedFolderTree([{ id: '1', url: 'https://example.test' }], ['1']), /folders only/);
});
test('actual operations use visible trusted controls, real bookmark readback and isolated ownership', () => {
    for (const label of ['Create subfolder…', 'Rename folder…', 'Delete empty folder…', 'Move folder to another Space…', 'Back to search']) assert(fixture.includes(label));
    assert.match(fixture, /await button\('Cancel'\)/);
    assert.match(fixture, /nested child identity/i);
    assert.match(fixture, /await select\.press\('ArrowDown'\)/);
    assert.match(fixture, /assertOwnedFolderTree\(tree, owned\)/);
    assert.doesNotMatch(fixture, /chrome\.bookmarks\.(?:move|update)\(/);
    assert.doesNotMatch(fixture, /dispatchEvent|\.select\(|no-sandbox|puppeteer\.launch/);
});

test('browse readiness rejects previous parent and in-place management prompts', () => {
    const child = { visible: true, label: 'Browse Created nonce', heading: 'Bookmarks / Projects nonce / Created nonce', buttons: ['Back to search', 'Rename folder…'] };
    assert.equal(folderBrowseReady(child, 'Created nonce'), true);
    assert.equal(folderBrowseReady({ ...child, label: 'Browse Projects nonce', heading: 'Bookmarks / Projects nonce' }, 'Created nonce'), false);
    assert.equal(folderBrowseReady({ ...child, heading: 'Rename folder', buttons: ['Cancel', 'Save'] }, 'Created nonce'), false);
    assert.equal(folderBrowseReady({ ...child, visible: false }, 'Created nonce'), false);
    assert.equal(folderBrowseReady(null, 'Created nonce'), false);
    assert.match(fixture, /await button\(`▸ \$\{childTitle\}`\);[\s\S]*?await waitBrowse\(childTitle\);[\s\S]*?await button\('Rename folder…'\)/);
    assert.match(fixture, /await checkpoint\('failure-before-cleanup'\)/);
});

test('Space cleanup authorizes only exact fixture root with empty or already-closed helper membership', () => {
    const fixtureSpace = { bookmarkFolderId: 'root', spaceBookmarks: [], temporaryTabs: [] };
    assertOwnedEmptySpace(fixtureSpace, 'root', 42);
    assertOwnedEmptySpace({ ...fixtureSpace, temporaryTabs: [42] }, 'root', 42);
    assert.throws(() => assertOwnedEmptySpace(fixtureSpace, 'different', 42), /exact fixture/);
    assert.throws(() => assertOwnedEmptySpace({ ...fixtureSpace, temporaryTabs: [43] }, 'root', 42), /unowned/);
    assert.throws(() => assertOwnedEmptySpace({ ...fixtureSpace, spaceBookmarks: [43] }, 'root', 42), /unowned/);
    assert.match(fixture, /await local\(\{ action: 'delete', spaceId: matches\[0\]\.id \}\)/);
    assert.match(fixture, /remaining\.spaces\.map/);
});


// The browser double runs the actual renderer predicate against replaceable DOM
// nodes and delivers a counted physical-input surrogate. Real trusted events
// are separately required by the normally sandboxed, packaged Chrome check.
function browseDriver(t, { duringFrame, beforePoint, beforeEachArm, duringClick, armError, disposeError, receive = 'ok' } = {}) {
    const { document } = parseHTML('<html><body><input data-testid="spotlight-input"><main></main></body></html>');
    const expected = { title: 'Areas fixture', query: 'open Ares fixture', pathSuffixes: ['Arcify / Source / Projects / Areas fixture'] };
    const title = 'Browse ' + expected.title, path = 'Other bookmarks / ' + expected.pathSuffixes[0];
    const root = document.querySelector('main');
    const add = () => {
        const row = document.createElement('button'); row.dataset.testid='spotlight-result'; row.dataset.resultType='bookmark-folder-action';
        row.innerHTML='<span class="arcify-spotlight-result-title"></span><span class="arcify-spotlight-result-url"></span><span class="arcify-spotlight-result-action">Browse folder</span>';
        row.querySelector('.arcify-spotlight-result-title').textContent=title;row.querySelector('.arcify-spotlight-result-url').textContent=path;
        row.checkVisibility=()=>true;row.getBoundingClientRect=()=>({left:10,top:5,width:104,height:20});row.scrollIntoView=()=>{};root.append(row);return row;
    };
    let row=add(), inputs=0, reads=0, frames=0;const listeners=new Map(), timeouts=[];
    const replace=()=>{row.remove();row=add();};
    const globals={document,requestAnimationFrame:fn=>{duringFrame?.(++frames,replace);fn();}};
    for(const [k,v] of Object.entries(globals)) {const descriptor=Object.getOwnPropertyDescriptor(globalThis,k);
        Object.defineProperty(globalThis,k,{value:v,configurable:true});t.after(()=>descriptor?Object.defineProperty(globalThis,k,descriptor):delete globalThis[k]);}
    Object.defineProperty(document,'visibilityState',{value:'visible'});document.hasFocus=()=>true;
    document.querySelector('input').value=expected.query;document.elementFromPoint=()=>row.firstElementChild;
    document.addEventListener=(k,v)=>listeners.set(k,v);document.removeEventListener=(k,v)=>{if(listeners.get(k)===v)listeners.delete(k);};
    const page={waitForFunction:async(fn,opts,args)=>{
        timeouts.push(opts.timeout);
        for(let attempt=0;attempt<6;attempt++){reads++;const proof=await fn(args);
            if(proof){assert.equal(listeners.size,0,'Passive readiness samples must not arm any listener');let first=true;return {evaluate:async evaluate=>{if(first){first=false;if(beforePoint){const once=beforePoint;beforePoint=null;once(replace);}beforeEachArm?.(replace);if(armError)throw armError;}return evaluate(proof);},dispose:async()=>{if(disposeError)throw disposeError;}};}}
        throw Error('not ready');
    },mouse:{click:async()=>{
        inputs++;duringClick?.(replace);
        if(receive==='throw')throw Error('uncertain mouse input');
        for(const type of receive==='miss'?[]:receive==='twice'?['pointerdown','click','click']:['pointerdown','click']){
            const event={type,isTrusted:receive!=='untrusted',target:row.firstElementChild,button:0,detail:type==='click'?1:0,
                pointerType:'mouse',clientX:62,clientY:15};
            listeners.get(type)?.(event);
        }
    }}};
    return {page,expected,add,get row(){return row;},get inputs(){return inputs;},get reads(){return reads;},listeners,timeouts};
}
test('pre-input renders can settle; only one activation reaches the exact folder from the typed fuzzy query',async t=>{
    const f=browseDriver(t,{duringFrame:(n,replace)=>{if(n<=3)replace();}});
    await clickFolderBrowseOnce(f.page,f.expected);assert(f.reads>1);assert.equal(f.inputs,1);assert.equal(f.listeners.size,0);
});
for(const [label,edit] of [['duplicate',f=>f.add()],['wrong result type',f=>f.row.dataset.resultType='open-tab'],
    ['wrong folder path',f=>f.row.querySelector('.arcify-spotlight-result-url').textContent='Other / Areas fixture'],
    ['wrong query',f=>document.querySelector('input').value='different']]) test('no click for '+label,async t=>{
    const f=browseDriver(t);edit(f);await assert.rejects(clickFolderBrowseOnce(f.page,f.expected));assert.equal(f.inputs,0);assert.equal(f.listeners.size,0);
});
for(const [name,settings,count] of [
    ['replacement during input',{duringClick:replace=>replace()},1],
    ...['miss','twice','untrusted','throw'].map(receive=>[receive+' input',{receive},1])
]) test('fails closed on '+name+' without replaying the pointer',async t=>{
    const f=browseDriver(t,settings);await assert.rejects(clickFolderBrowseOnce(f.page,f.expected));assert.equal(f.inputs,count);assert.equal(f.listeners.size,0);
});

test('affirmative exact detached replacement before first arming reacquires once within original deadline',async t=>{
    let time=1000;
    const f=browseDriver(t,{beforePoint:replace=>{replace();time+=7000;}});
    const records=[];
    await clickFolderBrowseOnce(f.page,f.expected,value=>records.push(value),{now:()=>time});
    assert.equal(f.inputs,1);assert.equal(f.listeners.size,0);
    assert.deepEqual(f.timeouts,[10000,3000]);
    assert.equal(records.length,1);
    assert.equal(records[0].phase,'unarmed-exact-replacement');
    assert.equal(records[0].oldDisconnected,true);
    assert.equal(records[0].mouseClickAttempts,0);
});
for(const [name,change] of [
    ['duplicate candidate',f=>f.add()],
    ['wrong result type',f=>f.row.dataset.resultType='open-tab'],
    ['wrong expected path',f=>f.row.querySelector('.arcify-spotlight-result-url').textContent='Other / Areas fixture'],
    ['different query',()=>document.querySelector('input').value='different'],
    ['lost focus',()=>document.hasFocus=()=>false]
]) test('detached before arming never reacquires without affirmative current identity: '+name,async t=>{
    const f=browseDriver(t,{beforePoint:replace=>{replace();change(f);}});
    await assert.rejects(clickFolderBrowseOnce(f.page,f.expected));
    assert.equal(f.inputs,0);assert.equal(f.timeouts.length,1);assert.equal(f.listeners.size,0);
});
test('still-connected geometry change does not qualify as detached replacement',async t=>{
    const f=browseDriver(t,{beforePoint:()=>{f.row.getBoundingClientRect=()=>({left:20,top:0,width:124,height:30});}});
    await assert.rejects(clickFolderBrowseOnce(f.page,f.expected));
    assert.equal(f.inputs,0);assert.equal(f.timeouts.length,1);assert.equal(f.listeners.size,0);
});
test('second affirmative replacement exhausts the one fresh lookup budget without input',async t=>{
    const f=browseDriver(t,{beforeEachArm:replace=>replace()});
    await assert.rejects(clickFolderBrowseOnce(f.page,f.expected));
    assert.equal(f.inputs,0);assert.equal(f.timeouts.length,2);assert.equal(f.listeners.size,0);
});
test('expired original deadline refuses even affirmative fresh proof',async t=>{
    let time=0;const f=browseDriver(t,{beforePoint:replace=>{replace();time=10001;}});
    await assert.rejects(clickFolderBrowseOnce(f.page,f.expected,()=>{}, {now:()=>time}));
    assert.equal(f.inputs,0);assert.equal(f.timeouts.length,1);assert.equal(f.listeners.size,0);
});
for(const [name,settings] of [['failed arm proof',{armError:new Error('unknown evaluate transport')}],
    ['failed disposal',{disposeError:new Error('uncertain cleanup')}]
]) test('no relookup after '+name,async t=>{
    const f=browseDriver(t,{beforePoint:replace=>replace(),...settings});
    await assert.rejects(clickFolderBrowseOnce(f.page,f.expected));
    assert.equal(f.inputs,0);assert.equal(f.timeouts.length,1);assert.equal(f.listeners.size,0);
});

function focusSample(focused, events=[], requested=42, windows=[30,42,45], overflow=false) {
    return { windows, focused, events:events.map((id,i)=>({id,atMs:10+i})), requestCount:requested===null?0:1,
        target:requested, overflow };
}
async function driveFocus(samples, { expected=[42], known=[30,42,45], settleMs=300, lateRead=false }={}) {
    const { restoreFolderFixtureFocus } = await import('../../scripts/paired-chrome-spotlight-folders.mjs');
    let time=0, reads=0, receipt, focuses=[];
    const run = restoreFolderFixtureFocus({expected,known,settleMs,now:()=>time,wait:async ms=>{time+=ms;},
        read:async()=>{const sample=samples[Math.min(reads,samples.length-1)];reads++;
            if(lateRead&&reads===3)time+=settleMs+1;
            return structuredClone(sample);},
        focusOnce:async id=>focuses.push(id),retain:value=>{receipt=value;}});
    let error,result;try{result=await run;}catch(err){error=err;}
    return {error,result,receipt,focuses,reads,time};
}
const prior=()=>focusSample([30],[],null);
const dual=events=>focusSample([30,42],events);

test('folder cleanup healthy exact focus takes one native request and no passive convergence allowance', async()=>{
    const f=await driveFocus([prior(),focusSample([42])]);
    assert.ifError(f.error);assert.deepEqual(f.focuses,[42]);assert.equal(f.reads,2);
    assert.equal(f.receipt.mode,'immediate-exact');assert.equal(f.receipt.passiveReads,0);
});

test('historical exact dual-focus shape converges only via read-only samples and observed target focus', async()=>{
    const old=dual([]);assert.throws(()=>assert.deepEqual(old.focused,[42])); // previous immediate gate
    const f=await driveFocus([prior(),old,dual([-1]),focusSample([42],[-1,42])],{settleMs:500});
    assert.ifError(f.error);assert.deepEqual(f.focuses,[42]);assert.equal(f.receipt.mode,'observed-exact-convergence');
    assert.equal(f.receipt.passiveReads,3);assert.equal(f.receipt.exactReadbacks,2);assert.deepEqual(f.receipt.first.focused,[30,42]);
    assert.deepEqual(f.receipt.last.focused,[42]);assert.deepEqual(f.receipt.last.events.map(x=>x.id),[-1,42]);
});

test('focus bits alone cannot repair a red without native target-focus receipt; persistent dual, unknown and late states fail', async()=>{
    for(const [label,samples,opts] of [
        ['dual persistent',[prior(),dual([])],{}],
        ['no target event',[prior(),dual([]),focusSample([42],[-1])],{}],
        ['wrong immediate focused id',[prior(),focusSample([45])],{}],
        ['zero immediate focus',[prior(),focusSample([])],{}],
        ['prior ambiguous',[focusSample([30,45],[],null),dual([])],{}],
        ['prior already target',[focusSample([42],[],null),dual([])],{}],
        ['first dual unexpected other window',[prior(),focusSample([42,45])],{}],
        ['unknown focus',[prior(),dual([]),focusSample([42,99],[],42,[30,42,45,99])],{}],
        ['unexpected event',[prior(),dual([]),focusSample([42],[45,42])],{}],
        ['focus moved away after target',[prior(),dual([42]),focusSample([42],[42,30])],{}],
        ['event history removed',[prior(),dual([-1]),focusSample([42],[42])],{}],
        ['overflow',[prior(),dual([]),focusSample([42],[42],42,[30,42,45],true)],{}],
        ['late exact',[prior(),dual([]),focusSample([42],[42])],{lateRead:true}]
    ]) {
        const f=await driveFocus(samples,opts);
        assert(f.error,label);assert.deepEqual(f.focuses,[42],label);
        assert.equal(f.receipt.mode,'not-settled',label);assert(f.receipt.passiveReads<=20,label);
    }
});

const trailingNoneSample=(focused,delta=0,extra=[])=>({...focusSample(focused),events:[{id:42,atMs:10},{id:-1,atMs:10+delta},...extra]});

test('both natural trailing-sentinel receipt shapes require the same final exact focus, independent of timestamp granularity',async()=>{
    for(const delta of [0,0.2]){
        const f=await driveFocus([prior(),trailingNoneSample([30,42],delta),trailingNoneSample([42],delta),trailingNoneSample([42],delta)],{settleMs:500});
        assert.ifError(f.error);assert.deepEqual(f.focuses,[42]);assert.equal(f.receipt.mode,'observed-exact-convergence');
        assert.equal(f.receipt.trailingNoneObserved,1);assert.equal(f.receipt.exactReadbacks,2);assert.equal(f.receipt.passiveReads,2);
        assert.deepEqual(f.receipt.last.focused,[42]);
    }
});

test('a non-atomic exact bit read carrying a new sentinel cannot itself certify the final restored focus',async()=>{
    const f=await driveFocus([prior(),dual([42]),trailingNoneSample([42]),trailingNoneSample([42]),trailingNoneSample([42])],{settleMs:500});
    assert.ifError(f.error);assert.equal(f.receipt.passiveReads,3);assert.equal(f.receipt.exactReadbacks,2);assert.equal(f.receipt.trailingNoneObserved,1);
});

test('final-focus convergence rejects repeated sentinel, competing target, unstable exact bits, incomplete or late proof',async()=>{
    for(const [label,samples,opts] of [
        ['repeat trailing sentinel',[prior(),trailingNoneSample([30,42]),trailingNoneSample([42],0,[{id:-1,atMs:11}])],{}],
        ['actual positive away',[prior(),trailingNoneSample([30,42]),trailingNoneSample([42],0,[{id:30,atMs:11}])],{}],
        ['unknown positive target',[prior(),trailingNoneSample([30,42]),trailingNoneSample([42],0,[{id:45,atMs:11}])],{}],
        ['sentinel after first exact',[prior(),dual([42]),focusSample([42],[42]),trailingNoneSample([42])],{settleMs:500}],
        ['zero focus',[prior(),trailingNoneSample([30,42]),trailingNoneSample([])],{}],
        ['exact then dual',[prior(),trailingNoneSample([30,42]),trailingNoneSample([42]),trailingNoneSample([30,42])],{settleMs:500}],
        ['ordinary exact then dual',[prior(),dual([42]),focusSample([42],[42]),dual([42])],{settleMs:500}],
        ['only one exact within budget',[prior(),trailingNoneSample([30,42]),trailingNoneSample([42])],{settleMs:200}],
        ['new sentinel exact sample + one readback only',[prior(),dual([42]),trailingNoneSample([42]),trailingNoneSample([42])],{settleMs:300}],
        ['late exact',[prior(),trailingNoneSample([30,42]),trailingNoneSample([42])],{lateRead:true}]
    ]) {
        const f=await driveFocus(samples,opts);assert(f.error,label);assert.deepEqual(f.focuses,[42],label);
        assert.equal(f.receipt.mode,'not-settled',label);assert(f.receipt.passiveReads<=20,label);
    }
});

test('native focus observer uses exactly one update; records post-request events and cleans listener', async t=>{
    const {installFolderFocusObservation,readFolderFocusObservation,requestFolderFixtureFocus,stopFolderFocusObservation}=await import('../../scripts/paired-chrome-spotlight-folders.mjs');
    const desc=Object.getOwnPropertyDescriptor(globalThis,'chrome'),listeners=new Set(),updates=[];
    const windows=[{id:30,focused:true},{id:42,focused:false}];
    globalThis.chrome={windows:{onFocusChanged:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)},
        getAll:async()=>structuredClone(windows),update:async(id,info)=>{updates.push([id,info]);for(const fn of listeners)fn(-1);for(const row of windows)row.focused=row.id===id;for(const fn of listeners)fn(id);return {id};}}};
    t.after(()=>{if(globalThis.__pairedFolderFocusObservation)stopFolderFocusObservation();if(desc)Object.defineProperty(globalThis,'chrome',desc);else delete globalThis.chrome;});
    installFolderFocusObservation();const before=await readFolderFocusObservation();assert.equal(before.requestCount,0);
    for(const fn of listeners)fn(30);
    await requestFolderFixtureFocus(42);
    await assert.rejects(requestFolderFixtureFocus(42),/repeated/);
    const after=await readFolderFocusObservation();assert.deepEqual(updates,[[42,{focused:true}]]);
    assert.deepEqual(after.focused,[42]);assert.deepEqual(after.events.map(x=>x.id),[-1,42]);assert.equal(after.requestCount,1);
    stopFolderFocusObservation();assert.equal(listeners.size,0);
});

test('folder fixture retains passive focus evidence but keeps exact prior cleanup tab, focus, sync, active ownership and owned bookmark assertions',()=>{
    assert.match(fixture,/focusOnce: id => apiPage\.evaluate\(requestFolderFixtureFocus, id\)/);
    assert.equal((fixture.match(/chrome\.windows\.update\(id, \{ focused: true \}\)/g)||[]).length,1);
    assert.match(fixture,/cleanup => record\(\{ \.\.\.evidence, cleanup \}\)/);
    assert.match(fixture,/assert\.deepEqual\(after\.windows\.filter\(w => w\.focused\)\.map\(w => w\.id\), before\.windows\.filter\(w => w\.focused\)\.map\(w => w\.id\)\)/);
    assert.match(fixture,/assert\.deepEqual\(after\.tabs\.map\(t => t\.id\)\.sort\(\), before\.tabs\.map\(t => t\.id\)\.sort\(\)\)/);
    assert.match(fixture,/assert\.deepEqual\(after\.active, before\.active\)/);
    assert.match(fixture,/assert\.deepEqual\(after\.sync, before\.sync\)/);
    assert.match(fixture,/for \(const id of owned\) assert\.equal\(await node\(id\), null\)/);
});
