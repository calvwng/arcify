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
let stage='launch pinned newer Windows Helium';
try {
  await launch();control=await openControl({relaunch:true});
  assert.equal(hash,'f424e1f532b1c5221cdc8fb15f8b50515d6cd5d4afbdf0b808bc0e38916ef83d','unexpected exact #96 background bytes');
  stage='install an isolated trusted-click probe';
  const ready=await control.evaluate(async expected=>{
    const tab=await chrome.tabs.getCurrent();
    if(!tab||chrome.runtime.id!==expected)throw Error('Probe needs the exact options tab');
    const flags={nativeOpen:typeof chrome.sidePanel?.open==='function',openEvents:typeof chrome.sidePanel?.onOpened?.addListener==='function',
      runtimeContexts:typeof chrome.runtime?.getContexts==='function'};
    if(!Object.values(flags).every(Boolean))return {flags,win:tab.windowId};
    let result;
    globalThis.__hostedNativePanelProbe={events:[],input:null,read:()=>result};
    chrome.sidePanel.onOpened.addListener(event=>globalThis.__hostedNativePanelProbe.events.push({
      windowId:event.windowId,tabId:event.tabId??null,path:event.path
    }));
    const button=document.createElement('button');
    button.id='isolated-probe-open-side-panel';
    button.textContent='Open native side panel in this disposable window';
    button.style='position:fixed;top:12px;left:12px;z-index:2147483647';
    button.addEventListener('click',async (e)=>{
      globalThis.__hostedNativePanelProbe.input=e.isTrusted;
      try {await chrome.sidePanel.open({windowId:tab.windowId});result={openPromiseFulfilled:true};}
      catch(error){result={openPromiseFulfilled:false,exactError:String(error?.message||error)};}
    },{once:true});
    document.body.append(button);
    return {flags,win:tab.windowId};
  },originalExtensionId);
  if(!Object.values(ready.flags).every(Boolean)){
    console.log(JSON.stringify({outcome:'native-panel-api-unavailable',version,flags:ready.flags,
      scope:'Hosted 0.22.6.1 headless; no assertion about physical Helium UI'}));
  }else{
    await control.bringToFront();
    stage='deliver one trusted click and observe native panel context';
    await control.click('#isolated-probe-open-side-panel');
    let measured=null;
    for(let attempt=0;attempt<40;attempt++){
      measured=await control.evaluate(async win=>{
        const p=globalThis.__hostedNativePanelProbe;
        const panel=(await chrome.runtime.getContexts({contextTypes:['SIDE_PANEL'],windowIds:[win]}))
          .map(c=>({contextType:c.contextType,windowId:c.windowId,documentUrl:c.documentUrl}));
        return {trusted:p.input,events:p.events,reply:p.read()??null,panel};
      },ready.win);
      if(measured.reply?.openPromiseFulfilled===false||(measured.events.length&&measured.panel.length))break;
      await delay(200);
    }
    assert.equal(measured?.trusted,true,'Missing trusted click');
    const expected='chrome-extension://'+originalExtensionId+'/sidebar.html';
    const panel=measured.panel.filter(c=>c.contextType==='SIDE_PANEL'&&c.windowId===ready.win&&c.documentUrl===expected);
    const observed=measured.events.some(e=>e.windowId===ready.win&&e.tabId===null&&e.path==='sidebar.html')&&panel.length===1;
    console.log(JSON.stringify({outcome:observed?'true-native-sidebar-observed':'native-sidebar-not-confirmed',
      version,hash,winguard:ready.win,...measured,scope:'One trusted native-open click on hosted Windows Helium headless; not a pin-menu or native EVOO claim.'}));
  }
}catch(e){console.error('Helium native sidebar probe stopped at: '+stage);throw e;}
finally{
  try{if(browser)await close();}
  finally{server.close();await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:300});}
}
