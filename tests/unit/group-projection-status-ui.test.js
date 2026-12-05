import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { readFileSync } from 'node:fs';
import { mountGroupProjectionStatus } from '../../group-projection-status-ui.js';

function setup(sendMessage, timeoutMs=1000) {
    const {document}=parseHTML(readFileSync(new URL('../../options.html',import.meta.url),'utf8'));
    const button=document.getElementById('grouping-status-check'),output=document.getElementById('grouping-status-result');
    let click, changed, calls=0;
    button.addEventListener=(name,fn)=>{if(name==='click')click=fn;};
    const api={runtime:{sendMessage:async req=>{calls++;assert.deepEqual(req,{type:'arcifyWindowGroupingStatus'});return sendMessage();}},
        storage:{onChanged:{addListener:fn=>changed=fn,removeListener:()=>{}}}};
    const dispose=mountGroupProjectionStatus(document,api,{timeoutMs});
    return {button,output,dispose,hide:()=>{Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true});document.dispatchEvent(new document.defaultView.Event('visibilitychange'));},get calls(){return calls;},click:(trusted=true)=>click({isTrusted:trusted}),
        change:()=>changed({syncTabGroups:{}},'sync')};
}
test('ships a quiet, explicit, read-only check in Options > Recovery status',async()=>{
    let answer={status:'deferred'};
    const f=setup(()=>answer);assert.equal(f.calls,0);assert.equal(f.output.textContent,'');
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
