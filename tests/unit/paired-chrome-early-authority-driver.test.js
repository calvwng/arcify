import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {earlyFixtureSpec,makeEarlyTimeline} from '../../scripts/paired-chrome-early-authority-driver.mjs';
import {createPairedChromeRunReport, NATIVE_SPLIT_CASE_NAME} from '../../scripts/paired-chrome-early-authority-plan.mjs';
const fixture={windowA:2,sourceA:12,alpha:13,bookmarks:{one:'a',two:'b'},spaces:{work:'w',personal:'p',empty:'e'},earlyFolderIds:{work:'7',personal:'8',empty:'9'}};
const checks=[[4,{tabIds:[51,52],bookmarkIds:fixture.bookmarks,repeatReusedExactIdentity:true,renderedBookmarkTitles:[{bookmarkId:'a',tabId:51},{bookmarkId:'b',tabId:52},{bookmarkId:'a',tabId:51}]}],[5,{tabId:12,owner:'w'}],[6,{emptySpaceId:'e',destinationTabId:21}],[9,{ungroupedNewTabWhenOff:24}],[11,{realWorkerRestarted:true,originalAndReplayedTabId:30}]].map(([caseIndex,details])=>({caseIndex,details,status:'passed'}));
test('entry is exact rooted action receipts with the correct distributed Today owners',()=>{
    const spec=earlyFixtureSpec(fixture,checks);
    assert.deepEqual(spec.savedTabIds,[51,52]);assert.deepEqual(spec.todayOwners.map(x=>[x.tabId,x.spaceId,x.bookmarkFolderId]),[[13,'p','8'],[12,'w','7'],[24,'w','7'],[30,'w','7'],[21,'e','9']]);
    for(const bad of [()=>{const c=structuredClone(checks);c[0].details.renderedBookmarkTitles.reverse();c[0].details.renderedBookmarkTitles[2].tabId=52;return c;},()=>checks.map(c=>({...c,status:c.caseIndex===9?'not_run':'passed'})),()=>{const c=structuredClone(checks);c[3].details.ungroupedNewTabWhenOff=51;return c;}])assert.throws(()=>earlyFixtureSpec(fixture,bad()));
});
test('canonical full remains 49, early excludes late failure and requires each original case exactly once',()=>{
    const names=Array.from({length:57},(_,i)=>i===39?NATIVE_SPLIT_CASE_NAME:'case '+i);const full=createPairedChromeRunReport(names,'full'),early=createPairedChromeRunReport(names,'early-authority');
    assert.equal(full.expectedCaseCount,49);assert.deepEqual(early.expectedCases.map(c=>c.caseIndex),[...Array.from({length:14},(_,i)=>i),33,34,35,37,38,40,41]);assert(!early.expectedCases.some(c=>c.caseIndex===42||c.caseIndex===43));
});
test('no observer on a missing control, no data/IDs/URLs/errors escape and indeterminate is retained',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'early-authority-driver-test-'));try{
        const ctl=makeEarlyTimeline(dir,()=>({fixture,checks,page:null,id:'unknown'}));await ctl.before(33);await ctl.before(34);await ctl.after(34);await ctl.flush('failed');
        const o=JSON.parse(await readFile(join(dir,'window-authority.json'),'utf8'));
        assert.equal(o.precondition,'not-reached');assert.equal(o.outcome,'indeterminate-entry-not-matched');assert.equal(o.scopedRunner,'failed');assert.equal(o.boundaries[0].status,'entry-unavailable');assert.equal(o.lastAvailableTrace,null);
        assert(!JSON.stringify(o).includes('unknown'));assert(!JSON.stringify(o).includes('savedTabIds'));
    } finally {await rm(dir,{recursive:true,force:true});}
});
test('uses explicitly nonactivating CDP and retains last valid trace on a lost realm; never reinstalls',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'early-authority-driver-test-'));try{
        const traces=[{schemaVersion:1,source:'synthetic-options-read-only',observationOnly:true,atomic:false,precondition:'matched-full-record',samples:[{sample:1,recordStatus:'matched-full-record',nativeScope:'exact'}]},{schemaVersion:1,source:'synthetic-options-read-only',observationOnly:true,atomic:false,unavailable:'observer-realm-lost-or-not-installed'}];
        const calls=[],page={isClosed:()=>false,url:()=> 'chrome-extension://abc/options.html',target:()=>({createCDPSession:async()=>({send:async(method,payload)=>{calls.push([method,payload]);return{result:{value:traces.shift()}}},detach:async()=>{}})})};
        const ctl=makeEarlyTimeline(dir,()=>({fixture,checks,page,id:'abc'}));await ctl.before(34);await ctl.beforeReload(40);await ctl.afterReload(40);await ctl.flush('passed');
        assert.equal(calls.length,2);assert(calls.every(([m,p])=>m==='Runtime.evaluate'&&p.userGesture===false));
        const o=JSON.parse(await readFile(join(dir,'window-authority.json'),'utf8'));assert.equal(o.sourceRealmLost,true);assert.equal(o.outcome,'indeterminate-coverage-gap');assert.equal(o.lastAvailableTrace.samples.length,1);
    } finally {await rm(dir,{recursive:true,force:true});}
});

test('the branch runner executes only the 21 original callbacks in order, unchanged except three additive fields of fixture metadata; no canonical gate is relaxed',async()=>{
    const {Script}=await import('node:vm');
    const load=async file=>(await readFile(new URL('../../scripts/'+file,import.meta.url),'utf8')).replaceAll('\r\n','\n');
    const original=await load('paired-chrome-smoke.mjs'),early=await load('paired-chrome-early-authority-smoke.mjs');
    const mode='early-authority',numbers=[...Array.from({length:14},(_,i)=>i),33,34,35,37,38,40,41],names=Array.from({length:57},(_,i)=>i===39?NATIVE_SPLIT_CASE_NAME:'case '+i);
    async function collect(src,diagnostic) {
        const a=src.indexOf('    await step(stepNames[0]'),b=src.indexOf("    assert(report.screenshots.length > 0");assert(a>0&&b>a);
        const calls=[];
        await new Script('(async()=>{'+src.slice(a,b)+'})()').runInNewContext({report:{runMode:diagnostic?mode:'full'},earlyMode:diagnostic,stepNames:names,NATIVE_SPLIT_CASE_NAME:names[39],prepareRecoverySidebarObservation:async()=>{},
            step:async(name,fn,opts)=>{calls.push([names.indexOf(name),String(fn),opts===undefined?null:JSON.stringify(opts)]);}});
        return calls;
    }
    const originalCalls=await collect(original,false),earlyCalls=await collect(early,true);
    assert.equal(originalCalls.length,49);assert.deepEqual(earlyCalls.map(c=>c[0]),numbers);
    for(const [i,callback,opts] of earlyCalls){
        let actual=callback;
        if(i===2){
            const pairs=[['async (base,withFolderReceipt) => {','async base => {'],["...(withFolderReceipt?{earlyFolderIds:Object.fromEntries(Object.entries(folders).map(([key,folder])=>[key,folder.id]))}:{}), ",''],['}, base,earlyMode);','}, base);']];
            for(const [a,b] of pairs){assert.equal(actual.split(a).length,2);actual=actual.replace(a,b);}
        }
        const [,expected,expectedOpts]=originalCalls.find(c=>c[0]===i);assert.equal(actual,expected,'callback '+i);assert.equal(opts,expectedOpts,'window isolation '+i);
    }
    for(const gate of ['assertNoTargetCrashes(report.targetLifecycle)','assertNoPageErrors(report.diagnostics)','assertPairedChromeRunPassed(report)','await browser.close()','validateNamespaceLaunchEnvironment(process.env, process.getuid?.())'])
        assert(early.includes(gate)&&original.includes(gate));
    assert(early.includes("assert(earlyMode,'This branch-only entry cannot run as a full/production acceptance suite.')"));
});
