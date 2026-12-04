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
async function fixturePage(win,marker){
  const options='chrome-extension://'+originalExtensionId+'/options.html#'+marker;
  const tabId=await control.evaluate(async ({windowId,url})=>(await chrome.tabs.create({windowId,url,active:false})).id,{windowId:win,url:options});
  const target=await browser.waitForTarget(t=>t.type()==='page'&&t.url()===options,{timeout:12000});
  const page=await target.page();assert(page);
  await page.waitForFunction(()=>Boolean(globalThis.chrome?.runtime?.id),{timeout:10000});
  const readable=await page.evaluate(async ({tabId,win,id})=>{
    const tab=await chrome.tabs.getCurrent();
    return chrome.runtime.id===id&&tab?.id===tabId&&tab.windowId===win&&!tab.active;
  },{tabId,win,id:originalExtensionId});
  assert(readable,'Wrong fixture extension page');
  return {page,tabId};
}
let stage='warm launch';
try{
  await launch();control=await openControl({relaunch:true});
  const warmPid=browser.process().pid;
  const capabilities=await control.evaluate(()=>({
    create:typeof chrome.tabs.createSplit==='function',unsplit:typeof chrome.tabs.unsplit==='function'
  }));
  console.log(JSON.stringify({stage:'native capability',version,capabilities,hash}));
  if(!capabilities.create||!capabilities.unsplit){
    console.log(JSON.stringify({outcome:'unsupported-native-api',version,capabilities,productChecksAttempted:false,
      scope:'Pinned hosted Windows Helium portable build, headless; not menu Exit or latest EVOO profile'}));
  }else{
    stage='create a known left/right pair and unsplit decoy';
    const win=await control.evaluate(async urls=>{
      await chrome.storage.sync.set({syncTabGroups:false,startupLauncherEnabled:false,onboardingCompleted:true});
      const own=await chrome.tabs.getCurrent();
      const old=await chrome.windows.getAll();
      const win=await chrome.windows.create({url:[urls['named-anchor'],urls['rival-anchor']],focused:true});
      const decoy=await chrome.tabs.create({windowId:win.id,index:2,url:urls['rival-anchor'],active:false});
      if(!Number.isSafeInteger(decoy?.id))throw Error('Could not create exact decoy');
      for(const w of old)if(w.id!==own.windowId)await chrome.windows.remove(w.id);
      return win.id;
    },urls);
    const warm=await fixturePage(win,'split-warm');
    await until(async()=>warm.page.evaluate(async ({win,urls})=>{
      const rows=(await chrome.tabs.query({windowId:win})).filter(t=>[urls['named-anchor'],urls['rival-anchor']].includes(t.url))
        .sort((a,b)=>a.index-b.index);
      return rows.length===3&&rows.every((t,i)=>t.index===i&&t.status==='complete'&&!t.pendingUrl&&
        t.url===urls[i===0?'named-anchor':'rival-anchor']);
    },{win,urls}),'three committed Windows fixture tabs and exact original order',20000);
    const proof=await warm.page.evaluate(async ({win,urls})=>{
      const msg=async (type,action,fields={})=>{
        const r=await chrome.runtime.sendMessage({type,action,...fields});
        if(!r?.success)throw Error('Product request failed: '+type+' / '+action+' / '+r?.error);
        return r;
      };
      const {spaces}=await msg('spaceStore','get');
      const space=spaces[0];if(!space?.bookmarkFolderId)throw Error('No exact fixture Space');
      const ctx={windowId:win,spaceId:space.id,bookmarkFolderId:space.bookmarkFolderId};
      const original=(await chrome.tabs.query({windowId:win})).filter(t=>[urls['named-anchor'],urls['rival-anchor']].includes(t.url)).sort((a,b)=>a.index-b.index);
      if(original.length!==3||original[0].url!==urls['named-anchor']||original[1].url!==urls['rival-anchor']||original[2].url!==urls['rival-anchor'])
        throw Error('No stable three-tab warm fixture');
      for(const row of original)await msg('spaceStore','assign',{tabId:row.id,spaceId:space.id,pinned:false});
      await msg('spaceStore','activate',ctx);
      const entries=async()=>Promise.all(original.slice(0,2).map(async ({id})=>{
        const t=await chrome.tabs.get(id);
        return {tabId:id,url:t.url,index:t.index,groupId:t.groupId,pinned:t.pinned,splitViewId:t.splitViewId??-1};
      }));
      await msg('todaySplitAction','create',{...ctx,entries:await entries()});
      const pane=await entries();
      if(pane.length!==2||pane[0].splitViewId<0||pane[0].splitViewId!==pane[1].splitViewId||
        (await chrome.tabs.get(original[2].id)).splitViewId>=0)throw Error('Wrong native warm pair');
      const pin=await msg('splitPinAction','pin',{...ctx,entries:pane});
      if(!pin.bookmarkId)throw Error('Saved pin not committed');
      return {ctx,bookmarkId:pin.bookmarkId};
    },{win,urls});
    await control.evaluate(id=>chrome.tabs.remove(id),warm.tabId);
    await control.close();control=null;
    stage='clean process restart of the owned Windows profile';
    assert.equal(await close(),warmPid);
    await launch();assert.notEqual(browser.process().pid,warmPid);
    control=await openControl({relaunch:true});
    const cold=await until(async()=>control.evaluate(async urls=>{
      const tabs=await chrome.tabs.query({});
      const left=tabs.filter(t=>t.url===urls['named-anchor']);
      const right=tabs.filter(t=>t.url===urls['rival-anchor']);
      if(left.length!==1||right.length!==2||left[0].splitViewId<0)return false;
      const same=right.filter(t=>t.windowId===left[0].windowId&&t.splitViewId===left[0].splitViewId);
      const other=right.filter(t=>t.windowId===left[0].windowId&&t.splitViewId<0);
      return same.length===1&&other.length===1?{win:left[0].windowId,pair:[left[0].id,same[0].id],decoy:other[0].id}:false;
    },urls),'restored native split and distinct unsplit decoy');
    stage='open real side panel using a trusted click';
    const coldPage=await fixturePage(cold.win,'split-cold');
    const route={...proof.ctx,windowId:cold.win,bookmarkId:proof.bookmarkId};
    await coldPage.page.evaluate(async route=>{
      const ret=await chrome.runtime.sendMessage({type:'spaceStore',action:'activate',windowId:route.windowId,spaceId:route.spaceId});
      if(!ret?.success)throw Error('Unable to select the saved pin Space in the fixture window');
      globalThis.__arcifyNativeOpened=[];
      chrome.sidePanel.onOpened.addListener(event=>__arcifyNativeOpened.push({windowId:event.windowId,path:event.path,tabId:event.tabId??null}));
      const trigger=document.createElement('button');trigger.id='open-arcify-native-fixture';
      trigger.textContent='Open sidebar';trigger.style='position:fixed;top:12px;left:12px;z-index:2147483647';
      trigger.addEventListener('click',e=>{
        globalThis.__arcifyTrusted=e.isTrusted;
        chrome.sidePanel.open({windowId:route.windowId}).catch(error=>{globalThis.__arcifyOpenError=error.message;});
      },{once:true});
      document.body.append(trigger);
    },route);
    await coldPage.page.bringToFront();
    await coldPage.page.click('#open-arcify-native-fixture');
    const sidebarURL='chrome-extension://'+originalExtensionId+'/sidebar.html';
    const evidence=await until(async()=>{
      const e=await coldPage.page.evaluate(async()=>({events:globalThis.__arcifyNativeOpened,
        trusted:globalThis.__arcifyTrusted,error:globalThis.__arcifyOpenError??null,
        contexts:await chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']})}));
      if(e.error)throw Error('Native open rejected: '+e.error);
      const matching=e.contexts.filter(c=>c.documentUrl===sidebarURL&&c.contextType==='SIDE_PANEL'&&!c.incognito);
      if(!e.trusted||!e.events.length||matching.length!==1)return false;
      assert.ok(e.events.every(x=>x.windowId===cold.win&&x.tabId===null&&['sidebar.html','/sidebar.html'].includes(x.path)));
      assert.ok([cold.win,-1].includes(matching[0].windowId));
      return {trusted:true,rawContextWindow:matching[0].windowId,eventWindow:cold.win};
    },'exact native panel context and opener window',12000);
    const panelTarget=await browser.waitForTarget(t=>t.url()===sidebarURL,{timeout:12000});
    const panel=await panelTarget.asPage();
    const identity=await panel.evaluate(async()=>({tab:await chrome.tabs.getCurrent()||null,
      win:(await chrome.windows.getCurrent()).id,visible:document.visibilityState==='visible',width:innerWidth}));
    assert.equal(identity.tab,null,'An ordinary extension tab is not the native panel');
    assert.equal(identity.win,cold.win);
    assert(identity.visible&&identity.width>=100,'Native panel must be visible before UI evidence');
    console.log(JSON.stringify({stage:'native panel verified',version,evidence,visible:identity.visible,width:identity.width}));
    stage='click the saved pin and use real native sidebar controls';
    const row='.space.active .split-pin[data-bookmark-id="'+route.bookmarkId+'"] .tab-title-display';
    const dialog='.split-pin-recovery-dialog[open]';
    await panel.waitForSelector(row,{visible:true,timeout:12000});
    await panel.evaluate(({row,dialog})=>{
      globalThis.__nativeSplitClicks=[];
      document.addEventListener('click',event=>{
        if(event.target.closest(row))__nativeSplitClicks.push([event.isTrusted,'pin']);
        else if(event.target.closest(dialog+' button'))__nativeSplitClicks.push([event.isTrusted,event.target.textContent]);
      },true);
    },{row,dialog});
    const read=()=>coldPage.page.evaluate(async info=>{
      const state=await chrome.storage.session.get(['splitPinInstancesV1','splitPinFocusLinksV1']);
      return {tabs:(await chrome.tabs.query({windowId:info.win})).map(t=>({id:t.id,idx:t.index,url:t.url,split:t.splitViewId,active:t.active,
        pinned:t.pinned,group:t.groupId})).sort((a,b)=>a.id-b.id),
        bindings:Object.values(state.splitPinInstancesV1||{}).filter(x=>x.bookmarkId===info.bookmarkId),
        linked:Object.values(state.splitPinFocusLinksV1||{}).filter(x=>x.bookmarkId===info.bookmarkId)};
    },{win:cold.win,bookmarkId:route.bookmarkId});
    const before=await read();
    await panel.evaluate(()=>{
      globalThis.__nativeEscapes=[];
      document.addEventListener('keydown',event=>{
        if(event.key==='Escape'&&document.querySelector('.split-pin-recovery-dialog[open]'))
          globalThis.__nativeEscapes.push(event.isTrusted);
      },true);
    });
    const reviewOnce=async()=>{
      await panel.click(row);
      await panel.waitForSelector(dialog,{visible:true,timeout:10000});
      const review=await panel.$eval(dialog,el=>({label:el.querySelector('h2')?.textContent,
        candidate:el.querySelector('#splitFocusPairDescription')?.textContent,
        choices:[...el.querySelectorAll('button')].map(b=>b.textContent),initial:document.activeElement?.textContent}));
      assert.deepEqual(review.choices,['Focus existing','Open new','Cancel']);
      assert.equal(review.label,'Open saved Split View');
      assert.equal(review.initial,'Cancel');
      assert(cold.pair.every(id=>review.candidate?.includes('Tab '+id+' ·'))&&!review.candidate?.includes('Tab '+cold.decoy+' ·'));
      assert.deepEqual(await read(),before,'Review itself cannot change either native identity or active selection');
    };
    await reviewOnce();
    await panel.keyboard.press('Escape');
    await panel.waitForFunction(sel=>!document.querySelector(sel),{timeout:10000},dialog);
    assert.deepEqual(await read(),before,'Escape must not alter tabs, selection or links');
    const escapes=await panel.evaluate(()=>__nativeEscapes);
    assert.deepEqual(escapes,[true]);
    await reviewOnce();
    await panel.click(dialog+' button[aria-describedby="splitFocusPairDescription"]');
    const after=await until(async()=>{
      const state=await read();
      return state.linked.length===1&&state.linked[0].phase==='linked'&&
        state.tabs.find(t=>t.id===cold.pair[0])?.active&&state;
    },'one exact advisory link and the left original pane focused',13000);
    assert.equal(after.tabs.length,before.tabs.length);
    assert.deepEqual(after.bindings,before.bindings,'Focus existing must not promote ownership');
    assert.deepEqual(after.linked[0].entries.map(e=>e.tabId),cold.pair);
    assert.equal(after.tabs.find(t=>t.id===cold.decoy)?.active,false);
    for(const t of before.tabs){
      const x=after.tabs.find(a=>a.id===t.id);assert(x);
      for(const k of ['id','idx','url','split','pinned','group'])assert.deepEqual(x[k],t[k],k);
    }
    await panel.waitForFunction(ids=>{
      const rows=[...document.querySelectorAll('.space.active [data-tab-type="temporary"] .tab[data-tab-id]')];
      return ids.every(id=>rows.some(row=>Number(row.dataset.tabId)===id&&row.getClientRects().length>0));
    },{timeout:10000},cold.pair);
    const clicks=await panel.evaluate(()=>__nativeSplitClicks);
    assert.deepEqual(clicks,[[true,'pin'],[true,'pin'],[true,'Focus existing']]);
    console.log(JSON.stringify({outcome:'native-sidebar-cancel-and-focus-pass',version,warmPid,coldPid:browser.process().pid,hash,
      trustedPanel:evidence,originalCount:before.tabs.length,afterFocusCount:after.tabs.length,
      originalTodayRowsIntact:true,decoyExcluded:true,noStrongOwnership:true,escapes,clicks,
      scope:'Hosted current Windows Helium native SIDE_PANEL input, separate Chrome processes, not personal EVOO or browser menu Exit'}));
  }
}catch(e){console.error('Helium Split View probe stopped at: '+stage);throw e;}
finally {
  try{if(browser)await close();}
  finally{server.close();await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:300});}
}
