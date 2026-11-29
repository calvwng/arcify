/* Disposable synthetic browser acceptance. No product source, live profile or user data. */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import puppeteer from './paired-chrome-runtime/index.mjs';
import { readDeveloperModeDomState, developerModeStateReady, enableDeveloperModeViaUi } from './paired-chrome-extensions.mjs';
import {validateChromeNamespaceSandboxStatus} from './paired-chrome-sandbox.mjs';
const log=(phase,details={})=>console.log(JSON.stringify({phase,...details}));
const prefix='qa-private-29-';
const markers=['a1','a2','foreign'].map(s=>prefix+s);
const normal='qa-normal-control-29', names=[...markers,normal];
const server=createServer((req,res)=>{const k=req.url.slice(1); if(!names.includes(k)){res.writeHead(404).end();return;}res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end('<!doctype html><title>'+k+'</title><h1>'+k+'</h1>');});
await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
const base='http://127.0.0.1:'+server.address().port+'/';
const until=async(desc,fn,ms=20000)=>{let last;const end=Date.now()+ms;do{last=await fn();if(last)return last;await pause(150)}while(Date.now()<end);throw Error('Timeout: '+desc+' (last: '+JSON.stringify(last)+')');};
const profile=await mkdtemp(resolve(process.env.RUNNER_TEMP||tmpdir(),'private-only-qa-'));
const opts={channel:'chrome',headless:false,pipe:true,enableExtensions:true,userDataDir:profile,timeout:45000,protocolTimeout:25000};
let browser,stage='launch',id;
const worker=async()=>{const t=await browser.waitForTarget(t=>t.type()==='service_worker'&&t.url()==='chrome-extension://'+id+'/background.js',{timeout:12000});return await t.worker()};
const snapshot=async(tag,w)=>{const out=await w.evaluate(async(names)=>{const text=v=>JSON.stringify(v), check=v=>names.filter(n=>text(v).includes(n));const stores={};for(const k of ['local','sync','session']){const d=await chrome.storage[k].get(null);stores[k]={keys:Object.keys(d).length,markers:check(d)}}const b=await chrome.bookmarks.getTree();return{...stores,bookmarks:{markers:check(b)}}},markers);log('observed extension stores',{tag,stores:out});for(const a of Object.values(out))assert.deepEqual(a.markers,[],tag+' synthetic private marker reached a persistent/shared store');};
const allowToggle=()=>{const d=document.querySelector('extensions-manager')?.shadowRoot?.querySelector('extensions-detail-view');const t=d?.shadowRoot?.querySelector('#allow-incognito');return t?{id:d.data?.id,label:t.textContent.trim(),checked:t.checked,disabled:t.disabled,controlled:t.hasAttribute('disabled'),width:t.getBoundingClientRect().width}:null;};
try{
  assert(process.getuid()>0);
  browser=await puppeteer.launch(opts);log('Chrome started',{version:await browser.version()});
  const sandbox=await browser.newPage();await sandbox.goto('chrome://sandbox/');
  await sandbox.waitForFunction(()=>document.querySelector('#sandbox-status tr')&&document.querySelector('#evaluation')?.textContent.trim());
  validateChromeNamespaceSandboxStatus(await sandbox.evaluate(()=>({url:location.href,title:document.title,bodyText:document.body.innerText,evaluation:document.querySelector('#evaluation').textContent,rows:[...document.querySelectorAll('#sandbox-status tr')].map(row=>({name:row.cells[0]?.textContent,value:row.cells[1]?.textContent}))})));await sandbox.close();log('Chrome namespace sandbox validated');
  stage='extension install';const settings=await browser.newPage();await settings.goto('chrome://extensions/');
  await enableDeveloperModeViaUi({read:()=>settings.evaluate(readDeveloperModeDomState),record:async()=>{},click:async()=>{assert(developerModeStateReady(await settings.evaluate(readDeveloperModeDomState)));const h=await settings.evaluateHandle(()=>document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode'));await h.asElement().click();await h.dispose();}});
  id=await browser.installExtension(resolve('dist'));assert.match(id,/^[a-p]{32}$/);await worker();
  stage='private opt-in';await browser.waitForTarget(t=>t.url()==='chrome-extension://'+id+'/installation-onboarding.html',{timeout:16000});await settings.bringToFront();await settings.goto('chrome://extensions/?id='+id);
  await until('visible isolated Arcify toggle',async()=>{const s=await settings.evaluate(allowToggle);return s&&s.id===id&&s.width>0&&s});
  const s=await settings.evaluate(allowToggle);log('private toggle',{state:s});assert.equal(s.id,id);assert.match(s.label,/allow in incognito/i);assert.equal(s.checked,false);assert(!s.disabled&&!s.controlled);
  await settings.bringToFront();await until('settled visible opt-in UI',()=>settings.evaluate(()=>document.visibilityState==='visible'&&document.hasFocus()));const pt=await settings.evaluate(()=>{const row=document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-detail-view').shadowRoot.querySelector('#allow-incognito');const elem=row.shadowRoot.querySelector('#crToggle');elem.scrollIntoView({block:'center'});const r=elem.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,visible:r.width>0&&r.height>0,enabled:!elem.disabled,focused:document.hasFocus(),doc:document.visibilityState};});assert(pt.visible&&pt.enabled&&pt.focused&&pt.doc==='visible');log('visible private toggle verified',{pt});await settings.mouse.click(pt.x,pt.y);log('private toggle click returned');
  await until('visible toggle enabled',async()=>{const s=await settings.evaluate(allowToggle);return s?.id===id&&s?.checked===true});log('private toggle visually enabled');
  const controller=async()=>{const p=await browser.newPage();await p.goto('chrome-extension://'+id+'/options.html');assert.equal(await p.evaluate(()=>chrome.runtime.id),id);return p};
  let w=await controller();const incog=()=>w.evaluate(async()=>({permitted:await chrome.extension.isAllowedIncognitoAccess(),inPrivate:chrome.extension.inIncognitoContext}));let cap=await incog();log('native opt-in state',{cap});if(!cap.permitted){const pending=await settings.evaluate(()=>{const d=document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-detail-view');return {id:d.data.id,pending:d.data.incognitoAccessPendingChange===true,active:d.data.incognitoAccess.isActive,controlled:d.data.isolatedModeAccessControlledByPolicy===true};});log('native opt-in pending',{pending});assert.equal(pending.id,id);assert(!pending.controlled);assert(pending.pending,'Chrome did not confirm that restart is pending; stop');await browser.close();browser=await puppeteer.launch(opts);w=await controller();cap=await incog();}
  assert.equal(cap.permitted,true);assert.equal(cap.inPrivate,false);log('confirmed native opt-in from normal Arcify options page');
const regular=await w.evaluate(async url=>{const t=await chrome.tabs.create({url});return{id:t.id,windowId:t.windowId}},base+normal);
  await snapshot('before private windows',w);
  stage='seed two native private windows';const setup=await w.evaluate(async({base,markers})=>{
    const a=await chrome.windows.create({incognito:true,url:base+markers[0]});
    const a2=await chrome.tabs.create({windowId:a.id,url:base+markers[1]});
    const b=await chrome.windows.create({incognito:true,url:base+markers[2]});
    return{owner:a.id,a1:a.tabs[0].id,a2:a2.id,other:b.id,b1:b.tabs[0].id}
  },{base,markers});log('fixture identity',{...setup,regular});
  const getTabs=async()=>w.evaluate(async()=> (await chrome.tabs.query({})).map(t=>({id:t.id,windowId:t.windowId,incognito:t.incognito,title:t.title,active:t.active})));
  await until('all three private and one normal tab loaded',async()=>{const tabs=await getTabs();return names.every(n=>tabs.some(t=>t.title===n))});
  await snapshot('while both private windows exist',w);
  const results=await w.evaluate(async({prefix,normal})=>{const run=async input=>{const r=await chrome.runtime.sendMessage(input);if(!r?.success||!Array.isArray(r.tabs))throw Error('Invalid search reply');return r.tabs.map(t=>({id:t.id,incognito:t.incognito}))};return {privateSearch:await run({action:'searchTabs',query:prefix}),normalSearch:await run({action:'searchTabs',query:normal}),recent:await run({action:'getRecentTabs',limit:100})};},{prefix,normal});assert.deepEqual(results.privateSearch,[]);assert(results.normalSearch.some(t=>t.id===regular.id));assert(results.recent.some(t=>t.id===regular.id));assert(results.recent.every(t=>!t.incognito&&![setup.a1,setup.a2,setup.b1].includes(t.id)));log('normal search and recent omitted all three private tabs with a positive normal control',{privateSearchCount:0,recentCount:results.recent.length});
  stage='open real private side panel';await w.evaluate(async id=>{await chrome.windows.update(id,{focused:true})},setup.owner);
  // Real Chrome side panel and unmodified manifest entry. Only the frontend gesture is simulated.
  await w.evaluate(async id=>{await chrome.sidePanel.open({windowId:id})},setup.owner);
  const panel=await browser.waitForTarget(t=>t.url()==='chrome-extension://'+id+'/sidebar.html',{timeout:15000});const p=await panel.asPage();await p.waitForFunction(()=>!document.body.hasAttribute('data-sidebar-pending'));
  const context=await p.evaluate(async()=>{const x=await chrome.windows.getCurrent();return{id:x.id,private:x.incognito,heading:document.querySelector('h1')?.textContent,privatePage:!!document.querySelector('main.private-sidebar')} });
  log('real sidebar classification',{context,type:panel.type()});assert.equal(context.id,setup.owner);assert.equal(context.private,true);assert.equal(context.privatePage,true);
  const rows=()=>p.$$eval('[data-action="activate"]',els=>els.map(e=>({id:+e.dataset.tabId,title:e.textContent,active:e.getAttribute('aria-pressed')})));
  await until('exact rows ready',async()=>(await rows()).length===2);assert.deepEqual((await rows()).map(({id,title})=>({id,title})),[{id:setup.a1,title:markers[0]},{id:setup.a2,title:markers[1]}]);log('owner-only rows',{rows:await rows()});
  // Current rows may be replaced by native updates. Reacquire and hit-test identity immediately before exactly one input, never retry an action.
  const rowClick=async selector=>{const rect=await until('visible exact control '+selector,()=>p.evaluate(q=>{const e=document.querySelector(q);if(!e||e.disabled)return false;const r=e.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;return r.width>0&&r.height>0&&e===document.elementFromPoint(x,y)&&{x,y}},selector));await p.mouse.click(rect.x,rect.y);};
  stage='private controls';await rowClick('[data-action="activate"][data-tab-id="'+setup.a1+'"]');await until('native activation',async()=>(await getTabs()).some(t=>t.id===setup.a1&&t.active));await until('active private row',async()=>(await rows()).some(r=>r.id===setup.a1&&r.active==='true'));
  await rowClick('main.private-sidebar > button');const created=await until('new tab in owner only',async()=>{const own=(await getTabs()).filter(t=>t.windowId===setup.owner);return own.length===3&&own.find(t=>t.incognito&&![setup.a1,setup.a2].includes(t.id))});await until('new tab in sidebar',async()=>(await rows()).some(r=>r.id===created.id));
  await rowClick('[data-action="close"][data-tab-id="'+created.id+'"]');await until('close exactly created tab',async()=>!(await getTabs()).some(t=>t.id===created.id));await until('two exact owner rows again',async()=>(await rows()).map(r=>r.id).join(',')===[setup.a1,setup.a2].join(','));
  assert((await getTabs()).some(t=>t.id===setup.b1&&t.windowId===setup.other&&t.incognito));assert((await getTabs()).some(t=>t.id===regular.id&&!t.incognito));log('activate, create and close verified');
  stage='release private windows';await w.evaluate(async ids=>{for(const key of ids)await chrome.windows.remove(key)},[setup.owner,setup.other]);
  await until('all private tabs closed',async()=>!(await getTabs()).some(t=>t.incognito));
  await pause(1500);await snapshot('after both private windows close',w);
  stage='fresh browser process';await browser.close();browser=await puppeteer.launch(opts);
  const restart=await controller();await snapshot('after full browser restart',restart);
  assert(!(await restart.evaluate(async()=> (await chrome.tabs.query({})).some(t=>t.incognito))));log('PASS',{tested:'real Linux Chrome side panel; synthetic windows/markers, activation/create/close, three extension stores and bookmark tree, full relaunch'});
}catch(e){console.error('FAIL at '+stage, e.stack);if(browser){console.log('targets',browser.targets().map(t=>[t.type(),t.url().split('?')[0].slice(0,155)]));}process.exitCode=1;}
finally{if(browser)await browser.close().catch(()=>{});await new Promise(r=>server.close(r));}
