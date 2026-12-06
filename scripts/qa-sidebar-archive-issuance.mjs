// QA-only; disposable GitHub-hosted Chrome, two actual packaged extension pages.
// Delay only delivery of the triggering sidebar's completed full-settings read.
// Never seed storage or replace what a native read returns, and never delay writes.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { launchBrowserWithExtension, openOptionsPage, openSidebar } from '../tests/e2e/helpers/extension-helper.js';
const arm=process.argv[2];assert(['base','candidate'].includes(arm));
const evidence={arm,source:process.env.ARCIFY_SOURCE_SHA,results:[]};
const optToggle='label.toggle-label[for="autoArchiveEnabled"]';
async function run(kind){
 const {browser,extensionId}=await launchBrowserWithExtension();
 try{
  const options=await openOptionsPage(browser,extensionId);
  await options.waitForFunction(()=>!!document.querySelector('#defaultSpaceName option'));
  const waitValue=(page,key,value)=>page.waitForFunction(async(k,v)=>(await chrome.storage.sync.get(k))[k]===v,{polling:100},key,value);
  await options.click(optToggle);
  await waitValue(options,'autoArchiveEnabled',true);
  const sidebar=await openSidebar(browser,extensionId);
  await sidebar.bringToFront();
  const opener='.space.active .sidebar-button', popup='.space.active .archived-tabs-popup.visible';
  await sidebar.waitForSelector(opener,{visible:true});await sidebar.focus(opener);await sidebar.keyboard.press('Enter');
  const sw=popup+' .archiving-toggle input', label=popup+' .archiving-toggle-label', field=popup+' .archiving-time-input';
  await sidebar.waitForSelector(field,{visible:true});
  assert(await sidebar.$eval(sw,n=>n.checked));
  if(kind==='switch'){await sidebar.click(label);await waitValue(sidebar,'autoArchiveEnabled',false);assert(!(await sidebar.$eval(sw,n=>n.checked)));}
  const key=kind==='switch'?'autoArchiveEnabled':'autoArchiveIdleMinutes',older=kind==='switch'?true:60,newer=kind==='switch'?false:1440;
  await sidebar.evaluate(({selector,key,older})=>{
   const el=document.querySelector(selector);if(!el)throw Error('Missing exact control');
   const model=globalThis.__prefProbe={held:false,reads:0,hits:0,completed:[],touches:[],release:null};
   let during=false;
   document.addEventListener('change',e=>{if(e.target!==el||!e.isTrusted)return;during=true;model.hits++;setTimeout(()=>{during=false;},0);},{capture:true});
   const area=chrome.storage.sync, nativeGet=area.get.bind(area), nativeSet=area.set.bind(area);
   const wrapperGet=function(arg,...rest){
    if(!during||!arg||Array.isArray(arg)||typeof arg!=='object'||!Object.hasOwn(arg,'defaultSpaceName')||!Object.hasOwn(arg,'autoArchiveEnabled')||!Object.hasOwn(arg,'autoArchiveIdleMinutes'))return nativeGet(arg,...rest);
    if(rest.length||model.reads)throw Error('Unexpected callback or repeated full-settings read');model.reads++;
    const result=nativeGet(arg);return result.then(value=>new Promise(resolve=>{model.release=()=>resolve(value);model.held=true;}));
   };
   const wrapperSet=function(patch,...rest){
    if(!Object.hasOwn(patch,key)||patch[key]!==older)return nativeSet(patch,...rest);
    if(rest.length||Object.keys(patch).length!==1)throw Error('Unexpected sidebar archive payload');
    model.touches.push(structuredClone(patch));const result=nativeSet(patch);return result.then(r=>{model.completed.push(structuredClone(patch));return r;});
   };
   area.get=wrapperGet;area.set=wrapperSet;
   if(area.get!==wrapperGet||area.set!==wrapperSet)throw Error('Native test adapters did not install');
  },{selector:kind==='switch'?sw:field,key,older});
  if(kind==='switch')await sidebar.click(label);
  else {await sidebar.locator(field).fill('1');await sidebar.keyboard.press('Tab');}
  await sidebar.waitForFunction(()=>{const m=globalThis.__prefProbe;return m.hits===1&&(m.held||m.completed.length===1);},{polling:100});
  const trace=()=>sidebar.evaluate(()=>{const {held,reads,hits,completed,touches}=globalThis.__prefProbe;return {held,reads,hits,completed,touches};});
  const before=await trace();
  assert.equal(before.hits,1);assert.equal(before.reads,arm==='base'?1:0);
  assert.equal(before.held,arm==='base');assert.deepEqual(before.completed,arm==='base'?[]:[{[key]:older}]);
  // Observe normal native set settlement in the second document separately.
  await options.evaluate(({key,newer})=>{
   const a=chrome.storage.sync,native=a.set.bind(a);globalThis.__newerAck=[];
   const wrapper=function(patch,...rest){const result=native(patch,...rest);if(!Object.hasOwn(patch,key)||patch[key]!==newer)return result;
    if(rest.length)throw Error('Unexpected callback');
    return result.then(r=>{globalThis.__newerAck.push(patch[key]);return r;});};
   a.set=wrapper;if(a.set!==wrapper)throw Error('Second native observer did not install');
  },{key,newer});
  await options.bringToFront();
  if(kind==='switch'){assert(await options.$eval('#autoArchiveEnabled',n=>n.checked));await options.click(optToggle);}
  else {await options.locator('#autoArchiveIdleMinutes').fill('1440');await options.keyboard.press('Tab');}
  await options.waitForFunction(()=>globalThis.__newerAck.length===1,{polling:100});await waitValue(options,key,newer);
  await sidebar.evaluate(()=>globalThis.__prefProbe.release?.());
  await sidebar.waitForFunction(()=>globalThis.__prefProbe.completed.length===1,{polling:100});
  const after=await trace(), stored=await options.evaluate(async key=>(await chrome.storage.sync.get(key))[key],key);
  assert.deepEqual(after.completed,[{[key]:older}]);assert.deepEqual(after.touches,[{[key]:older}]);
  assert.equal(stored,arm==='base'?older:newer);
  return {kind,key,older,newer,stored,before,after,browser:await browser.version()};
 } finally {await browser.close();}
}
for(const kind of ['switch','interval'])evidence.results.push(await run(kind));
await writeFile(process.env.ARCIFY_RECEIPT,JSON.stringify(evidence,null,2));
console.log('Observed exact real storage after controlled cross-page read delivery:',JSON.stringify(evidence));
