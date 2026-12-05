import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';

// Real hosted browser, actual extension/worker, ordinary sidebar tab (not side
// panel), fresh profile, DOM keyboard delivery, only loopback fixture targets.
assert.equal(process.platform, 'win32');
const base=process.env.ARCIFY_VARIANT==='baseline';
assert(['baseline','candidate'].includes(process.env.ARCIFY_VARIANT));
const extension=path.resolve('dist'), executablePath=process.env.HELIUM_BIN;
assert(executablePath&&path.isAbsolute(executablePath));
const hash=async f=>createHash('sha256').update(await readFile(path.join(extension,f))).digest('hex');
const digest=await hash('sidebar.js');assert.equal(digest,process.env.ARCIFY_SIDEBAR_DIGEST);
assert.equal(await hash('background.js'),'1da3e67d886c6579c80eaada11a60a0ed1d80b4ebe0906a77fd92261f8642922');
const dir=path.resolve('test-results/helium-delete');await mkdir(dir,{recursive:true});
const receipt={product:process.env.ARCIFY_PRODUCT,variant:process.env.ARCIFY_VARIANT,sidebarDigest:digest,
  qaHead:process.env.ARCIFY_TEST_HEAD,scope:'Warm Windows Helium; genuine browser keyboard events in standalone extension sidebar document, actual native close results. Not native side-panel acceptance or Ctrl+W.',status:'inconclusive',stages:[]};
const save=()=>writeFile(path.join(dir,'receipt.json'),JSON.stringify(receipt,null,2));
const stage=async name=>{receipt.stage=name;receipt.stages.push(name);console.log('ARCIFY_DELETE_STAGE '+name);await save()};
const fixture=createServer((q,s)=>{if(!['/a','/b','/c'].includes(q.url)){s.writeHead(404).end();return}
 s.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':"default-src 'none'",'Cache-Control':'no-store'}).end('<title>Close fixture '+q.url+'</title>')});
await new Promise((ok,no)=>{fixture.once('error',no);fixture.listen(0,'127.0.0.1',ok)});
const urls=['/a','/b','/c'].map(s=>'http://127.0.0.1:'+fixture.address().port+s);
let browser, tracePage;
const timeout=(p,ms,label)=>{let id;return Promise.race([p,new Promise((_,no)=>{id=setTimeout(()=>no(Error('Timed out at '+label)),ms)})]).finally(()=>clearTimeout(id))};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
try{
 await stage('launch pinned disposable browser');
 const profile=await mkdtemp(path.join(os.tmpdir(),'arcify-qa-delete-'));
 browser=await puppeteer.launch({executablePath,headless:false,pipe:true,userDataDir:profile,waitForInitialPage:false,enableExtensions:true,
   ignoreDefaultArgs:['--enable-unsafe-extension-debugging'],args:['--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--disable-extensions-except='+extension,'--load-extension='+extension]});
 receipt.browser=await browser.version();assert.match(receipt.browser,/158\.0\.8127\.107/);
 const worker=await browser.waitForTarget(t=>t.type()==='service_worker'&&/^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url()),{timeout:16000});
 const id=new URL(worker.url()).hostname,root='chrome-extension://'+id+'/',sidebar=root+'sidebar.html';
 await stage('open trusted Options and confirm ordinary settings');
 const control=await timeout(browser.newPage(),12000,'opening control tab');
 await control.goto(root+'options.html#qa-close',{waitUntil:'domcontentloaded',timeout:12000});
 await control.waitForFunction(expected=>chrome.runtime.id===expected&&typeof chrome.windows?.getAll==='function',{timeout:10000},id);
 const settings=await control.evaluate(async()=>chrome.storage.sync.get({syncTabGroups:false}));
 assert.equal(settings.syncTabGroups,false,'fresh default browser settings required');
 await stage('open one normal synthetic fixture window');
 const windowId=await timeout(control.evaluate(async urls=>(await chrome.windows.create({type:'normal',focused:true,url:urls})).id,[...urls,sidebar]),18000,'create fixture window');
 const host=await browser.waitForTarget(t=>t.type()==='page'&&t.url()===sidebar,{timeout:15000});
 const page=await timeout(host.page(),10000,'obtain ordinary Sidebar tab'); tracePage=page;
 assert(page);
 const native=async()=>timeout(control.evaluate(async ({windowId,urls,sidebar})=>{
    const list=await chrome.tabs.query({windowId});
    return {tabs:list.filter(t=>urls.includes(t.url)).map(t=>({id:t.id,url:t.url,windowId:t.windowId,active:t.active,
      nativePinned:t.pinned,incognito:t.incognito,groupId:t.groupId,splitViewId:t.splitViewId??-1,status:t.status})),host:list.find(t=>t.url===sidebar)?.id??null};
 },{windowId,urls,sidebar}),10000,'read native fixture tabs');
 let before;
 for(let i=0;i<30;i++){before=await native();if(before.host&&before.tabs.length===3&&before.tabs.every(t=>t.status==='complete'))break;await delay(200)}
 assert(before.host&&before.tabs.length===3&&before.tabs.every(t=>!t.nativePinned&&!t.incognito&&t.groupId===-1&&t.splitViewId===-1&&t.status==='complete'));
 assert.equal(new Set(before.tabs.map(t=>t.url)).size,3);
 await control.evaluate(async ({id,windowId})=>{await chrome.tabs.update(id,{active:true});await chrome.windows.update(windowId,{focused:true})},{id:before.host,windowId});
 await page.bringToFront();
 await stage('verify standalone extension page and actual visible Today rows');
 const hosting=await page.evaluate(async()=>({url:location.href,id:(await chrome.tabs.getCurrent())?.id,window:(await chrome.windows.getCurrent()).id,version:chrome.runtime.getManifest().version}));
 assert.deepEqual(hosting,{url:sidebar,id:before.host,window:windowId,version:'5.1.0'});
 const fixtureIds=before.tabs.map(t=>t.id);
 const rowSel=id=>'.space.active [data-tab-type="temporary"] .tab[data-tab-id="'+id+'"]';
 await page.waitForFunction(ids=>ids.every(id=>{const rs=[...document.querySelectorAll('.space.active [data-tab-type="temporary"] .tab[data-tab-id="'+id+'"]')];return rs.length===1&&rs[0].getBoundingClientRect().height>0&&rs[0].tabIndex===0}),{timeout:18000},fixtureIds);
 // The fresh profile may display the optional guided tour. Dismiss it only via
 // its intended visible button; never inject an implementation state.
 if(await page.$eval('#coach-skip',e=>e.getBoundingClientRect().height>0).catch(()=>false)) {await page.click('#coach-skip');await page.waitForFunction(()=>document.getElementById('arcify-tour')?.hidden,{timeout:8000})}
 const order=await page.evaluate(ids=>[...document.querySelectorAll('.space.active [data-tab-type="temporary"] .tab[data-tab-id]')].map(r=>Number(r.dataset.tabId)).filter(id=>ids.includes(id)),fixtureIds);
 assert.equal(order.length,3);const [a,b,c]=order;
 receipt.fixture={before,order,hosting};await save();
 const observe=async()=>page.evaluate(()=>({focused:Number(document.activeElement?.matches('.tab')?document.activeElement.dataset.tabId:0),focus:document.hasFocus(),visible:document.visibilityState,
  selected:[...document.querySelectorAll('.space.active .today-selected')].map(r=>Number(r.dataset.tabId)),status:document.getElementById('favoritesDropStatus')?.textContent??''}));
 await page.evaluate(()=>{
    const trace=[];globalThis.qaSelectionTrace=trace;
    const add=(type,e={})=>{if(trace.length>=200)return;trace.push({type,key:e.key??null,trusted:e.isTrusted??null,
      row:Number(document.activeElement?.closest('.tab')?.dataset.tabId??0),focused:document.hasFocus(),visible:document.visibilityState,
      selected:[...document.querySelectorAll('.space.active .today-selected')].map(r=>Number(r.dataset.tabId))})};
    for(const type of ['focusin','keydown','keyup','mousedown','click']) document.addEventListener(type,e=>add(type,e),true);
    window.addEventListener('blur',e=>add('blur',e));window.addEventListener('focus',e=>add('focus',e));
    chrome.tabs.onActivated.addListener(()=>add('native activation'));
 });
 // Native window/tab creation and initial activation must settle before input.
 let previous=null,since=0,stable=false;
 for(let i=0;i<35;i++){const sample=await observe();const current=JSON.stringify({sample,rows:await native()});
   if(!sample.focus||sample.visible!=='visible'||sample.selected.length||previous!==current){previous=current;since=Date.now()}
   else if(Date.now()-since>=700){stable=true;break} await delay(100)}
 assert(stable,'initial ordinary focus and empty selection never settled');
 const focusViaTab=async expected=>{
    for(let i=0;i<40;i++){const o=await observe();if(o.focused===expected&&o.focus&&o.visible==='visible')return i;await page.keyboard.press('Tab')}
    throw Error('Tab focus did not reach exact fixture row '+expected);
 };
 await stage('select two exact rows with real modifier clicks');
 await page.keyboard.down('Control');try{
   await page.click(rowSel(a));const first=await observe();receipt.first=first;await save();
   assert.deepEqual(first.selected,[a]);
   await page.click(rowSel(b));
 }finally{await page.keyboard.up('Control')}
 const selected=await observe();receipt.selected=selected;await save();
 assert.deepEqual(selected.selected,[a,b]);assert.equal(selected.focused,b);
 await stage('move focus outside selection with real keyboard Tab');
 const steps=await focusViaTab(c);assert(steps>0);const intent=await observe();
 assert.equal(intent.focused,c);assert.deepEqual(intent.selected,[a,b]);assert(intent.focus&&intent.visible==='visible');
 receipt.intent={...intent,steps};await save();
 await stage('one ordinary Delete on unrelated focused row');await page.keyboard.press('Delete');
 if(base){
   for(let i=0;i<40;i++){const n=await native();if(!n.tabs.some(t=>t.id===c))break;await delay(250)}
   const after=await native();receipt.after=after;receipt.outcome=await observe();
   assert.deepEqual(after.tabs.map(t=>t.id).sort((x,y)=>x-y),[a,b].sort((x,y)=>x-y));
   assert.equal(after.host,before.host);
 }else{
   await page.waitForFunction(()=>document.getElementById('favoritesDropStatus')?.textContent.includes('Focus a selected row'),{timeout:7000});
   await delay(800);
   const blocked=await native(),notice=await observe();
   assert.deepEqual(blocked.tabs.map(t=>t.id).sort((x,y)=>x-y),[a,b,c].sort((x,y)=>x-y));assert.equal(blocked.host,before.host);
   assert.deepEqual(notice.selected,[a,b]);assert.equal(notice.focused,c);
   receipt.blocked={native:blocked,ui:notice};await save();
   await stage('return focus to selected row with real Shift+Tab');
   let found=false;for(let i=0;i<40;i++){const o=await observe();if(o.focused===b&&o.focus){found=true;break}await page.keyboard.down('Shift');try{await page.keyboard.press('Tab')}finally{await page.keyboard.up('Shift')}}
   assert(found);assert.deepEqual((await observe()).selected,[a,b]);
   await stage('one ordinary Delete on selected row');await page.keyboard.press('Delete');
   for(let i=0;i<40;i++){const n=await native();if(n.tabs.length===1&&n.tabs[0].id===c)break;await delay(250)}
   const after=await native();receipt.after=after;assert.deepEqual(after.tabs.map(t=>t.id),[c]);assert.equal(after.host,before.host);
 }
 receipt.status='passed';await stage('expected real close behavior observed');
 console.log(JSON.stringify(receipt));
}catch(e){receipt.error=String(e.message).slice(0,500);console.error(receipt.error);process.exitCode=1}
finally{if(tracePage)try{receipt.trace=await timeout(tracePage.evaluate(()=>globalThis.qaSelectionTrace),5000,'trace receipt')}catch{};console.log('ARCIFY_DELETE_RECEIPT '+JSON.stringify(receipt));await save();if(browser)await timeout(browser.close(),15000,'close disposable browser').catch(()=>{});fixture.close()}
