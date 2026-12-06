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
assert.equal(process.env.ARCIFY_PRODUCT_HEAD,'c64eeef471db72b005702a7a5cca0d4faebb99ef');
assert.equal(process.env.ARCIFY_VERIFIED_WORKER_DIGEST,'bc16715aab23d9fadcfc11b959e0a6a9c2ec6521b370b6312bfe302f1d8eefff'); // pinned candidate build
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'test-results/archive-retention-qa');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'arcify-observed-auto-archive-'));
const extension = path.join(scratch, 'extension'), userDataDir = path.join(scratch, 'profile');
const dist = path.join(root, 'dist');
const arm = 'two-space-natural-no-page-alarm';
assert.match(process.env.ARCIFY_PRODUCT_HEAD||'',/^[0-9a-f]{40}$/);
const traced=false;
assert.match(process.env.ARCIFY_VERIFIED_WORKER_DIGEST||'',/^[0-9a-f]{64}$/);
const receipt = { schema:'arcify-hosted-windows-helium-cross-space-archive-v1', helium:'0.22.7.1', officialZipSHA256:'3e78fd83315fd12c8e65ff6860eaf0af6e6e470ad045de15e79037f19145b449', productTree:'b2e6c17edd772f1a1ba55963980a87fd1f34bc5d', arm, productIdentical:!traced, sourceCommit: process.env.ARCIFY_PRODUCT_HEAD, qaCommit:process.env.ARCIFY_TEST_HEAD,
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
    const start='about:blank#arcify-hosted-cross-space-archive';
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
    // First observe the one real initialized Space, then make a synthetic
    // second Space through normal bookmark discovery. No archive/storage rows
    // are seeded; only the exact ordinary owner assigns the two native tabs.
    // Helium also creates one native bootstrap New Tab outside the fixture.
    // Pin exactly that observed browser-owned tab before arming cleanup, rather
    // than ignoring a third archive record or touching synthetic subject tabs.
    const bootstrap=await poll(()=>control.evaluate(async()=>{
        const native=(await chrome.tabs.query({})).filter(t=>t.url==='chrome://newtab/'&&!t.pendingUrl&&t.status==='complete'&&!t.incognito);
        return native.map(t=>({id:t.id,windowId:t.windowId,url:t.url,pinned:t.pinned,active:t.active}));
    }),r=>r.length===1,'one exact ordinary native bootstrap New Tab');
    assert.equal(bootstrap[0].pinned,false);
    const keptBootstrap=await control.evaluate(async before=>{
        const tab=await chrome.tabs.get(before.id);
        if(tab.windowId!==before.windowId||tab.url!==before.url||tab.pinned||tab.pendingUrl||tab.incognito)throw Error('Bootstrap identity changed; no pin was sent');
        const result=await chrome.tabs.update(tab.id,{pinned:true});
        if(result.id!==before.id||result.windowId!==before.windowId||result.url!==before.url||!result.pinned)throw Error('Exact bootstrap pin not confirmed');
        return {id:result.id,windowId:result.windowId,url:result.url,pinned:result.pinned};
    },bootstrap[0]);
    receipt.bootstrap={before:bootstrap[0],protected:keptBootstrap};
    const created=await control.evaluate(async ({origin,bootstrap})=>{
        const controller=await chrome.tabs.getCurrent();
        const call=async message=>{const r=await chrome.runtime.sendMessage(message);if(!r?.success)throw Error(r?.error||'Fixture operation failed');return r;};
        const roots=(await chrome.bookmarks.search({title:'Arcify'})).filter(n=>!n.url);
        const initial=(await call({type:'spaceStore',action:'get'})).spaces;
        if(roots.length!==1||initial.length!==1)throw Error('A clean one-root, one-Space profile is required');
        const root=roots[0];
        if((await chrome.bookmarks.get(initial[0].bookmarkFolderId))[0]?.parentId!==root.id)throw Error('Initial Space folder is not owned by the root');
        const folder=await chrome.bookmarks.create({parentId:root.id,title:'Helium archive synthetic second Space'});
        const after=(await call({type:'spaceStore',action:'get'})).spaces;
        const second=after.find(s=>s.bookmarkFolderId===folder.id);
        if(after.length!==2||!second||initial[0].id===second.id)throw Error('Did not discover two distinct native-backed Spaces');
        await call({type:'spaceStore',action:'activate',spaceId:initial[0].id,windowId:controller.windowId});
        const unreopenable=await chrome.tabs.create({windowId:controller.windowId,url:'chrome://newtab/',active:false});
        const targets=[];
        for(const space of [initial[0],second]){
            const native=await chrome.tabs.create({windowId:controller.windowId,url:origin+'/shared',active:false});
            targets.push({tabId:native.id,spaceId:space.id,folderId:space.bookmarkFolderId});
        }
        const guard=await chrome.tabs.create({windowId:controller.windowId,url:origin+'/pinned-control',active:false,pinned:true});
        const ids={root:root.id,targets,systemId:unreopenable.id,systemSpace:initial[0].id,guard:guard.id,bootstrap,controller:controller.id,windowId:controller.windowId,origin};
        const trace=globalThis.__archiveTwinTrace={removed:[],activity:[]};
        chrome.storage.onChanged.addListener((changes,area)=>{
            const change=changes.tabLastActivitySessionV1;if(area!=='session'||!change)return;
            for(const {tabId} of targets){
                const old=change.oldValue?.[tabId]??null,next=change.newValue?.[tabId]??null;
                if(old!==next)trace.activity.push({at:Date.now(),tabId,old,next});
            }
        });
        chrome.tabs.onRemoved.addListener((tabId,info)=>{
            if(tabId===unreopenable.id||tabId===guard.id||tabId===bootstrap.id||targets.some(t=>t.tabId===tabId))trace.removed.push({at:Date.now(),tabId,windowId:info.windowId,windowClosing:info.isWindowClosing});
        });
        return ids;
    },{origin,bootstrap:keptBootstrap});
    receipt.created=created;await save();
    const observe=()=>control.evaluate(async c=>{
        const [l,session,live,sync,alarm,bootstrap]=await Promise.all([
            chrome.storage.local.get(['spaces','archivedTabs']),chrome.storage.session.get('tabLastActivitySessionV1'),
            chrome.tabs.query({windowId:c.windowId}),chrome.storage.sync.get(['autoArchiveEnabled','autoArchiveIdleMinutes']),
            chrome.alarms.get('autoArchiveTabsAlarm'),chrome.tabs.get(c.bootstrap.id).catch(()=>null)]);
        const info=t=>t?{id:t.id,url:t.url,pending:t.pendingUrl??null,status:t.status,active:t.active,pinned:t.pinned,split:t.splitViewId??-1,native:t.lastAccessed??null}:null;
        const rows=(l.archivedTabs||[]).map(r=>({entryId:r.entryId,spaceId:r.spaceId,url:r.url,archivedAt:r.archivedAt,name:r.name}));
        const locations=id=>(l.spaces||[]).flatMap(s=>['temporaryTabs','spaceBookmarks'].flatMap(section=>(s[section]||[]).filter(n=>n===id).map(()=>({spaceId:s.id,section}))));
        return {at:Date.now(),items:c.targets.map(({tabId,spaceId})=>({tabId,spaceId,live:info(live.find(t=>t.id===tabId)),owners:locations(tabId),stamp:session.tabLastActivitySessionV1?.[tabId]??null})),
            system:{live:info(live.find(t=>t.id===c.systemId)),owners:locations(c.systemId),stamp:session.tabLastActivitySessionV1?.[c.systemId]??null},guard:info(live.find(t=>t.id===c.guard)),bootstrap:bootstrap?{id:bootstrap.id,windowId:bootstrap.windowId,url:bootstrap.url,pinned:bootstrap.pinned}:null,active:live.filter(t=>t.active).map(t=>t.id),rows,
            enabled:sync.autoArchiveEnabled??false,interval:sync.autoArchiveIdleMinutes??null,
            schedule:alarm?{at:alarm.scheduledTime,period:alarm.periodInMinutes}:null,trace:structuredClone(globalThis.__archiveTwinTrace)};
    },created);
    terminalRead=observe;
    const settled=t=>t&&t.status==='complete'&&!t.pending;
    await poll(observe,s=>s.items.every(x=>settled(x.live)&&x.live.url===origin+'/shared')&&settled(s.guard)&&settled(s.system.live)&&s.system.live.url==='chrome://newtab/','unreopenable subject and two genuine native same-URL tabs and pinned control');
    const assigned=await control.evaluate(async c=>{
       for(const {tabId,spaceId} of [{tabId:c.systemId,spaceId:c.systemSpace},...c.targets]){
           const r=await chrome.runtime.sendMessage({type:'spaceStore',action:'assign',tabId,spaceId,windowId:c.windowId,pinned:false});
           if(!r?.success)throw Error(r?.error||'Exact synthetic membership failed');
       }
       return true;
    },created);
    assert(assigned);
    const owned=x=>x.owners.length===1&&x.owners[0].spaceId===x.spaceId&&x.owners[0].section==='temporaryTabs';
    const baseline=await poll(observe,s=>s.items.every(owned)&&s.active.length===1&&s.active[0]===created.controller,'two exact disjoint Today owners');
    assert.deepEqual(baseline.system.owners,[{spaceId:created.systemSpace,section:'temporaryTabs'}]);
    assert(baseline.system.live.id===created.systemId&&!baseline.system.live.active&&!baseline.system.live.pinned&&baseline.system.live.split<0);
    assert(!baseline.enabled);assert.deepEqual(baseline.rows,[]);assert.deepEqual(baseline.bootstrap,created.bootstrap);
    for(const x of baseline.items){assert.equal(x.stamp,null);assert(!x.live.active&&!x.live.pinned&&x.live.split<0);}
    assert(baseline.guard.pinned);receipt.baseline=baseline;receipt.stage='enable genuine Options; observe natural sweeps';await save();
    await control.click('label.toggle-label[for="autoArchiveEnabled"]');
    await control.locator('#autoArchiveIdleMinutes').fill('1');await control.keyboard.press('Tab');
    const enabled=await poll(observe,s=>s.enabled&&s.interval===1&&s.schedule?.period===1,'one-minute periodic schedule');
    assert(enabled.schedule.at>enabled.at);assert(enabled.items.every(x=>x.live&&x.stamp===null));
    let priorDue=enabled.schedule.at,signature='',finished;receipt.observedScheduleAdvances=[];
    const until=Date.now()+245000;
    while(Date.now()<until){
       const s=await observe();receipt.latest=s;
       assert(s.enabled&&s.interval===1&&s.schedule?.period===1);
       if(s.schedule.at!==priorDue){assert(s.schedule.at>priorDue);receipt.observedScheduleAdvances.push({due:priorDue,next:s.schedule.at,observed:s.at});priorDue=s.schedule.at;}
       assert.equal(s.system.live?.id,created.systemId);assert.equal(s.system.live.url,'chrome://newtab/');assert(!s.system.live.active&&!s.system.live.pinned&&!s.system.live.pending&&s.system.live.split<0);assert.deepEqual(s.system.owners,[{spaceId:created.systemSpace,section:'temporaryTabs'}]);assert(!s.trace.removed.some(row=>row.tabId===created.systemId));
       assert.deepEqual(s.active,[created.controller]);assert(s.guard?.id===created.guard&&s.guard.pinned&&s.guard.url===origin+'/pinned-control');
       assert.deepEqual(s.bootstrap,created.bootstrap);assert(!s.trace.removed.some(r=>r.tabId===created.bootstrap.id));
       assert(!s.trace.removed.some(r=>r.tabId===created.guard));assert(!s.rows.some(r=>r.url===origin+'/pinned-control'));
       for(const x of s.items)if(x.live){assert.equal(x.live.id,x.tabId);assert(!x.live.active&&!x.live.pinned&&x.live.split<0&&x.live.url===origin+'/shared');assert(owned(x));}
       assert(s.rows.length<=2&&s.rows.every(r=>r.url===origin+'/shared'&&r.entryId),'Unexpected archive data in the fresh two-tab fixture');
       const sig=[s.schedule.at,s.rows.length,s.trace.removed.length,s.trace.activity.length,s.items.filter(x=>x.live).length].join('/');
       if(signature!==sig){signature=sig;receipt.checks.push(s);await save();}
       if(s.items.every(x=>!x.live&&x.owners.length===0)&&s.rows.length===2&&s.trace.removed.length===2){
          const due=receipt.observedScheduleAdvances.map(x=>x.due);assert(due.length>=2);
          assert.equal(new Set(s.rows.map(r=>r.entryId)).size,2);
          const timings=created.targets.map(({tabId,spaceId},i)=>{
             const seeds=s.trace.activity.filter(v=>v.tabId===tabId&&v.old===null&&Number.isFinite(v.next));
             const closes=s.trace.removed.filter(v=>v.tabId===tabId),row=s.rows.filter(v=>v.spaceId===spaceId);
             assert.equal(seeds.length,1);assert(due.some(at=>Math.abs(at-seeds[0].next)<2000),'Clock not attributable to the initial natural schedule');
             assert.equal(closes.length,1);assert(!closes[0].windowClosing&&closes[0].windowId===created.windowId);
             assert(closes[0].at-Math.max(seeds[0].next,baseline.items[i].live.native??0)>60000,'One of the twins was archived prematurely');
             assert.equal(row.length,1);assert(row[0].url===origin+'/shared');
             return {tabId,spaceId,entryId:row[0].entryId,seed:seeds[0].next,closed:closes[0].at,elapsed:closes[0].at-seeds[0].next};
          });
          assert(Number.isFinite(s.system.stamp)&&s.at-Math.max(s.system.stamp,s.system.live.native||0)>60000,'System tab was not independently idle long enough');
           finished=s;receipt.outcome={unreopenableTodayKept:s.system,timings,scheduleAdvances:due.length,pinnedControlSurvived:true};break;
       }
       await wait(350);
    }
    assert(finished,'Did not observe two exact naturally closed tabs and two own-Space rows');
    await control.click('label.toggle-label[for="autoArchiveEnabled"]');await poll(observe,s=>!s.enabled,'disable after observing both automatic closures');
    const restore=await control.evaluate(async ({c,records})=>{
       const call=async m=>{const r=await chrome.runtime.sendMessage(m);if(!r?.success)throw Error(r?.error||'Exact action failed');return r.result;};
       const {entries,context}=await call({type:'archiveStore',action:'view',windowId:c.windowId});
       if(entries.length!==2)throw Error('Expected just the two untouched entries');
       const target=records.find(x=>x.spaceId===c.targets[1].spaceId),chosen=entries.find(v=>v.entry.entryId===target.entryId);
       if(!chosen||chosen.bookmarkFolderId!==c.targets[1].folderId)throw Error('Unexpected original Space identity');
       const r=await call({type:'archiveStore',action:'reopen',requestId:crypto.randomUUID(),windowId:c.windowId,context,
           expected:chosen.entry,bookmarkFolderId:chosen.bookmarkFolderId});
       const [native,local,roots]=await Promise.all([chrome.tabs.query({windowId:c.windowId}),chrome.storage.local.get(['spaces','archivedTabs']),chrome.bookmarks.search({title:'Arcify'})]);
       const dirs=await Promise.all(c.targets.map(async d=>(await chrome.bookmarks.get(d.folderId))[0]?.parentId));
       const owners=local.spaces.filter(s=>s.temporaryTabs.includes(r.tabId)).map(s=>s.id);
       return {result:r,native:native.filter(t=>t.url===c.origin+'/shared').map(t=>t.id),owners,remaining:local.archivedTabs,guard:!!native.find(t=>t.id===c.guard&&t.pinned),
           roots:roots.filter(t=>!t.url).map(t=>t.id),dirs};
    },{c:created,records:finished.rows});
    assert.equal(restore.result.status,'reopened');assert.equal(restore.result.consumed,true);
    assert.deepEqual(restore.native,[restore.result.tabId]);assert.deepEqual(restore.owners,[created.targets[1].spaceId]);assert(restore.guard);
    assert.deepEqual(restore.remaining,[finished.rows.find(x=>x.spaceId===created.targets[0].spaceId)]);
    assert.deepEqual(restore.roots,[created.root]);assert.deepEqual(restore.dirs,[created.root,created.root]);
    assert.deepEqual((await observe()).bootstrap,created.bootstrap);
    const finalSystem=(await observe()).system;assert.equal(finalSystem.live?.id,created.systemId);assert.equal(finalSystem.live.url,'chrome://newtab/');assert.deepEqual(finalSystem.owners,baseline.system.owners);
    receipt.outcome.bootstrapNewTabPreserved=true;receipt.outcome.restore=restore;receipt.finalInventory=await inventory(extension);assert.deepEqual(receipt.finalInventory,receipt.inventory);
    receipt.status='passed';await save();
} catch(error){receipt.status='failed';receipt.error=error.message;receipt.errorStack=error.stack;process.exitCode=1;}
finally{if(terminalRead)try{receipt.terminal=await terminalRead();}catch(e){receipt.terminalError=String(e?.message??e).slice(0,180);}try{await browser?.close();await rm(scratch,{recursive:true,force:true});}finally{server.close();await save();}}
console.log(JSON.stringify({arm,status:receipt.status,outcome:receipt.outcome,error:receipt.error}));
