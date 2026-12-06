// QA-only. No input file or profile parameter: the only input is the fixed synthetic HTML below.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,lstat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import puppeteer from './paired-chrome-runtime/index.mjs';
import {inspectInstalledChromeRuntime, inspectChromeProcessRuntime, validateChromeLaunchArguments, validateNamespaceLaunchEnvironment, validateChromeNamespaceSandboxStatus} from './paired-chrome-sandbox.mjs';
import {readDeveloperModeDomState, developerModeStateReady, enableDeveloperModeViaUi} from './paired-chrome-extensions.mjs';

assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.GITHUB_REPOSITORY,'calvwng/arcify');
assert.equal(process.env.GITHUB_EVENT_NAME,'pull_request');
assert.equal(process.env.GITHUB_HEAD_REF,'qa/migration-native-export-20261206');
const event=JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH,'utf8'));
const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(event.pull_request.head.repo.full_name,'calvwng/arcify');
assert.equal(event.pull_request.base.repo.full_name,'calvwng/arcify');
assert.equal(event.pull_request.head.ref,'qa/migration-native-export-20261206');
assert.equal(event.pull_request.base.ref,'main');
assert.match(event.pull_request.head.sha,/^[0-9a-f]{40}$/);
assert.equal(head,event.pull_request.head.sha);
assert.match(process.env.DISPLAY || '',/^:\d+(\.0)?$/); validateNamespaceLaunchEnvironment(process.env,process.getuid());
const fixture=await readFile(resolve('docs/fixtures/arc-migration-rehearsal.html'));
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
assert.equal(sha256(fixture),'f6613d99d36546af13de9038b5562fffa260d6a8dff4102c256138399a18fb43');
const contents=fixture;
const expected = [
 ['First & original','https://migration-sample.invalid/same'], ['Projects',null],
 ['Projects/Nested',null], ['Projects/Nested/Third','https://migration-sample.invalid/third'],
 ['Projects/Empty',null], ['Second, same address','https://migration-sample.invalid/same'],
 ['Favorites',null], ['Favorites/Saved favorite','https://migration-sample.invalid/fav'],
 ['Today Tabs',null], ['Today Tabs/Saved today','https://migration-sample.invalid/today']
];
const out=resolve('test-results/migration-html'); await mkdir(out,{recursive:true});
const dir=await mkdtemp(join(process.env.RUNNER_TEMP,'synthetic-bookmark-')),file=join(dir,'synthetic-bookmarks.html');
await writeFile(file,contents); await writeFile(join(out,'synthetic-bookmarks.html'),contents);
const report={head,fixtureSha256:sha256(fixture),scope:'synthetic import/re-export comparator, not Arc/Helium or extension migration acceptance',stages:[]};
const mark=async (stage,detail={})=>{report.stages.push({stage,...detail});await writeFile(join(out,'result.json'),JSON.stringify(report,null,2));console.log(stage,JSON.stringify(detail).slice(0,1200))};
const poll=async(fn,sec=20)=>{const end=Date.now()+sec*1000;let v;while(Date.now()<end){v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,150));}throw Error('Timed out: '+String(fn).slice(0,180));};
const tool=(bin,...args)=>execFileSync(bin,args,{encoding:'utf8',timeout:5000}).trim();
// Seed the disposable X11 clipboard to rule out a stale copy/readback.
const verifyPickerPath=async(check,path)=>{
 check();
 const sentinel='migration-path-readback-'+randomUUID();
 execFileSync('xclip',['-selection','clipboard','-i'],{input:sentinel,stdio:['pipe','ignore','ignore'],timeout:5000});
 assert.equal(tool('xclip','-selection','clipboard','-o'),sentinel);
 check();tool('xdotool','key','ctrl+a','ctrl+c');
 await new Promise(r=>setTimeout(r,150));check();
 assert.equal(tool('xclip','-selection','clipboard','-o'),path);
 tool('xdotool','key','End');check();
};
let browser;
try{
 const exe=await puppeteer.executablePath('chrome'); const inspected=await inspectInstalledChromeRuntime(exe);
 const launch={channel:'chrome',headless:false,pipe:true,enableExtensions:true,userDataDir:join(dir,'profile'),defaultViewport:{width:1280,height:850}};
 validateChromeLaunchArguments(await puppeteer.defaultArgs(launch));browser=await puppeteer.launch(launch);
 validateChromeLaunchArguments(browser.process().spawnargs);await inspectChromeProcessRuntime(browser.process().pid);
 assert.equal(await browser.version(),'Chrome/'+inspected.package.browserVersion);
 const sb=await browser.newPage();await sb.goto('chrome://sandbox/');await sb.waitForSelector('#sandbox-status tr');
 const st=await sb.evaluate(()=>({url:location.href,title:document.title,bodyText:document.body.innerText,evaluation:document.querySelector('#evaluation')?.innerText,rows:[...document.querySelectorAll('#sandbox-status tr')].map(tr=>{const [a,b]=tr.querySelectorAll('td');return {name:a?.textContent || '',value:b?.textContent || ''};})}));validateChromeNamespaceSandboxStatus(st);await sb.close();
 await mark('Sandboxed installed Chrome verified',{version:await browser.version()});
 const e=await browser.newPage();await e.goto('chrome://extensions/');
 await enableDeveloperModeViaUi({read:()=>e.evaluate(readDeveloperModeDomState),record:async()=>{},click:async()=>{
  assert(developerModeStateReady(await e.evaluate(readDeveloperModeDomState)));await e.click('extensions-manager >>> extensions-toolbar >>> #devMode');
 }});const id=await browser.installExtension(resolve('dist'));assert.match(id,/^[a-p]{32}$/);
 const sidebar=await browser.newPage();await sidebar.goto('chrome-extension://'+id+'/sidebar.html');await sidebar.waitForSelector('#spaceSwitcher button[data-space-id]');
 const before=await sidebar.evaluate(async()=>({favorites:(await chrome.storage.local.get('persistentFavorites')).persistentFavorites??[], roots:(await chrome.bookmarks.search({title:'Arcify'})).filter(x=>!x.url && x.title==='Arcify').map(n=>n.id),
 existing:(await chrome.bookmarks.search({title:'Sample Migration Space'})).length}));assert.equal(before.roots.length,1);assert.equal(before.existing,0);
 await sidebar.evaluate(()=>chrome.storage.sync.set({invertTabOrder:false}));
 const manager=await browser.newPage();await manager.goto('chrome://bookmarks/');await manager.bringToFront();
 const menu=await manager.waitForSelector('bookmarks-app >>> bookmarks-toolbar >>> #menuButton',{visible:true});const owner=tool('xdotool','getwindowfocus');assert.equal(tool('xdotool','getwindowname',owner),'Bookmarks - Google Chrome');assert.equal(Number(tool('xdotool','getwindowpid',owner)),browser.process().pid);await menu.click();
 const option=await poll(async()=>{for(const h of await manager.$$('bookmarks-app >>> bookmarks-command-manager >>> button.dropdown-item'))if(await h.evaluate(el=>el.getClientRects().length>0&&!el.disabled&&/^Import bookmarks/i.test(el.textContent.trim())))return h;return null});
 await manager.screenshot({path:join(out,'01-import-menu.png')});await option.click();await mark('Clicked visible Import bookmarks command');
 const focused=()=>{const id=tool('xdotool','getwindowfocus');let title=tool('xdotool','getwindowname',id);let properties=tool('xprop','-id',id,'WM_TRANSIENT_FOR','WM_CLASS','_NET_WM_PID','_NET_WM_WINDOW_TYPE');return {id,title,properties}};
 let last;let chooser;
 const isOwnedPicker=rec=>{
   const parent=rec.properties.match(/WM_TRANSIENT_FOR\(WINDOW\): window id # (0x[0-9a-f]+)/i)?.[1];
   const p=rec.properties.match(/_NET_WM_PID\(CARDINAL\) = ([0-9]+)/)?.[1];
   if(rec.title!=='Open File' || !parent || Number(parent)!==Number(owner) || !p || !rec.properties.includes('WM_CLASS(STRING) = "chrome", "Chrome"') || !rec.properties.includes('_NET_WM_WINDOW_TYPE_DIALOG')) return false;
   if(tool('xdotool','getwindowname',owner)!=='Bookmarks - Google Chrome' || Number(tool('xdotool','getwindowpid',owner))!==browser.process().pid) return false;
   let current=Number(p);for(let n=0;n<8 && current>1;n++){if(current===browser.process().pid)return true;current=Number(tool('ps','-o','ppid=','-p',String(current)));}
   return false;
 };
 try{chooser=await poll(async()=>{try{last=focused();return isOwnedPicker(last)?last:null;}catch(error){last={probeError:String(error)};return null;}},12)}catch(err){await mark('No verified focused Chrome picker',{last,owner,chromePid:browser.process().pid,tree:tool('xwininfo','-root','-tree').slice(0,3500)});throw err;}
 const sameChooser=()=>{const fresh=focused();assert(isOwnedPicker(fresh));assert.equal(fresh.id,chooser.id);assert.equal(fresh.title,chooser.title);assert.equal(fresh.properties,chooser.properties)};
 sameChooser();tool('xdotool','key','ctrl+l');await new Promise(r=>setTimeout(r,250));sameChooser();
 tool('xdotool','type','--clearmodifiers','--delay','12',file);await new Promise(r=>setTimeout(r,1000));sameChooser();
 // Verify GTK actually received the exact scratch path before activating Open.
 await verifyPickerPath(sameChooser,file);
 // Invoke the verified already-open native chooser's Open command once.
 tool('xdotool','key','alt+o');
 // Window managers may return focus to a different window or to the X root.
 // The observation below sends no input and must not be used as evidence of import.
 let finalFocus;try{finalFocus=focused()}catch(e){finalFocus={error:String(e)}}
 await mark('Exact scratch path verified; observing bookmark model without further picker input',{initialPicker:chooser.title,finalFocus,windowTree:tool('xwininfo','-root','-tree').slice(0,2400)});
 const lookup=()=>sidebar.evaluate(async()=>{const a=(await chrome.bookmarks.search({title:'Sample Migration Space'})).filter(n=>!n.url&&n.title==='Sample Migration Space');if(a.length>1)throw Error('Duplicate fixture folder');return a[0]?.id});
 let folder;try{folder=await poll(lookup);}catch(err){const tree=await sidebar.evaluate(()=>chrome.bookmarks.getTree());await mark('No synthetic folder under expected name after dialog closed',{scratchTree:tree});throw err;}
 const readTree=()=>sidebar.evaluate(async folder=>{const [t]=await chrome.bookmarks.getSubTree(folder);const rows=[];function walk(n,p){for(const c of n.children??[]){const path=[...p,c.title];rows.push({id:c.id,path:path.join('/'),url:c.url??null});walk(c,path)}}walk(t,[]);return rows;},folder);
 const original=await readTree();
 const withoutEmpty=expected.filter(([path])=>path!=='Projects/Empty');
 const rows=original.map(r=>[r.path,r.url]);
 const importedComplete=rows.length===expected.length;
 assert.deepEqual(rows,importedComplete?expected:withoutEmpty);
 await mark('Native import result before any repair',{rows:original,importedComplete});
 // Check both read-only comparator modes using an actual generated native export.
 // The actual wrapper path is read from this synthetic HTML only, never guessed.
 const compareScript=resolve('scripts/compare-bookmark-exports.py');
 const exportedPath=(output)=>JSON.parse(tool('python3','-c',`
import json,runpy,sys,pathlib
m=runpy.run_path(sys.argv[1])
def walk(rows, parents=()):
 for kind,title,value in rows:
  if kind=='folder':
   here=(*parents,title)
   if title=='Sample Migration Space': yield list(here)
   yield from walk(value,here)
paths=list(walk(m['read'](pathlib.Path(sys.argv[2]))))
assert len(paths)==1
print(json.dumps(paths[0]))
`,compareScript,output));
 const compare=(output,expectedCode)=>{
   const path=exportedPath(output);
   assert(path.length>0 && path.at(-1)==='Sample Migration Space');
   function run(args){
     let status=0, stdout;
     try{stdout=execFileSync('python3',[compareScript,file,output,...args],{encoding:'utf8',timeout:5000});}
     catch(err){status=err.status;stdout=err.stdout; if(typeof status!=='number')throw err;}
     assert.equal(status,expectedCode,stdout);
     assert.equal(stdout.includes('DIFFERENT: root/2/2: child count differs'),expectedCode===1);
     assert.equal(stdout.includes('MATCH: selected saved-link structure'),expectedCode===0);
     return stdout.trim();
   }
   const simple=run(['--folder','Sample Migration Space']);
   const explicit=run(['--source-path','Sample Migration Space','--scratch-path',...path]);
   return {path,simple,explicit};
 };
 const nativeSave=async(output,label)=>{
   // Only paths newly allocated inside this isolated runner workspace are used.
   assert.equal(output,join(dir,label+'.html'));
   await assert.rejects(lstat(output),{code:'ENOENT'});
   await manager.bringToFront();
   const current=tool('xdotool','getwindowfocus');
   assert.equal(current,owner);
   assert.equal(tool('xdotool','getwindowname',owner),'Bookmarks - Google Chrome');
   assert.equal(Number(tool('xdotool','getwindowpid',owner)),browser.process().pid);
   const button=await manager.waitForSelector('bookmarks-app >>> bookmarks-toolbar >>> #menuButton',{visible:true});
   await button.click();
   const choice=await poll(async()=>{for(const h of await manager.$$('bookmarks-app >>> bookmarks-command-manager >>> button.dropdown-item'))if(await h.evaluate(el=>el.getClientRects().length>0&&!el.disabled&&/^Export bookmarks/i.test(el.textContent.trim())))return h;return null});
   await manager.screenshot({path:join(out,label+'-menu.png')});
   await choice.click();await mark('Clicked visible Export bookmarks',{label});
   const isOwnedSave=rec=>{
     const parent=rec.properties.match(/WM_TRANSIENT_FOR\(WINDOW\): window id # (0x[0-9a-f]+)/i)?.[1];
     const p=rec.properties.match(/_NET_WM_PID\(CARDINAL\) = ([0-9]+)/)?.[1];
     if(!['Save File','Save As','Save As...','Save As…'].includes(rec.title) || !parent || Number(parent)!==Number(owner) || !p || !rec.properties.includes('WM_CLASS(STRING) = "chrome", "Chrome"') || !rec.properties.includes('_NET_WM_WINDOW_TYPE_DIALOG'))return false;
     if(tool('xdotool','getwindowname',owner)!=='Bookmarks - Google Chrome'||Number(tool('xdotool','getwindowpid',owner))!==browser.process().pid)return false;
     let ppid=Number(p);for(let n=0;n<8&&ppid>1;n++){if(ppid===browser.process().pid)return true;ppid=Number(tool('ps','-o','ppid=','-p',String(ppid)));}
     return false;
   };
   let recent,dialog;
   try{dialog=await poll(async()=>{try{recent=focused();return isOwnedSave(recent)?recent:null;}catch(err){recent={error:String(err)};return null}},12);}
   catch(err){await mark('No verified native save dialog',{label,recent,tree:tool('xwininfo','-root','-tree').slice(0,2400)});throw err;}
   const check=()=>{const now=focused();assert(isOwnedSave(now));assert.equal(now.id,dialog.id);assert.equal(now.title,dialog.title);assert.equal(now.properties,dialog.properties)};
   // Use the browser's genuine Save dialog, not filesystem output from extension APIs.
   check();tool('xdotool','key','ctrl+l');await new Promise(r=>setTimeout(r,250));check();
   tool('xdotool','key','ctrl+a');tool('xdotool','type','--clearmodifiers','--delay','12',output);await new Promise(r=>setTimeout(r,400));check();
   await verifyPickerPath(check,output);tool('xdotool','key','Return');
   // No second save activation, retry, or overwrite confirmation. Observe output only.
   await poll(async()=>{try{const file=await lstat(output);return file.isFile()&&file.size>0;}catch(err){if(err.code==='ENOENT')return false;throw err}},12);
   await new Promise(r=>setTimeout(r,350));
   assert((await lstat(output)).isFile());
   const lastFocus=focused();
   assert(!isOwnedSave(lastFocus),'Native save dialog remains open after file appeared');
   assert.notEqual(lastFocus.id,dialog.id);
   const bytes=await readFile(output);assert(bytes.length>0 && bytes.length<100000);
   const retained=join(out,label+'.html');
   await writeFile(retained,bytes,{flag:'wx'});
   const digest=sha256(bytes);
   assert.equal(sha256(await readFile(retained)),digest);
   await mark('Native generated export retained',{label,bytes:bytes.length,sha256:digest,picker:dialog.title});
   return retained;
 };
 const first=join(dir,'before-repair.html');
 const firstReceipt=await nativeSave(first,'before-repair');
 await mark('Initial native re-export comparator',{importedComplete,...compare(firstReceipt,importedComplete?0:1)});
 if(!importedComplete){
   const project=original.find(row=>row.path==='Projects'&&row.url===null);
   assert(project && original.filter(row=>row.path==='Projects').length===1);
   // Recreate only the known missing empty folder in the isolated exact fixture.
   const created=await sidebar.evaluate(async parentId=>chrome.bookmarks.create({parentId,title:'Empty'}),project.id);
   assert(created.id && created.parentId===project.id);
   const repaired=await readTree();
   assert.deepEqual(repaired.map(r=>[r.path,r.url]),expected);
   assert.deepEqual(repaired.filter(r=>r.id!==created.id),original);
   await mark('Recreated only missing empty fixture folder',{before:original.length,after:repaired.length});
   const second=join(dir,'after-repair.html');
   const secondReceipt=await nativeSave(second,'after-repair');
   await mark('Repair native re-export comparator',{...compare(secondReceipt,0)});
 }
 // A new-tab/Space import check is intentionally not claimed here.
 const unchanged=await sidebar.evaluate(async()=>({opened:(await chrome.tabs.query({})).filter(t=>[t.url,t.pendingUrl].some(u=>u?.startsWith('https://migration-sample.invalid/'))).length,favorites:(await chrome.storage.local.get('persistentFavorites')).persistentFavorites??[]}));
 assert.equal(unchanged.opened,0); assert.deepEqual(unchanged.favorites,before.favorites);
 await mark('No fixture URLs opened or Favorites changed'); report.pass=true;
}catch(e){report.error=String(e.stack??e);throw e}finally{await writeFile(join(out,'result.json'),JSON.stringify(report,null,2));await browser?.close();}
