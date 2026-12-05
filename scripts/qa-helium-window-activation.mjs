import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';

// This checks browser event semantics only. Never dispatch startup, inject a prompt,
// install persistently, or touch an existing profile. The hosted runner is disposable.
assert.equal(process.platform, 'win32');
const extension=path.resolve('dist'), executablePath=process.env.HELIUM_BIN;
assert(executablePath && path.isAbsolute(executablePath));
const digest=createHash('sha256').update(await readFile(path.join(extension,'background.js'))).digest('hex');
assert.equal(digest,'f0f5b4f249251ff5661c6ba1f527b7fcc119da5ff0c81132315727515e5c71fa');
const dir=path.resolve('test-results/helium-events');
await mkdir(dir,{recursive:true});
const receipt={product:'08c960a0b007d297800ec5a9fcb125b273431741',qaHead:process.env.ARCIFY_TEST_HEAD,
  helium:'0.22.6.1',build:digest,scope:'Warm, headed disposable Windows Helium; browser API event comparison only. Not a cold startup or physical keyboard observation.',status:'inconclusive'};
const save=()=>writeFile(path.join(dir,'receipt.json'),JSON.stringify(receipt,null,2));
const fixture=createServer((q,s)=>{if(!['/a1','/a2','/b1','/b2'].includes(q.url)){s.writeHead(404).end();return}
  s.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':"default-src 'none'",'Cache-Control':'no-store'}).end('<title>Window event fixture</title>')});
await new Promise((ok,no)=>{fixture.once('error',no);fixture.listen(0,'127.0.0.1',ok)});
const urls=['/a1','/a2','/b1','/b2'].map(s=>'http://127.0.0.1:'+fixture.address().port+s);
let browser,control;
try{
 const profile=await mkdtemp(path.join(os.tmpdir(),'arcify-qa-window-events-'));
 receipt.stage='launch headed Helium';await save();
 browser=await puppeteer.launch({executablePath,headless:false,pipe:true,userDataDir:profile,waitForInitialPage:false,enableExtensions:true,
  ignoreDefaultArgs:['--enable-unsafe-extension-debugging'],args:['--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--disable-extensions-except='+extension,'--load-extension='+extension]});
 receipt.browser=await browser.version();assert.match(receipt.browser,/158\.0\.8127\.107/);
 receipt.stage='identify unmodified Arcify and two ordinary synthetic windows';await save();
 const worker=await browser.waitForTarget(t=>t.type()==='service_worker' && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url()),{timeout:16000});
 control=await worker.createCDPSession();
 const observe=async()=>{
   const delay=ms=>new Promise(r=>setTimeout(r,ms));
   const wait=async(f,label)=>{for(let i=0;i<60;i++){const v=await f();if(v)return v;await delay(100)}throw Error('Precondition: '+label)};
   const rows=async id=>(await chrome.tabs.query({windowId:id})).sort((x,y)=>x.index-y.index);
   const a=await chrome.windows.create({type:'normal',focused:true,url:fixtureUrls.slice(0,2)});
   const b=await chrome.windows.create({type:'normal',focused:true,url:fixtureUrls.slice(2)});
   await wait(async()=>{const aa=await rows(a.id),bb=await rows(b.id);return aa.length===2&&bb.length===2&&[...aa,...bb].every(t=>t.status==='complete' && !t.pendingUrl)&&fixtureUrls.every((u,i)=>[...aa,...bb][i].url===u)},'four exact ordinary fixture pages');
   const aa=await rows(a.id),bb=await rows(b.id);const names=new Map([[a.id,'A'],[b.id,'B']]);
   const tabNames=new Map([[aa[0].id,'A1'],[aa[1].id,'A2'],[bb[0].id,'B1'],[bb[1].id,'B2']]);
   const state=async()=>({A:{focused:(await chrome.windows.get(a.id)).focused,active:tabNames.get((await rows(a.id)).find(t=>t.active)?.id)??'other'},B:{focused:(await chrome.windows.get(b.id)).focused,active:tabNames.get((await rows(b.id)).find(t=>t.active)?.id)??'other'}});
   await chrome.tabs.update(aa[0].id,{active:true});await chrome.tabs.update(bb[0].id,{active:true});await chrome.windows.update(a.id,{focused:true});
   await wait(async()=>{const s=await state();return s.A.focused&&!s.B.focused&&s.A.active==='A1'&&s.B.active==='B1'},'A focused and B not focused');
   await delay(400);
   let phase='baseline';const events=[];
   const activation=v=>events.push({phase,type:'tab',window:names.get(v.windowId)??'other',tab:tabNames.get(v.tabId)??'other'});
   const focus=id=>events.push({phase,type:'window',window:names.get(id)??(id===chrome.windows.WINDOW_ID_NONE?'none':'other')});
   chrome.tabs.onActivated.addListener(activation);chrome.windows.onFocusChanged.addListener(focus);
   try {
    const before=await state();phase='background tab selection';
    await chrome.tabs.update(bb[1].id,{active:true});
    await wait(()=>events.some(e=>e.phase===phase&&e.type==='tab'&&e.window==='B'&&e.tab==='B2'),'real B2 activation event');
    await delay(400);const background=await state();
    phase='window focus control';await chrome.windows.update(b.id,{focused:true});
    await wait(()=>events.some(e=>e.phase===phase&&e.type==='window'&&e.window==='B'),'real B focus event');
    await delay(400);const switched=await state();
    return {before,background,switched,events,extensionVersion:chrome.runtime.getManifest().version};
   } finally {chrome.tabs.onActivated.removeListener(activation);chrome.windows.onFocusChanged.removeListener(focus)}
 };
 const result=await control.send('Runtime.evaluate',{expression:'(async function(fixtureUrls){return ('+observe.toString()+')();})('+JSON.stringify(urls)+')',awaitPromise:true,returnByValue:true});
 if(result.exceptionDetails)throw Error(String(result.exceptionDetails.exception?.description??result.exceptionDetails.text).slice(0,420));
 receipt.observation=result.result.value;await save();
 const o=receipt.observation;assert.equal(o.extensionVersion,'5.1.0');
 assert.deepEqual(o.before,{A:{focused:true,active:'A1'},B:{focused:false,active:'B1'}});
 assert.deepEqual(o.background,{A:{focused:true,active:'A1'},B:{focused:false,active:'B2'}});
 assert.deepEqual(o.switched,{A:{focused:false,active:'A1'},B:{focused:true,active:'B2'}});
 const bg=o.events.filter(x=>x.phase==='background tab selection');assert(bg.some(x=>x.type==='tab'&&x.window==='B'&&x.tab==='B2'));
 assert(!bg.some(x=>x.type==='window'&&x.window!=='A'),'Background selection must not change observed window focus');
 assert(o.events.some(x=>x.phase==='window focus control'&&x.type==='window'&&x.window==='B'));
 receipt.status='passed';receipt.stage='native browser semantics verified';console.log(JSON.stringify(o));
}catch(e){receipt.error=String(e.message).slice(0,500);console.error(receipt.error);process.exitCode=1}
finally{await control?.detach().catch(()=>{});await browser?.close().catch(()=>{});fixture.close();await save()}
