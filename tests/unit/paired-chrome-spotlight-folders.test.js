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
function browseDriver(t, { duringFrame, beforePoint, duringClick, receive = 'ok' } = {}) {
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
    let row=add(), inputs=0, reads=0, frames=0;const listeners=new Map();
    const replace=()=>{row.remove();row=add();};
    const globals={document,requestAnimationFrame:fn=>{duringFrame?.(++frames,replace);fn();}};
    for(const [k,v] of Object.entries(globals)) {const descriptor=Object.getOwnPropertyDescriptor(globalThis,k);
        Object.defineProperty(globalThis,k,{value:v,configurable:true});t.after(()=>descriptor?Object.defineProperty(globalThis,k,descriptor):delete globalThis[k]);}
    Object.defineProperty(document,'visibilityState',{value:'visible'});document.hasFocus=()=>true;
    document.querySelector('input').value=expected.query;document.elementFromPoint=()=>row.firstElementChild;
    document.addEventListener=(k,v)=>listeners.set(k,v);document.removeEventListener=(k,v)=>{if(listeners.get(k)===v)listeners.delete(k);};
    const page={waitForFunction:async(fn,opts,args)=>{
        for(let attempt=0;attempt<6;attempt++){reads++;const proof=await fn(args);
            if(proof){assert.equal(listeners.size,0,'Passive readiness samples must not arm any listener');return {evaluate:async evaluate=>{if(beforePoint){const once=beforePoint;beforePoint=null;once(replace);}return evaluate(proof);},dispose:async()=>{}};}}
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
    return {page,expected,add,get row(){return row;},get inputs(){return inputs;},get reads(){return reads;},listeners};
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
    ['replacement immediately before arming',{beforePoint:replace=>replace()},0],['replacement during input',{duringClick:replace=>replace()},1],
    ...['miss','twice','untrusted','throw'].map(receive=>[receive+' input',{receive},1])
]) test('fails closed on '+name+' without replaying the pointer',async t=>{
    const f=browseDriver(t,settings);await assert.rejects(clickFolderBrowseOnce(f.page,f.expected));assert.equal(f.inputs,count);assert.equal(f.listeners.size,0);
});
