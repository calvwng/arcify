import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { installSpaceCopyMenuEvidence, boundedSpaceCopyDiagnostic } from '../e2e/helpers/space-copy-menu-evidence.js';

function fixture() {
    const { document, window } = parseHTML('<html><body><div class="space active" data-space-id="source"></div><button id="origin">Origin</button><button id="newTabBtn">New Tab</button></body></html>');
    Object.defineProperties(document, { hasFocus:{value:()=>true}, visibilityState:{value:'visible'} });
    const context={document,MutationObserver:window.MutationObserver,performance,queueMicrotask};
    runInNewContext(`(${installSpaceCopyMenuEvidence.toString()})('#origin',Date.now()+1000)`,context);
    const origin=document.getElementById('origin');
    const dispatch=(type,key,shiftKey=false)=>{
        const e=new window.Event(type,{bubbles:true});Object.defineProperties(e,{isTrusted:{value:true},key:{value:key},shiftKey:{value:shiftKey}});
        origin.dispatchEvent(e);
    };
    const stop=()=>JSON.parse(JSON.stringify(context.__spaceCopyMenuEvidence.stop()));
    return {document,window,origin,dispatch,stop,context};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('passive receipt retains exact input and even a menu attached and removed in the same turn',async()=>{
    const f=fixture();f.dispatch('keydown','F2');f.dispatch('contextmenu');
    const surface=f.document.createElement('div');surface.className='space-context-menu';surface.setAttribute('aria-label','Space options: Fixture');
    const item=f.document.createElement('button');item.setAttribute('role','menuitem');item.setAttribute('data-action','copySavedSpaceMarkdown');item.textContent='Copy saved Space as Markdown';surface.append(item);
    f.document.body.append(surface);surface.remove();
    await tick();const r=f.stop();
    assert.equal(r.overflow,false);assert.equal(r.final.menu,null);
    assert.equal(r.records.filter(x=>x.type==='input').length,1);
    const input=r.records.find(x=>x.type==='input');assert.equal(input.event,'contextmenu');assert.equal(input.trusted,true);assert.equal(input.exact,true);assert.equal(input.activeSpaceId,'source');
    for(const type of ['menu-added','menu-removed'])assert.equal(r.records.find(x=>x.type===type).menu.items[0].action,'copySavedSpaceMarkdown');
    assert.equal(f.context.__spaceCopyMenuEvidence,undefined);
    assert.equal(f.origin.isConnected,true);
});
test('passive receipt is bounded, marks overflow, and stops listeners without changing origin or focus',async()=>{
    const f=fixture();for(let i=0;i<70;i++)f.dispatch('keydown','F10',true);
    await tick();const r=f.stop();assert.equal(r.records.length,64);assert.equal(r.overflow,true);
    assert.equal(r.records.some(x=>x.type==='input'&&x.event==='keydown'&&x.exact),true);
    assert.equal(r.final.originCount,1);assert.equal(r.final.focused,true);assert.equal(r.final.menu,null);
    f.dispatch('contextmenu');await tick();assert.equal(f.context.__spaceCopyMenuEvidence,undefined);
});

test('expired in-page setup refuses to register and bounded diagnostic failures do not throw',async()=>{
    const {document,window}=parseHTML('<html><body><button id="origin">Origin</button></body></html>');
    const context={document,MutationObserver:window.MutationObserver,performance,queueMicrotask};
    assert.equal(runInNewContext(`(${installSpaceCopyMenuEvidence.toString()})('#origin',Date.now()-1)`,context),false);
    assert.equal(context.__spaceCopyMenuEvidence,undefined);
    const failures=[];
    assert.equal(await boundedSpaceCopyDiagnostic(()=>new Promise(()=>{}),5,e=>failures.push(e.message)),undefined);
    assert.equal(await boundedSpaceCopyDiagnostic(()=>{throw Error('setup unavailable');},5,e=>failures.push(e.message)),undefined);
    assert.equal(await boundedSpaceCopyDiagnostic(()=>42,5),42);
    assert.equal(await boundedSpaceCopyDiagnostic(()=>{throw Error('diagnostic');},5,()=>{throw Error('reporter');}),undefined);
    assert.deepEqual(failures,['Diagnostic budget exceeded','setup unavailable']);
});
