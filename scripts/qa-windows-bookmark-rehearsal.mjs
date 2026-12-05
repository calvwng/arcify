// QA-only: GitHub-hosted Windows desktop, ephemeral Helium profile, fixed synthetic file only.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import puppeteer from 'puppeteer';
const exec=promisify(execFile);assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.platform,'win32');
assert.equal(process.env.ARCIFY_PRODUCT_HEAD,'5205d8060748048948a3b51b4d8ec16d483494ab');
const dir=await mkdtemp(join(process.env.RUNNER_TEMP,'synthetic-migration-'));
const file=resolve('docs/fixtures/arc-migration-rehearsal.html'),dist=resolve('dist'),out=resolve('test-results/bookmark-migration-win');
await mkdir(out,{recursive:true});const sha=b=>createHash('sha256').update(b).digest('hex');
const workerDigest=sha(await readFile(join(dist,'background.js')));assert.equal(workerDigest,process.env.ARCIFY_VERIFIED_WORKER_DIGEST);
const raw=await readFile(file);const report={schema:'arcify-windows-migration-v1',product:process.env.ARCIFY_PRODUCT_HEAD,workerDigest,fixtureDigest:sha(raw),qa:process.env.ARCIFY_TEST_HEAD,stages:[]};
const save=()=>writeFile(join(out,'receipt.json'),JSON.stringify(report,null,2));const mark=async(stage,detail={})=>{report.stages.push({stage,...detail});await save();console.log(stage,JSON.stringify(detail).slice(0,1700))};
const poll=async(fn,sec=25)=>{let v;const end=Date.now()+sec*1000;while(Date.now()<end){v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,150));}throw Error('Timed out '+String(fn).slice(0,90));};
const expected = [
 ['First & original','https://migration-sample.invalid/same'], ['Projects',null],
 ['Projects/Nested',null], ['Projects/Nested/Third','https://migration-sample.invalid/third'],
 ['Projects/Empty',null], ['Second, same address','https://migration-sample.invalid/same'],
 ['Favorites',null], ['Favorites/Saved favorite','https://migration-sample.invalid/fav'],
 ['Today Tabs',null], ['Today Tabs/Saved today','https://migration-sample.invalid/today']
];

let browser;
try{
 const exe=process.env.HELIUM_BIN;
 browser=await puppeteer.launch({executablePath:exe,headless:false,pipe:true,userDataDir:join(dir,'profile'),waitForInitialPage:false,enableExtensions:true,ignoreDefaultArgs:['about:blank','--enable-unsafe-extension-debugging'],args:['--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--disable-extensions-except='+dist,'--load-extension='+dist]});
 const proc=browser.process();assert.equal(resolve(proc.spawnfile).toLowerCase(),resolve(exe).toLowerCase());assert(!proc.spawnargs.some(a=>['--no-sandbox','--disable-sandbox','--disable-web-security','--enable-unsafe-extension-debugging'].includes(a)));assert.match(await browser.version(),/158\.0\.8127\.107/);
 const target=await browser.waitForTarget(t=>t.type()==='service_worker'&&/^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url()),{timeout:25000});const id=new URL(target.url()).hostname;
 const ses=await browser.target().createCDPSession();const start='about:blank#synthetic-migration';await ses.send('Target.createTarget',{url:start,newWindow:true,background:false});
 const sidebar=await (await browser.waitForTarget(t=>t.url()===start)).page();await ses.detach();
 await sidebar.goto('chrome-extension://'+id+'/sidebar.html');await sidebar.waitForSelector('#spaceSwitcher button[data-space-id]');
 await mark('Sealed product loaded in disposable Windows Helium',{browser:await browser.version(),officialHelium:'0.22.7.1'});
 const before=await sidebar.evaluate(async()=>({favorites:(await chrome.storage.local.get('persistentFavorites')).persistentFavorites??[],roots:(await chrome.bookmarks.search({title:'Arcify'})).filter(x=>!x.url&&x.title==='Arcify').map(x=>x.id),existing:(await chrome.bookmarks.search({title:'Sample Migration Space'})).length}));assert.equal(before.roots.length,1);assert.equal(before.existing,0);await sidebar.evaluate(()=>chrome.storage.sync.set({invertTabOrder:false}));
 const manager=await browser.newPage();await manager.goto('chrome://bookmarks/');await manager.bringToFront();
 const menu=await manager.waitForSelector('bookmarks-app >>> bookmarks-toolbar >>> #menuButton',{visible:true});await menu.click();
 const option=await poll(async()=>{for(const h of await manager.$$('bookmarks-app >>> bookmarks-command-manager >>> button.dropdown-item'))if(await h.evaluate(el=>el.getClientRects().length>0&&!el.disabled&&/^Import bookmarks/i.test(el.textContent.trim())))return h;return null});
 await option.click();await mark('Clicked visible Import bookmarks command');
 const result=await exec('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-File',resolve('scripts/qa-windows-bookmark-picker.ps1'),'-ChromePid',String(proc.pid),'-Sample',file],{timeout:35000});assert.match(result.stdout,/Selected exact repository fixture/);await mark('Exact file selected via owned Windows Open dialog');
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
 await mark('Imported tree after any explicit correction: all rendered identities in order and no auto-open',{ids:after.ids});report.pass=true;

}catch(e){report.error=String(e.stack??e);console.error(report.error);process.exitCode=1;}finally{await save();await browser?.close();}
