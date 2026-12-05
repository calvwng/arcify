import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { readDeveloperModeDomState, developerModeStateReady, enableDeveloperModeViaUi } from './paired-chrome-extensions.mjs';
import { assertNativeSidebarEvidence } from './paired-chrome-sidebar.mjs';

assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.platform,'win32');
const scenario=process.env.ARCIFY_HELIUM_STARTUP_CASE;
assert(['enabled','disabled'].includes(scenario));
const executablePath=process.env.HELIUM_BIN,extension=path.resolve('dist');
assert(executablePath&&path.isAbsolute(executablePath));
const digest=createHash('sha256').update(await readFile(path.join(extension,'background.js'))).digest('hex');
assert.equal(digest,'f0f5b4f249251ff5661c6ba1f527b7fcc119da5ff0c81132315727515e5c71fa');
const manifest=JSON.parse(await readFile(path.join(extension,'manifest.json'),'utf8'));
const profile=await mkdtemp(path.join(os.tmpdir(),'arcify-normal-install-'));
const out=path.resolve('test-results/helium-normal-startup');await mkdir(out,{recursive:true});
const receipt={product:'08c960a0b007d297800ec5a9fcb125b273431741',qaHead:process.env.ARCIFY_TEST_HEAD,scenario,digest,scope:'Fresh disposable automated Windows Helium (not a stock manual launch). Normal Extension Manager Load unpacked through owned native folder chooser; ordinary Exit menu and relaunch, no reinstallation, real OS Enter if prompt ready.',status:'inconclusive',actions:[],stages:[]};
let saveTail=Promise.resolve();
const save=()=>{
 const snapshot=JSON.stringify(receipt,null,2),next=saveTail.then(()=>writeFile(path.join(out,'receipt.json'),snapshot));
 saveTail=next.catch(()=>{});return next;
};
const stage=async value=>{receipt.stage=value;receipt.stages.push(value);console.log('ARCIFY_NATIVE_STARTUP_STAGE '+value);await save()};
const server=createServer((q,s)=>{if(!['/a1','/a2','/b1','/b2'].includes(q.url)){s.writeHead(404).end();return}
 s.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':"default-src 'none'",'Cache-Control':'no-store'}).end('<title>Arcify startup fixture</title>')});
await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok)});
const urls=['/a1','/a2','/b1','/b2'].map(s=>'http://127.0.0.1:'+server.address().port+s);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const timeout=(p,ms,label)=>{let id;return Promise.race([p,new Promise((_,no)=>{id=setTimeout(()=>no(Error('Timed out at '+label)),ms)})]).finally(()=>clearTimeout(id))};
async function until(fn,label,ms=15000){
 const deadline=Date.now()+ms;while(Date.now()<deadline){const value=await fn();if(value)return value;await wait(150)}throw Error('Timed out: '+label);
}
let browser,extensionId;
async function launch(){
 browser=await puppeteer.launch({executablePath,headless:false,pipe:true,userDataDir:profile,waitForInitialPage:false,
   enableExtensions:true,ignoreDefaultArgs:['about:blank','--enable-unsafe-extension-debugging'],
   args:['--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync']});
 const flags=browser.process().spawnargs;
 assert(!flags.some(a=>/^--(?:load-extension|disable-extensions-except|enable-unsafe-extension-debugging|no-sandbox|disable-setuid-sandbox|disable-extensions|restore-last-session)(?:=|$)/.test(a)),
    'Normal UI registration and browser-selected restore only; no forced load, restart, or weakened sandbox flags');
 const version=await browser.version();assert.match(version,/158\.0\.8127\.107/);
 return {version,pid:browser.process().pid};
}
async function nativeAction(mode,{requireInvoked=true}={}){
 const exe='powershell.exe',args=['-NoProfile','-NonInteractive','-File',path.resolve('scripts/qa-native-helium-ui.ps1'),'-Mode',mode,'-BrowserPid',String(browser.process().pid)];
 if(mode==='Picker')args.push('-ExpectedFolder',extension);
 const {stdout,stderr}=await promisify(execFile)(exe,args,{timeout:30000,maxBuffer:1024*1024,windowsHide:true});
 let result;try{result=JSON.parse(stdout.trim())}catch{throw Error('No parseable native UI receipt: '+stdout.slice(0,300)+' '+stderr.slice(0,300))}
 receipt.actions.push(result);console.log('ARCIFY_NATIVE_ACTION '+JSON.stringify(result));await save();
 if(requireInvoked)assert.equal(result.status,'invoked',result.error||'Native UI action not confirmed');return result;
}
async function newPage(url){
 const p=await timeout(browser.newPage(),10000,'new ordinary tab');
 await p.goto(url,{waitUntil:'domcontentloaded',timeout:15000});await p.bringToFront();return p;
}
async function startupSetting(){
 const p=await newPage('chrome://settings/onStartup');
 // Match the observed browser UI label, never write preferences or guess a
 // radio's numeric setting. Ambiguous/missing controls stop before installation.
 await p.waitForFunction(()=>document.querySelector('settings-ui')?.shadowRoot,{timeout:10000});
 const list=await p.evaluate(()=>{const result=[];function walk(root){for(const e of root.querySelectorAll('*')){if(['CONTROLLED-RADIO-BUTTON','SETTINGS-CONTROLLED-RADIO-BUTTON','CR-RADIO-BUTTON'].includes(e.tagName)&&e.getBoundingClientRect().height>0)result.push({tag:e.tagName,label:(e.getAttribute('label')||e.getAttribute('aria-label')||e.innerText||e.textContent||'').trim().slice(0,150),checked:e.checked===true||e.getAttribute('aria-checked')==='true'});if(e.shadowRoot)walk(e.shadowRoot)}}walk(document);return result;});receipt.initialStartupControls=list;await save();
 const match=await until(async()=>{
   const h=await p.evaluateHandle(()=>{
     const matches=[];function walk(root){for(const e of root.querySelectorAll('*')){
       const label=(e.getAttribute('label')||e.getAttribute('aria-label')||e.innerText||e.textContent||'').trim().replace(/\s+/g,' ');
       if(['CONTROLLED-RADIO-BUTTON','SETTINGS-CONTROLLED-RADIO-BUTTON','CR-RADIO-BUTTON'].includes(e.tagName)&&e.getBoundingClientRect().height>0&&label==='Continue where you left off')matches.push(e);
       if(e.shadowRoot)walk(e.shadowRoot);
     }}walk(document);
     const controlled=matches.filter(e=>e.tagName!=='CR-RADIO-BUTTON');
     return controlled.length===1?controlled[0]:matches.length===1?matches[0]:null;
   });
   if(h.asElement())return h.asElement();await h.dispose();return null;
 },'single observed Continue where you left off control');
 const selected=await match.evaluate(e=>({label:(e.getAttribute('label')||e.getAttribute('aria-label')||e.innerText||e.textContent||'').trim(),checked:e.checked===true||e.getAttribute('aria-checked')==='true',disabled:e.disabled===true||e.getAttribute('aria-disabled')==='true'}));
 assert(!selected.disabled,'Startup UI choice is disabled; do not bypass it');
 if(!selected.checked)await match.click();
 await until(()=>match.evaluate(e=>e.isConnected&&(e.checked===true||e.getAttribute('aria-checked')==='true')),'startup UI selected');
 await match.dispose();receipt.startupSetting={before:selected,checked:true};await save();
 return p;
}
async function registry(page){
 return page.evaluate(()=>{
  const m=document.querySelector('extensions-manager'),list=m?.shadowRoot?.querySelector('extensions-item-list');
  return [...(list?.shadowRoot?.querySelectorAll('extensions-item')||[])].map(item=>({id:item.data?.id||item.id,name:item.data?.name,version:item.data?.version,state:item.data?.state,location:item.data?.location,path:item.data?.path}));
 });
}
async function extensionCard(page,expectedId){
 return until(async()=>{
  const entries=await registry(page),matched=entries.filter(e=>e.name===manifest.name&&e.version===manifest.version);
  if(matched.length!==1)return null;
  const e=matched[0];if(expectedId)assert.equal(e.id,expectedId);
  if(!/^[a-p]{32}$/.test(e.id)||e.state!=='ENABLED')return null;
  if(e.location!==undefined)assert.equal(e.location,'UNPACKED','Only normal unpacked registration is expected');
  if(typeof e.path==='string'&&e.path)assert.equal(path.normalize(e.path).toLowerCase(),path.normalize(extension).toLowerCase(),'Installed UI path must match selected scratch dist');
  return e;
 },'one enabled exact Arcify card in real Extensions UI',20000);
}
async function worker(){
 const target=await browser.waitForTarget(t=>t.type()==='service_worker'&&t.url()==='chrome-extension://'+extensionId+'/background.js',{timeout:10000});
 return target;
}
async function readWorker(expression){
 const target=await worker(),session=await target.createCDPSession();
 try{const r=await timeout(session.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:false}),10000,'worker observation / synthetic warm fixture setup');
 assert(!r.exceptionDetails,'Worker observation failed');return r.result.value;}finally{await session.detach()}
}
async function state(){
 return readWorker('(async()=>{const urls='+JSON.stringify(urls)+',windows=await chrome.windows.getAll({populate:true}),data=await chrome.storage.session.get(["arcifyStartupPromptSession","arcifyStartupPromptDiagnostic"]),prompt=data.arcifyStartupPromptSession,route=url=>urls.includes(url)?new URL(url).pathname:typeof url==="string"&&url.startsWith(chrome.runtime.getURL("startup-prompt.html?"))?"prompt":"other"; return {runtime:{id:chrome.runtime.id,version:chrome.runtime.getManifest().version},enabled:(await chrome.storage.sync.get({startupPromptEnabled:false})).startupPromptEnabled,diagnostic:data.arcifyStartupPromptDiagnostic??null,claim:prompt?{status:prompt.status,targetWindow:prompt.windowId??null,targetTab:prompt.tabId??null,targetRoute:route(prompt.url),promptWindow:prompt.promptWindowId??null}:null,windows:windows.map(w=>({id:w.id,type:w.type,focused:w.focused,incognito:w.incognito,tabs:(w.tabs||[]).map(t=>({id:t.id,index:t.index,active:t.active,route:route(t.url),pending:!!t.pendingUrl,pinned:t.pinned,incognito:t.incognito,status:t.status}))}))}})()');
}
const rows=s=>s.windows.flatMap(w=>w.tabs.filter(t=>/^\/[ab][12]$/.test(t.route)).map(t=>({...t,windowId:w.id,type:w.type})));
function verifyRestored(s){
 const f=rows(s);assert.deepEqual(f.map(t=>t.route).sort(),['/a1','/a2','/b1','/b2']);
 assert(f.every(t=>t.type==='normal'&&!t.incognito&&!t.pinned));assert.equal(new Set(f.map(t=>t.windowId)).size,2);
 const normal=s.windows.filter(w=>w.type==='normal');
 assert.equal(normal.length,2);assert(normal.every(w=>!w.incognito&&w.tabs.length===2&&w.tabs.every(t=>/^\/[ab][12]$/.test(t.route))));
 for(const prefix of ['a','b'])assert.equal(new Set(f.filter(t=>t.route.startsWith('/'+prefix)).map(t=>t.windowId)).size,1);
}
const fixtureSignature=s=>s.windows.filter(w=>w.type==='normal').map(w=>w.tabs.slice().sort((a,b)=>a.index-b.index).map(t=>[t.route,t.index,t.active])).sort((a,b)=>a[0][0].localeCompare(b[0][0]));
async function waitExit(process){
 if(process.exitCode===null)await timeout(new Promise(resolve=>process.once('exit',resolve)),15000,'normal menu Exit');
 assert.equal(process.exitCode,0);assert.equal(process.signalCode,null);browser=null;
}
try{
 await stage('warm fresh browser without extension load flags');receipt.warm=await launch();await save();
 await stage('select actual Continue where you left off setting');
 const manager=await startupSetting();
 await stage('genuine Extensions UI Developer mode');
 await manager.goto('chrome://extensions/',{waitUntil:'domcontentloaded',timeout:15000});await manager.bringToFront();
 await enableDeveloperModeViaUi({read:()=>manager.evaluate(readDeveloperModeDomState),record:async observation=>{receipt.developerMode=observation;await save();},click:async()=>{
   assert(developerModeStateReady(await manager.evaluate(readDeveloperModeDomState)));
   await manager.click('extensions-manager >>> extensions-toolbar >>> #devMode');
 }});
 const initial=await registry(manager);assert(!initial.some(e=>e.name===manifest.name),'Arcify must not be preinstalled');
 await manager.bringToFront();
 assert(await manager.evaluate(()=>document.hasFocus()&&document.visibilityState==='visible'&&location.href==='chrome://extensions/'));
 await stage('genuine Load unpacked button and native owned folder chooser');
 const load=await manager.waitForSelector('extensions-manager >>> extensions-toolbar >>> #loadUnpacked',{visible:true,timeout:10000});
 const loadLabel=await load.evaluate(e=>({label:e.innerText.trim(),disabled:e.disabled}));assert.equal(loadLabel.label,'Load unpacked');assert(!loadLabel.disabled);
 // The first run saw no verified native dialog after browser DOM input.
 // This comparison invokes the same observed control through ordinary native
 // accessibility only, once; passively observe all owned visible windows in the
 // chooser process. Do not focus, type or choose in an unverified dialog.
 await load.dispose();
 const direct=nativeAction('Load',{requireInvoked:false});
 await wait(200);
 const picker=nativeAction('Picker',{requireInvoked:false});
 const outcomes=await Promise.allSettled([direct,picker]);
 receipt.loadAndPicker=outcomes.map(o=>o.status==='fulfilled'?o.value:{status:'failed',error:String(o.reason?.message||o.reason).slice(0,300)});await save();
 assert(outcomes.every(o=>o.status==='fulfilled'&&o.value.status==='invoked'),'Both native Load and owned Select Folder must be verified');
 await stage('verify warm exact enabled extension card');
 receipt.installed=await extensionCard(manager);extensionId=receipt.installed.id;await save();
 const control=await newPage('chrome-extension://'+extensionId+'/options.html');
 await control.waitForSelector('#startupPromptEnabled');
 const initialPrompt=await control.evaluate(async()=>({checkbox:document.getElementById('startupPromptEnabled').checked,setting:(await chrome.storage.sync.get({startupPromptEnabled:false})).startupPromptEnabled,runtime:chrome.runtime.getManifest().version}));
 assert.deepEqual(initialPrompt,{checkbox:false,setting:false,runtime:manifest.version});
 if(scenario==='enabled'){
   await control.click('label.toggle-label[for="startupPromptEnabled"]');
   await control.waitForFunction(async()=>document.getElementById('startupPromptEnabled').checked&&(await chrome.storage.sync.get({startupPromptEnabled:false})).startupPromptEnabled===true,{timeout:10000});
 }
 await stage('prepare two ordinary fixture windows; no cold setup writes');
 const setup=await timeout(control.evaluate(async urls=>{
  const current=await chrome.tabs.getCurrent(),older=await chrome.windows.getAll({});
  const a=await chrome.windows.create({type:'normal',url:urls.slice(0,2),focused:true});
  const b=await chrome.windows.create({type:'normal',url:urls.slice(2),focused:true});
  for(const w of older)if(w.id!==current.windowId)await chrome.windows.remove(w.id);
  await chrome.windows.update(a.id,{focused:true});return {a:a.id,b:b.id,controller:current.windowId};
 },urls),20000,'fixture setup');
 // Remove only the warm test controller; no fixture or setting write after this boundary.
 await readWorker('(async()=>{await chrome.windows.remove('+JSON.stringify(setup.controller)+');return true})()');
 receipt.before=await until(async()=>{const s=await state();return rows(s).length===4&&rows(s).every(t=>t.status==='complete'&&!t.pending)&&s.windows.length===2&&s.windows.some(w=>w.id===setup.a&&w.focused)?s:null},'exact warm four tabs and two focused/other windows',15000);
 verifyRestored(receipt.before);assert.equal(receipt.before.enabled,scenario==='enabled');
 assert.equal(receipt.before.diagnostic,null,'Warm registration must not impersonate runtime startup');await save();
 await stage('normal native browser Exit menu');
 const process=browser.process(),warmPid=process.pid;
 await nativeAction('Exit');await waitExit(process);
 await stage('relaunch same profile with no registration action');
 receipt.cold=await launch();assert.notEqual(receipt.cold.pid,warmPid);await save();
 // No control page, focus change, UI input, navigation, worker attach, or
 // reinstall during the entire measured startup opportunity.
 await wait(8000);
 receipt.coldTargets=browser.targets().map(t=>({type:t.type(),knownExtension:t.url().startsWith('chrome-extension://'+extensionId+'/'),fixture:urls.includes(t.url()),prompt:t.url().startsWith('chrome-extension://'+extensionId+'/startup-prompt.html?')}));
 await save();
 await stage('observe fresh runtime startup diagnostic');
 try{receipt.after=await until(async()=>{const s=await state();receipt.lastObserved=s;await save();return s.diagnostic&&rows(s).length===4?s:null},'fresh startup diagnostic and restored tabs',12000)}
 catch(e){
   receipt.measurementError=e.message;await stage('post-measurement registry inventory only');
   const m=await newPage('chrome://extensions/');
   receipt.coldCard=await extensionCard(m,extensionId).catch(e=>({error:e.message}));await save();throw e;
 }
 verifyRestored(receipt.after);assert.deepEqual(fixtureSignature(receipt.after),fixtureSignature(receipt.before),'Restore must preserve ordinary tab order and selected tab in both windows');assert.equal(receipt.after.runtime.id,extensionId);assert.equal(receipt.after.runtime.version,manifest.version);
 assert.equal(receipt.after.enabled,scenario==='enabled');
 const popups=receipt.after.windows.flatMap(w=>w.tabs.filter(t=>t.route==='prompt').map(t=>({window:w,tab:t})));
 if(scenario==='enabled'){
   assert.equal(receipt.after.diagnostic.reason,'created');assert.equal(receipt.after.claim?.status,'open');assert.equal(popups.length,1);
   assert.equal(popups[0].window.id,receipt.after.claim.promptWindow);assert.equal(popups[0].window.type,'popup');assert.equal(popups[0].window.focused,true);
   const intended=rows(receipt.after).find(t=>t.id===receipt.after.claim.targetTab&&t.windowId===receipt.after.claim.targetWindow);
   assert(intended&&intended.active&&intended.route===receipt.after.claim.targetRoute);
   await stage('verify actual focused prompt and native panel observer');
   const promptTarget=await browser.waitForTarget(t=>t.type()==='page'&&t.url().startsWith('chrome-extension://'+extensionId+'/startup-prompt.html?'),{timeout:5000});
   const promptSession=await promptTarget.createCDPSession();
   try{
     const r=await promptSession.send('Runtime.evaluate',{expression:'({focus:document.hasFocus(),visible:document.visibilityState,button:document.activeElement?.id,enabled:document.getElementById("openSidebar")?.disabled===false,status:document.getElementById("promptStatus")?.textContent,userActivation:navigator.userActivation.isActive})',returnByValue:true,userGesture:false});
     assert(!r.exceptionDetails);receipt.promptFocus=r.result.value;
   }finally{await promptSession.detach()}
   assert.equal(receipt.promptFocus.userActivation,false,'No synthetic or pre-existing user activation before native Enter');
   assert.equal(receipt.promptFocus.focus,true);assert.equal(receipt.promptFocus.visible,'visible');assert.equal(receipt.promptFocus.button,'openSidebar');assert(receipt.promptFocus.enabled);
   // Passive observer, attached only after measuring startup. It sends no
   // product message, focus change, panel call, or manufactured event.
   receipt.sidePanelBefore=await readWorker('(async()=>{if(!chrome.sidePanel?.onOpened)return {available:false};globalThis.qaStartupPanelEvents=[];chrome.sidePanel.onOpened.addListener(x=>qaStartupPanelEvents.push({type:"opened",windowId:x.windowId,tabId:x.tabId,path:x.path}));return {available:true,contexts:await chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]})}})()');
   assert.equal(receipt.sidePanelBefore.available,true);assert.equal(receipt.sidePanelBefore.contexts.length,0);await save();
   await stage('one real native OS Enter on focused Open Arcify button');
   await nativeAction('Enter');
   const sidebarUrl='chrome-extension://'+extensionId+'/sidebar.html';
   receipt.panel=await until(async()=>{const r=await readWorker('(async()=>({events:globalThis.qaStartupPanelEvents||[],contexts:await chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]})}))()');receipt.lastPanel=r;await save();return r.events.some(e=>e.windowId===intended.windowId)&&r.contexts.some(c=>c.documentUrl===sidebarUrl)?r:null;},'exact native panel opened in original window',10000);
   assertNativeSidebarEvidence(receipt.panel.contexts,receipt.panel.events,{extensionId,windowId:intended.windowId});
   assert(receipt.panel.events.every(e=>e.tabId===undefined||e.tabId===-1||e.tabId===intended.id));
   const panelTarget=await browser.waitForTarget(t=>t.url()===sidebarUrl,{timeout:8000});
   const panelSession=await panelTarget.createCDPSession();
   try{receipt.panelDocument=await until(async()=>{const r=await panelSession.send('Runtime.evaluate',{expression:'(async()=>({url:location.href,tab:await chrome.tabs.getCurrent()||null,windowId:(await chrome.windows.getCurrent()).id,rows:document.querySelectorAll("#spaceSwitcher button[data-space-id]").length}))()',awaitPromise:true,returnByValue:true,userGesture:false});assert(!r.exceptionDetails);const v=r.result.value;return v.rows>0?v:null;},'native sidebar document rendered',8000)}
   finally{await panelSession.detach()}
   assert.equal(receipt.panelDocument.url,sidebarUrl);assert.equal(receipt.panelDocument.tab,null);assert.equal(receipt.panelDocument.windowId,intended.windowId);
   receipt.final=await state();verifyRestored(receipt.final);assert.deepEqual(fixtureSignature(receipt.final),fixtureSignature(receipt.before));
   assert(!receipt.final.windows.some(w=>w.tabs.some(t=>t.route==='prompt')));
 }else{assert.equal(receipt.after.diagnostic.reason,'disabled');assert.equal(popups.length,0)}
 await stage('verify same enabled registry ID after measurement without reinstalling');
 const coldManager=await newPage('chrome://extensions/');receipt.coldCard=await extensionCard(coldManager,extensionId);
 receipt.status='passed';await save();
 console.log('ARCIFY_NATIVE_STARTUP_RECEIPT '+JSON.stringify(receipt));
}catch(e){receipt.status='inconclusive';receipt.error=String(e.message).slice(0,600);console.error(receipt.error);process.exitCode=1;}
finally{
 try{if(browser){const p=browser.process();await timeout(browser.close(),10000,'cleanup browser close');if(p.exitCode===null)await timeout(new Promise(r=>p.once('exit',r)),10000,'cleanup exit')}}catch(e){receipt.cleanupError=String(e.message).slice(0,400);receipt.status='inconclusive-cleanup';process.exitCode=1;}
 server.closeAllConnections?.();server.close();
 try{await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});receipt.disposed=true}catch(e){receipt.cleanupError=String(e.message).slice(0,400);receipt.status='inconclusive-cleanup';process.exitCode=1}
 await save();console.log('ARCIFY_NATIVE_STARTUP_FINAL '+JSON.stringify(receipt));
}