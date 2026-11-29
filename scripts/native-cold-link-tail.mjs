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
  return {pinCount:document.querySelectorAll(selector).length,visible:visible(pin),live:pin?.dataset.splitLive,busy:pin?.dataset.splitBusy,current:pin?.getAttribute('aria-current')||null,todayOriginals:ids.filter(id=>rows.some(r=>Number(r.dataset.tabId)===id)),notice:document.querySelector('#favoritesDropStatus')?.textContent?.trim()||''};
 },{selector,ids});
 const evidence={closeSelection:cold.closeSelection,priorPids:[cold.restart.original.pid,cold.restart.restarted.pid],roleMapping:roles,associationCountOnColdBoot:c.productAssociationCount,rowsAtBootUnobservedUntilPanelOpened:true,uiClicks:[],status:'measuring'};
 try {
  assert.equal(host.evidence.context.contextType,'SIDE_PANEL');assert.equal(host.evidence.hosting.tab,null);assert.equal(host.evidence.hosting.windowId,exact.windowId);
  await page.waitForSelector(selector,{visible:true});
  await poll(readUi,v=>v.visible&&v.pinCount===1&&v.busy!=='true','unique settled pin');
  evidence.before=await readNative();evidence.beforeUi=await readUi();await record(evidence);
  assert.equal(evidence.before.scope,exact.spaceId);
  await page.evaluate(sel=>{const clicks=[];document.addEventListener('click',e=>{if(e.target.closest(sel))clicks.push({trusted:e.isTrusted,target:e.target.tagName,pin:e.target.closest(sel).dataset.bookmarkId});},true);globalThis.__coldClicks=clicks;},selector);
  await ui(page,'One ordinary saved split click without Attach',()=>page.click(selector+' .tab-title-display'));
  await new Promise(resolve=>setTimeout(resolve,3000));
  evidence.after=await readNative();evidence.afterUi=await readUi();evidence.uiClicks=await page.evaluate(()=>globalThis.__coldClicks);
  const beforeIds=new Set(evidence.before.tabs.map(t=>t.id)), afterIds=new Set(evidence.after.tabs.map(t=>t.id));
  const fresh=evidence.after.tabs.filter(t=>!beforeIds.has(t.id)), gone=evidence.before.tabs.filter(t=>!afterIds.has(t.id));
  evidence.delta={newIds:fresh.map(t=>t.id),removedIds:gone.map(t=>t.id),retainedOriginalIds:ids.filter(id=>afterIds.has(id)),unrelatedRetained:afterIds.has(unrelated)};
  await record(evidence);
  assert.deepEqual(evidence.uiClicks.map(e=>[e.trusted,e.pin]),[[true,exact.bookmarkId]]);
  assert.equal(gone.length,0,'Click must not remove any existing page');assert.equal(evidence.delta.retainedOriginalIds.length,2);assert(evidence.delta.unrelatedRetained);
  for(const id of [...ids,unrelated]){const earlier=evidence.before.tabs.find(t=>t.id===id), later=evidence.after.tabs.find(t=>t.id===id);for(const k of ['id','windowId','url','splitViewId','pinned','incognito'])assert.deepEqual(later[k],earlier[k]);}
  assert.deepEqual(evidence.after.saved,evidence.before.saved);assert.deepEqual(evidence.after.recipes,evidence.before.recipes);
  for(const k of ['id','parentId','url','title'])assert.deepEqual(evidence.after.bookmark[k],evidence.before.bookmark[k]);
  if(fresh.length===2){
   assert(fresh.every(t=>t.url===cold.url&&t.windowId===exact.windowId&&t.splitViewId===fresh[0].splitViewId&&t.splitViewId>=0&&t.splitViewId!==roles.left.splitViewId));
   assert.equal(evidence.after.tabs.filter(t=>t.windowId===exact.windowId&&t.splitViewId===fresh[0].splitViewId).length,2);
   assert.equal(evidence.after.strong.length,1);assert.deepEqual([...evidence.after.strong[0].tabIds].sort(),fresh.map(t=>t.id).sort());
   evidence.normalClickOutcome='created-new-pair';
  }else{assert.equal(fresh.length,0);evidence.normalClickOutcome=evidence.after.tabs.some(t=>ids.includes(t.id)&&t.active)?'original-pair-active-at-end-no-creation':'no-creation-original-not-active';}
  evidence.desiredRecoveryPassed=!!(evidence.before.strong.length===1&&evidence.beforeUi.live==='true'&&evidence.beforeUi.todayOriginals.length===0&&fresh.length===0);
  evidence.status='completed';await record(evidence);console.log('SPLIT_COLD_RESULT',JSON.stringify({selection:cold.closeSelection.role,browser:cold.chromeVersion,pids:evidence.priorPids,originalIds:ids,unrelated,associationCount:c.productAssociationCount,originalsInToday:evidence.beforeUi.todayOriginals,clicks:evidence.uiClicks,newIds:evidence.delta.newIds,outcome:evidence.normalClickOutcome,desired:evidence.desiredRecoveryPassed}));
 }finally{await host.close();}
}
