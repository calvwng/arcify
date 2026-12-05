import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';

const scenario = process.env.ARCIFY_HELIUM_STARTUP_CASE;
const executablePath = process.env.HELIUM_BIN;
assert(process.platform === 'win32' && executablePath && path.isAbsolute(executablePath));
assert(['enabled', 'disabled'].includes(scenario));
const extension = path.resolve('dist');
const expectedDigest = 'd9a09561543bf1f7ea7418a08d28870ad8534d2ac30f6808cf8b844d82a18e71';
const digest = createHash('sha256').update(await readFile(path.join(extension, 'background.js'))).digest('hex');
assert.equal(digest, expectedDigest, 'The exact reviewed startup candidate must be installed');
const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
const profile = await mkdtemp(path.join(os.tmpdir(), 'arcify-hosted-startup-'));
const output = path.resolve('test-results/helium-startup');
await mkdir(output, { recursive: true });
const receipt = { scenario, sourceHead: process.env.ARCIFY_TEST_HEAD, digest, scope: 'Fresh Windows Helium profile; headless browser API and CDP restart, not physical focus or native menu Exit', status: 'started' };
const save = () => writeFile(path.join(output, 'receipt.json'), JSON.stringify(receipt, null, 2));
const server = createServer((req, res) => {
    if (!['/a1','/a2','/b1','/b2'].includes(req.url)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type':'text/html', 'cache-control':'no-store', 'content-security-policy':"default-src 'none'" }).end('<title>Arcify startup fixture</title>');
});
await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
const base = 'http://127.0.0.1:' + server.address().port;
const urls = ['a1','a2','b1','b2'].map(key => base + '/' + key);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let browser, extensionId;
async function until(fn, label, limit = 14000) {
    const end = Date.now() + limit;
    while (Date.now() < end) { const result = await fn(); if (result) return result; await wait(200); }
    throw Error('Timed out: ' + label);
}
async function launch(loadExtension = true) {
    browser = await puppeteer.launch({ executablePath, headless: true, pipe: true, userDataDir: profile,
        waitForInitialPage: false, enableExtensions: true,
        ignoreDefaultArgs: ['about:blank','--enable-unsafe-extension-debugging'],
        args: ['--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--restore-last-session',...(loadExtension?['--disable-extensions-except='+extension,'--load-extension='+extension]:[])] });
    const version = await browser.version();
    assert.match(version, /158\.0\.8127\.107/);
    return { version, pid: browser.process().pid, explicitLoad: loadExtension };
}
async function worker() {
    const target = await browser.waitForTarget(t => t.type() === 'service_worker' && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url()), { timeout: 20000 });
    const actual = new URL(target.url()).hostname;
    if (extensionId) assert.equal(actual, extensionId); else extensionId = actual;
    return target;
}
async function fromWorker(expression) {
    const target = await worker(), session = await target.createCDPSession();
    try {
        const observed = await session.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        assert(!observed.exceptionDetails, 'Worker evaluation failed in the disposable extension');
        return observed.result.value;
    } finally { await session.detach(); }
}
async function close() {
    const p = browser.process(); assert(p?.pid);
    await browser.close();
    if (p.exitCode === null && p.signalCode === null) await new Promise((ok,no) => {
        const timer = setTimeout(() => no(Error('Browser did not exit')), 10000);
        p.once('exit', () => { clearTimeout(timer); ok(); });
    });
    assert.equal(p.exitCode, 0); assert.equal(p.signalCode, null); browser = null; return p.pid;
}
async function openControl() {
    await worker();
    const url = 'chrome-extension://' + extensionId + '/options.html#hosted-startup-control', initial = 'about:blank#arcify-hosted-startup-control';
    const cdp = await browser.target().createCDPSession();
    try {
        await cdp.send('Target.createTarget', { url: initial, newWindow: true, background: true });
        const target = await browser.waitForTarget(t => t.type() === 'page' && t.url() === initial, { timeout: 12000 });
        const page = await target.page(); assert(page);
        await until(async () => {
            try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 4000 }); } catch { return false; }
            return page.evaluate(id => Boolean(chrome?.runtime?.id === id && chrome.storage?.sync?.set && chrome.windows?.getAll && chrome.tabs?.getCurrent), extensionId);
        }, 'verified Arcify options API');
        return page;
    } finally { await cdp.detach(); }
}
async function state() {
    return fromWorker(`(async()=>{
        const urls=${JSON.stringify(urls)}, windows=await chrome.windows.getAll({populate:true}), data=await chrome.storage.session.get(['arcifyStartupPromptSession','arcifyStartupPromptDiagnostic']);
        const prompt=data.arcifyStartupPromptSession, route=url=>urls.includes(url)?new URL(url).pathname:typeof url==='string'&&url.startsWith(chrome.runtime.getURL('startup-prompt.html?'))?'prompt':'other';
        return {runtime:{id:chrome.runtime.id,version:chrome.runtime.getManifest().version},enabled:(await chrome.storage.sync.get({startupPromptEnabled:false})).startupPromptEnabled,
            diagnostic:data.arcifyStartupPromptDiagnostic??null, claim:prompt?{status:prompt.status,targetWindow:prompt.windowId??null,targetTab:prompt.tabId??null,targetRoute:route(prompt.url),promptWindow:prompt.promptWindowId??null}:null,
            windows:windows.map(w=>({id:w.id,type:w.type,focused:w.focused,incognito:w.incognito,tabs:(w.tabs??[]).map(t=>({id:t.id,index:t.index,active:t.active,route:route(t.url),pending:!!t.pendingUrl,pinned:t.pinned,incognito:t.incognito,status:t.status}))}))};
    })()`);
}
function rows(s) { return s.windows.flatMap(w => w.tabs.filter(t => /^\/[ab][12]$/.test(t.route)).map(t => ({...t,windowId:w.id,type:w.type}))); }
function verifyRestored(s) {
    const fixture = rows(s);
    assert.deepEqual(fixture.map(t=>t.route).sort(), ['/a1','/a2','/b1','/b2']);
    assert(fixture.every(t=>t.type==='normal'&&!t.incognito&&!t.pinned), 'Synthetic restored tabs remain ordinary');
    assert.equal(new Set(fixture.map(t=>t.windowId)).size,2);
    for (const prefix of ['a','b']) assert.equal(new Set(fixture.filter(t=>t.route.startsWith('/'+prefix)).map(t=>t.windowId)).size,1);
}
try {
    receipt.stage = 'warm browser'; receipt.warm = await launch(); await save();
    const control = await openControl();
    const setup = await control.evaluate(async ({ urls, enabled }) => {
        const previous = await chrome.storage.sync.get({startupPromptEnabled:false});
        if (previous.startupPromptEnabled !== false) throw Error('Fresh prompt setting must default off');
        await chrome.storage.sync.set({startupPromptEnabled:enabled,startupLauncherEnabled:false,syncTabGroups:false,onboardingCompleted:true});
        const current = await chrome.tabs.getCurrent(), older = await chrome.windows.getAll({});
        if (!current || (await chrome.tabs.query({windowId:current.windowId})).length !== 1) throw Error('Controller must be in its own synthetic window');
        const a=await chrome.windows.create({url:urls.slice(0,2),focused:true});
        const b=await chrome.windows.create({url:urls.slice(2),focused:true});
        if(!a.id||!b.id||a.id===b.id||[a.id,b.id].includes(current.windowId)) throw Error('Expected separate synthetic windows');
        // Only preexisting initial windows in the freshly created test profile.
        for(const w of older) if(w.id!==current.windowId) await chrome.windows.remove(w.id);
        await chrome.windows.update(a.id,{focused:true});
        return {controller:current.windowId, a:a.id, b:b.id};
    }, {urls,enabled:scenario==='enabled'});
    await fromWorker(`(async()=>{await chrome.windows.remove(${JSON.stringify(setup.controller)});return true;})()`);
    receipt.stage = 'warm synthetic inventory';
    receipt.before = await until(async()=>{const s=await state();return rows(s).length===4&&rows(s).every(t=>t.status==='complete'&&!t.pending)&&s;}, 'four complete synthetic tabs');
    verifyRestored(receipt.before); assert.equal(receipt.before.enabled,scenario==='enabled'); await save();
    receipt.stage = 'cold browser restart'; const warmPid = await close(); receipt.cold = await launch(false); assert.notEqual(receipt.cold.pid,warmPid); await save();
    // No controller, focus, navigation, or worker attachment during the entire five-second startup opportunity.
    await wait(7500);
    receipt.coldTargetTypes=browser.targets().map(t=>({ type:t.type(), knownExtension:t.url().startsWith('chrome-extension://'+extensionId+'/'), fixture:urls.includes(t.url()) })); await save();
    receipt.stage = 'read native startup outcome'; receipt.after = await until(async()=>{const s=await state();receipt.lastObserved=s;await save();return s.diagnostic&&rows(s).length===4?s:null;},'startup diagnostic and restored fixture',12000); await save();
    verifyRestored(receipt.after); assert.equal(receipt.after.runtime.id,extensionId); assert.equal(receipt.after.runtime.version,manifest.version);
    assert.equal(receipt.after.enabled,scenario==='enabled');
    const popups=receipt.after.windows.flatMap(w=>w.tabs.filter(t=>t.route==='prompt').map(t=>({window:w,tab:t})));
    if(scenario==='enabled') {
        assert.equal(receipt.after.diagnostic.reason,'created','Opted-in native startup prompt must be created in this synthetic restart');
        assert.equal(receipt.after.claim?.status,'open'); assert.equal(popups.length,1);
        assert.equal(popups[0].window.type,'popup'); assert.equal(popups[0].window.id,receipt.after.claim.promptWindow);
        const target=rows(receipt.after).find(t=>t.id===receipt.after.claim.targetTab&&t.windowId===receipt.after.claim.targetWindow);
        assert(target&&target.active&&target.route===receipt.after.claim.targetRoute,'Prompt must target the exact active synthetic restored tab');
    } else {
        assert.equal(receipt.after.diagnostic.reason,'disabled'); assert.equal(popups.length,0);
    }
    receipt.status='passed'; await save(); console.log(JSON.stringify({scenario,status:receipt.status,diagnostic:receipt.after.diagnostic,popupCount:popups.length}));
} catch(error) {
    receipt.status='failed'; receipt.error=String(error.message).slice(0,500); await save(); console.error(receipt.error); process.exitCode=1;
} finally {
    try { if(browser) await close(); } catch(error) { receipt.cleanup=String(error.message).slice(0,500); process.exitCode=1; }
    server.close(); await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250}); await save();
}
