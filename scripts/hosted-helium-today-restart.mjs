import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';

const executablePath = process.env.HELIUM_BIN;
assert(process.platform === 'win32' && executablePath && path.isAbsolute(executablePath),
  'Use the pinned Windows Helium executable on a disposable runner');
const extension = path.resolve('dist');
const hash = createHash('sha256').update(await readFile(path.join(extension, 'background.js'))).digest('hex');
assert.equal(hash, '7bc7ced08d44b99d536472211804dbbca100019cf963951b40a4d1561a86f5ce');
const profile = await mkdtemp(path.join(os.tmpdir(), 'arcify-hosted-helium-'));
const server = createServer((req, res) => {
  if (!['/shared', '/named-anchor', '/rival-anchor'].includes(req.url)) {
    res.writeHead(404).end(); return;
  }
  res.writeHead(200, {'content-type':'text/html','cache-control':'no-store','content-security-policy':"default-src 'none'"}).end('<title>Arcify synthetic tab</title>');
});
await new Promise((ok, no) => {server.once('error', no);server.listen(0,'127.0.0.1',ok);});
const base = 'http://127.0.0.1:' + server.address().port;
const urls = Object.fromEntries(['shared','named-anchor','rival-anchor'].map(k => [k, base+'/'+k]));
let browser, worker, version, originalExtensionId;
const delay = ms => new Promise(r=>setTimeout(r,ms));
async function until(fn, label, ms = 14000) {
  const end=Date.now()+ms;
  while(Date.now()<end){const result=await fn();if(result)return result;await delay(200);}
  throw Error('Timed out: '+label);
}
async function launch() {
  browser=await puppeteer.launch({executablePath,headless:true,pipe:true,userDataDir:profile,
    waitForInitialPage:false,enableExtensions:true,
    ignoreDefaultArgs:['about:blank','--enable-unsafe-extension-debugging'],
    args:['--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--restore-last-session','--disable-extensions-except='+extension,'--load-extension='+extension]});
  version=await browser.version();
  assert.match(version,/157\.0\.8103\.78/, 'unexpected Chromium build');
  const t=await browser.waitForTarget(t=>t.type()==='service_worker'&&/^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url()),{timeout:20000});
  worker=await t.worker();assert(worker,'Arcify worker missing');
  const id=new URL(t.url()).hostname;
  if(originalExtensionId)assert.equal(id,originalExtensionId,'extension identity changed');else originalExtensionId=id;
}
async function close() {
  const p=browser.process();assert(p&&p.pid);
  await browser.close();
  if(p.exitCode===null&&p.signalCode===null)await new Promise((ok,no)=>{
    const tm=setTimeout(()=>no(Error('Browser did not exit')),10000);
    p.once('exit',()=>{clearTimeout(tm);ok();});
  });
  assert.equal(p.exitCode,0,'browser did not exit cleanly');
  assert.equal(p.signalCode,null);
  browser=null;return p.pid;
}
async function inventory(){
  return worker.evaluate(async urls=>{
    const all=await chrome.tabs.query({});
    const scoped=all.filter(t=>Object.values(urls).includes(t.url));
    const state=await chrome.storage.local.get(['tabNameOverridesById','spaces']);
    const roots={named:scoped.find(t=>t.url===urls['named-anchor']),rival:scoped.find(t=>t.url===urls['rival-anchor'])};
    const tabs=Object.fromEntries(Object.entries(roots).filter(([,v])=>v).map(([k,v])=>[k,scoped.find(t=>t.windowId===v.windowId&&t.url===urls.shared)]));
    const aliases=state.tabNameOverridesById??{};
    return {roots,tabs,scopedCount:scoped.length,fixtureAliases:scoped.map(t=>[t.id,aliases[t.id]??null]),
      spaces:(state.spaces??[]).map(s=>({id:s.id,name:s.name,temporaryTabs:s.temporaryTabs??[]}))};
  },urls);
}
const alias=(i,k)=>i.fixtureAliases.find(([id])=>id===i.tabs[k]?.id)?.[1]?.name;
let stage='prelaunch';
try{
  stage='launch pinned Windows browser';
  await launch();
  stage='create two isolated test windows';
  const warmPid=browser.process().pid;
  await worker.evaluate(async urls=>{
    await chrome.storage.sync.set({syncTabGroups:false,startupLauncherEnabled:false,onboardingCompleted:true});
    const older=await chrome.windows.getAll({});
    const a=await chrome.windows.create({url:[urls.shared,urls['named-anchor']],focused:true});
    await chrome.windows.create({url:[urls.shared,urls['rival-anchor']],focused:true});
    for(const w of older)await chrome.windows.remove(w.id);
    await chrome.windows.update(a.id,{focused:true});
  },urls);
  const paired=i=>i.scopedCount===4&&i.tabs.named&&i.tabs.rival&&i.tabs.named.windowId!==i.tabs.rival.windowId&&
    Object.values(i.tabs).every(t=>!t.pinned&&!t.incognito&&!t.pendingUrl&&t.index===0);
  let warm=await until(async()=>{const i=await inventory();return paired(i)&&Object.values(i.tabs).every(t=>t.active)&&i;},'both warm strips load at raw index 0');
  stage='assign known label and Space';
  const control=await browser.newPage();
  await control.goto('chrome-extension://'+originalExtensionId+'/options.html', {waitUntil:'domcontentloaded'});
  try { await control.evaluate(async ({id,win,url})=>{
    const request=async (action,extra={})=>{const out=await chrome.runtime.sendMessage({type:'spaceStore',action,...extra});assertOK(out);return out.spaces;};
    function assertOK(x){if(!x?.success)throw Error('Arcify request failed: '+JSON.stringify(x));}
    const spaces=await request('get');
    const source=spaces[0];
    const parentId=(await chrome.bookmarks.get(source.bookmarkFolderId))[0].parentId;
    const folder=await chrome.bookmarks.create({parentId,title:'Hosted QA Blue'});
    const target=(await request('get')).find(s=>s.bookmarkFolderId===folder.id);
    if(!target)throw Error('Test Space not found');
    await request('activate',{windowId:win,spaceId:source.id});
    const repr=(await chrome.storage.local.get('todayOrderRepresentation')).todayOrderRepresentation;
    const move=await chrome.runtime.sendMessage({type:'moveTodayTabsToSpace',inverted:!!repr?.inverted,windowId:win,spaceId:source.id,
      bookmarkFolderId:source.bookmarkFolderId,destinationSpaceId:target.id,destinationBookmarkFolderId:target.bookmarkFolderId,entries:[{tabId:id,url}]});
    assertOK(move);
    if(!move.batch?.completed?.includes(id)||move.batch?.uncertain)throw Error('Move did not commit');
    await request('activate',{windowId:win,spaceId:target.id});
    const req={type:'tabMenuAction',action:'describe',windowId:win,spaceId:target.id,bookmarkFolderId:target.bookmarkFolderId,tabId:id};
    const describe=await chrome.runtime.sendMessage(req);
    if(!describe?.expected)throw Error('Missing synthetic tab rename context');
    const rename=await chrome.runtime.sendMessage({...req,action:'rename',expected:describe.expected,value:'Hosted QA Named Tab'});
    assertOK(rename);
  },{id:warm.tabs.named.id,win:warm.tabs.named.windowId,url:urls.shared}); }
  finally { await control.close(); }
  const blue=i=>i.spaces.find(s=>s.name==='Hosted QA Blue')?.temporaryTabs??[];
  const correct=i=>alias(i,'named')==='Hosted QA Named Tab'&&blue(i).includes(i.tabs.named?.id);
  const safe=i=>!alias(i,'rival')&&!blue(i).includes(i.tabs.rival?.id);
  warm=await until(async()=>{const i=await inventory();return paired(i)&&correct(i)&&safe(i)&&i;},'warm label and Space verified');
  stage='wait for the saved layout checkpoint';
  await until(async()=>worker.evaluate(async ({ids})=>{
    const s=await chrome.storage.local.get(['spaceTabSnapshot','spaceWindowSnapshot']);
    return ids.every(id=>s.spaceTabSnapshot?.some(r=>r.tabId===id))&&s.spaceWindowSnapshot?.length===2;
  },{ids:[...Object.values(warm.tabs),...Object.values(warm.roots)].map(t=>t.id)}),'four durable warm rows');
  stage='clean CDP close and cold relaunch';
  console.log(JSON.stringify({stage,version,warmPid,shutdown:'CDP Browser.close; not the Helium menu Exit',warmNamesVerified:true}));
  assert.equal(await close(),warmPid);
  await launch();
  assert.notEqual(browser.process().pid,warmPid,'expected independent browser process');
  stage='validate restored ownership';
  const cold=await until(async()=>{
    const i=await inventory();
    if(i.tabs.rival)assert(safe(i),'wrong-window label or Space assignment');
    return paired(i)&&correct(i)&&i;
  },'restored label and Space in owning window',20000);
  console.log(JSON.stringify({passed:true,version,extensionId:originalExtensionId,warmPid,coldPid:browser.process().pid,
    shutdown:'CDP Browser.close',extensionHash:hash,restoredWindows:2,syntheticFixtureTabs:cold.scopedCount,
    namedLabelRestored:true,namedSpaceRestored:true,rivalNotAssigned:true,scope:'Hosted Windows native Helium post-startup smoke; not first-decision telemetry or menu Exit'}));
}catch(e){console.error('Hosted Helium smoke stopped at: '+stage);throw e;}
finally{
  try{if(browser)await close();}
  finally{server.close();await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:300});}
}
