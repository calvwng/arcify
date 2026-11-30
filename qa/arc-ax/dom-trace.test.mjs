// This is a DOM/observer model executing the original baseline's renderer, NOT Chrome.
import assert from 'node:assert/strict';import test from 'node:test';import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';import {createHash} from 'node:crypto';
import {installTrace,finishTrace} from './baseline-bracket.mjs';
const src=process.env.ARC_AX_BASELINE,linked=process.env.ARC_AX_LINKEDOM;
if(!src || !linked)throw Error('Set exact baseline path and an installed LinkeDOM ESM entry');
const renderer=src+'/split-pin-presentation-ui.js';
const bytes=readFileSync(renderer);assert.equal(createHash('sha256').update(bytes).digest('hex'),'0ccb14412bc8af0fe2b92e0f4b26778ca2884c3a490966862e1081698b9e9d1e');
const {createSplitPinPresentationUI}=await import(pathToFileURL(renderer));
const {parseHTML,NodeFilter}=await import(pathToFileURL(linked));
test('actual baseline DOM renderer hides, clears and hides new incarnations; trace retains early samples and detaches',async()=>{
 const {window,document}=parseHTML('<html><body><div id="root"><div class="space active" data-space-id="s"><section data-tab-type="pinned"><div class="tab split-pin bookmark-only" data-bookmark-id="p" data-split-live="false"></div></section><section id="temp" data-tab-type="temporary"></section></div></div><dialog class="split-pin-recovery-dialog" open><button>Show this pair under the pin</button></dialog></body></html>');
 const ids=[11,12,13,14,15], hidden=[13,14], build=id=>{const e=document.createElement('div');e.className='tab';e.dataset.tabId=String(id);e.dataset.url='https://fixture.invalid/'+id;const t=document.createElement('span');t.textContent='page';e.append(t);return e;};
 const style=e=>({display:e.hasAttribute('data-split-presentation-hidden')?'none':'flex',visibility:'visible'});window.getComputedStyle=style;
 window.HTMLElement.prototype.getClientRects=function(){return style(this).display==='none'?[]:[{width:74,height:12}]};
 document.getElementById('temp').append(...ids.map(build));
 const globals={document,NodeFilter,MutationObserver:window.MutationObserver,getComputedStyle:style,requestAnimationFrame:()=>77,
   cancelAnimationFrame:()=>{},location:{href:'chrome-extension://fixture/sidebar.html'}};
 const saved=new Map(Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 const scope={windowId:1,spaceId:'s',bookmarkFolderId:'pins'};
 const proof={...scope,bookmarkId:'p',presentationToken:'aaaa',paneIds:hidden,paneUrls:hidden.map(id=>'https://fixture.invalid/'+id)};
 const ui=createSplitPinPresentationUI({document,root:document.getElementById('root'),getScope:()=>scope});
 try{
   for(const[k,v]of Object.entries(globals))Object.defineProperty(globalThis,k,{value:v,writable:true,configurable:true});
   const key=Symbol.for('arcify.qa.ax-baseline-v2'),label='Show this pair under the pin';
   const start=installTrace({ids,spaceId:'s',bookmarkId:'p',label});assert.equal(start.s.ownedHost,false);
   assert.deepEqual(start.s.rows.map(r=>r.id),ids);assert.throws(()=>installTrace({ids,spaceId:'s',bookmarkId:'p',label}),/already/);
   const btn=document.querySelector('dialog button');
   const ev=new window.Event('click',{bubbles:true});Object.defineProperty(ev,'isTrusted',{value:false});Object.defineProperty(ev,'button',{value:0});btn.dispatchEvent(ev);
   assert.equal(ui.render([proof]),true);let r=globalThis[key].read();assert.equal(r.gestures.length,1);assert.equal(r.gestures[0].trusted,false);assert(r.gestures[0].exact);
   assert.equal(r.s.ownedHost,true);assert.deepEqual(r.s.rows.filter(x=>x.display==='none').map(r=>r.id),hidden);
   const old=r.s.rows.map(x=>x.identity);
   ui.clear();r=globalThis[key].read();assert.equal(r.s.ownedHost,false);assert(r.s.rows.every(x=>x.box));assert.deepEqual(r.s.rows.map(x=>x.identity),old);
   const section=document.getElementById('temp');section.replaceChildren(...ids.map(build));r=globalThis[key].read();assert(r.s.rows.every((x,i)=>x.identity!==old[i]));
   assert.equal(ui.render([proof]),true);r=globalThis[key].read();assert(r.s.ownedHost);assert.deepEqual(r.s.rows.filter(x=>x.display==='none').map(r=>r.id),hidden);
   await new Promise(r=>setTimeout(r,0));const report=await finishTrace({evaluate:async f=>f()});
   assert(!globalThis[key]);assert(report.log.length>0);assert.equal(report.gestures.length,1);assert.equal(report.overflow,false);
   assert(report.log.some(e=>e.source==='mutation'&&e.changes.some(c=>c.op==='marker'||c.op==='removedNodes')));
 }finally{
   const key=Symbol.for('arcify.qa.ax-baseline-v2');globalThis[key]?.finish();ui.clear();for(const[k,v]of saved){if(v)Object.defineProperty(globalThis,k,v);else delete globalThis[k];}
 }
});
