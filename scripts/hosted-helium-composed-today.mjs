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
const scenario='composed-product-indistinguishable-histories';
const otherNamed=true;
const expectedLabelByRole={named:'Hosted QA Named Tab',rival:otherNamed?'Hosted QA Rival Tab':null};
const expectedSpaceByRole={named:'Hosted QA Blue',rival:otherNamed?'Hosted QA Amber':null};
const extension = path.resolve('dist');
const hash = createHash('sha256').update(await readFile(path.join(extension, 'background.js'))).digest('hex');
assert.equal(hash, 'b05212822839d6ac179778a8968215e882590f03419f857a0d8099da60567831');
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
  assert.match(version,/157\.0\.8103\.78/, 'unexpected Chromium build');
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
let warmRoles=null;
async function inventory(diagnostics=false){
  return control.evaluate(async ({urls,diagnostics,warmRoles})=>{
    const all=await chrome.tabs.query({});
    const current=await chrome.tabs.getCurrent();
    const scoped=all.filter(t=>Object.values(urls).includes(t.url));
    if(scoped.some(t=>t.windowId===current?.windowId))throw Error('Controller window contaminated the fixtures');
    const keys=['tabNameOverridesById','spaces'];
    if(diagnostics)keys.push('spaceTabSnapshot','spaceWindowSnapshot');
    const state=await chrome.storage.local.get(keys);
    const identical=scoped.filter(t=>t.url===urls['named-anchor']&&t.index===1);
    // During setup only, the just-returned native ID is sufficient to seed
    // each fixture. After shutdown no prior numerical ID is consulted.
    const roots=warmRoles?{named:identical.find(t=>t.windowId===warmRoles.named),rival:identical.find(t=>t.windowId===warmRoles.rival)}
      :{named:identical[0],rival:identical[1]};
    const tabs=Object.fromEntries(Object.entries(roots).filter(([,v])=>v).map(([k,v])=>[k,scoped.find(t=>t.windowId===v.windowId&&t.url===urls.shared)]));
    const aliases=state.tabNameOverridesById??{};
    let readback;
    if(diagnostics){
      // Every raw slot is represented, including blank/pending/browser-owned
      // rows. Do not publish arbitrary URLs, page titles, or arbitrary labels.
      const route=value=>{
        if(!value)return null;
        for(const [key,url] of Object.entries(urls))if(value===url)return key;
        if(['chrome://setup/','chrome://newtab/','about:blank'].includes(value))return value;
        if(value.startsWith(chrome.runtime.getURL('options.html')))return 'arcify-options';
        return 'other';
      };
      const label=value=>value==='Hosted QA Named Tab'?'named':value==='Hosted QA Rival Tab'?'rival':value?'other':null;
      const row=r=>({id:r.tabId??null,key:r.windowKey??null,at:r.tabIndex??null,route:route(r.url),
        space:r.spaceId??null,section:r.section??null,label:label(r.nameOverride?.name),
        closeHold:r.legacyDuplicateCloseHold===true,ownership:r.currentOwnership?.version??null});
      const sess=await chrome.storage.session.get(['spaceRestoreQueue','spaceWindowKeys','spaceRestoreWindowKeys','spaceRecoveryCandidates']);
      const fixture=r=>Object.values(urls).includes(r.url);
      readback={controllerWindow:current?.windowId??null,
        // Keep anchor-less windows too: a lazy/uncommitted anchor must not hide its strip.
        strips:all.filter(t=>t.windowId!==current?.windowId).map(t=>({win:t.windowId,id:t.id,at:t.index,
          committed:route(t.url),pending:route(t.pendingUrl),pinned:t.pinned,incognito:t.incognito,
          active:t.active,discarded:t.discarded??null,status:t.status??null,label:label(aliases[t.id]?.name),
          spaceIds:(state.spaces??[]).filter(s=>s.temporaryTabs?.includes(t.id)).map(s=>s.id)}))
          .sort((a,b)=>a.win-b.win||a.at-b.at),
        durableRows:(state.spaceTabSnapshot??[]).filter(fixture).map(row),
        durableStrips:(state.spaceWindowSnapshot??[]).filter(w=>w.tabs?.some(fixture)).map(w=>({key:w.key,role:w.recoveryRole??null,
          slots:w.tabs.map(t=>({at:t.index,committed:route(t.url),pending:route(t.pendingUrl),pinned:t.pinned}))})),
        pendingRows:(sess.spaceRestoreQueue??[]).filter(fixture).map(row),currentKeys:sess.spaceWindowKeys??[],
        recoveredKeys:sess.spaceRestoreWindowKeys??[],candidateIds:sess.spaceRecoveryCandidates??[]};
    }
    return {readback,roots,tabs,scopedCount:scoped.length,fixtureAliases:scoped.map(t=>[t.id,aliases[t.id]??null]),
      spaces:(state.spaces??[]).map(s=>({id:s.id,name:s.name,temporaryTabs:s.temporaryTabs??[]}))};
  },{urls,diagnostics,warmRoles});
}
const alias=(i,k)=>i.fixtureAliases.find(([id])=>id===i.tabs[k]?.id)?.[1]?.name;
let stage='prelaunch';
try{
  stage='launch pinned Windows browser';
  await launch();
  stage='verify the Arcify options page as the warm test controller';
  control=await openControl({relaunch:true});
  stage='create two isolated test windows';
  const warmPid=browser.process().pid;
  warmRoles=await control.evaluate(async urls=>{
    await chrome.storage.sync.set({syncTabGroups:false,startupLauncherEnabled:false,onboardingCompleted:true});
    const current=await chrome.tabs.getCurrent();
    if(!current)throw Error('Cannot identify the controller tab');
    const older=await chrome.windows.getAll({});
    const controller=await chrome.tabs.query({windowId:current.windowId});
    if(controller.length!==1||controller[0].id!==current.id)
      throw Error('The controller is not in its own window');
    const a=await chrome.windows.create({url:[urls.shared,urls['named-anchor']],focused:true});
    const b=await chrome.windows.create({url:[urls.shared,urls['named-anchor']],focused:true});
    if([a.id,b.id,current.windowId].some(id=>id==null)||new Set([a.id,b.id,current.windowId]).size!==3)
      throw Error('Missing separate windows');
    for(const w of older)if(w.id!==current.windowId)await chrome.windows.remove(w.id);
    await chrome.windows.update(a.id,{focused:true});
    return {named:a.id,rival:b.id};
  },urls);
  const paired=i=>i.scopedCount===4&&i.tabs.named&&i.tabs.rival&&i.tabs.named.windowId!==i.tabs.rival.windowId&&
    Object.values(i.tabs).every(t=>!t.pinned&&!t.incognito&&!t.pendingUrl&&t.index===0);
  let warm=await until(async()=>{const i=await inventory();return paired(i)&&Object.values(i.tabs).every(t=>t.active)&&i;},'both warm strips load at raw index 0');
  const seeds={};
  const seedRole=async role=>{
    stage='assign known label and Space for '+role;
    const renameUrl='chrome-extension://'+originalExtensionId+'/options.html#hosted-today-rename-'+role;
    const seed=await control.evaluate(async ({id,win,renameUrl,spaceName})=>{
      const request=async (action,extra={})=>{
        const out=await chrome.runtime.sendMessage({type:'spaceStore',action,...extra});
        if(!out?.success)throw Error('Arcify Space setup failed: '+JSON.stringify(out));
        return out.spaces;
      };
      const source=(await request('get'))[0];
      const parentId=(await chrome.bookmarks.get(source.bookmarkFolderId))[0].parentId;
      const folder=await chrome.bookmarks.create({parentId,title:spaceName});
      const target=(await request('get')).find(s=>s.bookmarkFolderId===folder.id);
      if(!target)throw Error('Test Space not found');
  
      // Seed membership via the Space store instead of impersonating a native
      // sidebar move. This tests restart ownership, not the Move menu.
      await request('assign',{tabId:id,spaceId:target.id,pinned:false,newTodayTab:true});
      const assigned=(await request('get')).find(s=>s.id===target.id);
      if(!assigned?.temporaryTabs?.includes(id))throw Error('Synthetic Today assignment was not persisted');
      await request('activate',{windowId:win,spaceId:target.id});
      // Rename checks the sender's window. The inactive options tab is a real
      // extension page in the owning fixture window and is removed before restart.
      const tab=await chrome.tabs.create({url:renameUrl,windowId:win,active:false});
      return {tabId:tab.id,spaceId:target.id,bookmarkFolderId:target.bookmarkFolderId};
    },{id:warm.tabs[role].id,win:warm.tabs[role].windowId,renameUrl,spaceName:expectedSpaceByRole[role]});
    stage='rename the synthetic tab from its owning window';
    try {
      const t=await browser.waitForTarget(t=>t.type()==='page'&&t.url()===renameUrl,{timeout:12000});
      const page=await t.page();
      assert(page,'Missing fixture rename page');
      await page.evaluate(async ({seed,id,win,extensionId,label})=>{
        const tab=await chrome.tabs.getCurrent();
        if(chrome.runtime.id!==extensionId||tab?.id!==seed.tabId||tab.windowId!==win||tab.active)
          throw Error('Rename page is not the inactive extension tab in the owning window');
        const req={type:'tabMenuAction',action:'describe',windowId:win,spaceId:seed.spaceId,bookmarkFolderId:seed.bookmarkFolderId,tabId:id};
        const describe=await chrome.runtime.sendMessage(req);
        if(!describe?.success||!describe.expected)throw Error('Tab context failed: '+JSON.stringify(describe));
        const response=await chrome.runtime.sendMessage({...req,action:'rename',expected:describe.expected,value:label});
        if(!response?.success)throw Error('Arcify rename failed: '+JSON.stringify(response));
      },{seed,id:warm.tabs[role].id,win:warm.tabs[role].windowId,extensionId:originalExtensionId,label:expectedLabelByRole[role]});
    } finally {
      await control.evaluate(id=>chrome.tabs.remove(id),seed.tabId);
    }
    stage='refresh the product checkpoint after removing the rename helper';
    await control.evaluate(async ({windowId,spaceId,helperId})=>{
      if((await chrome.tabs.query({windowId})).some(t=>t.id===helperId))
        throw Error('The temporary rename helper is still present');
      // Re-activate the already selected test Space through the ordinary app
      // writer. This waits for a real persisted layout after helper teardown.
      const saved=await chrome.runtime.sendMessage({type:'spaceStore',action:'activate',windowId,spaceId});
      if(!saved?.success)throw Error('Arcify did not checkpoint the settled warm window');
    },{windowId:warm.tabs[role].windowId,spaceId:seed.spaceId,helperId:seed.tabId});
    seeds[role]=seed;
  };
  await seedRole('named');
  if(otherNamed)await seedRole('rival');
  const inAssignedSpace=(i,role,owner=role)=>Boolean(seeds[owner]&&
    i.spaces.find(s=>s.id===seeds[owner].spaceId&&s.name===expectedSpaceByRole[owner])?.temporaryTabs?.includes(i.tabs[role]?.id));
  const namedOkay=i=>alias(i,'named')===expectedLabelByRole.named&&inAssignedSpace(i,'named');
  const rivalOkay=i=>otherNamed
    ?alias(i,'rival')===expectedLabelByRole.rival&&inAssignedSpace(i,'rival')
    :!alias(i,'rival');
  const safe=i=>!inAssignedSpace(i,'rival','named')&&(!otherNamed||!inAssignedSpace(i,'named','rival'))&&
    (!alias(i,'rival')||alias(i,'rival')===expectedLabelByRole.rival)&&
    (!alias(i,'named')||alias(i,'named')===expectedLabelByRole.named);
  const correct=i=>namedOkay(i)&&rivalOkay(i);
  stage='verify warm ownership after removing rename helper';
  warm=await until(async()=>{const i=await inventory();return paired(i)&&correct(i)&&safe(i)&&i;},'warm label and Space verified');
  stage='remove the controller and wait for the saved layout checkpoint';
  // Keep the page out of both fixture windows. Check the durable checkpoint
  // from that independent window, then close it before saving the session.
  // Product snapshots may include the controller window while it is open.
  const warmEvidence=await until(async()=>control.evaluate(async ({ids,named,rival,seeds,expectedLabelByRole,urls})=>{
    const s=await chrome.storage.local.get(['spaceTabSnapshot','spaceWindowSnapshot']);
    const all=await chrome.tabs.query({});
    const current=await chrome.tabs.getCurrent();
    const windows=new Set(all.filter(t=>ids.includes(t.id)).map(t=>t.windowId));
    const saved=ids.map(id=>s.spaceTabSnapshot?.find(r=>r.tabId===id));
    const keyFor=id=>saved[ids.indexOf(id)]?.windowKey;
    const correctRecord=(id,role)=>{
      const record=saved[ids.indexOf(id)];
      return seeds[role]?record?.spaceId===seeds[role].spaceId&&record?.nameOverride?.name===expectedLabelByRole[role]
                        :!record?.nameOverride?.name;
    };
    const exactStrip=(id,anchor)=>{
      const tabs=s.spaceWindowSnapshot?.find(r=>r.key===keyFor(id))?.tabs;
      return tabs?.length===2&&tabs.every((t,index)=>
        t.index===index&&!t.pinned&&t.url===(index===0?urls.shared:urls[anchor]));
    };
    const complete=current&&!windows.has(current.windowId)&&windows.size===2&&
      saved.every(r=>r?.windowKey)&&keyFor(named)!==keyFor(rival)&&
      exactStrip(named,'named-anchor')&&exactStrip(rival,'named-anchor')&&
      correctRecord(named,'named')&&correctRecord(rival,'rival');
    return complete?{namedRows:2,rivalRows:2,helperAbsent:true}:false;
  },{ids:[...Object.values(warm.tabs),...Object.values(warm.roots)].map(t=>t.id),
    named:warm.tabs.named.id,rival:warm.tabs.rival.id,seeds,expectedLabelByRole,urls}),
    'two exact durable warm strips with no rename helper and the expected label');
  await control.close();
  control=null;
  stage='confirm only the two fixture windows remain before shutdown';
  const pages=await browser.pages();
  assert.equal(pages.length,4,'Unexpected browser pages before restart');
  assert(pages.every(page=>Object.values(urls).includes(page.url())),'Unexpected nonfixture page before restart');
  stage='clean CDP close and cold relaunch';
  console.log(JSON.stringify({stage,version,warmPid,shutdown:'CDP Browser.close; not the Helium menu Exit',warmNamesVerified:true,warmEvidence}));
  assert.equal(await close(),warmPid);
  warmRoles=null;
  await launch();
  assert.notEqual(browser.process().pid,warmPid,'expected independent browser process');
  // Observe native restored targets before opening a new control window.
  const passiveFixtureTargets=browser.targets().filter(t=>t.type()==='page'&&Object.values(urls).includes(t.url())).length;
  console.log(JSON.stringify({stage:'before cold controller',passiveFixtureTargets}));
  stage='verify the Arcify options page as the cold test controller';
  control=await openControl({relaunch:true});
  stage='verify no cross-assignment while identical histories remain pending';
  const warmSpaceIds=Object.fromEntries(Object.entries(seeds).map(([key,value])=>[key,value.spaceId]));
  const observe=async()=>{
    const i=await inventory(true);
    const expectedSpaces=new Set(Object.values(warmSpaceIds));
    const aliasWrites=i.fixtureAliases.filter(([,value])=>Boolean(value));
    const fixtureIds=new Set(i.fixtureAliases.map(([id])=>id));
    const spaceWrites=i.spaces.filter(s=>expectedSpaces.has(s.id))
      .flatMap(s=>s.temporaryTabs.filter(id=>fixtureIds.has(id)).map(id=>[s.id,id]));
    const geometry=Boolean(paired(i)&&i.readback.strips.length===4&&i.readback.strips.every(t=>t.at===0
      ?t.committed==='shared'&&!t.pending&&!t.pinned&&!t.incognito
      :t.at===1&&t.committed==='named-anchor'&&!t.pending&&!t.pinned&&!t.incognito));
    const held=['named','rival'].every(role=>i.readback.pendingRows.filter(r=>r.label===role&&
      r.route==='shared'&&r.space===warmSpaceIds[role]).length===1);
    const evidence={geometry,held,warmSpaceIds,aliasWriteCount:aliasWrites.length,spaceWriteCount:spaceWrites.length,...i.readback};
    assert.equal(aliasWrites.length,0,'Indistinguishable window received a guessed label');
    assert.equal(spaceWrites.length,0,'Indistinguishable window received a guessed Space');
    return evidence;
  };
  const stable=async(label,check,ms)=>{
    let count=0,first,last,holdStart=null;
    try{
      return await until(async()=>{
        const observed=await observe();count++;last=observed;first??=last;
        if(!observed.held||!check(observed)){holdStart=null;return false;}
        holdStart??=Date.now();
        return Date.now()-holdStart>=ms&&observed;
      },label,22000);
    }finally{
      console.log(JSON.stringify({stage:label,scenario,warmPid,coldPid:browser.process().pid,
        observations:count,first,last}));
    }
  };
  const cold=await stable('both exact indistinguishable windows keep both recoveries queued',i=>i.geometry,5000);
  const target=cold.strips.find(t=>t.committed==='shared');
  const anchor=cold.strips.find(t=>t.win===target.win&&t.committed==='named-anchor');
  assert(target&&anchor);
  stage='close just one disposable same-URL tab without claiming historical identity';
  await control.evaluate(async ({target,anchor,urls})=>{
    const tabs=await chrome.tabs.query({windowId:target.win});
    if(tabs.length!==2||!tabs.some(t=>t.id===target.id&&t.index===0&&t.url===urls.shared&&!t.pendingUrl)||
      !tabs.some(t=>t.id===anchor.id&&t.index===1&&t.url===urls['named-anchor']&&!t.pendingUrl))
      throw Error('The exact disposable tab and companion changed before close');
    await chrome.tabs.remove(target.id);
  },{target,anchor,urls});
  await stable('surviving window and the one-tab strip still keep both histories queued',
    i=>i.strips.length===3&&!i.strips.some(t=>t.id===target.id)&&i.strips.some(t=>t.id===anchor.id&&t.at===0),2000);
  stage='open one fresh same-URL replacement into the exact disposable slot';
  const replacement=await control.evaluate(async ({target,anchor,urls})=>{
    const tabs=await chrome.tabs.query({windowId:target.win});
    if(tabs.length!==1||tabs[0].id!==anchor.id||tabs[0].index!==0||tabs[0].url!==urls['named-anchor']||tabs[0].pendingUrl)
      throw Error('Disposable anchor changed before refill');
    const tab=await chrome.tabs.create({windowId:target.win,index:0,active:true,url:urls.shared});
    if(!tab||tab.id===target.id||tab.windowId!==target.win)throw Error('Expected a fresh exact tab identity');
    return tab.id;
  },{target,anchor,urls});
  await stable('fresh same-URL replacement does not acquire either pending history',
    i=>i.geometry&&i.strips.some(t=>t.id===replacement&&t.win===target.win&&t.at===0)&&
      !i.strips.some(t=>t.id===target.id),5000);
  console.log(JSON.stringify({passed:true,scenario,version,warmPid,coldPid:browser.process().pid,extensionHash:hash,
    shutdown:'CDP Browser.close',passiveFixtureTargets,identicalWindows:2,retainedNamedHistories:2,
    noGuessedLabel:true,noGuessedSpace:true,minimumContinuousHoldMs:5000,replacementGuardPassed:true,
    scope:'Hosted Windows native Helium indistinguishable strips and disposable same-slot refill, not menu Exit or perpetual recovery'}));
}catch(e){console.error('Hosted Helium smoke stopped at: '+stage);throw e;}
finally{
  try{if(browser)await close();}
  finally{server.close();await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:300});}
}
