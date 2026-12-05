import {useNativeHeaderViewport,readEmbeddedSettingsGeometry,embeddedControlReady} from './paired-chrome-little-arc-settings-refresh.mjs';
import assert from 'node:assert/strict';
import {writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
export async function exerciseDirectHandoff({flow,apiPage,ui,poll,read,trace,reset,source,fixture,spotlightId,checkpoint,readPage}) {
 const arm=process.env.ARCIFY_DIRECT_ARM, w=fixture.windowA,t=flow.record.tabId,c=flow.record.controllerTabId,sibling=source.tab.id;
 assert(['control','interrupt'].includes(arm));assert.notEqual(t,sibling);
 const output=path.resolve('test-results/direct-handoff');await mkdir(output,{recursive:true});const receipt={arm,product:process.env.PRODUCT,companion:process.env.ARCIFY_SPOTLIGHT_HEAD,qa:process.env.ARCIFY_TEST_HEAD,status:'running',steps:[]};
 const save=async(stage,obj={})=>{receipt.steps.push({stage,...obj});await writeFile(path.join(output,'receipt.json'),JSON.stringify(receipt,null,2));};
 const details=()=>apiPage.evaluate(()=>globalThis.__directWitness?.events||[]);
 try{
 await save('real launch',{page:t,controller:c,destination:w,sibling});
 await ui(flow.controller,'Opt in to direct placement through trusted Little Arc settings',async()=>{
   if(!await flow.controller.$eval('#more-settings',el=>el.open))await flow.controller.click('#more-settings summary');
   assert.equal(await flow.controller.$eval('#direct-mode',el=>el.checked),false);
   await flow.controller.click('#direct-mode');await flow.controller.waitForFunction(()=>document.querySelector('#direct-mode-status').textContent.includes('Direct placement enabled'));
 });
 await save('settings enabled');await useNativeHeaderViewport({first:flow,raw:read,poll,checkpoint,ui});
 const frame=await poll(()=>flow.page.frames().filter(x=>x.url()==='chrome-extension://'+spotlightId+'/little-arc-header.html'),v=>v.length===1,'real paired header').then(x=>x[0]);
 const view=()=>frame.evaluate(()=>({selected:document.querySelector('#space').value,w:document.querySelector('#window').value,label:document.querySelector('#review').textContent,disabled:document.querySelector('#review').disabled,status:document.querySelector('#status').textContent,menu:document.querySelector('#space-picker').hidden,more:document.querySelector('#advanced').hidden}));
 const ready=async sel=>{let last,prev;await poll(async()=>{last=await readEmbeddedSettingsGeometry(frame,sel);return last},v=>{const sig=JSON.stringify(v),stable=sig===prev;prev=sig;return stable&&embeddedControlReady(v)},'visible stable header control '+sel);};
 const state=async stage=>save(stage,{view:await view(),actions:(await trace()).filter(e=>e.type==='external'&&e.data.message.type==='arcify-little-arc-header-v1').map(e=>e.data.message.action)});
 await ui(flow.page,'Select the destination on the real Little Arc header',async()=>{
  await state('initial header');
  if(await frame.$eval('#expanded',el=>el.hidden)){await ready('#reopen');await frame.click('#reopen');}
  if((await view()).more){await ready('#more');await frame.click('#more');}
  const reads=() => trace().then(events=>events.filter(e=>e.type==='external'&&['inspect','inspectSpaceIcons'].includes(e.data.message.action)).length);
  const before=await reads();await ready('#refresh');await frame.click('#refresh');
  await poll(reads,n=>n>before,'a new genuine header choices request after enabling direct mode');await state('after header refresh');
  if((await view()).selected!==fixture.spaces.work){
   const name=(await read()).spaces.find(s=>s.id===fixture.spaces.work)?.name;assert(name);await ready('#space-menu-toggle');await frame.click('#space-menu-toggle');await frame.waitForFunction(()=>!document.querySelector('#space-picker').hidden);
   const ids=await frame.evaluate(name=>[...document.querySelectorAll('#space-results [role=option]')].filter(el=>el.querySelector('[id$="-label"]')?.textContent===name).map(el=>el.id),name);
   assert.equal(ids.length,1);assert.match(ids[0],/^space-option-\d+$/);await frame.click('#'+ids[0]);
  }
  await state('selected header');let last;try{await poll(async()=>last=await view(),v=>v.label.startsWith('Open in ')&&!v.disabled&&v.selected===fixture.spaces.work&&v.w===String(w),'direct destination label and confirmed IDs',5000);}catch(error){await save('unready label',{last});throw error;}
  await ready('#review');
 });
 const draft=await flow.page.evaluate(readPage);assert(draft.sameDocument&&draft.value&&draft.notes);
 await reset();
 await apiPage.evaluate(({t,c,w,sibling,interrupt})=>{
   const events=[];let attached=false,attempted=false;const note=(type,data={})=>events.push({type,seq:events.length,...data});
   const attach=(id,info)=>{if(id===t&&info.newWindowId===w){attached=true;note('moved');}};
   const remove=id=>{if(id===c)note('controllerRemoved');if(id===t)note('pageRemoved');};
   const active=({tabId,windowId})=>{if(windowId===w&&(tabId===sibling||tabId===t))note('active',{tabId});};
   const focus=id=>{if(!attached||id!==w)return;note('destinationFocused');if(!interrupt||attempted)return;attempted=true;note('requestedCompetingSelection');chrome.tabs.update(sibling,{active:true}).then(tab=>note('selectionReturned',{id:tab.id}),err=>note('selectionError',{error:String(err)}));};
   chrome.tabs.onAttached.addListener(attach);chrome.tabs.onRemoved.addListener(remove);chrome.tabs.onActivated.addListener(active);chrome.windows.onFocusChanged.addListener(focus);
   globalThis.__directWitness={events,stop(){chrome.tabs.onAttached.removeListener(attach);chrome.tabs.onRemoved.removeListener(remove);chrome.tabs.onActivated.removeListener(active);chrome.windows.onFocusChanged.removeListener(focus);}};
 },{t,c,w,sibling,interrupt:arm==='interrupt'});
 await save('armed');
 await ui(flow.page,'One trusted Open in Space click',async()=>{
   // The ordinary refresh invalidates the broker's prior presentation; the content host reports its fresh
   // live presentation every 500ms. Wait through two visible reports, rather than clicking before
   // native header readiness can propagate. Do not read or mutate broker state or replay an action.
   const stableUntil=Date.now()+1100;
   do {await ready('#review');assert(await flow.page.evaluate(()=>document.visibilityState==='visible'&&document.hasFocus()),'source must stay visible and focused while presentation settles');if(Date.now()<stableUntil)await new Promise(r=>setTimeout(r,100));}while(Date.now()<stableUntil);
   await ready('#review');await frame.$eval('#review',el=>el.addEventListener('click',e=>{window.__directPress={trusted:e.isTrusted,label:el.textContent};},{capture:true,once:true}));assert.match(await frame.$eval('#review',el=>el.textContent),/^Open in /);await frame.click('#review');
 });
 try{await poll(()=>apiPage.evaluate(async({t,w})=>(await chrome.tabs.get(t)).windowId===w,{t,w}),Boolean,'same page attached to selected window');}catch(e){const observed={click:await frame.evaluate(()=>window.__directPress||null).catch(()=>null),header:await view().catch(()=>null),messages:(await trace()).filter(x=>x.type==='external').map(x=>({action:x.data?.message?.action,outcome:x.data?.response?.status||x.data?.response?.code})),page:await apiPage.evaluate(async id=>{const z=await chrome.tabs.get(id);return {windowId:z.windowId,active:z.active};},t),native:await details()};await save('placement did not attach',observed);console.log('MISSED_PLACEMENT '+JSON.stringify(observed));throw e;}
 // Observe only; no replay even when the race is missed or the outcome is ambiguous.
 await new Promise(done=>setTimeout(done,1200));
 const after=await read(), events=await trace(), native=await details(), afterDraft=await flow.page.evaluate(readPage);
 const owners=after.spaces.flatMap(s=>(s.temporaryTabs||[]).filter(id=>id===t).map(()=>s.id));
 const controller=after.tabs.find(x=>x.id===c),tab=after.tabs.find(x=>x.id===t);
 const direct=events.filter(e=>e.type==='external'&&e.data?.message?.type==='arcify-little-arc-header-v1').map(e=>e.data.message.action);
 const summary={native,owners,exactPage:tab?.id===t&&tab?.windowId===w,controllerRetained:!!controller,originalController:controller?.windowId===flow.record.windowId,sameDocument:afterDraft.documentId===draft.documentId&&afterDraft.timeOrigin===draft.timeOrigin&&afterDraft.sameDocument&&afterDraft.value===draft.value&&afterDraft.notes===draft.notes,direct};
 await save('observed outcome',summary);
 assert(summary.exactPage&&summary.sameDocument);assert.deepEqual(owners,[fixture.spaces.work]);assert.equal(native.filter(e=>e.type==='moved').length,1);assert(!native.some(e=>e.type==='pageRemoved'));assert.equal(direct.filter(x=>x==='directPlace').length,1,'exactly one real direct placement request');
 if(arm==='control'){assert(!controller,'uninterrupted control must close controller');assert.equal(native.filter(e=>e.type==='controllerRemoved').length,1);assert(tab.active);}
 else{
 const f=native.findIndex(e=>e.type==='destinationFocused'), s=native.findIndex(e=>e.type==='active'&&e.tabId===sibling&&e.seq>f), d=native.findIndex(e=>e.type==='controllerRemoved');
 assert(f>=0&&s>f&&(d===-1||s<d),'interruption did not occur in time; inconclusive, not pass');assert.equal(after.tabs.find(x=>x.id===sibling)?.active,true);assert(summary.originalController,'original controller must survive the observed interruption');
 }
 receipt.status='passed';await save('final');await checkpoint('direct-handed-off',{arm,summary});return receipt;
 }catch(err){receipt.status='failed';await save('failed',{message:err.message,native:await details().catch(()=>[])});throw err;}finally{await apiPage.evaluate(()=>globalThis.__directWitness?.stop()).catch(()=>{});}
}