// Hosted disposable checkout only. Run the built Arcify package in real sandboxed Chrome.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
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
const output=path.join(root,'test-results/readonly-options-root-qa');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'arcify-readonly-options-'));
const extension = path.join(scratch, 'extension'), userDataDir = path.join(scratch, 'profile');
const dist = path.join(root, 'dist');
const lane=Number(process.env.ARCIFY_PROFILE_LANE); assert([1,2,3].includes(lane));
assert.match(process.env.ARCIFY_PRODUCT_HEAD||'',/^[0-9a-f]{40}$/);
const receipt={schema:'arcify-readonly-options-native-v1', lane, qaCommit:process.env.ARCIFY_TEST_HEAD, productCommit:process.env.ARCIFY_PRODUCT_HEAD, status:'running', checks:[]};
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
let browser;
await mkdir(output, { recursive: true });
try {
    await save();
    await mkdir(userDataDir);
    await cp(dist, extension, { recursive: true });
    receipt.inventory = await inventory(dist);
    assert.deepEqual(await inventory(extension), receipt.inventory);
    assert.match(receipt.inventory.find(row=>row.path==='background.js')?.sha256||'',/^[0-9a-f]{64}$/);
    assert.match(receipt.inventory.find(row=>row.path==='options.html')?.sha256||'',/^[0-9a-f]{64}$/);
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
    // Prepare three ordinary blank tabs before install, so the real Options
    // navigation can race initial background setup without a worker preflight.
    const readers=await Promise.all([browser.newPage(),browser.newPage(),browser.newPage()]);
    const id = await browser.installExtension(extension);
    const url='chrome-extension://'+id+'/options.html';
    const initial=Promise.all(readers.map(page=>page.goto(url,{waitUntil:'domcontentloaded'})));
    await initial;
    const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
    const browserSession = await browser.target().createCDPSession();
    try {
        const { extensions: registry } = await browserSession.send('Extensions.getExtensions');
        const registered = findInstalledExtension(registry, { id, name: manifest.name, version: manifest.version, path: extension });
        assert.equal(registered.enabled, true);
        receipt.package = { id, version: manifest.version };
    } finally { await browserSession.detach(); }
    const control=readers[0];
    const ready=page=>page.waitForFunction(()=>document.querySelector('#defaultSpaceName')?.options.length>0);
    await Promise.all(readers.map(ready));
    const read=()=>control.evaluate(async()=>{
        const roots=(await chrome.bookmarks.search({title:'Arcify'})).filter(r=>!r.url);
        const shape=rows=>rows.map(n=>({id:n.id,parentId:n.parentId??null,title:n.title,url:n.url??null})).sort((a,b)=>a.id.localeCompare(b.id));
        const folderTrees=await Promise.all(roots.map(async r=>({root:shape([r])[0],children:shape(await chrome.bookmarks.getChildren(r.id))})));
        const {spaces}=await chrome.storage.local.get('spaces');
        return {folderTrees,spaces:(spaces||[]).map(s=>({id:s.id,bookmarkFolderId:s.bookmarkFolderId,name:s.name})),dropdown:[...document.querySelector('#defaultSpaceName').options].map(o=>o.value)};
    });
    const readDropdown=page=>page.$eval('#defaultSpaceName',e=>[...e.options].map(o=>o.value));
    const baseline=await poll(read,s=>s.folderTrees.length===1 && s.spaces.length>0 && s.spaces.some(sp=>s.folderTrees[0].children.some(n=>n.id===sp.bookmarkFolderId&&!n.url)),'single worker-owned bookmark root and initial Space',30000);
    assert.equal(baseline.folderTrees.length,1);
    receipt.checks.push({kind:'fresh-three-options',...baseline,visibleNames:await Promise.all(readers.map(readDropdown))});
    receipt.stage='prepare known ordinary synthetic Space folders under the unique native root'; await save();
    const rootId=baseline.folderTrees[0].root.id;
    const synthetic=await control.evaluate(async rootId=>{
        const z=await chrome.bookmarks.create({parentId:rootId,title:'Arcify QA Zulu'});
        const a=await chrome.bookmarks.create({parentId:rootId,title:'Arcify QA Alpha'});
        const link=await chrome.bookmarks.create({parentId:rootId,title:'Not a Space',url:'https://example.invalid/options-qa'});
        return {z:z.id,a:a.id,link:link.id};
    },rootId);
    const before=await poll(read,s=>s.folderTrees.length===1&&Object.values(synthetic).every(id=>s.folderTrees[0].children.some(n=>n.id===id)),'synthetic folder and ordinary bookmark creation settled');
    const expected=[...new Set(before.folderTrees[0].children.filter(n=>!n.url).map(n=>n.title))].sort();
    assert(expected.includes('Arcify QA Alpha')&&expected.includes('Arcify QA Zulu')&&!expected.includes('Not a Space'));
    const compare=async(label)=>{
        const current=await read();
        assert.equal(current.folderTrees.length,1);
        assert.deepEqual(current.folderTrees,before.folderTrees,'Opening Options must not create or rearrange bookmark roots or folder children');
        const dropdowns=await Promise.all(readers.map(readDropdown));
        for(const names of dropdowns)assert.deepEqual(names,expected,'Render sorted distinct folder names only');
        receipt.checks.push({kind:label,root:current.folderTrees[0],dropdowns});
        await save();
    };
    receipt.stage='reopen all normal Options pages repeatedly and verify roots/visible names';
    for(let attempt=0;attempt<2;attempt++){
        await Promise.all(readers.map(page=>page.reload({waitUntil:'domcontentloaded'})));
        await Promise.all(readers.map(ready));
        await poll(async()=>Promise.all(readers.map(readDropdown)), ss=>ss.every(names=>JSON.stringify(names)===JSON.stringify(expected)),'settled read-only dropdowns',15000);
        await wait(1500);
        await compare('normal-options-reopen-'+(attempt+1));
    }
    assert.deepEqual(await inventory(extension),receipt.inventory); receipt.status='passed';await save();
} catch(error){receipt.status='failed';receipt.error=error.message;receipt.errorStack=error.stack;process.exitCode=1;}
finally{try{await browser?.close();await rm(scratch,{recursive:true,force:true});}finally{await save();}}
console.log(JSON.stringify({lane,status:receipt.status,checks:receipt.checks.length,error:receipt.error}));
