// QA-only. No input file or profile parameter: the only input is the fixed synthetic HTML below.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import puppeteer from './paired-chrome-runtime/index.mjs';
import {inspectInstalledChromeRuntime, inspectChromeProcessRuntime, validateChromeLaunchArguments, validateNamespaceLaunchEnvironment, validateChromeNamespaceSandboxStatus} from './paired-chrome-sandbox.mjs';
import {readDeveloperModeDomState, developerModeStateReady, enableDeveloperModeViaUi} from './paired-chrome-extensions.mjs';

assert.equal(process.env.GITHUB_ACTIONS,'true'); assert.equal(process.env.GITHUB_HEAD_REF,'qa/migration-html-picker-20261205');
assert.match(process.env.DISPLAY || '',/^:\d+(\.0)?$/); validateNamespaceLaunchEnvironment(process.env,process.getuid());
const contents = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
  <DT><H3>Sample Migration Space</H3>
  <DL><p>
    <DT><A HREF="https://migration-sample.invalid/same">First &amp; original</A>
    <DT><H3>Projects</H3>
    <DL><p>
      <DT><H3>Nested</H3>
      <DL><p>
        <DT><A HREF="https://migration-sample.invalid/third">Third</A>
      </DL><p>
      <DT><H3>Empty</H3>
      <DL><p>
      </DL><p>
    </DL><p>
    <DT><A HREF="https://migration-sample.invalid/same">Second, same address</A>
    <DT><H3>Favorites</H3>
    <DL><p>
      <DT><A HREF="https://migration-sample.invalid/fav">Saved favorite</A>
    </DL><p>
    <DT><H3>Today Tabs</H3>
    <DL><p>
      <DT><A HREF="https://migration-sample.invalid/today">Saved today</A>
    </DL><p>
  </DL><p>
</DL><p>
`;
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
const report={head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),stages:[]};
const mark=async (stage,detail={})=>{report.stages.push({stage,...detail});await writeFile(join(out,'result.json'),JSON.stringify(report,null,2));console.log(stage,JSON.stringify(detail).slice(0,1200))};
const poll=async(fn,sec=20)=>{const end=Date.now()+sec*1000;let v;while(Date.now()<end){v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,150));}throw Error('Timed out: '+String(fn).slice(0,180));};
const tool=(bin,...args)=>execFileSync(bin,args,{encoding:'utf8',timeout:5000}).trim();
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
 tool('xdotool','key','ctrl+a','ctrl+c');await new Promise(r=>setTimeout(r,150));sameChooser();
 assert.equal(tool('xclip','-selection','clipboard','-o'),file);
 tool('xdotool','key','End');sameChooser();tool('xdotool','key','Return');await new Promise(r=>setTimeout(r,1700));
 if(isOwnedPicker(focused())){sameChooser();await mark('GTK still had its file chooser after location entry; using Open mnemonic');tool('xdotool','key','alt+o');}
 // Window managers may return focus to a different window or to the X root.
 // The observation below sends no input and must not be used as evidence of import.
 let finalFocus;try{finalFocus=focused()}catch(e){finalFocus={error:String(e)}}
 await mark('Exact scratch path verified; observing bookmark model without further picker input',{initialPicker:chooser.title,finalFocus,windowTree:tool('xwininfo','-root','-tree').slice(0,2400)});
 const lookup=()=>sidebar.evaluate(async()=>{const a=(await chrome.bookmarks.search({title:'Sample Migration Space'})).filter(n=>!n.url&&n.title==='Sample Migration Space');if(a.length>1)throw Error('Duplicate fixture folder');return a[0]?.id});
 let folder;try{folder=await poll(lookup);}catch(err){const tree=await sidebar.evaluate(()=>chrome.bookmarks.getTree());await mark('No synthetic folder under expected name after dialog closed',{scratchTree:tree});throw err;}
 const getRows=()=>sidebar.evaluate(async folder=>{const [t]=await chrome.bookmarks.getSubTree(folder);const rows=[];function walk(n,p){for(const c of n.children??[]){const path=[...p,c.title];rows.push({id:c.id,path:path.join('/'),url:c.url??null});walk(c,path)}}walk(t,[]);return rows;},folder);
 let tree=await getRows();const pairs=t=>t.map(r=>[r.path,r.url]);const missingEmpty=!tree.some(r=>r.path==='Projects/Empty');report.nativeLossless=!missingEmpty;
 await mark('Native imported subtree observed before any correction',{rows:tree,nativeLossless:report.nativeLossless});
 assert.deepEqual(pairs(tree),missingEmpty?expected.filter(([p])=>p!=='Projects/Empty'):expected);
 if(missingEmpty){
  const beforeRepair=tree;const parent=tree.find(r=>r.path==='Projects'&&r.url===null);assert(parent);
  await sidebar.evaluate(parentId=>chrome.bookmarks.create({parentId,title:'Empty',index:1}),parent.id);
  tree=await getRows();assert.deepEqual(tree.filter(r=>r.path!=='Projects/Empty'),beforeRepair);assert.deepEqual(pairs(tree),expected);
  await mark('Recreated only missing synthetic folder using bookmark API in the disposable copy',{path:'Projects/Empty',parentId:parent.id});
 }
 // Only move the synthetic subtree in this newly created profile.
 await sidebar.evaluate(async({folder,root})=>{await chrome.bookmarks.move(folder,{parentId:root});},{folder,root:before.roots[0]});
 await manager.close();await sidebar.bringToFront();await sidebar.reload();await sidebar.waitForFunction(async folder=>{const s=(await chrome.storage.local.get('spaces')).spaces?.find(s=>s.bookmarkFolderId===folder);return s&&[...document.querySelectorAll('#spaceSwitcher button')].some(b=>b.dataset.spaceId===s.id)}, {}, folder);
 const space=await sidebar.evaluate(async folder=>(await chrome.storage.local.get('spaces')).spaces.find(s=>s.bookmarkFolderId===folder).id,folder);
 await sidebar.click('#spaceSwitcher button[data-space-id="'+space+'"]');await sidebar.waitForSelector('.space.active [data-bookmark-id="'+tree.at(-1).id+'"]');
 const after=await sidebar.evaluate(async()=>({ids:[...document.querySelectorAll('.space.active [data-tab-type="pinned"] :is(.tab,.folder)[data-bookmark-id]')].map(n=>n.dataset.bookmarkId),
 opened:(await chrome.tabs.query({})).filter(t=>[t.url,t.pendingUrl].some(u=>u?.startsWith('https://migration-sample.invalid/'))).length,favorites:(await chrome.storage.local.get('persistentFavorites')).persistentFavorites??[]}));
 assert.deepEqual(after.ids,tree.map(x=>x.id));assert.equal(after.opened,0);assert.deepEqual(after.favorites,before.favorites);
 await sidebar.screenshot({path:join(out,'02-sidebar.png')});await mark('Imported tree after any explicit correction: all rendered identities in order and no auto-open',{ids:after.ids});report.pass=true;
}catch(e){report.error=String(e.stack??e);throw e}finally{await writeFile(join(out,'result.json'),JSON.stringify(report,null,2));await browser?.close();}
