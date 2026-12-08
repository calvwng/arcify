import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { readExistingGroupingReceipt, sanitizeGroupingReceipt, groupingDiagnosticBuildReceipt, pairedExtensionDistribution } from '../../scripts/paired-chrome-grouping-receipt.mjs';
import { findInstalledExtension } from '../../scripts/paired-chrome-extensions.mjs';
import { readSourceText } from '../source-text.js';

const workerUrl='chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/background.js';
const target=()=>({type:()=> 'service_worker',url:()=>workerUrl});
const result=value=>({result:{type:'string',value}});
const delay=ms=>new Promise(done=>setTimeout(done,ms));
function fixture(){
    const original=target(),calls=[],session={detached:false,send:async (...args)=>{calls.push(args);return result('deferred');}};
    let targets=[original],existing=Promise.resolve(session),attached=[session];
    const args={windowId:7,workerUrl,listTargets:()=>targets,getExistingSession:t=>t===original?existing:null,listAttachedSessions:()=>attached};
    return {original,calls,session,args,
        setTargets:v=>{targets=v;},setExisting:v=>{existing=v;},setAttached:v=>{attached=v;}};
}
const base={schemaVersion:1,source:'existing-worker-latest-retained-pass',atomic:false,actionCorrelated:false};
const expected=(decision,status='observed',reason=null)=>({...base,status,decision,reason});

test('exact already-attached singleton worker reads one fixed enum by value, never any extra command',async()=>{
    const f=fixture();
    assert.deepEqual(await readExistingGroupingReceipt(f.args),expected('deferred'));
    assert.deepEqual(f.calls,[['Runtime.evaluate',{
        expression:'typeof globalThis.__arcifyGroupingDecisionReceiptV1 === "function" ? globalThis.__arcifyGroupingDecisionReceiptV1(7) : "reader-absent"',
        returnByValue:true,awaitPromise:false,silent:true,userGesture:false
    }]]);
    for(const decision of ['not-layout-deferred','unknown']){
        f.session.send=async()=>result(decision);
        assert.deepEqual(await readExistingGroupingReceipt(f.args),expected(decision));
    }
});

test('invalid window, missing/ambiguous target/session, setup not established and detach prohibit a command',async()=>{
    for(const [reason,change] of [
        ['invalid-window',f=>{f.args.windowId='7);SECRET';}],
        ['worker-ambiguous',f=>f.setTargets([])],
        ['worker-ambiguous',f=>f.setTargets([f.original,target()])],
        ['no-existing-session',f=>f.setExisting(undefined)],
        ['session-not-established-at-start',f=>f.setAttached([])],
        ['worker-or-session-changed',f=>{f.session.detached=true;}]
    ]){
        const f=fixture();change(f);
        assert.deepEqual(await readExistingGroupingReceipt(f.args),expected('unknown','unavailable',reason));assert.deepEqual(f.calls,[]);
    }
    // The existing harness starts a session before failure but it is not yet
    // established. Its later resolution cannot grant this failure probe.
    const f=fixture();let finish;f.setExisting(new Promise(resolve=>{finish=resolve;}));f.setAttached([]);
    const pending=readExistingGroupingReceipt(f.args);f.setAttached([f.session]);finish(f.session);
    assert.deepEqual(await pending,expected('unknown','unavailable','session-not-established-at-start'));assert.deepEqual(f.calls,[]);
});

test('same target and map entry and still-attached session must survive both endpoints; no retry',async()=>{
    for(const change of [f=>f.setTargets([target()]),f=>f.setExisting(Promise.resolve(f.session)),f=>{f.session.detached=true;}]){
        const f=fixture();f.session.send=async (...args)=>{f.calls.push(args);change(f);return result('deferred');};
        assert.deepEqual(await readExistingGroupingReceipt(f.args),expected('unknown','unavailable','worker-or-session-changed'));
        assert.equal(f.calls.length,1);
    }
});

test('absent/invalid/error output cannot leak raw response or authorize a read of another target',async()=>{
    for(const [reason,reply] of [
        ['reader-absent',result('reader-absent')],['invalid-reader-result',result('SECRET-url')],
        ['invalid-reader-result',{result:{type:'object',objectId:'SECRET'}}],
        ['invalid-reader-result',{...result('deferred'),exceptionDetails:{text:'SECRET'}}]
    ]){
        const f=fixture();f.session.send=async()=>reply;
        assert.deepEqual(await readExistingGroupingReceipt(f.args),expected('unknown','unavailable',reason));
    }
    const f=fixture();f.session.send=async()=>{throw Error('SECRET');};
    assert.deepEqual(await readExistingGroupingReceipt(f.args),expected('unknown','unavailable','read-failed'));
    assert.deepEqual(sanitizeGroupingReceipt({...expected('deferred'),raw:'SECRET'}),expected('deferred'));
    assert.deepEqual(sanitizeGroupingReceipt({...expected('deferred'),actionCorrelated:true}),expected('unknown','unavailable','invalid-receipt'));
});

test('deadline fences a late existing-session resolution before command; one already-issued late response ignored',async()=>{
    let f=fixture(),finish;f.setExisting(new Promise(resolve=>{finish=resolve;}));
    let pending=readExistingGroupingReceipt({...f.args,timeoutMs:8});
    assert.deepEqual(await pending,expected('unknown','unavailable','read-timeout'));
    finish(f.session);await delay(10);assert.deepEqual(f.calls,[]);
    f=fixture();f.session.send=(...args)=>{f.calls.push(args);return new Promise(resolve=>{finish=resolve;});};
    pending=readExistingGroupingReceipt({...f.args,timeoutMs:8});
    assert.deepEqual(await pending,expected('unknown','unavailable','read-timeout'));assert.equal(f.calls.length,1);
    finish(result('deferred'));await delay(10);assert.equal(f.calls.length,1);
});

test('monotonic deadline rejects delayed event-loop completion before command and after response',async()=>{
    let f=fixture(),finish,tick=0;
    f.setExisting(new Promise(resolve=>{finish=resolve;}));
    let pending=readExistingGroupingReceipt({...f.args,timeoutMs:50,now:()=>tick});
    tick=51;finish(f.session);
    assert.deepEqual(await pending,expected('unknown','unavailable','read-timeout'));assert.deepEqual(f.calls,[]);
    f=fixture();tick=0;
    f.session.send=(...args)=>{f.calls.push(args);return new Promise(resolve=>{finish=resolve;});};
    pending=readExistingGroupingReceipt({...f.args,timeoutMs:50,now:()=>tick});
    await Promise.resolve();assert.equal(f.calls.length,1);tick=51;finish(result('deferred'));
    assert.deepEqual(await pending,expected('unknown','unavailable','read-timeout'));assert.equal(f.calls.length,1);
});

test('separate build receipt hashes exact regular paths and requires a unique opt-in marker',async()=>{
    const root=await mkdtemp(resolve(tmpdir(),'arcify-group-receipt-'));
    try{
        await writeFile(resolve(root,'manifest.json'),'{}');await mkdir(resolve(root,'assets'));
        await writeFile(resolve(root,'assets/a.js'),'ordinary');
        await assert.rejects(groupingDiagnosticBuildReceipt(root),/Require one explicit/);
        await writeFile(resolve(root,'assets/a.js'),'__arcifyGroupingDecisionReceiptV1');
        const initial=await groupingDiagnosticBuildReceipt(root);
        assert.deepEqual(initial,{diagnosticOnly:true,files:2,markerFile:'assets/a.js',sha256:initial.sha256});assert.match(initial.sha256,/^[a-f0-9]{64}$/);
        assert.deepEqual(await groupingDiagnosticBuildReceipt(root),initial);
        await writeFile(resolve(root,'manifest.json'),'{ }');assert.notEqual((await groupingDiagnosticBuildReceipt(root)).sha256,initial.sha256);
        await writeFile(resolve(root,'assets/b.js'),'__arcifyGroupingDecisionReceiptV1');
        await assert.rejects(groupingDiagnosticBuildReceipt(root),/Require one explicit/);
        await rm(resolve(root,'assets/b.js'));await symlink(resolve(root,'manifest.json'),resolve(root,'alias'));
        await assert.rejects(groupingDiagnosticBuildReceipt(root),/Non-regular/);
        const alias=resolve(root,'..',root.split('/').at(-1)+'-alias');
        await symlink(root,alias);
        try{await assert.rejects(groupingDiagnosticBuildReceipt(alias),/regular diagnostic distribution directory/);}
        finally{await rm(alias,{force:true});}
    }finally{await rm(root,{recursive:true,force:true});}
});

test('runner scopes diagnostic to explicit opt-in distinct build/report and exact case41 and case43 failures; no worker attachment path',()=>{
    const runner=readSourceText(new URL('../../scripts/paired-chrome-smoke.mjs',import.meta.url));
    const helper=readSourceText(new URL('../../scripts/paired-chrome-grouping-receipt.mjs',import.meta.url));
    const adapter=runner.slice(runner.indexOf('function readTodayMoveGroupingReceipt('),runner.indexOf('if (process.env.GITHUB_ACTIONS'));
    assert.match(adapter,/listTargets: \(\) => browser\.targets\(\)/);
    assert.match(adapter,/getExistingSession: target => networkTargets\.get\(target\)/);
    assert.match(adapter,/listAttachedSessions: \(\) => networkSessions/);
    assert.doesNotMatch(adapter,/\.send\(|createCDPSession|newPage|\.worker\(/);
    assert.match(runner,/ARCIFY_GROUPING_RECEIPT_DIAGNOSTIC === 'true'/);
    assert.match(runner,/groupingReceiptDiagnostic \? 'test-results\/paired-chrome-grouping-receipt-diagnostic'/);
    assert.match(runner,/browser\.installExtension\(distributionFor\('arcify'\)\)/);
    assert.match(runner,/browser\.installExtension\(distributionFor\('spotlight'\)\)/);
    assert.equal((runner.match(/path:\s*distributionFor\(name\)/g)||[]).length,3,'initial, reload and browser restart all keep exact expected path');
    assert.doesNotMatch(runner,/resolve\(name === 'arcify' \? ROOT : COMPANION/);
    assert.match(runner,/Require an exact reviewed diagnostic source SHA/);
    assert.match(runner,/Diagnostic distribution changed before installation/);
    assert.match(runner,/groupingReceiptDiagnosticBuild\.sha256, process\.env\.ARCIFY_GROUPING_RECEIPT_BUILD_SHA256/);
    const cases = [...runner.matchAll(/await step\(stepNames\[(\d+)\]/g)];
    const decisionCases = cases.flatMap((match, i) => {
        const callback = runner.slice(match.index, cases[i + 1]?.index ?? runner.length);
        const count = (callback.match(/groupingReceiptDiagnostic \? \{ readDecision: readTodayMoveGroupingReceipt \}/g) || []).length;
        return Array.from({ length: count }, () => Number(match[1]));
    });
    assert.deepEqual(decisionCases,[41,43], 'Only the exact two opt-in callbacks may request a failure receipt.');
    assert.equal((runner.match(/readDecision: readTodayMoveGroupingReceipt/g)||[]).length,2);
    assert.equal((helper.match(/session\.send\(/g)||[]).length,1);
    assert.doesNotMatch(helper,/createCDPSession\(|\.worker\(|chrome\.storage\.|Runtime\.enable['"]/);
});


test('the exact chosen installed path remains strict in ordinary, diagnostic, and companion expectations',()=>{
    const config={root:'/fixture/arcify',companion:'/fixture/spotlight'};
    const baseline=pairedExtensionDistribution('arcify',config);
    const diagnostic=pairedExtensionDistribution('arcify',{...config,diagnosticOnly:true});
    const companion=pairedExtensionDistribution('spotlight',{...config,diagnosticOnly:true});
    assert.equal(baseline,resolve(config.root,'dist'));
    assert.equal(diagnostic,resolve(config.root,'dist-grouping-receipt-diagnostic'));
    assert.equal(companion,pairedExtensionDistribution('spotlight',config));
    assert.throws(()=>pairedExtensionDistribution('unexpected',config));
    const entry={id:'a'.repeat(32),name:'Arcify',version:'5.1.0',enabled:true};
    for(const [actual,expected] of [[baseline,baseline],[diagnostic,diagnostic],[companion,companion]])
        assert.equal(findInstalledExtension([{...entry,path:actual}],{...entry,path:expected}).enabled,true);
    assert.throws(()=>findInstalledExtension([{...entry,path:baseline}],{...entry,path:diagnostic}),/path must remain unchanged/);
    assert.throws(()=>findInstalledExtension([{...entry,path:diagnostic}],{...entry,path:baseline}),/path must remain unchanged/);
});
