// Disposable GitHub-hosted Windows only. Real opt-in Arcify archive on pinned official Helium; loopback fixtures only.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import puppeteer from 'puppeteer';
assert.equal(process.platform,'win32');
assert.equal(process.env.GITHUB_ACTIONS,'true'); assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.equal(process.env.CI,'true');
const executablePath=process.env.HELIUM_BIN;
assert(executablePath && path.isAbsolute(executablePath));
assert.match(process.env.ARCIFY_TEST_HEAD||'',/^[0-9a-f]{40}$/);
assert.equal(process.env.ARCIFY_PRODUCT_HEAD,'a8a8784f4a8e1fcdee1b7cefcd41c50e7ae9494f');
assert.equal(process.env.ARCIFY_VERIFIED_WORKER_DIGEST,'1da3e67d886c6579c80eaada11a60a0ed1d80b4ebe0906a77fd92261f8642922');
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'test-results/archive-periodic-qa');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'arcify-observed-auto-archive-'));
const extension = path.join(scratch, 'extension'), userDataDir = path.join(scratch, 'profile');
const dist = path.join(root, 'dist');
const arm = 'no-page-alarm';
assert.match(process.env.ARCIFY_PRODUCT_HEAD||'',/^[0-9a-f]{40}$/);
const noPageSubscriber=arm!=='passive', traced=false;
assert.match(process.env.ARCIFY_VERIFIED_WORKER_DIGEST||'',/^[0-9a-f]{64}$/);
const receipt = { schema:'arcify-hosted-windows-helium-archive-v1', helium:'0.22.7.1', officialZipSHA256:'3e78fd83315fd12c8e65ff6860eaf0af6e6e470ad045de15e79037f19145b449', productTree:'7600bd0c4ec460df3f1955c40d632a1c0381037a', arm, productIdentical:!traced, sourceCommit: process.env.ARCIFY_PRODUCT_HEAD, qaCommit:process.env.ARCIFY_TEST_HEAD,
    status: 'running', checks: [], notes: [], alarmDeliveries: [] };
const save = () => writeFile(path.join(output, 'receipt.json'), JSON.stringify(receipt, null, 2));
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function inventory(dir, prefix = '') {
    const results = [];
    for (const entry of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
        const name = path.join(prefix, entry.name);
        if (entry.isDirectory()) results.push(...await inventory(dir, name));
        else results.push({ path: name, sha256: createHash('sha256').update(await readFile(path.join(dir, name))).digest('hex') });
    }
    return results.sort((a, b) => a.path.localeCompare(b.path));
}
async function poll(read, valid, label, timeout = 15_000) {
    const deadline = Date.now() + timeout;
    let last;
    do {
        last = await read();
        if (valid(last)) return last;
        await wait(100);
    } while (Date.now() < deadline);
    throw Error('Timed out waiting for ' + label + ': ' + JSON.stringify(last));
}
const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    response.end('<title>Synthetic Arcify idle test</title>' + (request.url === '/favicon.ico' ? '' : '<main>Local fixture</main>'));
});
let browser,terminalRead;
await mkdir(output, { recursive: true });
try {
    await save();
    await new Promise((resolve, reject) => {
        server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    await mkdir(userDataDir);
    await cp(dist, extension, { recursive: true });
    receipt.inventory = await inventory(dist);
    assert.deepEqual(await inventory(extension), receipt.inventory);
    receipt.verifiedProductDigest=process.env.ARCIFY_VERIFIED_WORKER_DIGEST;
    receipt.testedWorkerDigest=receipt.inventory.find(row=>row.path==='background.js')?.sha256;
    assert.match(receipt.testedWorkerDigest||'',/^[0-9a-f]{64}$/);
    assert.equal(receipt.testedWorkerDigest!==receipt.verifiedProductDigest,traced);

    const manifest=JSON.parse(await readFile(path.join(extension,'manifest.json'),'utf8'));
    assert.equal(manifest.options_page,'options.html');
    // Match the prior Windows Helium harness, with fresh profile and no restore.
    // No unsafe extension debugging, sandbox overrides, worker debugger, or clock manipulation.
    browser=await puppeteer.launch({executablePath,headless:true,pipe:true,userDataDir,
        waitForInitialPage:false,enableExtensions:true,
        ignoreDefaultArgs:['about:blank','--enable-unsafe-extension-debugging'],
        args:['--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync',
            '--disable-extensions-except='+extension,'--load-extension='+extension]});
    receipt.browserVersion=await browser.version();
    assert.match(receipt.browserVersion,/158\.0\.8127\.107/);
    const proc=browser.process();
    assert.equal(path.resolve(proc.spawnfile).toLowerCase(),path.resolve(executablePath).toLowerCase());
    assert(!proc.spawnargs.some(a=>['--no-sandbox','--disable-sandbox','--disable-web-security','--enable-unsafe-extension-debugging'].includes(a)));
    assert(proc.spawnargs.includes('--load-extension='+extension));
    // Enumerate only the service-worker target URL. Do not attach, evaluate, or wake it.
    const target=await browser.waitForTarget(t=>t.type()==='service_worker'&&/^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url()),{timeout:25000});
    const id=new URL(target.url()).hostname, workerUrl=target.url();
    receipt.backgroundTargets=[];
    const noteTarget=(kind,t)=>{if(t.type()==='service_worker'&&t.url()===workerUrl)receipt.backgroundTargets.push({kind,at:Date.now()})};
    for(const t of browser.targets())noteTarget('already-visible',t);
    browser.on('targetcreated',t=>noteTarget('created',t));
    browser.on('targetdestroyed',t=>noteTarget('destroyed',t));
    const ses=await browser.target().createCDPSession();
    const start='about:blank#arcify-hosted-archive';
    let control;
    try{
        await ses.send('Target.createTarget',{url:start,newWindow:true,background:true});
        const tab=await browser.waitForTarget(t=>t.type()==='page'&&t.url()===start,{timeout:15000});
        control=await tab.page();assert(control);
        const meta=await poll(async()=>{
            try{
                await control.goto('chrome-extension://'+id+'/options.html#hosted-archive',{waitUntil:'domcontentloaded',timeout:4000});
                return await control.evaluate(()=>globalThis.chrome?.runtime?.id && chrome.tabs?.getCurrent && chrome.storage?.session?.get
                    ? {id:chrome.runtime.id,name:chrome.runtime.getManifest().name,version:chrome.runtime.getManifest().version}:null);
            }catch{return null;}
        },m=>m&&m.id===id,'initial verified real Options',16000);
        assert.deepEqual(meta,{id,name:manifest.name,version:manifest.version});
        receipt.package={id,version:meta.version};
    }finally{await ses.detach();}
    await control.waitForFunction(()=>!!document.querySelector('#defaultSpaceName option'));
    await control.bringToFront();
    await control.waitForFunction(()=>document.hasFocus());
    const created=await control.evaluate(async (origin,arm)=>{
        const controller=await chrome.tabs.getCurrent(), make=(name,pinned)=>chrome.tabs.create({url:origin+'/'+name,windowId:controller.windowId,active:false,pinned});
        const pair=[];
        if(arm==='native-split'){
            if(typeof chrome.tabs.createSplit!=='function'||typeof chrome.tabs.unsplit!=='function')throw Error('Installed Chrome lacks native Split View APIs');
            const left=await make('split-left',false),right=await make('split-right',false);
            pair.push(left.id,right.id);
            for(const id of pair)for(let n=0;n<200;n++){const t=await chrome.tabs.get(id);if(t.status==='complete'&&t.url===origin+(id===left.id?'/split-left':'/split-right'))break;await new Promise(r=>setTimeout(r,100));}
            await chrome.tabs.createSplit(pair);
            await chrome.tabs.update(controller.id,{active:true});
        }
        const target=await make('ordinary',false), guard=await make('pinned-control',true);
        const exact={target:target.id,guard:guard.id,controller:controller.id,win:controller.windowId,origin,pair};
        const trace=globalThis.__arcifyPeriodicReceipt={alarms:[],activity:[],controllerActivity:[],removed:[],warmReads:[]};
        trace.stages=[];
        if(arm==='passive')chrome.alarms.onAlarm.addListener(a=>{if(a.name==='autoArchiveTabsAlarm')trace.alarms.push({at:Date.now(),scheduled:a.scheduledTime,period:a.periodInMinutes});});
        chrome.storage.onChanged.addListener((changes,area)=>{if(area==='session'&&Object.hasOwn(changes,'tabLastActivitySessionV1')){
           const ch=changes.tabLastActivitySessionV1,old=ch.oldValue?.[target.id]??null,next=ch.newValue?.[target.id]??null;
           if(old!==next)trace.activity.push({at:Date.now(),old,next});
           const cOld=ch.oldValue?.[controller.id]??null,cNext=ch.newValue?.[controller.id]??null;
           if(cOld!==cNext)trace.controllerActivity.push({at:Date.now(),old:cOld,next:cNext});
        }});
        chrome.tabs.onRemoved.addListener((id,info)=>{if(id===exact.target||id===exact.guard||pair.includes(id))trace.removed.push({at:Date.now(),id,win:info.windowId,windowClosing:info.isWindowClosing});});
        return exact;
    },origin,arm);
    // Post-outcome only: no bookmark/root observation or worker message during a natural sweep.
    terminalRead=()=>control.evaluate(async ids=>{
      const [roots,local,tabs]=await Promise.all([chrome.bookmarks.search({title:'Arcify'}),chrome.storage.local.get(['spaces','archivedTabs']),chrome.tabs.query({windowId:ids.win})]);
      const identified=(roots||[]).filter(r=>!r.url);
      const folders=await Promise.all((local.spaces||[]).map(async s=>{let f;try{[f]=await chrome.bookmarks.get(s.bookmarkFolderId);}catch{}
        return {spaceId:s.id,folder:s.bookmarkFolderId,parent:f?.parentId??null,targetOccurrences:(s.temporaryTabs||[]).filter(id=>id===ids.target).length};}));
      return {rootIds:identified.map(r=>r.id),folders,live:tabs.map(t=>({id:t.id,urlClass:t.url?.split(':')[0],pending:!!t.pendingUrl,pinned:!!t.pinned,active:!!t.active,windowId:t.windowId,split:t.splitViewId??null,locations:(local.spaces||[]).flatMap(s=>['temporaryTabs','spaceBookmarks'].flatMap(sec=>(s[sec]||[]).filter(id=>id===t.id).map(()=>({spaceId:s.id,section:sec}))))})),
        entries:(local.archivedTabs||[]).map(r=>({spaceId:r.spaceId,urlClass:r.url?.split(':')[0]}))};
    },created);
    receipt.created=created; receipt.stage='await ordinary Today ownership using passive local storage reads'; await save();
    const observe=()=>control.evaluate(async ids=>{
        const [local,session,tabs,sync,alarm]=await Promise.all([chrome.storage.local.get(['spaces','archivedTabs']),chrome.storage.session.get('tabLastActivitySessionV1'),
            chrome.tabs.query({windowId:ids.win}),chrome.storage.sync.get(['autoArchiveEnabled','autoArchiveIdleMinutes']),chrome.alarms.get('autoArchiveTabsAlarm')]);
        const minimal=tab=>tab?{id:tab.id,windowId:tab.windowId,url:tab.url,pending:tab.pendingUrl??null,native:tab.lastAccessed??null,active:tab.active,pinned:tab.pinned,status:tab.status,splitViewId:tab.splitViewId??null}:null;
        const locations=id=>(local.spaces||[]).flatMap(s=>['temporaryTabs','spaceBookmarks'].flatMap(section=>(s[section]||[]).filter(t=>t===id).map(()=>({spaceId:s.id,section}))));
        const pairPanes=ids.pair.map(id=>({
            ...minimal(tabs.find(t=>t.id===id)),stamp:session.tabLastActivitySessionV1?.[id]??null,
            owners:locations(id).filter(l=>l.section==='temporaryTabs').map(l=>l.spaceId),allLocations:locations(id)
        }));
        return {at:Date.now(),target:minimal(tabs.find(t=>t.id===ids.target)),guard:minimal(tabs.find(t=>t.id===ids.guard)),active:tabs.filter(t=>t.active).map(t=>t.id), pairPanes,
          pairArchived:(local.archivedTabs||[]).filter(a=>[ids.origin+'/split-left',ids.origin+'/split-right'].includes(a.url)).map(({entryId,spaceId,url})=>({entryId,spaceId,url})),
          owners:locations(ids.target).filter(l=>l.section==='temporaryTabs').map(l=>l.spaceId),allLocations:locations(ids.target), targetArchived:(local.archivedTabs||[]).filter(a=>a.url===ids.origin+'/ordinary').map(({entryId,spaceId,url})=>({entryId,spaceId,url})),
          controllerStamp:session.tabLastActivitySessionV1?.[ids.controller]??null,
          tabInputs:tabs.map(t=>({id:t.id,kind:t.id===ids.target?'target':t.id===ids.guard?'pinned-control':t.id===ids.controller?'active-controller':'other',urlClass: t.url?.startsWith(ids.origin+'/')?'synthetic-http':t.url?.split(':')[0],active:t.active,pinned:t.pinned,settled:t.status,stamp:session.tabLastActivitySessionV1?.[t.id]??null})),
          guardArchived:(local.archivedTabs||[]).filter(a=>a.url===ids.origin+'/pinned-control').length, stamp:session.tabLastActivitySessionV1?.[ids.target]??null,
          enabled:sync.autoArchiveEnabled??false,interval:sync.autoArchiveIdleMinutes??null,alarm:alarm?{at:alarm.scheduledTime,period:alarm.periodInMinutes}:null,
          trace:structuredClone(globalThis.__arcifyPeriodicReceipt)};
    },created);
    const pairReady=q=>arm!=='native-split'||q.pairPanes.length===2 && q.pairPanes.every(t=>t.id && t.status==='complete' && !t.active && !t.pinned && t.owners.length===1 && t.allLocations.length===1 && Number.isInteger(t.splitViewId) && t.splitViewId>=0) && q.pairPanes[0].splitViewId===q.pairPanes[1].splitViewId && q.pairPanes.every(t=>t.owners[0]===q.owners[0]);
    const baseline=await poll(observe,s=>s.target?.url===origin+'/ordinary' && s.target.status==='complete' && s.guard?.url===origin+'/pinned-control' && s.guard.status==='complete' && s.owners.length===1 && s.allLocations.length===1 && pairReady(s),'inactive ordinary owned Today tab, native pinned control and any earlier native split pair',30000);
    if(arm==='native-split'){
       assert.equal(baseline.pairArchived.length,0);
       assert.deepEqual(baseline.pairPanes.map(t=>t.url),[origin+'/split-left',origin+'/split-right']);
       const order=await control.evaluate(async()=>(await chrome.tabs.query({pinned:false})).map(t=>t.id));
       assert(created.pair.every(id=>order.indexOf(id)>=0 && order.indexOf(id)<order.indexOf(created.target)),'Native pair must precede the ordinary candidate in the worker enumeration');
       receipt.enumeration=order;
    }
    assert.equal(baseline.enabled,false); assert.equal(baseline.stamp,null); assert.deepEqual(baseline.active,[created.controller]);
    assert.equal(baseline.target.pinned,false); assert.equal(baseline.guard.pinned,true); assert.equal(baseline.targetArchived.length,0); assert.equal(baseline.guardArchived,0);
    receipt.baseline=baseline;
    // Actual first-install root must be unique *without* waiting on a
    // different setup page or repairing anything; #126 is now in main.
    const initialRoot=await terminalRead();
    assert.equal(initialRoot.rootIds.length,1);assert(initialRoot.folders.length>0);
    assert(initialRoot.folders.every(f=>f.parent===initialRoot.rootIds[0]),'Every Space folder must belong to the one root');
    receipt.initialRoot=initialRoot;
    receipt.stage='enable one-minute archive using the normal Options UI'; await save();
    // The interval control is disabled when the feature is off; enable first.
    assert.equal(await control.$eval('#autoArchiveEnabled',e=>e.checked),false);
    await control.click('label.toggle-label[for="autoArchiveEnabled"]'); await control.locator('#autoArchiveIdleMinutes').fill('1');
    const on=await poll(observe,s=>s.enabled && s.interval===1 && s.alarm?.period===1,'regular one-minute schedule after Options is saved');
    assert(on.target && on.guard && on.stamp===null); assert(on.alarm.at>on.at); receipt.enabled=on; receipt.stage='watch native periodic alarms'; await save();
    let lastSignature='', passed=false, priorDue=on.alarm.at;
    receipt.observedScheduleAdvances=[]; // Not proof of delivery to any execution context.
    const end=Date.now()+245000;
    while(Date.now()<end){
      const s=await observe();receipt.latest=s;
      assert(s.alarm?.period===1,'Native repeating schedule disappeared');
      if(s.alarm.at!==priorDue){
        assert(s.alarm.at>priorDue,'Regular alarm unexpectedly moved earlier');
        receipt.observedScheduleAdvances.push({observed:s.at,pastDue:priorDue,nextDue:s.alarm.at});
        priorDue=s.alarm.at;
      }
      assert(s.enabled&&s.interval===1,'Settings changed in the observation window');
      assert(s.guard && s.guard.pinned && s.guard.url===origin+'/pinned-control' && s.guardArchived===0,'Pinned negative control was affected');
      assert.deepEqual(s.active,[created.controller],'Options must remain foreground tab in synthetic window');
      assert(!s.trace.removed.some(e=>e.id===created.guard));
      if(arm==='native-split'){
         assert(pairReady(s) || !s.target && s.pairPanes.every(t=>t.id && t.owners.length===1),'The native pair must retain exact Today ownership');
         assert.equal(s.pairArchived.length,0,'A protected split pane must not create archive history');
         for(let i=0;i<2;i++){
             const pane=s.pairPanes[i],original=baseline.pairPanes[i];
             assert.equal(pane.id,original.id);assert.equal(pane.url,original.url);
             assert.equal(pane.splitViewId,original.splitViewId);assert.equal(pane.active,false);
             assert.equal(pane.pinned,false);assert.deepEqual(pane.owners,original.owners);assert.deepEqual(pane.allLocations,original.allLocations);
             assert(!s.trace.removed.some(e=>e.id===pane.id));
         }
      }
      assert(s.trace.alarms.every(a=>a.period===1),'Only naturally scheduled repeating alarms qualify');
      if(s.target)assert(!s.target.pinned&&!s.target.active&&s.target.url===origin+'/ordinary');
      const sig=[s.trace.alarms.length,s.trace.removed.length,s.trace.activity.length,s.trace.controllerActivity.length,receipt.backgroundTargets.length,receipt.observedScheduleAdvances.length,s.targetArchived.length,s.trace.warmReads.length].join('/');
      if(sig!==lastSignature){receipt.checks.push({kind:'observed-transition',...s});lastSignature=sig;await save();}
      if(s.targetArchived.length>1)throw Error('Multiple archive rows for one synthetic ordinary tab');
      if(!s.target&&s.targetArchived.length===1&&s.trace.removed.some(e=>e.id===created.target)){
         const first=s.trace.activity.find(e=>e.old===null&&Number.isFinite(e.next)), closed=s.trace.removed.filter(e=>e.id===created.target);
         const observed=noPageSubscriber?receipt.observedScheduleAdvances.map(a=>a.pastDue):s.trace.alarms.map(a=>a.at);
         assert(first && observed.some(at=>Math.abs(at-first.next)<2000),'Initial idle clock must coincide with the real schedule');
         if(noPageSubscriber)assert.equal(s.trace.alarms.length,0,'The observer must not subscribe to alarms in this arm');
         assert(observed.length>=2,'An unobserved tab must receive a full native idle interval first');
         assert.equal(closed.length,1); assert.equal(closed[0].win,created.win);assert.equal(closed[0].windowClosing,false);
         assert(closed[0].at-Math.max(first.next,baseline.target.native??0)>60000,'Archive was premature');
         assert(s.targetArchived[0].entryId && s.targetArchived[0].spaceId===baseline.owners[0],'Archive entry has wrong ownership');
         assert.equal(s.trace.warmReads.length,0);
         if(arm==='native-split')for(const pane of s.pairPanes){
            assert(Number.isFinite(pane.stamp), 'The pair must have a real current-session activity clock');
            assert(closed[0].at-Math.max(pane.stamp,pane.native??0)>60000,'The pair must have aged beyond the ordinary idle threshold; protection, not recency, preserves it');
         }
         receipt.outcome={initialStamp:first.next,closedAt:closed[0].at,elapsed:closed[0].at-first.next,pageAlarmEventCount:s.trace.alarms.length,scheduleAdvances:receipt.observedScheduleAdvances.length,record:s.targetArchived[0],pinnedControlSurvived:true,splitPairSurvived:arm==='native-split'?true:null};passed=true;break;
      }
      await wait(350);
    }
    assert(passed,'No exact native closure and recoverable row within bounded natural alarm window');
    const finalRoot=await terminalRead();
    assert.deepEqual(finalRoot.rootIds,initialRoot.rootIds);
    const folderIdentity=rows=>rows.map(({spaceId,folder,parent})=>({spaceId,folder,parent}));
    assert.deepEqual(folderIdentity(finalRoot.folders),folderIdentity(initialRoot.folders));
    receipt.finalRoot=finalRoot;
    assert.deepEqual(await inventory(extension),receipt.inventory); receipt.status='passed';await save();
} catch(error){receipt.status='failed';receipt.error=error.message;receipt.errorStack=error.stack;process.exitCode=1;}
finally{if(terminalRead)try{receipt.terminal=await terminalRead();}catch(e){receipt.terminalError=String(e?.message??e).slice(0,180);}try{await browser?.close();await rm(scratch,{recursive:true,force:true});}finally{server.close();await save();}}
console.log(JSON.stringify({arm,status:receipt.status,outcome:receipt.outcome,error:receipt.error}));
