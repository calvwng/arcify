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
let browser, control, version, originalExtensionId;
const manifest=JSON.parse(await readFile(path.join(extension,'manifest.json'),'utf8'));
assert.equal(manifest.options_page,'options.html');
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
  assert.match(version,/158\.0\.8127\.107/,'unexpected Chromium build');
  const t=await browser.waitForTarget(t=>t.type()==='service_worker'&&/^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url()),{timeout:20000});
  const id=new URL(t.url()).hostname;
  if(originalExtensionId)assert.equal(id,originalExtensionId,'extension identity changed');else originalExtensionId=id;
}
async function openControl({relaunch=false}={}) {
  const url='chrome-extension://'+originalExtensionId+'/options.html#hosted-today-control';
  // On cold launch, make the isolated window first. Navigate from an
  // attached Page instead of racing Chrome's extension registration with
  // the initial Target.createTarget navigation.
  const initialUrl=relaunch?'about:blank#arcify-hosted-control':url;
  const cdp=await browser.target().createCDPSession();
  try {
    await cdp.send('Target.createTarget',{url:initialUrl,newWindow:true,background:true});
    const target=await browser.waitForTarget(t=>t.type()==='page'&&t.url()===initialUrl,{timeout:12000});
    const page=await target.page();
    assert(page,'Missing options page controller');

    const runtime=await until(async()=>{
      if(relaunch){
        try{await page.goto(url,{waitUntil:'domcontentloaded',timeout:4000});}
        catch(e){console.log(JSON.stringify({stage:'cold options navigation retry',error:e.name}));return false;}
      }else await page.waitForFunction(()=>document.readyState!=='loading',{timeout:10000});
      const context=await page.evaluate(()=>{
        const c=globalThis.chrome;
        const available=Boolean(c?.runtime?.id&&c.tabs?.query&&c.windows?.getAll&&c.storage?.local?.get&&c.bookmarks?.get);
        return {protocol:location.protocol,available,
          runtime:available?{id:c.runtime.id,name:c.runtime.getManifest().name,version:c.runtime.getManifest().version}:null};
      });
      if(!context.available){
        console.log(JSON.stringify({stage:'options API not ready',protocol:context.protocol}));
        if(!relaunch)throw Error('Options page does not expose the required Arcify APIs');
        return false;
      }
      return context.runtime;
    },'verified Arcify options APIs in the isolated controller',14000);
    assert.deepEqual(runtime,{id:originalExtensionId,name:manifest.name,version:manifest.version});
    return page;
  } finally {
    await cdp.detach();
  }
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
let stage='prepare an isolated pair of same-label and same-URL pinned rows';
try{
  await launch();control=await openControl({relaunch:true});
  const seed=await control.evaluate(async ({expected,url})=>{
    if(chrome.runtime.id!==expected)throw Error('wrong installed Arcify extension');
    const here=await chrome.tabs.getCurrent();
    await chrome.storage.sync.set({syncTabGroups:false,startupLauncherEnabled:false,onboardingCompleted:true});
    const read=await chrome.runtime.sendMessage({type:'spaceStore',action:'get'});
    if(!read?.success||!read.spaces[0]?.bookmarkFolderId)throw Error('no exact fixture Space');
    const space=read.spaces[0];
    const a=await chrome.bookmarks.create({parentId:space.bookmarkFolderId,title:'Identical pin',url});
    const b=await chrome.bookmarks.create({parentId:space.bookmarkFolderId,title:'Identical pin',url});
    const active=await chrome.runtime.sendMessage({type:'spaceStore',action:'activate',windowId:here.windowId,spaceId:space.id});
    if(!active?.success)throw Error('test Space activation failed');
    globalThis.__arcifyFixturePanelEvents=[];
    chrome.sidePanel.onOpened.addListener(event=>__arcifyFixturePanelEvents.push({windowId:event.windowId,path:event.path}));
    const button=document.createElement('button');button.id='run-native-fixture-panel';
    button.textContent='Open test sidebar';button.style='position:fixed;top:12px;left:12px;z-index:2147483647';
    button.addEventListener('click',e=>{
      globalThis.__arcifyOpenTrusted=e.isTrusted;
      chrome.sidePanel.open({windowId:here.windowId}).catch(error=>{globalThis.__arcifyOpenError=error.message;});
    },{once:true});
    document.body.append(button);
    return {a:a.id,b:b.id,win:here.windowId};
  },{expected:originalExtensionId,url:urls.shared});
  await control.bringToFront();
  await control.click('#run-native-fixture-panel');
  const panelURL='chrome-extension://'+originalExtensionId+'/sidebar.html';
  const panelProof=await until(async()=>{
    const e=await control.evaluate(async()=>({events:globalThis.__arcifyFixturePanelEvents,
      trusted:globalThis.__arcifyOpenTrusted,error:globalThis.__arcifyOpenError??null,
      contexts:await chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']})}));
    if(e.error)throw Error(e.error);
    const contexts=e.contexts.filter(c=>c.documentUrl===panelURL&&c.contextType==='SIDE_PANEL'&&!c.incognito);
    return e.trusted&&e.events.some(x=>x.windowId===seed.win&&['/sidebar.html','sidebar.html'].includes(x.path))&&contexts.length===1&&
      [seed.win,-1].includes(contexts[0].windowId)&&{trusted:true,eventWindow:seed.win,contextWindow:contexts[0].windowId};
  },'exact native browser SIDE_PANEL in isolated host',12000);
  const tab=await browser.waitForTarget(t=>t.url()===panelURL,{timeout:12000});
  const panel=await tab.asPage();
  const host=await panel.evaluate(async()=>({tab:await chrome.tabs.getCurrent()||null,w:(await chrome.windows.getCurrent()).id,
    visible:document.visibilityState==='visible'&&innerWidth>=100}));
  assert.deepEqual(host,{tab:null,w:seed.win,visible:true});
  const row=id=>'.space.active .tab[data-bookmark-id="'+id+'"]';
  for(const id of [seed.a,seed.b])await panel.waitForSelector(row(id),{visible:true,timeout:12000});
  const snapshot=()=>control.evaluate(async ids=>{
    const bookmarks=await chrome.bookmarks.get(ids);
    const tabs=(await chrome.tabs.query({})).map(t=>({id:t.id,url:t.url,index:t.index,windowId:t.windowId,active:t.active}));
    return {bookmarks,tabs,local:await chrome.storage.local.get(['spaces','pinnedTabStatesById','tabNameOverridesById'])};
  },[seed.a,seed.b]);
  const before=await snapshot();
  stage='exercise Edit pinned URL and native Cancel on the second exact duplicate pin';
  await panel.focus(row(seed.b));
  assert.equal(await panel.evaluate(()=>document.activeElement?.closest('.tab')?.dataset.bookmarkId),seed.b);
  await panel.keyboard.down('Shift');
  try{await panel.keyboard.press('F10');}finally{await panel.keyboard.up('Shift');}
  const rename='#tab-context-menu [data-action="editUrl"]';
  await panel.waitForSelector(rename,{visible:true,timeout:8000});
  await panel.focus(rename);
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('#tabEditDialog',{visible:true,timeout:10000});
  const client=await panel.createCDPSession();
  let ax;
  try{
    const tree=await client.send('Accessibility.getFullAXTree');
    ax=tree.nodes.filter(n=>n.role?.value==='dialog'&&!n.ignored).map(n=>({name:n.name?.value??null,description:n.description?.value??null}));
  }finally{await client.detach();}
  const editor=await panel.$eval('#tabEditDialog',node=>({focus:document.activeElement?.id,describedBy:node.getAttribute('aria-describedby')}));
  await panel.keyboard.type(' -- intentionally not saved');
  await panel.click('#tabEditCancel');
  await panel.waitForFunction(()=>!document.querySelector('#tabEditDialog'),{timeout:8000});
  await delay(400);
  const focused=await panel.evaluate(()=>document.activeElement?.closest('.tab')?.dataset.bookmarkId??null);
  assert.deepEqual(await snapshot(),before,'Cancel may not mutate exact pin bookmark state or browser tabs');
  console.log(JSON.stringify({outcome:'native-pin-url-editor-baseline',version,hash,panelProof,editor,ax,
    correctExactReturn:focused===seed.b,dialogHasDescription:ax.some(x=>Boolean(x.description)),
    cancelNoWrites:true,scope:'Unmodified public main in hosted current Windows Helium; not the unpublished pin menu candidate'}));
}catch(e){console.error('Helium pin editor baseline stopped at: '+stage);throw e;}
finally{
  try{if(browser)await close();}
  finally{server.close();await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:300});}
}
