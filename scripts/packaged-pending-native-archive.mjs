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
const output = path.join(root, 'test-results/pending-native-archive-qa');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'arcify-exact-pending-archive-'));
const extension = path.join(scratch, 'extension'), userDataDir = path.join(scratch, 'profile');
const dist = path.join(root, 'dist');
const lane=process.env.ARCIFY_PENDING_LANE; assert(['baseline','baseline-trace','candidate'].includes(lane));
assert.match(process.env.ARCIFY_PRODUCT_HEAD||'',/^[0-9a-f]{40}$/);
const traced=lane==='baseline-trace';
assert.match(process.env.ARCIFY_VERIFIED_WORKER_DIGEST||'',/^[0-9a-f]{64}$/);
const receipt = { schema: 'arcify-pending-native-archive-v1', lane, productIdentical:!traced, sourceCommit: process.env.ARCIFY_PRODUCT_HEAD, qaCommit:process.env.ARCIFY_TEST_HEAD,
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
let heldRequests=0;
const server=createServer((request,response)=>{
    // Hold a real local navigation before its headers/commit. Never send any
    // request outside this disposable loopback fixture.
    if(request.url==='/held-navigation'){heldRequests++;return;}
    response.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
    response.end('<title>Synthetic native pending archive QA</title><main>Local fixture</main>');
});
let browser;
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
    receipt.runtime = await inspectInstalledChromeRuntime(CHROME_EXECUTABLE);
    const launch = { channel: 'chrome', headless: false, pipe: true, enableExtensions: true, userDataDir,
        timeout: 45_000, protocolTimeout: 60_000 };
    validateChromeLaunchArguments(await puppeteer.defaultArgs(launch));
    browser = await puppeteer.launch(launch);
    receipt.browserVersion=await browser.version();
    const browserProcess = browser.process();
    assert.equal(browserProcess.spawnfile, CHROME_EXECUTABLE);
    validateChromeLaunchArguments(browserProcess.spawnargs);
    await inspectChromeProcessRuntime(browserProcess.pid);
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
    // Isolate the pending-navigation experiment from the *distinct* real
    // first-install race. Wait for the normal worker to have written its root
    // and Space via the existing, read-only welcome page before opening Options.
    // Do not repair a profile with duplicate roots or create one ourselves.
    const rootsFrom=page=>page.evaluate(async()=>{
        const roots=(await chrome.bookmarks.search({title:'Arcify'})).filter(r=>!r.url);
        const {spaces}=await chrome.storage.local.get('spaces');
        const folders=[];
        for(const space of spaces||[]){let f;try{[f]=await chrome.bookmarks.get(space.bookmarkFolderId);}catch{}
            folders.push({spaceId:space.id,folderId:space.bookmarkFolderId,parent:f?.parentId??null});
        }
        return {rootIds:roots.map(r=>r.id),folders};
    });
    receipt.stage='wait through the read-only welcome page for the normal first worker root'; await save();
    const welcome=await browser.newPage(); await welcome.goto('chrome-extension://'+id+'/installation-onboarding.html');
    const unique=s=>s.rootIds.length===1&&s.folders.length>0&&s.folders.every(f=>f.parent===s.rootIds[0]);
    const priorRoot=await poll(()=>rootsFrom(welcome),unique,'normal first worker root before Options',30000);
    receipt.priorRoot=priorRoot;
    const control=await browser.newPage(); await control.goto('chrome-extension://'+id+'/options.html');
    await control.waitForFunction(()=>!!document.querySelector('#defaultSpaceName option'));
    await control.bringToFront(); await control.waitForFunction(()=>document.hasFocus());
    const roots=()=>rootsFrom(control);
    receipt.stage='establish a unique native bookmark root before any navigation';
    const initial=await poll(roots,unique,'unique root and valid Space folders',30000);
    assert.deepEqual(initial,priorRoot,'Options must retain the pre-existing native root and folder identity');
    receipt.initialRoot=initial;
    const created=await control.evaluate(async (origin,traced)=>{
        const controller=await chrome.tabs.getCurrent();
        const setup=(await chrome.tabs.query({})).filter(t=>t.id!==controller.id);
        const allowed=new Set(['about:blank','chrome://newtab/','chrome://new-tab-page/',chrome.runtime.getURL('installation-onboarding.html'),chrome.runtime.getURL('startup-launcher.html')]);
        if(setup.some(t=>t.windowId!==controller.windowId||!allowed.has(t.url)||t.pinned||t.incognito))throw Error('Unexpected synthetic setup tab');
        if(setup.length)await chrome.tabs.remove(setup.map(t=>t.id));
        const make=(name,pinned)=>chrome.tabs.create({url:origin+'/'+name,windowId:controller.windowId,active:false,pinned});
        const earlier=await make('earlier',false),target=await make('ordinary',false),guard=await make('pinned-control',true);
        const exact={earlier:earlier.id,target:target.id,guard:guard.id,controller:controller.id,win:controller.windowId,origin};
        const trace=globalThis.__pendingArchiveReceipt={activity:[],removed:[],stages:[]};
        if(traced){const receiver=globalThis.__pendingArchiveReceiver=new BroadcastChannel('arcify-synthetic-archive-stage-v3');
            receiver.onmessage=e=>{if(e.data&&typeof e.data.stage==='string'&&trace.stages.length<800)trace.stages.push(e.data);};}
        chrome.storage.onChanged.addListener((changes,area)=>{
            if(area!=='session'||!Object.hasOwn(changes,'tabLastActivitySessionV1'))return;
            const c=changes.tabLastActivitySessionV1;
            for(const [kind,id] of [['earlier',earlier.id],['target',target.id],['controller',controller.id]]){
                const old=c.oldValue?.[id]??null,next=c.newValue?.[id]??null;
                if(old!==next)trace.activity.push({kind,at:Date.now(),old,next});
            }
        });
        chrome.tabs.onRemoved.addListener((id,info)=>{if([earlier.id,target.id,guard.id].includes(id))trace.removed.push({at:Date.now(),id,win:info.windowId,windowClosing:info.isWindowClosing});});
        return exact;
    },origin,traced);
    receipt.created=created;receipt.stage='settle the exact three native fixture tabs';await save();
    const observe=()=>control.evaluate(async ids=>{
        const [local,session,tabs,sync,alarm]=await Promise.all([chrome.storage.local.get(['spaces','archivedTabs']),chrome.storage.session.get('tabLastActivitySessionV1'),chrome.tabs.query({}),chrome.storage.sync.get(['autoArchiveEnabled','autoArchiveIdleMinutes']),chrome.alarms.get('autoArchiveTabsAlarm')]);
        const locations=id=>(local.spaces||[]).flatMap(s=>['temporaryTabs','spaceBookmarks'].flatMap(section=>(s[section]||[]).filter(t=>t===id).map(()=>({spaceId:s.id,section}))));
        const native=id=>{const t=tabs.find(row=>row.id===id);return t?{id:t.id,windowId:t.windowId,url:t.url,pending:t.pendingUrl??null,status:t.status,active:t.active,pinned:t.pinned,private:t.incognito,native:t.lastAccessed??null,stamp:session.tabLastActivitySessionV1?.[id]??null,locations:locations(id)}:null;};
        const entry=route=>(local.archivedTabs||[]).filter(e=>e.url===ids.origin+'/'+route).map(({entryId,spaceId,url})=>({entryId,spaceId,url}));
        return {at:Date.now(),earlier:native(ids.earlier),target:native(ids.target),guard:native(ids.guard),active:tabs.filter(t=>t.active).map(t=>t.id),nativeIds:tabs.map(t=>t.id),
            priorRows:entry('earlier'),pendingRows:entry('held-navigation'),targetRows:entry('ordinary'),guardRows:entry('pinned-control'),
            trace:structuredClone(globalThis.__pendingArchiveReceipt),enabled:sync.autoArchiveEnabled??false,interval:sync.autoArchiveIdleMinutes??null,
            alarm:alarm?{at:alarm.scheduledTime,period:alarm.periodInMinutes}:null};
    },created);
    const exactOwner=t=>t?.locations?.length===1&&t.locations[0].section==='temporaryTabs';
    const allSettled=await poll(observe,s=>s.earlier?.url===origin+'/earlier'&&s.earlier.status==='complete'&&s.target?.url===origin+'/ordinary'&&s.target.status==='complete'&&s.guard?.url===origin+'/pinned-control'&&s.guard.status==='complete'&&exactOwner(s.earlier)&&exactOwner(s.target),'two uniquely owned ordinary Today tabs, plus pinned control',30000);
    assert.deepEqual(allSettled.active,[created.controller]);assert.equal(allSettled.enabled,false);
    assert.equal(allSettled.earlier.stamp,null);assert.equal(allSettled.target.stamp,null);
    assert.deepEqual([...allSettled.nativeIds].sort(),[created.controller,created.earlier,created.target,created.guard].sort(),'No unrelated candidate remains');
    assert.deepEqual(allSettled.earlier.locations,allSettled.target.locations);
    const order=await control.evaluate(async()=>(await chrome.tabs.query({pinned:false})).map(t=>t.id));
    assert(order.indexOf(created.earlier)>=0&&order.indexOf(created.earlier)<order.indexOf(created.target),'The pending tab must precede the target in enumeration');
    receipt.preNavigation=allSettled;receipt.enumeration=order;
    receipt.stage='start the earlier real native navigation and hold its local response';await save();
    await control.evaluate(async ({earlier,origin})=>{await chrome.tabs.update(earlier,{url:origin+'/held-navigation'});},created);
    const baseline=await poll(observe,s=>s.earlier?.url===origin+'/earlier'&&s.earlier.pending===origin+'/held-navigation'&&!s.earlier.active&&exactOwner(s.earlier)&&heldRequests>0,'actual differing native pendingUrl with unchanged committed identity',30000);
    assert.deepEqual(baseline.earlier.locations,allSettled.earlier.locations);
    assert.equal(baseline.target.stamp,null);assert.equal(baseline.earlier.stamp,null);
    receipt.baseline=baseline;receipt.heldRequests=heldRequests;receipt.stage='enable the normal one-minute repeating auto-archive alarm';await save();
    assert.equal(await control.$eval('#autoArchiveEnabled',e=>e.checked),false);
    await control.click('label.toggle-label[for="autoArchiveEnabled"]'); await control.locator('#autoArchiveIdleMinutes').fill('1');
    const on=await poll(observe,s=>s.enabled&&s.interval===1&&s.alarm?.period===1,'regular native archive schedule');
    assert(on.earlier && on.target && on.guard && on.alarm.at>on.at);receipt.enabled=on;receipt.scheduleAdvances=[];
    let due=on.alarm.at,lastSignature='',passed=false; const end=Date.now()+245000;
    while(Date.now()<end){
        const s=await observe();receipt.latest=s;receipt.heldRequests=heldRequests;
        assert(s.enabled&&s.interval===1&&s.alarm?.period===1);
        if(s.alarm.at!==due){assert(s.alarm.at>due);receipt.scheduleAdvances.push({observed:s.at,pastDue:due,nextDue:s.alarm.at});due=s.alarm.at;}
        assert.deepEqual(s.active,[created.controller]);
        assert(s.earlier?.id===created.earlier&&s.earlier.url===origin+'/earlier'&&s.earlier.pending===origin+'/held-navigation'&&!s.earlier.active&&!s.earlier.pinned&&!s.earlier.private);
        assert.deepEqual(s.earlier.locations,baseline.earlier.locations);
        assert(s.guard?.id===created.guard&&s.guard.pinned&&s.guard.url===origin+'/pinned-control');
        assert(s.priorRows.length===0&&s.pendingRows.length===0&&s.guardRows.length===0,'No history may be created for protected/pending tabs');
        assert(!s.trace.removed.some(e=>e.id!==created.target));
        if(s.target)assert.deepEqual(s.target.locations,baseline.target.locations);
        assert(s.targetRows.length<=1);
        const sig=[receipt.scheduleAdvances.length,s.trace.activity.length,s.trace.stages.length,s.trace.removed.length,s.targetRows.length].join('/');
        if(sig!==lastSignature){lastSignature=sig;receipt.checks.push({kind:'periodic',...s});await save();}
        if(lane!=='candidate'){
            assert(s.target?.id===created.target&&s.targetRows.length===0&&!s.trace.removed.some(e=>e.id===created.target),'Frozen baseline unexpectedly did not reproduce starvation');
            await wait(350);continue;
        }
        if(!s.target&&s.targetRows.length===1&&s.trace.removed.some(e=>e.id===created.target)){
            const first=s.trace.activity.find(e=>e.kind==='target'&&e.old===null&&Number.isFinite(e.next));
            const closed=s.trace.removed.filter(e=>e.id===created.target);
            assert(first&&receipt.scheduleAdvances.some(n=>Math.abs(n.pastDue-first.next)<2000));
            assert(receipt.scheduleAdvances.length>=2);assert.equal(closed.length,1);assert.equal(closed[0].win,created.win);assert.equal(closed[0].windowClosing,false);
            assert(closed[0].at-Math.max(first.next,baseline.target.native??0)>60000);
            assert(Number.isFinite(s.earlier.stamp)&&closed[0].at-Math.max(s.earlier.stamp,s.earlier.native??0)>60000,'The earlier pending tab truly qualifies by idle clock, not recency');
            assert(s.targetRows[0].entryId&&s.targetRows[0].spaceId===baseline.target.locations[0].spaceId);
            receipt.outcome={kind:'native-candidate-closure',initialStamp:first.next,closedAt:closed[0].at,elapsed:closed[0].at-first.next,pendingTabPreserved:true,pinnedControlPreserved:true,record:s.targetRows[0]};
            passed=true;break;
        }
        await wait(350);
    }
    if(lane==='candidate')assert(passed,'Candidate did not archive the exact later tab during the real pending navigation');
    else{
      const s=await observe();receipt.latest=s;
      assert(receipt.scheduleAdvances.length>=4,'Baseline needs four scheduled observations');
      for(const kind of ['earlier','target']){
          const t=s[kind];assert(t&&Number.isFinite(t.stamp)&&s.at-Math.max(t.stamp,t.native??0)>60000);
      }
      assert(s.trace.activity.filter(e=>e.kind==='controller').length>=4,'Worker scan heartbeat did not reach all four real ticks');
      if(traced){
          const matching=s.trace.stages.filter(e=>e.stage==='writer-refusal'&&e.where==='tab-or-owners'&&e.id===created.earlier&&e.sameUrl&&e.pending===true&&e.pendingSame===false&&e.owners?.length===1&&!e.pinned&&!e.private&&!e.global&&!e.launcher);
          assert(matching.length>=1 && s.trace.stages.some(e=>e.stage==='sweep-error'&&e.code==='STALE_ARCHIVE'),'Only a proven local pendingUrl refusal qualifies');
          receipt.refusal=matching;
      }
      receipt.outcome={kind:'baseline-starvation-reproduced',idleEarlier:true,idleTarget:true,scheduledCount:receipt.scheduleAdvances.length,pendingTabPreserved:true,pinnedControlPreserved:true};
    }
    receipt.terminalRoot=await roots();assert.deepEqual(receipt.terminalRoot,initial);
    assert.deepEqual(await inventory(extension),receipt.inventory);receipt.status='passed';await save();
} catch(error){receipt.status='failed';receipt.error=error.message;receipt.errorStack=error.stack;process.exitCode=1;}
finally{try{await browser?.close();await rm(scratch,{recursive:true,force:true});}finally{server.closeAllConnections();server.close();await save();}}
console.log(JSON.stringify({lane,status:receipt.status,outcome:receipt.outcome,error:receipt.error}));
