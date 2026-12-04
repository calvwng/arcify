/** Isolated diagnostic on a disposable runner. No product hooks, Attach, storage writes, or input retries. */
import assert from 'node:assert/strict';
export async function exerciseNativeColdLinkTail({cold,apiPage,openNativeSidebar,ui,poll,record}){
 const c=cold.characterization, roles=c.roles;
 assert(c.allThreeObserved && c.nativePairPresent,'Missing independent originals or restored native pair: do not test candidates by URL.');
 const ids=['left','right'].map(k=>roles[k].newTabId), unrelated=roles.unrelated.newTabId;
 const exact={bookmarkId:cold.pin.bookmarkId,spaceId:cold.targetWindow.spaceId,windowId:roles.left.windowId};
 const host=await openNativeSidebar(exact), page=host.page;
 const readNative=()=>apiPage.evaluate(async({bookmarkId,windowId,spaceId})=>{
  const {spaces,splitPinsV1,savedSplitRecipesV1}=await chrome.storage.local.get(['spaces','splitPinsV1','savedSplitRecipesV1']);
  const session=await chrome.storage.session.get(['splitPinInstancesV1','splitPinFocusLinksV1','activeSpaces']);
  const tabProps=t=>Object.fromEntries(['id','windowId','url','index','groupId','splitViewId','active','pinned','incognito','status','title'].map(k=>[k,t[k]]));
  const entries=k=>Object.values(session[k]||{}).filter(v=>v.bookmarkId===bookmarkId);
  return {tabs:(await chrome.tabs.query({})).map(tabProps),strong:entries('splitPinInstancesV1'),linked:entries('splitPinFocusLinksV1'),scope:session.activeSpaces?.[windowId],today:spaces.find(s=>s.id===spaceId)?.temporaryTabs,saved:splitPinsV1?.pins?.find(p=>p.bookmarkId===bookmarkId),recipes:savedSplitRecipesV1,bookmark:(await chrome.bookmarks.get(bookmarkId))[0]};
 },exact);
 const selector='.space.active .split-pin[data-bookmark-id="'+exact.bookmarkId+'"]';
 const readUi=()=>page.evaluate(({selector,ids})=>{
  const pin=document.querySelector(selector); const visible=el=>!!el?.isConnected&&el.getClientRects().length>0;
  const rows=[...document.querySelectorAll('.space.active [data-tab-type="temporary"] .tab[data-tab-id]')].filter(visible);
  return {pinCount:document.querySelectorAll(selector).length,visible:visible(pin),live:pin?.dataset.splitLive,busy:pin?.dataset.splitBusy,current:pin?.getAttribute('aria-current')||null,todayOriginals:ids.filter(id=>rows.some(r=>Number(r.dataset.tabId)===id)),visibleTodayIds:rows.map(r=>Number(r.dataset.tabId)),notice:document.querySelector('#favoritesDropStatus')?.textContent?.trim()||''};
 },{selector,ids});
 const evidence={closeSelection:cold.closeSelection,priorPids:[cold.restart.original.pid,cold.restart.restarted.pid],roleMapping:roles,associationCountOnColdBoot:c.productAssociationCount,rowsAtBootUnobservedUntilPanelOpened:true,uiClicks:[],status:'measuring'};
 try {
  assert.equal(host.evidence.context.contextType,'SIDE_PANEL');assert.equal(host.evidence.hosting.tab,null);assert.equal(host.evidence.hosting.windowId,exact.windowId);
  await page.waitForSelector(selector,{visible:true});
  await poll(readUi,v=>v.visible&&v.pinCount===1&&v.busy!=='true','unique settled pin');
  evidence.before=await readNative();evidence.beforeUi=await readUi();await record(evidence);
  assert.equal(evidence.before.scope,exact.spaceId);
  const stable = (state) => {
   assert.deepEqual(state.tabs.map(t=>t.id),evidence.before.tabs.map(t=>t.id), 'No tab may be created, removed or reordered');
   for(const id of [...ids,unrelated]){const a=evidence.before.tabs.find(t=>t.id===id), b=state.tabs.find(t=>t.id===id);
    for(const k of ['id','windowId','url','index','groupId','splitViewId','pinned','incognito'])assert.deepEqual(b[k],a[k]);}
   assert.deepEqual(state.today,evidence.before.today); assert.deepEqual(state.strong,[]);
   assert.deepEqual(state.saved,evidence.before.saved);assert.deepEqual(state.recipes,evidence.before.recipes);
   for(const k of ['id','parentId','url','title'])assert.deepEqual(state.bookmark[k],evidence.before.bookmark[k]);
  };
  assert.deepEqual(evidence.before.strong,[]);assert.deepEqual(evidence.before.linked,[]);
  assert.deepEqual([...evidence.beforeUi.todayOriginals].sort(),[...ids].sort()); assert(!ids.includes(unrelated));
  const modal='.split-pin-recovery-dialog[open]', title=selector+' .tab-title-display';
  if(process.env.ARCIFY_GUARD_CONTROL==='closed'){
   // Fixture setup only in disposable runner: close just the marker-proved originals.
   // Never identify a close target by URL, index, last session ID, or outstanding link.
   const closeProof=await apiPage.evaluate(async({ids,roles,url,windowId})=>{
    const all=await chrome.tabs.query({});
    const targets=ids.map(id=>all.find(t=>t.id===id));const s=targets[0]?.splitViewId;
    if(!Number.isInteger(s)||s<0||all.filter(t=>t.windowId===windowId&&t.splitViewId===s).length!==2 ||
       !targets.every((t,i)=>t&&t.windowId===windowId&&t.splitViewId===s&&t.url===url&&t.title==='Split right '+roles[i].documentId))throw Error('Disposable original pair no longer uniquely proved.');
    await chrome.tabs.remove(ids);return ids;
   },{ids,roles:[roles.left,roles.right],url:cold.url,windowId:exact.windowId});
   assert.deepEqual(closeProof,ids);
   const base=await poll(readNative,s=>!s.tabs.some(t=>ids.includes(t.id))&&s.today.every(id=>!ids.includes(id)),'both original panes gone from native inventory and Today');
   assert.deepEqual(base.strong,[]);assert.deepEqual(base.linked,[]);
   assert.equal(base.tabs.filter(t=>t.url===cold.url).length,1);assert.equal(base.tabs.find(t=>t.url===cold.url).id,unrelated);
   await poll(readUi,v=>v.visible&&v.pinCount===1&&v.busy!=='true'&&v.live!=='true','settled genuinely closed pin');
   await page.evaluate(selector=>{globalThis.__closedInput=[];document.addEventListener('click',e=>{if(e.target.closest(selector))globalThis.__closedInput.push(e.isTrusted);},true);globalThis.__closedPrompts=[];new MutationObserver(records=>{for(const r of records)for(const n of r.addedNodes)if(n.nodeType===1&&(n.matches('dialog.split-pin-recovery-dialog')||n.querySelector('dialog.split-pin-recovery-dialog')))globalThis.__closedPrompts.push(true);}).observe(document.body,{childList:true,subtree:true});},selector);
   await ui(page,'One ordinary click on a genuinely closed saved split',()=>page.click(title));
   const restored=await poll(readNative,s=>s.tabs.length===base.tabs.length+2&&s.strong.length===1&&s.strong[0].tabIds?.length===2&&s.tabs.filter(t=>s.strong[0].tabIds.includes(t.id)&&t.url===cold.url&&t.splitViewId>=0).length===2,'one fresh, strongly bound native split from one click');
   const fresh=restored.tabs.filter(t=>!base.tabs.some(b=>b.id===t.id)).sort((a,b)=>a.index-b.index);
   assert.equal(fresh.length,2);assert(fresh.every(t=>t.windowId===exact.windowId&&!t.pinned&&!t.incognito&&t.splitViewId===fresh[0].splitViewId&&t.url===cold.url&&t.id!==unrelated&&!ids.includes(t.id)));
   assert.equal(fresh[1].index,fresh[0].index+1);
   assert.deepEqual(restored.tabs.filter(t=>t.windowId===exact.windowId&&t.splitViewId===fresh[0].splitViewId).map(t=>t.id).sort(),fresh.map(t=>t.id).sort());
   assert.deepEqual([...restored.strong[0].tabIds].sort(),fresh.map(t=>t.id).sort());assert.deepEqual(restored.linked,[]);
   for(const b of base.tabs){const t=restored.tabs.find(t=>t.id===b.id);assert(t);for(const k of ['id','windowId','url','groupId','splitViewId','pinned','incognito'])assert.deepEqual(t[k],b[k]);}
   assert.deepEqual(restored.saved,base.saved);assert.deepEqual(restored.recipes,base.recipes);
   for(const k of ['id','parentId','url','title'])assert.deepEqual(restored.bookmark[k],base.bookmark[k]);
   const input=await page.evaluate(()=>({clicks:globalThis.__closedInput,dialogs:globalThis.__closedPrompts}));assert.deepEqual(input,{clicks:[true],dialogs:[]});
   evidence.closedControl={closedExactOriginals:ids,decoy:unrelated,base,after:restored,newIds:fresh.map(t=>t.id),input};evidence.status='completed';evidence.genuineClosedControlPassed=true;await record(evidence);console.log('SPLIT_GENUINELY_CLOSED',JSON.stringify({before:base.tabs.length,after:restored.tabs.length,newIds:fresh.map(t=>t.id),input}));return;
  }
  await page.evaluate(({selector,modal})=>{globalThis.__guardClicks=[];document.addEventListener('click',e=>{
   if(e.target.closest(selector))globalThis.__guardClicks.push([e.isTrusted,'pin']);
   else if(e.target.closest(modal+' button'))globalThis.__guardClicks.push([e.isTrusted,e.target.textContent]);
  },true);},{selector,modal});
  const review=async()=>{await ui(page,'Click ordinary saved pin to review',()=>page.click(title));
   await page.waitForSelector(modal,{visible:true});
   const details=await page.$eval(modal,el=>({title:el.querySelector('h2')?.textContent,text:el.querySelector('#splitFocusPairDescription')?.textContent,choices:[...el.querySelectorAll('button')].map(b=>[b.textContent,b.disabled]),initial:document.activeElement?.textContent}));
   assert.equal(details.title,'Open saved Split View');assert.deepEqual(details.choices,[['Focus existing',false],['Open new',false],['Cancel',false]]);assert.equal(details.initial,'Cancel');
   for(const id of ids)assert(details.text.includes('Tab '+id+' ·'));assert(!details.text.includes('Tab '+unrelated+' ·'));
   const beforeAction=await readNative();stable(beforeAction);assert.deepEqual(beforeAction.linked,[]);return details;
  };
  evidence.firstReview=await review();
  await ui(page,'Dismiss review using Escape',()=>page.keyboard.press('Escape'));
  await page.waitForFunction(sel=>!document.querySelector(sel),{},modal);evidence.afterCancel=await readNative();
  stable(evidence.afterCancel);assert.deepEqual(evidence.afterCancel.linked,[]);
  evidence.secondReview=await review();
  if(process.env.ARCIFY_GUARD_CONTROL==='explicit-open'){
   await ui(page,'Explicitly open two new panes from the restored saved pin',()=>page.click(modal+' button[data-action="openNewSplit"]'));
   await page.waitForFunction(sel=>!document.querySelector(sel),{},modal);
   const after=await poll(readNative,state=>state.tabs.length===evidence.before.tabs.length+2&&state.strong.length===1&&
    state.strong[0].tabIds?.length===2&&state.strong[0].tabIds.every(id=>state.tabs.some(t=>t.id===id&&t.splitViewId>=0&&t.url===cold.url)),
    'one explicit fresh pair beside the preserved original split');
   const priorIds=new Set(evidence.before.tabs.map(t=>t.id));
   const fresh=after.tabs.filter(t=>!priorIds.has(t.id)).sort((a,b)=>a.index-b.index);
   assert.equal(fresh.length,2);
   assert(fresh.every(t=>t.windowId===exact.windowId&&!t.pinned&&!t.incognito&&t.splitViewId===fresh[0].splitViewId&&t.url===cold.url));
   assert.equal(fresh[1].index,fresh[0].index+1);
   assert.deepEqual(after.tabs.filter(t=>t.windowId===exact.windowId&&t.splitViewId===fresh[0].splitViewId).map(t=>t.id).sort(),fresh.map(t=>t.id).sort());
   assert.deepEqual([...after.strong[0].tabIds].sort(),fresh.map(t=>t.id).sort());
   assert.deepEqual(after.linked,[]);
   for(const prior of evidence.before.tabs){
    const live=after.tabs.find(t=>t.id===prior.id);assert(live,'Explicit open must preserve every existing tab');
    for(const k of ['id','windowId','url','groupId','splitViewId','pinned','incognito'])
     assert.deepEqual(live[k],prior[k],'Explicit open must preserve old '+k);
   }
   // Saved-split tabs intentionally stay in the underlying Today model.
   // The scoped strong pin, not deletion from the model, hides its pair of rows.
   assert([...ids,...fresh.map(t=>t.id)].every(id=>after.today.includes(id)));
   const pairedUi=await poll(readUi,v=>v.visible&&v.live==='true'&&
    ids.every(id=>v.visibleTodayIds.includes(id))&&!fresh.some(t=>v.visibleTodayIds.includes(t.id)),
    'only the bound fresh split rows fold under the live saved pin');
   assert.deepEqual([...pairedUi.todayOriginals].sort(),[...ids].sort());
   assert.deepEqual(after.saved,evidence.before.saved);assert.deepEqual(after.recipes,evidence.before.recipes);
   for(const k of ['id','parentId','url','title'])assert.deepEqual(after.bookmark[k],evidence.before.bookmark[k]);
   const initialInput=await page.evaluate(()=>globalThis.__guardClicks);
   assert.deepEqual(initialInput,[[true,'pin'],[true,'pin'],[true,'Open new']]);
   evidence.explicitOpen={after,pairedUi,fresh:fresh.map(t=>t.id),originals:ids,decoy:unrelated,initialInput};
   await record(evidence);
   await poll(readUi,v=>v.visible&&v.pinCount===1&&v.busy!=='true'&&v.live==='true','pin now bound to the new exact pair');
   // Move focus back to a marker-proved original first; a repeat must
   // actually activate one of the new panes, not merely leave it active.
   await apiPage.evaluate(async id=>{await chrome.tabs.update(id,{active:true});},ids[0]);
   await poll(readNative,state=>state.tabs.find(t=>t.id===ids[0])?.active===true,'old pane selected before the repeat');
   await ui(page,'Ordinary click focuses the new bound split instead of opening a third pair',()=>page.click(title));
   const repeat=await poll(readNative,state=>state.tabs.length===after.tabs.length&&state.strong.length===1&&
    state.strong[0].tabIds?.some(id=>state.tabs.find(t=>t.id===id)?.active===true),'repeat click keeps one new pair and focuses it');
   assert.deepEqual(repeat.tabs.map(t=>t.id).sort(),after.tabs.map(t=>t.id).sort());
   assert.deepEqual(repeat.strong,after.strong);assert.deepEqual(repeat.linked,[]);
   const delivered=await page.evaluate(()=>globalThis.__guardClicks);
   assert.deepEqual(delivered,[[true,'pin'],[true,'pin'],[true,'Open new'],[true,'pin']]);
   await page.waitForFunction(sel=>!document.querySelector(sel),{},modal);
   evidence.explicitOpen={...evidence.explicitOpen,repeat,delivered};evidence.status='completed';evidence.explicitOpenControlPassed=true;
   await record(evidence);
   console.log('SPLIT_EXPLICIT_OPEN',JSON.stringify({role:cold.closeSelection.role,pids:evidence.priorPids,
    baseline:evidence.before.tabs.length,after:after.tabs.length,afterRepeat:repeat.tabs.length,originals:ids,decoy:unrelated,didNotAutoLink:true,input:delivered}));return;
  }
  const focus=modal+' button[aria-describedby="splitFocusPairDescription"]';
  await ui(page,'Explicitly focus the displayed exact pair once',()=>page.click(focus));
  evidence.after=await poll(readNative,state=>state.linked.length===1&&state.linked[0].phase==='linked'&&state.tabs.find(t=>t.id===ids[0])?.active===true,'advisory exact focus after a single choice');
  stable(evidence.after);assert.deepEqual(evidence.after.linked[0].entries.map(e=>e.tabId),ids);assert(!evidence.after.tabs.find(t=>t.id===unrelated).active);
  evidence.afterUi=await readUi();assert.deepEqual([...evidence.afterUi.todayOriginals].sort(),[...ids].sort());
  evidence.uiClicks=await page.evaluate(()=>globalThis.__guardClicks);assert.deepEqual(evidence.uiClicks,[[true,'pin'],[true,'pin'],[true,'Focus existing']]);
  evidence.status='completed';evidence.desiredDuplicateGuardPassed=true;await record(evidence);
  console.log('SPLIT_COLD_GUARD',JSON.stringify({role:cold.closeSelection.role,browser:cold.chromeVersion,pids:evidence.priorPids,beforeCount:evidence.before.tabs.length,afterCount:evidence.after.tabs.length,ids,unrelated,clicks:evidence.uiClicks}));
 }finally{await host.close();}
}
