import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { readFileSync } from 'node:fs';
import { mountGroupProjectionStatus } from '../../group-projection-status-ui.js';

function setup(sendMessage, timeoutMs=1000, getCurrent=tab=>({...tab})) {
    const {document}=parseHTML(readFileSync(new URL('../../options.html',import.meta.url),'utf8'));
    const button=document.getElementById('grouping-status-check'),output=document.getElementById('grouping-status-result');
    let click, changed, calls=0, contextReads=0;
    const signal=()=>{ const listeners=new Set(); return {
        addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn),
        fire:id=>listeners.forEach(fn=>fn(id)),get size(){return listeners.size;}
    };};
    const detached=signal(),attached=signal(),tab={id:27,windowId:1,incognito:false};
    button.addEventListener=(name,fn)=>{if(name==='click')click=fn;};
    const api={runtime:{sendMessage:async req=>{calls++;assert.deepEqual(req,{type:'arcifyWindowGroupingStatus'});return sendMessage();}},
        tabs:{getCurrent:async()=>{contextReads++;return getCurrent(tab,contextReads);},onDetached:detached,onAttached:attached},
        storage:{onChanged:{addListener:fn=>changed=fn,removeListener:()=>{}}}};
    const dispose=mountGroupProjectionStatus(document,api,{timeoutMs});
    return {button,output,dispose,document,tab,detached,attached,get contextReads(){return contextReads;},hide:()=>{Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true});document.dispatchEvent(new document.defaultView.Event('visibilitychange'));},get calls(){return calls;},click:(trusted=true)=>click({isTrusted:trusted}),
        change:()=>changed({syncTabGroups:{}},'sync')};
}
test('places the quiet, explicit check directly under the Chrome group sync setting',async()=>{
    let answer={status:'deferred'};
    const f=setup(()=>answer);assert.equal(f.calls,0);assert.equal(f.contextReads,0);
    const setting=f.document.getElementById('syncTabGroups');
    assert.equal(f.button.closest('section').getAttribute('aria-labelledby'),setting.closest('section').getAttribute('aria-labelledby'));
    assert.equal(f.button.closest('section').querySelectorAll('#grouping-status-check').length,1);
    assert.equal(f.button.getAttribute('aria-describedby'),'grouping-status-description');assert.equal(f.output.textContent,'');
    assert.equal(f.button.textContent,'Check grouping status');assert.equal(f.button.type,'button');
    assert.equal(f.output.getAttribute('role'),'status');await f.click(false);assert.equal(f.calls,0);
    await f.click();assert.match(f.output.textContent,/last grouping pass/);assert.match(f.output.textContent,/Spaces/);
    for(const [status,pattern] of [['not-deferred',/does not verify/],['unknown',/No completed/],['off',/is off/]]){
        answer={status};await f.click();assert.match(f.output.textContent,pattern);
    }
    answer={status:'deferred',url:'https://sensitive.fixture/'};await f.click();assert.match(f.output.textContent,/unavailable/);
    assert(!f.output.textContent.includes('fixture'));f.change();assert.equal(f.output.textContent,'');f.dispose();
});
test('ignores stale replies after toggle/hide/disposal, repeat clicks and timeout',async()=>{
    let reply;const f=setup(()=>new Promise(r=>reply=r),20);
    const pending=f.click();await f.click();assert.equal(f.calls,1);assert(f.button.disabled);
    f.change();reply({status:'deferred'});await pending;assert.equal(f.output.textContent,'');
    const hidden=f.click();f.hide();reply({status:'deferred'});await hidden;assert.equal(f.output.textContent,'');
    const timed=f.click();await new Promise(r=>setTimeout(r,35));assert.equal(f.button.disabled,false);
    reply({status:'deferred'});await timed;assert.match(f.output.textContent,/unavailable/);
    const last=f.click();f.dispose();reply({status:'deferred'});await last;assert.equal(f.output.textContent,'');
});

test('a visible Options tab clears the old window result and a pending reply only on its own transfer',async()=>{
    let status='deferred', pending=null;
    const f=setup(()=>pending?pending():{status});
    await f.click();assert.match(f.output.textContent,/paused Space-to-Chrome grouping/);
    const reads=f.contextReads;
    f.detached.fire(99);f.attached.fire(99);
    assert.match(f.output.textContent,/paused Space-to-Chrome grouping/);assert.equal(f.contextReads,reads);
    f.detached.fire(f.tab.id);f.tab.windowId=2;f.attached.fire(f.tab.id);
    assert.equal(f.output.textContent,'');assert.equal(f.calls,1);assert.equal(f.contextReads,reads);
    let started,reply;const sending=new Promise(r=>{started=r;});
    pending=()=>new Promise(r=>{reply=r;started();});const old=f.click();await sending;
    f.detached.fire(f.tab.id);f.tab.windowId=3;f.attached.fire(f.tab.id);
    pending=null;status='not-deferred';await f.click();assert.equal(f.calls,3);
    reply({status:'deferred'});await old;assert.match(f.output.textContent,/was not paused/);
    f.dispose();assert.equal(f.detached.size,0);assert.equal(f.attached.size,0);
});
test('a changed window between request and render drops the response, even before a transfer event arrives',async()=>{
    const f=setup(()=>{f.tab.windowId=8;return {status:'deferred'};});
    await f.click();assert.equal(f.calls,1);assert.equal(f.output.textContent,'');assert.equal(f.button.disabled,false);
    f.dispose();
});

for(const transfer of ['own','unidentified other']) test('first check fails closed on '+transfer+' transfer while its own tab ID is still unknown',async()=>{
    let release;const f=setup(()=>({status:'deferred'}),1000,(tab,index)=>
        index===1?new Promise(r=>{release=()=>r({...tab});}):{...tab});
    const first=f.click();
    const moved=transfer==='own'?f.tab.id:99;
    f.detached.fire(moved);if(moved===f.tab.id)f.tab.windowId=2;f.attached.fire(moved);
    release();await first;
    assert.equal(f.calls,0);assert.equal(f.output.textContent,'');
    await f.click();assert.match(f.output.textContent,/paused Space-to-Chrome grouping/);assert.equal(f.calls,1);
    f.detached.fire(99);f.attached.fire(99);assert.match(f.output.textContent,/paused Space-to-Chrome grouping/);
    f.dispose();
});
