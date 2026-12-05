import test from 'node:test';
import assert from 'node:assert/strict';
import {createLittleArcDirectService,finishLittleArcPlacement,DIRECT_MODE_KEY} from '../../little-arc-direct.js';
const source={tabId:3,windowId:20,url:'https://page.test/'},target={windowId:10,spaceId:'a',bookmarkFolderId:'fa'};
function fixture(){
 let time=1000,enabled=true,authorized=true,valid=true;const calls=[];
 const record={token:'11111111-1111-4111-8111-111111111111',tabId:3,controllerTabId:2,windowId:20,phase:'ready'};
 const tabs=new Map([[3,{id:3,windowId:20,active:true}],[2,{id:2,windowId:20,url:'chrome-extension://self/transient-window.html?token='+record.token,incognito:false}],[4,{id:4,windowId:20,url:'https://unrelated.test/'}]]);
 const windows=new Map([[10,{id:10,focused:false}],[20,{id:20,focused:true}]]);
 const api={storage:{local:{get:async()=>({[DIRECT_MODE_KEY]:enabled})}},runtime:{getURL:p=>'chrome-extension://self/'+p,sendMessage:async()=>({authorized})},tabs:{get:async id=>{if(!tabs.has(id))throw Error('closed');return structuredClone(tabs.get(id));},update:async(id,change)=>{calls.push(['activate',id]);Object.assign(tabs.get(id),change);},remove:async id=>{calls.push(['remove',id]);tabs.delete(id);}},windows:{get:async id=>structuredClone(windows.get(id)),update:async(id,change)=>{calls.push(['focus',id]);Object.assign(windows.get(id),change);}}};
 const store={transientWindows:{promoteUnlocked:async(request,options)=>{await options.beforeMutation();await options.beforeMutation();calls.push(['move',request]);tabs.get(3).windowId=10;return {...request,phase:'committed'};}}};
 const service=createLittleArcDirectService(store,api,{sourceRecord:async()=>valid?record:null,destination:async value=>{assert.deepEqual(value,target);}},{now:()=>time});
 const prepare=()=>service.prepare(source,target,'connection','peer','g',async()=>{});
 const place=g=>service.place(source,g.authorization,'connection','peer','g',async()=>{});
 return {service,record,tabs,windows,api,store,calls,prepare,place,setTime:v=>time=v,setEnabled:v=>enabled=v,setAuthorized:v=>authorized=v,setValid:v=>valid=v};
}
test('prepare is metadata only; explicit execution moves exact native ID, verifies focus and closes only controller',async()=>{const f=fixture(),g=await f.prepare();assert.equal(f.calls.length,0);const result=await f.place(g);assert.equal(result.phase,'committed');assert.equal(result.focused,true);assert.equal(result.controllerClosed,true);assert.equal(f.tabs.get(3).windowId,10);assert(f.tabs.has(4));assert.deepEqual(f.calls.map(c=>c[0]),['move','activate','focus','remove']);assert.equal(f.calls[0][1].tabId,3);});
for(const cause of ['disabled','expired','revoked','connection','peer','generation','source','document','targetChange'])test('direct authorization refuses '+cause,async()=>{const f=fixture(),g=await f.prepare();let args=[source,g.authorization,'connection','peer','g',async()=>{}];if(cause==='disabled')f.setEnabled(false);if(cause==='expired')f.setTime(16000);if(cause==='revoked')f.service.revoke('connection');if(cause==='connection')args[2]='other';if(cause==='peer')args[3]='other';if(cause==='generation')args[4]='other';if(cause==='source')args[0]={...source,tabId:4};if(cause==='document')f.setAuthorized(false);if(cause==='targetChange')await f.prepare();await assert.rejects(f.service.place(...args));assert.equal(f.calls.length,0);});
test('opt-in defaults false and does not create authorization',async()=>{const f=fixture();f.setEnabled(false);await assert.rejects(f.prepare(),{code:'DIRECT_DISABLED'});assert.equal(f.calls.length,0);});
test('double dispatch consumes before first async step and never replays',async()=>{const f=fixture(),g=await f.prepare();const outcomes=await Promise.allSettled([f.place(g),f.place(g)]);assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.calls.filter(c=>c[0]==='move').length,1);});
test('cold worker forgets authorization without recreating any page',async()=>{const f=fixture(),g=await f.prepare();const cold=createLittleArcDirectService(f.store,f.api,{sourceRecord:async()=>f.record,destination:async()=>{}});await assert.rejects(cold.place(source,g.authorization,'connection','peer','g',async()=>{}));assert.equal(f.calls.length,0);});
test('lost authority during prewrite validation stops move and consumes grant',async()=>{const f=fixture(),g=await f.prepare();let checks=0;await assert.rejects(f.service.place(source,g.authorization,'connection','peer','g',async()=>{if(++checks===3)f.setAuthorized(false);}));assert.equal(f.calls.length,0);await assert.rejects(f.place(g));});
test('uncertain dispatch never closes controller and never permits retry',async()=>{const f=fixture(),g=await f.prepare();f.store.transientWindows.promoteUnlocked=async()=>{f.calls.push(['move']);throw Error('uncertain');};await assert.rejects(f.place(g));await assert.rejects(f.place(g));assert(f.tabs.has(2));assert.equal(f.calls.length,1);});
for(const cause of ['focus','controllerNavigation','controllerMoved','destinationMoved'])test('committed placement retains controller when cleanup unsafe: '+cause,async()=>{const f=fixture();f.tabs.get(3).windowId=10;if(cause==='focus')f.api.windows.update=async()=>{};if(cause==='controllerNavigation')f.tabs.get(2).url='https://other.test/';if(cause==='controllerMoved')f.tabs.get(2).windowId=30;if(cause==='destinationMoved')f.tabs.get(3).windowId=30;const result=await finishLittleArcPlacement(f.api,f.record,{tabId:3,windowId:10,phase:'committed'});assert(f.tabs.has(2));assert.equal(result.controllerClosed,false);});

test('authorization expiry during awaited backend attestation prevents dispatch',async()=>{const f=fixture(),g=await f.prepare();f.api.runtime.sendMessage=async()=>{f.setTime(16000);return {authorized:true};};await assert.rejects(f.place(g));assert.equal(f.calls.length,0);});
test('controller navigation during destination read prevents automatic close',async()=>{const f=fixture();f.tabs.get(3).windowId=10;const get=f.api.tabs.get;let reads=0;f.api.tabs.get=async id=>{if(id===3&&++reads===3)f.tabs.get(2).url='https://new-controller-page.test/';return get(id);};const result=await finishLittleArcPlacement(f.api,f.record,{tabId:3,windowId:10,phase:'committed'});assert.equal(result.controllerClosed,false);assert(f.tabs.has(2));});

test('source navigation during final awaited pairing check is fenced before move',async()=>{const f=fixture();const listeners=new Set();f.api.tabs.onUpdated={addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)};const g=await f.prepare();let checks=0;await assert.rejects(f.service.place(source,g.authorization,'connection','peer','g',async()=>{if(++checks===2)for(const fn of listeners)fn(3,{url:'https://changed.test/'});}));assert.equal(f.calls.length,0);assert.equal(listeners.size,0);});
for(const field of ['pinned','splitViewId'])test('automatic cleanup preserves protected controller '+field,async()=>{const f=fixture();f.tabs.get(3).windowId=10;f.tabs.get(2)[field]=field==='pinned'?true:0;const result=await finishLittleArcPlacement(f.api,f.record,{tabId:3,windowId:10,phase:'committed'});assert.equal(result.controllerClosed,false);assert(f.tabs.has(2));});

test('paired worker identity alone cannot mint authorization without live registered instance proof',async()=>{const f=fixture();f.setAuthorized(false);await assert.rejects(f.prepare(),{code:'STALE_DIRECT_AUTHORITY'});assert.equal(f.calls.length,0);});
test('old direct grants cannot survive controller replacement or explicit record revocation',async()=>{
 for(const revoke of [false,true]){const f=fixture(),grant=await f.prepare();if(revoke)f.service.revokeRecord(f.record.token);f.record.controllerTabId=9;await assert.rejects(f.place(grant));assert.equal(f.calls.length,0);}
});

for (const [name, targetChanges, delivered, returnsToDestination] of [
 ['foreground controller, observed', false, true, false],
 ['foreground controller, event delayed', false, false, false],
 ['sibling selected, observed', true, true, false],
 ['sibling selected, event delayed', true, false, false],
 ['focus leaves and returns before readback', false, true, true],
 ['selection leaves and returns before readback', true, true, true],
]) test('committed direct move does not close the controller after '+name, async () => {
 const f=fixture();
 const events=()=>{const listeners=new Set();return {listeners,addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn),emit:(...args)=>listeners.forEach(fn=>fn(...args))};};
 const focus=f.api.windows.onFocusChanged=events();
 const activate=f.api.tabs.onActivated=events();
 f.tabs.get(3).windowId=10;
 f.tabs.set(6,{id:6,windowId:10,active:false});
 const get=f.api.tabs.get;let controllerReads=0,controllerReadReached,releaseRead;
 const reached=new Promise(resolve=>{controllerReadReached=resolve;});
 const blocked=new Promise(resolve=>{releaseRead=resolve;});
 f.api.tabs.get=async id=>{
  if(id===2&&++controllerReads===2){controllerReadReached();await blocked;}
  return get(id);
 };
 const placed=finishLittleArcPlacement(f.api,f.record,{tabId:3,windowId:10,spaceId:'chosen',phase:'committed'});
 await reached;
 if(targetChanges){
  f.tabs.get(3).active=false;f.tabs.get(6).active=true;
  if(delivered)activate.emit({windowId:10,tabId:6});
  if(returnsToDestination){f.tabs.get(6).active=false;f.tabs.get(3).active=true;activate.emit({windowId:10,tabId:3});}
 }else{
  f.windows.get(10).focused=false;f.windows.get(20).focused=true;
  if(delivered)focus.emit(20);
  if(returnsToDestination){f.windows.get(10).focused=true;f.windows.get(20).focused=false;focus.emit(10);}
 }
 releaseRead();
 const result=await placed;
 assert.deepEqual(result,{phase:'committed',tabId:3,windowId:10,spaceId:'chosen',focused:returnsToDestination,controllerClosed:false});
 assert.equal(f.tabs.get(3).windowId,10);
 assert(f.tabs.has(2));assert(f.tabs.has(4));
 assert.deepEqual(f.calls,[['activate',3],['focus',10]]);
 assert.equal(focus.listeners.size,0);assert.equal(activate.listeners.size,0);
});
