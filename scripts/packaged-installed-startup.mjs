// Hosted disposable checkout only. Run the built Arcify package in real sandboxed Chrome.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { restartObservedBrowser, snapshotChromeLaunchOptions } from './paired-chrome-browser-restart.mjs';
import { assertNativeSidebarEvidence } from './paired-chrome-sidebar.mjs';
import { readDeveloperModeDomState, developerModeStateReady, enableDeveloperModeViaUi, findInstalledExtension } from './paired-chrome-extensions.mjs';
import { CHROME_EXECUTABLE, inspectChromeProcessRuntime, inspectInstalledChromeRuntime, validateChromeLaunchArguments,
    validateChromeNamespaceSandboxStatus, validateNamespaceLaunchEnvironment } from './paired-chrome-sandbox.mjs';

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Run only in an owned GitHub-hosted disposable checkout');
assert.equal(process.env.CI, 'true');
validateNamespaceLaunchEnvironment(process.env, process.getuid());
assert.match(process.env.ARCIFY_TEST_HEAD || '', /^[0-9a-f]{40}$/);
const { default: puppeteer } = await import('./paired-chrome-runtime/index.mjs');
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'test-results/installed-startup-qa');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'arcify-installed-startup-'));
const extension = path.join(scratch, 'extension'), userDataDir = path.join(scratch, 'profile');
const dist = path.join(root, 'dist');
const arm=process.env.ARCIFY_STARTUP_ARM;assert(['enabled','disabled'].includes(arm));
const receipt = { schema: 'arcify-installed-startup-v1',arm, sourceCommit: process.env.ARCIFY_TEST_HEAD,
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
    assert.deepEqual(await inventory(extension),receipt.inventory);assert.equal(receipt.inventory.find(row=>row.path==='background.js')?.sha256,'d9a09561543bf1f7ea7418a08d28870ad8534d2ac30f6808cf8b844d82a18e71');
    receipt.runtime = await inspectInstalledChromeRuntime(CHROME_EXECUTABLE);
    const launch = { channel: 'chrome', headless: false, pipe: true, enableExtensions: true, userDataDir,
        args:['--restore-last-session'], ignoreDefaultArgs:['about:blank'], waitForInitialPage:false, timeout: 45_000, protocolTimeout: 60_000 };
    const launchOptions=snapshotChromeLaunchOptions(launch);
    validateChromeLaunchArguments(await puppeteer.defaultArgs(launch));
    browser = await puppeteer.launch(structuredClone(launchOptions));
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
    const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
    receipt.stage='normal Load unpacked button and disposable Linux folder chooser';await save();
    await extensions.bringToFront();
    const picker=await extensions.evaluateHandle(()=>document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#loadUnpacked'));
    assert(picker.asElement());const visible=await picker.evaluate(el=>({hidden:el.hidden,disabled:el.disabled,label:el.textContent.trim()}));assert(!visible.hidden&&!visible.disabled&&/load unpacked/i.test(visible.label));const center=()=>picker.evaluate(el=>{const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;let hit=document.elementFromPoint(x,y);while(hit?.shadowRoot){const inner=hit.shadowRoot.elementFromPoint(x,y);if(!inner||inner===hit)break;hit=inner;}let own=false;for(let n=hit;n;n=n.parentNode||n.host){if(n===el){own=true;break;}}return {x,y,width:r.width,height:r.height,own,hit:hit?.localName};});
    let prev;await poll(center,s=>{const sig=JSON.stringify(s),same=sig===prev;prev=sig;return s.own&&s.width>0&&s.height>0&&same;},'visible stable Load unpacked hit target');
    await picker.evaluate(el=>el.addEventListener('click',e=>{window.__ordinaryChromePickerClick={trusted:e.isTrusted,time:Date.now()};},{capture:true,once:true}));await picker.asElement().click();await picker.dispose();receipt.pickerClick=await extensions.evaluate(()=>window.__ordinaryChromePickerClick);assert.equal(receipt.pickerClick?.trusted,true,'ordinary Chrome toolbar must receive a genuine user click');await save();
    const {execFileSync}=await import('node:child_process');
    receipt.nativeInstall=execFileSync('python3',[path.join(root,'scripts/qa-choose-synthetic-directory.py'),extension,String(browser.process().pid)],{encoding:'utf8',timeout:18000}).trim();await save();
    const browserSession=await browser.target().createCDPSession();let id;
    try {
      const found=await poll(async()=>{const {extensions:list}=await browserSession.send('Extensions.getExtensions');const exact=list.filter(e=>e.name===manifest.name&&e.version===manifest.version&&e.path===extension);assert(exact.length<=1);return exact[0];},v=>v?.enabled===true,'ordinary installed native entry matching name, version and exact path');
      id=found.id;assert.match(id,/^[a-p]{32}$/);receipt.package={id,version:manifest.version,installation:'Chrome Load unpacked button / native folder chooser'};await save();
    }finally{await browserSession.detach();}await extensions.close();
    const routes=['/a1','/a2','/b1','/b2'], urls=routes.map(p=>origin+p), workerUrl='chrome-extension://'+id+'/background.js';
    const opts=await browser.newPage(); await opts.goto('chrome-extension://'+id+'/options.html');
    await opts.waitForFunction(()=>!!document.querySelector('#defaultSpaceName option')); await opts.bringToFront();
    assert.equal(await opts.$eval('#startupPromptEnabled',el=>el.checked),false);
    if(arm==='enabled')await opts.click('label.toggle-label[for="startupPromptEnabled"]');
    await poll(()=>opts.evaluate(async()=>Boolean((await chrome.storage.sync.get('startupPromptEnabled')).startupPromptEnabled)),v=>v===(arm==='enabled'),'saved operator opt-in via Options');
    receipt.stage='set up two ordinary windows in the new synthetic profile';await save();
    const setup=await opts.evaluate(async urls=>{
      const old=(await chrome.windows.getAll({})).map(w=>w.id);
      const a=await chrome.windows.create({url:urls.slice(0,2),focused:true}),b=await chrome.windows.create({url:urls.slice(2),focused:true});
      if(a.id===b.id||old.includes(a.id)||old.includes(b.id))throw Error('Non-distinct setup windows');return {old,a:a.id,b:b.id};
    },urls);
    const workerFor=async()=>{const t=await browser.waitForTarget(t=>t.type()==='service_worker' && t.url()===workerUrl,{timeout:12000});return t.worker();};
    const warmWorker=await workerFor();
    await warmWorker.evaluate(async s=>{for(const w of s.old)await chrome.windows.remove(w);await chrome.windows.update(s.a,{focused:true});},setup);
    const snapshot=async ({urls,id})=>{
       const [wins,data,settings]=await Promise.all([chrome.windows.getAll({populate:true}),chrome.storage.session.get(['arcifyStartupPromptSession','arcifyStartupPromptDiagnostic']),chrome.storage.sync.get({startupPromptEnabled:false})]);
       const classify=url=>urls.includes(url)?new URL(url).pathname:typeof url==='string'&&url.startsWith('chrome-extension://'+id+'/startup-prompt.html?')?'prompt':'other';
       const claim=data.arcifyStartupPromptSession;
       return {at:Date.now(),runtimeId:chrome.runtime.id,enabled:settings.startupPromptEnabled,diagnostic:data.arcifyStartupPromptDiagnostic??null,claim:claim?{status:claim.status,tabId:claim.tabId??null,windowId:claim.windowId??null,promptWindowId:claim.promptWindowId??null,target:classify(claim.url)}:null,
       windows:wins.map(w=>({id:w.id,type:w.type,focused:w.focused,incognito:w.incognito,tabs:(w.tabs||[]).map(t=>({id:t.id,windowId:t.windowId,active:t.active,pinned:t.pinned,status:t.status,route:classify(t.pendingUrl||t.url)}))}))};
    };
    const verify=s=>{assert.equal(s.runtimeId,id);assert.equal(s.enabled,arm==='enabled');const rows=s.windows.flatMap(w=>w.tabs.filter(t=>routes.includes(t.route)).map(t=>({...t,ordinary:w.type==='normal'&&!w.incognito&&!t.pinned})));
      assert.deepEqual(rows.map(t=>t.route).sort(),routes);assert(rows.every(t=>t.ordinary));assert.equal(new Set(rows.map(t=>t.windowId)).size,2);
      for(const p of ['/a','/b'])assert.equal(new Set(rows.filter(t=>t.route.startsWith(p)).map(t=>t.windowId)).size,1);return rows;};
    receipt.before=await poll(()=>warmWorker.evaluate(snapshot,{urls,id}),s=>{try{return verify(s).every(t=>t.status==='complete');}catch{return false;}},'separate ordinary two-window fixture before shutdown');
    assert(!receipt.before.diagnostic,'Fresh install after warm launch should have no old startup diagnostic');
    receipt.stage='graceful full-process restart without reinstall';await save();const beforeExit=Date.now(), observations=[];receipt.restart=observations;
    await restartObservedBrowser({browser,launchOptions,launch:async opts=>{browser=await puppeteer.launch(structuredClone(opts));return browser;},record:async obs=>{observations.push(obs);await save();},revalidate:async b=>{
      // No hidden setup tab, worker attachment, focus, fake onStartup or new window during the real startup opportunity.
      await wait(7300);
      receipt.coldTargets=b.targets().map(t=>({type:t.type(),fixture:urls.includes(t.url())?new URL(t.url()).pathname:null,prompt:t.url().startsWith('chrome-extension://'+id+'/startup-prompt.html?'),worker:t.url()===workerUrl}));await save();
      const cdp=await b.target().createCDPSession();try {const {extensions}=await cdp.send('Extensions.getExtensions');const found=findInstalledExtension(extensions,{id,name:manifest.name,version:manifest.version,path:extension});assert.equal(found.enabled,true);receipt.persistentRegistry={id:found.id,enabled:found.enabled};}finally{await cdp.detach();}
      const tryWorker=b.targets().find(t=>t.type()==='service_worker'&&t.url()===workerUrl);
      const prompt=b.targets().find(t=>t.type()==='page'&&t.url().startsWith('chrome-extension://'+id+'/startup-prompt.html?'));
      let observer=prompt?await prompt.page():tryWorker?await tryWorker.worker():null;
      if(!observer){
        // Do not interpret a sleeping worker as missing evidence: read the saved diagnostic only after the opportunity.
        const session=await b.target().createCDPSession();
        try{const label='about:blank#arcify-synthetic-startup-reader';await session.send('Target.createTarget',{url:label,newWindow:true,background:true});
         const p=await(await b.waitForTarget(t=>t.type()==='page'&&t.url()===label,{timeout:8000})).page();await p.goto('chrome-extension://'+id+'/options.html');observer=p;receipt.lateOptionsRead=true;}finally{await session.detach();}
      }
      receipt.after=await observer.evaluate(snapshot,{urls,id}); const rows=verify(receipt.after); await save();
      const diag=receipt.after.diagnostic;assert(diag && diag.capturedAt>=beforeExit,'No fresh natural startup diagnostic');
      const popups=receipt.after.windows.flatMap(w=>w.tabs.filter(t=>t.route==='prompt').map(t=>({w,t}))); 
      if(arm==='enabled'){
        assert.equal(diag.reason,'created','Opt-in startup should create the popup on this real two-window restoration');
        const c=receipt.after.claim;assert.equal(c?.status,'open');assert.equal(popups.length,1);assert.equal(popups[0].w.type,'popup');assert.equal(c.promptWindowId,popups[0].w.id);
        const who=rows.find(t=>t.id===c.tabId&&t.windowId===c.windowId);assert(who?.active&&who.route===c.target,'Prompt must identify the exact active ordinary tab');
        assert(prompt,'Prompt page must predate observation');const p=await prompt.page(), w=await workerFor();
        receipt.button=await p.evaluate(()=>({focus:document.hasFocus(),enabled:!document.querySelector('#openSidebar').disabled,selected:document.activeElement?.id,status:document.querySelector('#promptStatus').textContent}));
        await save();assert(receipt.button.enabled && receipt.button.focus && receipt.button.selected==='openSidebar','The enabled popup must already be focused without QA forcing focus');
        await w.evaluate(()=>{globalThis.__qaNativeOpened=[];chrome.sidePanel.onOpened.addListener(d=>globalThis.__qaNativeOpened.push({type:'opened',...d}));});
        const beforePanels=await w.evaluate(()=>chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']}));assert.equal(beforePanels.length,0);
        await p.keyboard.press('Enter');const actual=await poll(()=>w.evaluate(async()=>({events:globalThis.__qaNativeOpened,contexts:await chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']})})),s=>s.events.length&&s.contexts.length,'trusted Enter opens one actual native side panel');
        receipt.opened={events:actual.events,contexts:actual.contexts.map(x=>({contextType:x.contextType,documentUrl:x.documentUrl,windowId:x.windowId,tabId:x.tabId,contextId:x.contextId,incognito:x.incognito}))};await save();assertNativeSidebarEvidence(actual.contexts,actual.events,{extensionId:id,windowId:c.windowId});assert(actual.events.some(e=>e.type==='opened'&&e.windowId===c.windowId),'wrong opened window');
        await poll(()=>Promise.resolve(p.isClosed()),Boolean,'prompt closed after successful Enter');
      }else{assert.equal(diag.reason,'disabled');assert.equal(popups.length,0);assert(!prompt);}
      const proc=b.process();validateChromeLaunchArguments(proc.spawnargs);await inspectChromeProcessRuntime(proc.pid);const actualVersion=await b.version();assert.equal(actualVersion,'Chrome/'+receipt.runtime.package.browserVersion);
      const safety=await b.newPage();await safety.goto('chrome://sandbox/');await safety.waitForFunction(()=>document.querySelector('#sandbox-status tr')&&document.querySelector('#evaluation')?.textContent.trim());
      receipt.afterSandbox=validateChromeNamespaceSandboxStatus(await safety.evaluate(()=>({url:location.href,evaluation:document.querySelector('#evaluation').textContent,rows:[...document.querySelectorAll('#sandbox-status tr')].map(row=>({name:row.querySelectorAll('td')[0]?.textContent||'',value:row.querySelectorAll('td')[1]?.textContent||''}))})));await safety.close();return {runtime:true,sandbox:true,registry:true};
    }}); 
    assert.deepEqual(await inventory(extension),receipt.inventory);receipt.status='passed';await save();
}catch(error){receipt.status='failed';receipt.error=error.message;receipt.stack=error.stack; const snapshot=await readFile(path.join(scratch,'verified-synthetic-chooser.png')).catch(()=>null);if(snapshot)receipt.syntheticNativeChooserPng=snapshot.toString('base64');process.exitCode=1;}
finally{try{await browser?.close();await rm(scratch,{recursive:true,force:true});}finally{server.close();await save();}}
console.log(JSON.stringify({arm,status:receipt.status,diagnostic:receipt.after?.diagnostic,opened:receipt.opened?.events,error:receipt.error}));
