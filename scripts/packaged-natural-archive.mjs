// Hosted disposable checkout only. Run the built Arcify package in real sandboxed Chrome.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readDeveloperModeDomState, developerModeStateReady, enableDeveloperModeViaUi, findInstalledExtension } from './paired-chrome-extensions.mjs';
import { CHROME_EXECUTABLE, inspectChromeProcessRuntime, inspectInstalledChromeRuntime, validateChromeLaunchArguments,
    validateChromeNamespaceSandboxStatus, validateNamespaceLaunchEnvironment } from './paired-chrome-sandbox.mjs';

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Run only in an owned GitHub-hosted disposable checkout');
assert.equal(process.env.CI, 'true');
validateNamespaceLaunchEnvironment(process.env, process.getuid());
assert.match(process.env.ARCIFY_TEST_HEAD || '', /^[0-9a-f]{40}$/);
const { default: puppeteer } = await import('./paired-chrome-runtime/index.mjs');
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'test-results/archive-periodic-qa');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'arcify-observed-auto-archive-'));
const extension = path.join(scratch, 'extension'), userDataDir = path.join(scratch, 'profile');
const dist = path.join(root, 'dist');
const traced=process.env.ARCIFY_ARCHIVE_STAGE_TRACE==='true'; assert(['true','false'].includes(process.env.ARCIFY_ARCHIVE_STAGE_TRACE));
const screenLane=process.env.ARCIFY_ROOT_LANE, attempt=Number(process.env.ARCIFY_ROOT_ATTEMPT), limit=Number(process.env.ARCIFY_ROOT_LIMIT);
assert(['baseline','readonly'].includes(screenLane)); assert(Number.isInteger(attempt)&&attempt>0&&attempt<=limit&&limit<=6);
const baselineWorkerDigest=screenLane==='readonly'?'3a1a103cf313cb033b2743e2b56a97ce37156abb54dd9c4ae4b1ef9be711b767':'e4343761df9012b59b94ecdfe892aa600582ac7e4af9f8463aed0cdff1bf9ec7';
const screened=new Error('Independent fresh profile has one natural Arcify root');
const arm = process.env.ARCIFY_ARCHIVE_ARM; assert(['passive','space-read','no-page-alarm'].includes(arm));
const receipt = { schema: 'arcify-natural-archive-localization-v2', arm, traced, baselineWorkerDigest, sourceCommit: process.env.ARCIFY_TEST_HEAD,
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
    const workerDigest=receipt.inventory.find(row=>row.path==='background.js')?.sha256;
    assert.match(workerDigest||'',/^[0-9a-f]{64}$/); assert.equal(workerDigest!==baselineWorkerDigest,traced);
    receipt.productIdentical=!traced; receipt.testedWorkerDigest=workerDigest;
    receipt.runtime = await inspectInstalledChromeRuntime(CHROME_EXECUTABLE);
    const launch = { channel: 'chrome', headless: false, pipe: true, enableExtensions: true, userDataDir,
        timeout: 45_000, protocolTimeout: 60_000 };
    validateChromeLaunchArguments(await puppeteer.defaultArgs(launch));
    browser = await puppeteer.launch(launch);
    const process = browser.process();
    assert.equal(process.spawnfile, CHROME_EXECUTABLE);
    validateChromeLaunchArguments(process.spawnargs);
    await inspectChromeProcessRuntime(process.pid);
    const sandboxPage = await browser.newPage();
    await sandboxPage.goto('chrome://sandbox/');
    await sandboxPage.waitForFunction(() => document.querySelector('#sandbox-status tr') && document.querySelector('#evaluation')?.textContent.trim());
    receipt.sandbox = validateChromeNamespaceSandboxStatus(await sandboxPage.evaluate(() => ({
        url: location.href, evaluation: document.querySelector('#evaluation').textContent,
        rows: [...document.querySelectorAll('#sandbox-status tr')].map(row => ({
            name: row.querySelectorAll('td')[0]?.textContent || '', value: row.querySelectorAll('td')[1]?.textContent || ''
        }))
    })));
    await sandboxPage.close();
    const extensions = await browser.newPage();
    await extensions.goto('chrome://extensions/');
    await enableDeveloperModeViaUi({ read: () => extensions.evaluate(readDeveloperModeDomState), record: async () => {},
        click: async () => {
            assert(developerModeStateReady(await extensions.evaluate(readDeveloperModeDomState)));
            const handle = await extensions.evaluateHandle(() => document.querySelector('extensions-manager').shadowRoot
                .querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode'));
            try { await handle.asElement().click(); } finally { await handle.dispose(); }
        } });
    await extensions.close();
    const id = await browser.installExtension(extension);
    const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
    // Browser-level target discovery only; never attach to/evaluate the extension worker.
    receipt.backgroundTargets = [];
    const workerUrl='chrome-extension://'+id+'/'+manifest.background.service_worker;
    const noteTarget=(kind,t)=>{if(t.type()==='service_worker'&&t.url()===workerUrl)receipt.backgroundTargets.push({kind,at:Date.now()});};
    for(const t of browser.targets())noteTarget('already-visible',t);
    browser.on('targetcreated',t=>noteTarget('created',t));
    browser.on('targetdestroyed',t=>noteTarget('destroyed',t));
    const browserSession = await browser.target().createCDPSession();
    try {
        const { extensions: registry } = await browserSession.send('Extensions.getExtensions');
        const registered = findInstalledExtension(registry, { id, name: manifest.name, version: manifest.version, path: extension });
        assert.equal(registered.enabled, true);
        receipt.package = { id, version: manifest.version };
    } finally { await browserSession.detach(); }
    // Observe the real user-configured repeating alarm; no one-shot substitution, worker attachment, or clock seeding.
    const control=await browser.newPage(); await control.goto('chrome-extension://'+id+'/options.html');
    await control.waitForFunction(()=>!!document.querySelector('#defaultSpaceName option'));
    await control.bringToFront(); await control.waitForFunction(()=>document.hasFocus());
    const created=await control.evaluate(async (origin,arm,traced)=>{
        const controller=await chrome.tabs.getCurrent(), make=(name,pinned)=>chrome.tabs.create({url:origin+'/'+name,windowId:controller.windowId,active:false,pinned});
        const target=await make('ordinary',false), guard=await make('pinned-control',true);
        const exact={target:target.id,guard:guard.id,controller:controller.id,win:controller.windowId,origin};
        const trace=globalThis.__arcifyPeriodicReceipt={alarms:[],activity:[],controllerActivity:[],removed:[],warmReads:[]};
        trace.stages=[];
        if(traced){const recv=globalThis.__archiveQAReceiver=new BroadcastChannel('arcify-synthetic-archive-stage-v3');
          recv.onmessage=e=>{if(e.data && typeof e.data.stage==='string' && trace.stages.length<800)trace.stages.push(e.data);};}
        if(arm!=='no-page-alarm')chrome.alarms.onAlarm.addListener(a=>{if(a.name==='autoArchiveTabsAlarm')trace.alarms.push({at:Date.now(),scheduled:a.scheduledTime,period:a.periodInMinutes});});
        chrome.storage.onChanged.addListener((changes,area)=>{if(area==='session'&&Object.hasOwn(changes,'tabLastActivitySessionV1')){
           const ch=changes.tabLastActivitySessionV1,old=ch.oldValue?.[target.id]??null,next=ch.newValue?.[target.id]??null;
           if(old!==next)trace.activity.push({at:Date.now(),old,next});
           const cOld=ch.oldValue?.[controller.id]??null,cNext=ch.newValue?.[controller.id]??null;
           if(cOld!==cNext)trace.controllerActivity.push({at:Date.now(),old:cOld,next:cNext});
        }});
        chrome.tabs.onRemoved.addListener((id,info)=>{if(id===exact.target||id===exact.guard)trace.removed.push({at:Date.now(),id,win:info.windowId,windowClosing:info.isWindowClosing});});
        return exact;
    },origin,arm,traced);
    // A single passive read after pass/fail is fixed, so it cannot warm a preceding alarm.
    terminalRead=()=>control.evaluate(async ids=>{
      const [roots,local,tabs]=await Promise.all([chrome.bookmarks.search({title:'Arcify'}),chrome.storage.local.get(['spaces','archivedTabs']),chrome.tabs.query({windowId:ids.win})]);
      const identified=(roots||[]).filter(r=>!r.url);
      const folders=await Promise.all((local.spaces||[]).map(async s=>{let f;try{[f]=await chrome.bookmarks.get(s.bookmarkFolderId);}catch{}
        return {spaceId:s.id,folder:s.bookmarkFolderId,parent:f?.parentId??null,targetOccurrences:(s.temporaryTabs||[]).filter(id=>id===ids.target).length};}));
      return {rootIds:identified.map(r=>r.id),folders,live:tabs.map(t=>({id:t.id,urlClass:t.url?.split(':')[0],pending:!!t.pendingUrl,pinned:!!t.pinned,split:t.splitViewId??null})),
        entries:(local.archivedTabs||[]).map(r=>({spaceId:r.spaceId,urlClass:r.url?.split(':')[0]}))};
    },created);
    receipt.created=created; receipt.stage='await ordinary Today ownership using passive local storage reads'; await save();
    const observe=()=>control.evaluate(async ids=>{
        const [local,session,tabs,sync,alarm]=await Promise.all([chrome.storage.local.get(['spaces','archivedTabs']),chrome.storage.session.get('tabLastActivitySessionV1'),
            chrome.tabs.query({windowId:ids.win}),chrome.storage.sync.get(['autoArchiveEnabled','autoArchiveIdleMinutes']),chrome.alarms.get('autoArchiveTabsAlarm')]);
        const minimal=tab=>tab?{id:tab.id,windowId:tab.windowId,url:tab.url,pending:tab.pendingUrl??null,native:tab.lastAccessed??null,active:tab.active,pinned:tab.pinned,status:tab.status}:null;
        return {at:Date.now(),target:minimal(tabs.find(t=>t.id===ids.target)),guard:minimal(tabs.find(t=>t.id===ids.guard)),active:tabs.filter(t=>t.active).map(t=>t.id),
          owners:(local.spaces||[]).filter(s=>(s.temporaryTabs||[]).includes(ids.target)).map(s=>s.id), targetArchived:(local.archivedTabs||[]).filter(a=>a.url===ids.origin+'/ordinary').map(({entryId,spaceId,url})=>({entryId,spaceId,url})),
          controllerStamp:session.tabLastActivitySessionV1?.[ids.controller]??null,
          tabInputs:tabs.map(t=>({id:t.id,kind:t.id===ids.target?'target':t.id===ids.guard?'pinned-control':t.id===ids.controller?'active-controller':'other',urlClass: t.url?.startsWith(ids.origin+'/')?'synthetic-http':t.url?.split(':')[0],active:t.active,pinned:t.pinned,settled:t.status,stamp:session.tabLastActivitySessionV1?.[t.id]??null})),
          guardArchived:(local.archivedTabs||[]).filter(a=>a.url===ids.origin+'/pinned-control').length, stamp:session.tabLastActivitySessionV1?.[ids.target]??null,
          enabled:sync.autoArchiveEnabled??false,interval:sync.autoArchiveIdleMinutes??null,alarm:alarm?{at:alarm.scheduledTime,period:alarm.periodInMinutes}:null,
          trace:structuredClone(globalThis.__arcifyPeriodicReceipt)};
    },created);
    const baseline=await poll(observe,s=>s.target?.url===origin+'/ordinary' && s.target.status==='complete' && s.guard?.url===origin+'/pinned-control' && s.guard.status==='complete' && s.owners.length===1,'inactive ordinary owned Today tab and native pinned control',30000);
    assert.equal(baseline.enabled,false); assert.equal(baseline.stamp,null); assert.deepEqual(baseline.active,[created.controller]);
    assert.equal(baseline.target.pinned,false); assert.equal(baseline.guard.pinned,true); assert.equal(baseline.targetArchived.length,0); assert.equal(baseline.guardArchived,0);
    receipt.baseline=baseline;
    const screen=await terminalRead();receipt.rootScreen={lane:screenLane,attempt,limit,naturalRoots:screen.rootIds,kind:'natural'};
    assert(screen.rootIds.length>=1,'No bookmark root after a uniquely owned Today setup');
    if(screen.rootIds.length===1 && attempt<limit)throw screened;
    if(screenLane==='baseline' && screen.rootIds.length===1){
      // Explicit synthetic calibration only; never count this as a naturally reproduced defect.
      receipt.rootScreen.kind='seeded-calibration';
      receipt.rootScreen.added=await control.evaluate(async()=> (await chrome.bookmarks.create({title:'Arcify'})).id);
    }
    if(screenLane==='readonly')assert.equal(screen.rootIds.length,1,'The read-only candidate unexpectedly began with ambiguous bookmark roots');
    receipt.stage='enable one-minute archive using the normal Options UI'; await save();
    // The interval control is disabled when the feature is off; enable first.
    assert.equal(await control.$eval('#autoArchiveEnabled',e=>e.checked),false);
    await control.click('label.toggle-label[for="autoArchiveEnabled"]'); await control.locator('#autoArchiveIdleMinutes').fill('1');
    const on=await poll(observe,s=>s.enabled && s.interval===1 && s.alarm?.period===1,'regular one-minute schedule after Options is saved');
    assert(on.target && on.guard && on.stamp===null); assert(on.alarm.at>on.at); receipt.enabled=on; receipt.stage='watch native periodic alarms'; await save();
    let lastSignature='', passed=false, priorDue=on.alarm.at;
    receipt.observedScheduleAdvances=[]; // Not proof of delivery to any execution context.
    const warmed=new Set(), end=Date.now()+245000;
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
      assert(s.trace.alarms.every(a=>a.period===1),'Only naturally scheduled repeating alarms qualify');
      if(s.target)assert(!s.target.pinned&&!s.target.active&&s.target.url===origin+'/ordinary');
      const sig=[s.trace.alarms.length,s.trace.removed.length,s.trace.activity.length,s.trace.controllerActivity.length,receipt.backgroundTargets.length,receipt.observedScheduleAdvances.length,s.targetArchived.length,s.trace.warmReads.length].join('/');
      if(sig!==lastSignature){receipt.checks.push({kind:'observed-transition',...s});lastSignature=sig;await save();}
      // Exactly one normal read shortly before each forthcoming natural alarm in the comparison arm only.
      if(arm==='space-read'&&s.alarm?.at-s.at>250&&s.alarm.at-s.at<4000&&!warmed.has(s.alarm.at)){
        warmed.add(s.alarm.at);
        await control.evaluate(async scheduled=>{const start=Date.now(),r=await chrome.runtime.sendMessage({type:'spaceStore',action:'get'});if(r?.success!==true)throw Error('Comparison read failed');
          globalThis.__arcifyPeriodicReceipt.warmReads.push({scheduled,start,finish:Date.now()});},s.alarm.at);
      }
      if(traced && s.trace.controllerActivity.length && s.at-s.trace.controllerActivity[0].at>5000)assert(s.trace.stages.some(o=>o.stage==='sweep'),'Diagnostic channel did not observe the running worker');
      if(s.targetArchived.length>1)throw Error('Multiple archive rows for one synthetic ordinary tab');
      if(!s.target&&s.targetArchived.length===1&&s.trace.removed.some(e=>e.id===created.target)){
         const first=s.trace.activity.find(e=>e.old===null&&Number.isFinite(e.next)), closed=s.trace.removed.filter(e=>e.id===created.target);
         const observed=arm==='no-page-alarm'?receipt.observedScheduleAdvances.map(a=>a.pastDue):s.trace.alarms.map(a=>a.at);
         assert(first && observed.some(at=>Math.abs(at-first.next)<2000),'Initial idle clock must coincide with the real schedule');
         if(arm==='no-page-alarm')assert.equal(s.trace.alarms.length,0,'The observer must not subscribe to alarms in this arm');
         assert(observed.length>=2,'An unobserved tab must receive a full native idle interval first');
         assert.equal(closed.length,1); assert.equal(closed[0].win,created.win);assert.equal(closed[0].windowClosing,false);
         assert(closed[0].at-Math.max(first.next,baseline.target.native??0)>60000,'Archive was premature');
         assert(s.targetArchived[0].entryId && s.targetArchived[0].spaceId===baseline.owners[0],'Archive entry has wrong ownership');
         if(arm!=='space-read')assert.equal(s.trace.warmReads.length,0);
         else assert(s.trace.alarms.every(a=>s.trace.warmReads.some(w=>Math.abs(w.scheduled-a.scheduled)<1 && w.finish<=a.at && a.at-w.start<6000)),'Warm comparison missing preflight before an observed alarm');
         receipt.outcome={initialStamp:first.next,closedAt:closed[0].at,elapsed:closed[0].at-first.next,pageAlarmEventCount:s.trace.alarms.length,scheduleAdvances:receipt.observedScheduleAdvances.length,record:s.targetArchived[0],pinnedControlSurvived:true};passed=true;break;
      }
      await wait(350);
    }
    assert(passed,'No exact native closure and recoverable row within bounded natural alarm window');
    assert.deepEqual(await inventory(extension),receipt.inventory); receipt.status='passed';await save();
 } catch(error){if(error===screened){receipt.status='screened-single-root';process.exitCode=75;}else{receipt.status='failed';receipt.error=error.message;receipt.errorStack=error.stack;process.exitCode=1;}}
finally{if(terminalRead)try{receipt.terminal=await terminalRead();}catch(e){receipt.terminalError=String(e?.message??e).slice(0,180);}try{await browser?.close();await rm(scratch,{recursive:true,force:true});}finally{server.close();await save();}}
console.log(JSON.stringify({arm,status:receipt.status,outcome:receipt.outcome,error:receipt.error}));
