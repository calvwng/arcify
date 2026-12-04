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
  const expected=process.env.ARCIFY_HELIUM_CHROMIUM;
  assert(['157.0.8103.78','158.0.8127.107'].includes(expected)&&version.includes(expected),'unexpected Chromium build');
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
    stage='exercise exact saved Split View guard and focus-only endpoint';
    const coldPage=await fixturePage(cold.win,'split-cold');
    const result=await coldPage.page.evaluate(async ({cold,proof})=>{
      const route={...proof.ctx,windowId:cold.win,bookmarkId:proof.bookmarkId};
      const snapshot=async()=> (await chrome.tabs.query({windowId:cold.win})).map(t=>({id:t.id,windowId:t.windowId,index:t.index,url:t.url,
        splitViewId:t.splitViewId,groupId:t.groupId,pinned:t.pinned})).sort((a,b)=>a.id-b.id);
      const before=await snapshot();
      const scope=await chrome.runtime.sendMessage({type:'spaceStore',action:'activate',windowId:cold.win,spaceId:route.spaceId});
      if(!scope?.success)throw Error('Cold fixture Space unavailable');
      const activate=await chrome.runtime.sendMessage({type:'splitPinAction',action:'activate',...route});
      const candidate=activate?.candidates?.[0];
      if(!activate?.success||!activate.openReview||activate.candidates.length!==1||
        !cold.pair.every(id=>candidate.entries.some(e=>e.tabId===id))||candidate.entries.some(e=>e.tabId===cold.decoy))
        throw Error('Guard did not surface only the independently identified pair: '+activate?.error);
      if(JSON.stringify(before)!==JSON.stringify(await snapshot()))throw Error('Guard changed native tabs before a decision');
      const focus=await chrome.runtime.sendMessage({type:'splitPinAction',action:'focusExisting',...route,candidateToken:candidate.candidateToken});
      if(!focus?.success||!focus.tabIds||!cold.pair.every(id=>focus.tabIds.includes(id))||
        !(await chrome.tabs.get(cold.pair[0])).active|| (await chrome.tabs.get(cold.decoy)).active)
        throw Error('Focus did not stay scoped to the original pair: '+focus?.error);
      if(JSON.stringify(before)!==JSON.stringify(await snapshot()))throw Error('Focus altered native identities or grouping');
      // Remove only the explicitly created focus-only link, then exercise the
      // distinct user-authorized Open new path against the still-present old pair.
      const choices=await chrome.runtime.sendMessage({type:'splitPinAction',action:'attachCandidates',...route});
      if(!choices?.success||!choices.unlinkToken)throw Error('Focus-only link is not independently visible');
      const unlink=await chrome.runtime.sendMessage({type:'splitPinAction',action:'unlinkFocus',...route,candidateToken:choices.unlinkToken});
      if(!unlink?.success||JSON.stringify(before)!==JSON.stringify(await snapshot()))
        throw Error('Unlink changed tabs or was not confirmed');
      const review=await chrome.runtime.sendMessage({type:'splitPinAction',action:'activate',...route});
      if(!review?.success||!review.openReview||!review.openNewToken||review.candidates?.length!==1)
        throw Error('Explicit new-pair option is missing');
      const opening=await chrome.runtime.sendMessage({type:'splitPinAction',action:'openNew',...route,candidateToken:review.openNewToken});
      const oldSet=new Set(before.map(t=>t.id));
      const after=await snapshot(), newcomers=after.filter(t=>!oldSet.has(t.id));
      if(!opening?.success||opening.tabIds?.length!==2||after.length!==before.length+2||
        newcomers.length!==2||!newcomers.every(t=>opening.tabIds.includes(t.id)&&t.splitViewId>=0&&t.splitViewId===newcomers[0].splitViewId))
        throw Error('Open new did not create exactly one fresh native pair: '+opening?.error);
      for(const old of before){
        const live=after.find(t=>t.id===old.id);
        if(!live||['id','windowId','url','splitViewId','groupId','pinned'].some(k=>live[k]!==old[k]))
          throw Error('Open new changed an existing tab or native split');
      }
      const originalOrder=before.slice().sort((a,b)=>a.index-b.index).map(t=>t.id).join(',');
      if(after.filter(t=>oldSet.has(t.id)).sort((a,b)=>a.index-b.index).map(t=>t.id).join(',')!==originalOrder)
        throw Error('Open new reordered existing tabs');
      await chrome.tabs.update(cold.pair[0],{active:true});
      if(!(await chrome.tabs.get(cold.pair[0])).active)throw Error('Could not verify refocus negative control');
      const again=await chrome.runtime.sendMessage({type:'splitPinAction',action:'activate',...route});
      if(!again?.success||!again.reused||!opening.tabIds.every(id=>again.tabIds?.includes(id))||
        !(await chrome.tabs.get(opening.tabIds[0])).active||JSON.stringify(after)!==JSON.stringify(await snapshot()))
        throw Error('The repeat click endpoint did not reuse and focus the exact fresh native pair: '+again?.error);
      return {warmPinned:true,reviewCandidates:1,decoyExcluded:true,focusOnly:true,tabCountBefore:before.length,
        tabCountAfterFocusOnly:before.length,tabCountAfterExplicitOpen:after.length,repeatedTabCount:(await snapshot()).length,
        preservedOldPair:true,reusedFreshPair:true};
    },{cold,proof});
    console.log(JSON.stringify({outcome:'product-api-pass',version,hash,warmPid,coldPid:browser.process().pid,result,
      scope:'Hosted Windows Helium native APIs and installed extension endpoint, not native sidebar input or EVOO menu Exit'}));
  }
}catch(e){console.error('Helium Split View probe stopped at: '+stage);throw e;}
finally {
  try{if(browser)await close();}
  finally{server.close();await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:300});}
}
