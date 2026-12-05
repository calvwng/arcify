// Independent slice: fresh hosted Chrome and profile, packaged sidebar document
// in a real browser tab (not a physical Helium sidebar). All data is synthetic.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import puppeteer from './paired-chrome-runtime/index.mjs';
import {readDeveloperModeDomState,developerModeStateReady,enableDeveloperModeViaUi} from './paired-chrome-extensions.mjs';
import {CHROME_EXECUTABLE,inspectInstalledChromeRuntime,inspectChromeProcessRuntime,validateChromeLaunchArguments,validateNamespaceLaunchEnvironment,validateChromeNamespaceSandboxStatus} from './paired-chrome-sandbox.mjs';

assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.CI,'true');
validateNamespaceLaunchEnvironment(process.env,process.getuid());
const root=path.resolve(import.meta.dirname,'..'), dist=path.join(root,'dist'), output=path.join(root,'test-results/layout-exhaustion');
await mkdir(output,{recursive:true});
const receipt={schema:'arcify-saved-pin-twins-v1',head:process.env.ARCIFY_TEST_HEAD,checks:[],status:'started'},save=()=>writeFile(path.join(output,'saved-pin-twins.json'),JSON.stringify(receipt,null,2));
const scratch=await mkdtemp(path.join(os.tmpdir(),'arcify-saved-pin-twins-'));
const server=createServer((_q,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end('<title>Ordinary native page</title><p>Synthetic saved-pin check</p>');});
let browser,controller;
try{
    await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
    const url='http://127.0.0.1:'+server.address().port+'/twins';
    const launch={channel:'chrome',headless:false,pipe:true,enableExtensions:true,userDataDir:scratch,timeout:60000,protocolTimeout:30000};
    receipt.runtime=await inspectInstalledChromeRuntime(CHROME_EXECUTABLE);
    validateChromeLaunchArguments(await puppeteer.defaultArgs(structuredClone(launch)));
    browser=await puppeteer.launch(launch);assert.equal(browser.process().spawnfile,CHROME_EXECUTABLE);validateChromeLaunchArguments(browser.process().spawnargs);
    await inspectChromeProcessRuntime(browser.process().pid);receipt.version=await browser.version();
    const sandbox=await browser.newPage();await sandbox.goto('chrome://sandbox/');
    await sandbox.waitForFunction(()=>document.querySelector('#sandbox-status tr')&&document.querySelector('#evaluation')?.textContent.trim());
    receipt.sandbox=validateChromeNamespaceSandboxStatus(await sandbox.evaluate(()=>({url:location.href,evaluation:document.querySelector('#evaluation').textContent,rows:[...document.querySelectorAll('#sandbox-status tr')].map(row=>({name:row.querySelectorAll('td')[0]?.textContent||'',value:row.querySelectorAll('td')[1]?.textContent||''}))})));
    await sandbox.close();
    const settings=await browser.newPage();await settings.goto('chrome://extensions/');
    await enableDeveloperModeViaUi({read:()=>settings.evaluate(readDeveloperModeDomState),record:async()=>{},click:async()=>{
        const current=await settings.evaluate(readDeveloperModeDomState);assert(developerModeStateReady(current)&&!current.manager.inDevMode);
        const toggle=await settings.evaluateHandle(()=>document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode'));
        try{await toggle.asElement().click();}finally{await toggle.dispose();}
    }});await settings.close();
    const extension=await browser.installExtension(dist);receipt.packagedSidebarSha256=createHash('sha256').update(await readFile(path.join(dist,'sidebar.js'))).digest('hex');
    controller=await browser.newPage();await controller.goto(`chrome-extension://${extension}/options.html`);
    const f=await controller.evaluate(async url=>{
        const request=async(action,extra={})=>{const r=await chrome.runtime.sendMessage({type:'spaceStore',action,...extra});if(!r.success)throw Error(r.error);return r;};
        const me=await chrome.tabs.getCurrent(),space=(await request('get')).spaces[0];
        const folders=[];for(const title of ['A','B'])folders.push(await chrome.bookmarks.create({parentId:space.bookmarkFolderId,title:'Synthetic folder '+title}));
        const marks=[];for(const [i,label] of ['A','B','Exact C'].entries())marks.push(await chrome.bookmarks.create({parentId:folders[i]?.id||space.bookmarkFolderId,title:label,url}));
        const tabs=[];for(let i=0;i<4;i++)tabs.push(await chrome.tabs.create({windowId:me.windowId,url,active:false}));
        for(let i=0;i<4;i++)await request('assign',{tabId:tabs[i].id,spaceId:space.id,pinned:i<3});
        // One input is exactly bound; two older saved memberships intentionally
        // have no bookmark ID. Never manufacture a result or change the backend.
        const key='pinnedTabStatesById',data=(await chrome.storage.local.get(key))[key]||{};
        if(!Object.keys(data).every(id=>!tabs.slice(0,2).some(t=>t.id===Number(id))))throw Error('Fresh ambiguous controls must be unbound');
        const aliases=(await chrome.storage.local.get('tabNameOverridesById')).tabNameOverridesById||{};
        await chrome.storage.local.set({[key]:{...data,[tabs[2].id]:{bookmarkId:marks[2].id,pinnedUrl:url}},
            tabNameOverridesById:{...aliases,[tabs[0].id]:{name:'Old guessed name',originalDomain:'127.0.0.1'},
                [tabs[3].id]:{name:'My Today alias',originalDomain:'127.0.0.1'}}});
        return {win:me.windowId,space:space.id,marks:marks.map(m=>m.id),tabs:tabs.map(t=>t.id)};
    },url);
    await controller.waitForFunction(async f=>{
        const d=await chrome.storage.local.get(['spaces','pinnedTabStatesById']);const s=d.spaces.find(s=>s.id===f.space);
        const ts=await Promise.all(f.tabs.map(id=>chrome.tabs.get(id)));
        return f.tabs.slice(0,3).every(id=>s.spaceBookmarks.includes(id))&&s.temporaryTabs.includes(f.tabs[3])&&ts.every(t=>t.status==='complete'&&!t.pendingUrl)
            &&d.pinnedTabStatesById?.[f.tabs[2]]?.bookmarkId===f.marks[2];
    },{},f);
    const check=async()=>{
        const sidebar=await browser.newPage();await sidebar.goto(`chrome-extension://${extension}/sidebar.html`);
        const host=`.space[data-space-id="${f.space}"]`, pins=host+' [data-tab-type="pinned"]',todays=host+' [data-tab-type="temporary"]';
        await sidebar.waitForFunction(({pins,f})=>{
            const p=document.querySelector(pins);return p?.querySelectorAll('.unresolved-saved-pin').length===2
                &&p.querySelector('.tab[data-tab-id="'+f.tabs[2]+'"][data-bookmark-id="'+f.marks[2]+'"]');
        },{timeout:18000},{pins,f});
        const result=await sidebar.evaluate(({pins,todays,f})=>{
            const p=document.querySelector(pins),t=document.querySelector(todays),buttons=[...p.querySelectorAll('.unresolved-saved-pin')];
            return {neutral:buttons.length,nativeTitles:buttons.every(b=>b.textContent==='Ordinary native page · saved pin not identified'),focusOnly:buttons.every(b=>b.tagName==='BUTTON'&&!b.matches('.tab')&&!b.hasAttribute('data-tab-id')&&!b.hasAttribute('data-bookmark-id')&&!b.draggable),
                bookmarks:f.marks.slice(0,2).map(id=>!!p.querySelector('.tab.bookmark-only[data-bookmark-id="'+id+'"]')),
                today:!!t.querySelector('.tab[data-tab-id="'+f.tabs[3]+'"]'),noDemotion:f.tabs.slice(0,2).every(id=>!t.querySelector('.tab[data-tab-id="'+id+'"]'))};
        },{pins,todays,f});
        assert.deepEqual(result,{neutral:2,nativeTitles:true,focusOnly:true,bookmarks:[true,true],today:true,noDemotion:true});
        return {sidebar,pins};
    };
    const first=await check();receipt.checks.push('two ambiguous nested bookmarks remained closed, two focus-only open rows remained Pinned, exact C and ordinary Today were correct');await save();
    const activated=[];
    for(let i=0;i<2;i++){
        await first.sidebar.bringToFront();
        await first.sidebar.waitForFunction(async win=>{
            const t=await chrome.tabs.getCurrent(),w=await chrome.windows.get(win),[active]=await chrome.tabs.query({windowId:win,active:true});
            return document.visibilityState==='visible'&&document.hasFocus()&&t?.windowId===win&&t.id===active?.id&&t.active&&w.focused;
        },{},f.win);
        const rows=await first.sidebar.$$(first.pins+' .unresolved-saved-pin');assert.equal(rows.length,2);
        try{await rows[i].click();}finally{await Promise.all(rows.map(r=>r.dispose()));}
        await controller.waitForFunction(async({win,tabs})=>tabs.includes((await chrome.tabs.query({windowId:win,active:true}))[0]?.id),{}, {win:f.win,tabs:f.tabs.slice(0,2)});
        activated.push(await controller.evaluate(async win=>(await chrome.tabs.query({windowId:win,active:true}))[0].id,f.win));
    }
    assert.deepEqual(new Set(activated),new Set(f.tabs.slice(0,2)));receipt.checks.push('each real trusted focus-only button activated a different original native tab');
    await first.sidebar.close();const again=await check();await again.sidebar.close();
    const final=await controller.evaluate(async f=>{
        const d=await chrome.storage.local.get(['spaces','pinnedTabStatesById','tabNameOverridesById']);
        const s=d.spaces.find(s=>s.id===f.space);
        const search=await chrome.runtime.sendMessage({action:'searchTabs',query:'127.0.0.1'});
        const names=f.tabs.map(id=>search.tabs.find(tab=>tab.id===id)?.title);
        return {names,saved:f.tabs.slice(0,3).every(id=>s.spaceBookmarks.includes(id)&&!s.temporaryTabs.includes(id)),
            today:s.temporaryTabs.includes(f.tabs[3]),unassigned:f.tabs.slice(0,2).every(id=>!d.pinnedTabStatesById?.[id]?.bookmarkId),
            aliases:[d.tabNameOverridesById?.[f.tabs[0]]??null,d.tabNameOverridesById?.[f.tabs[1]]??null,d.tabNameOverridesById?.[f.tabs[3]]??null],
            exact:d.pinnedTabStatesById?.[f.tabs[2]]?.bookmarkId===f.marks[2]};
    },f);assert.deepEqual(final,{names:['Ordinary native page','Ordinary native page','Exact C','My Today alias'],saved:true,today:true,unassigned:true,
        aliases:[{name:'Old guessed name',originalDomain:'127.0.0.1'},null,{name:'My Today alias',originalDomain:'127.0.0.1'}],exact:true});
    receipt.checks.push('second sidebar startup preserved membership and stored names; native background search showed neutral titles, exact bookmark title, and ordinary Today alias');receipt.status='passed';
}catch(error){receipt.status='failed';receipt.error=error.message;throw error;}
finally{
    try{if(browser){const child=browser.process();await browser.close();assert.equal(child.exitCode,0);receipt.browserExit=child.exitCode;}}
    finally{server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));await rm(scratch,{recursive:true,force:true});receipt.disposed=true;await save();}
}
