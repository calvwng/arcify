// Hosted disposable checkout only. Run the built Arcify package in real sandboxed Chrome.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { runGuardedAutoArchiveAlarm, runObservedAutoArchiveScenario } from './packaged-observed-auto-archive-scenario.mjs';
import { readDeveloperModeDomState, developerModeStateReady, enableDeveloperModeViaUi, findInstalledExtension } from './paired-chrome-extensions.mjs';
import { CHROME_EXECUTABLE, inspectChromeProcessRuntime, inspectInstalledChromeRuntime, validateChromeLaunchArguments,
    validateChromeNamespaceSandboxStatus, validateNamespaceLaunchEnvironment } from './paired-chrome-sandbox.mjs';

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Run only in an owned GitHub-hosted disposable checkout');
assert.equal(process.env.CI, 'true');
validateNamespaceLaunchEnvironment(process.env, process.getuid());
assert.match(process.env.ARCIFY_TEST_HEAD || '', /^[0-9a-f]{40}$/);
const { default: puppeteer } = await import('./paired-chrome-runtime/index.mjs');
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'test-results/observed-auto-archive');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'arcify-observed-auto-archive-'));
const extension = path.join(scratch, 'extension'), userDataDir = path.join(scratch, 'profile');
const dist = path.join(root, 'dist');
const receipt = { schema: 'arcify-observed-auto-archive-v2', sourceCommit: process.env.ARCIFY_TEST_HEAD,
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
    assert.deepEqual(await inventory(extension), receipt.inventory);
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
    const browserSession = await browser.target().createCDPSession();
    try {
        const { extensions: registry } = await browserSession.send('Extensions.getExtensions');
        const registered = findInstalledExtension(registry, { id, name: manifest.name, version: manifest.version, path: extension });
        assert.equal(registered.enabled, true);
        receipt.package = { id, version: manifest.version };
    } finally { await browserSession.detach(); }
    receipt.stage = 'open options controller'; await save();
            // Passive diagnostics in the synthetic-only profile; attach to the installed
    // worker so a refusal/exception can be distinguished from a delayed alarm.
    const workerTarget = await browser.waitForTarget(target => target.type() === 'service_worker' &&
        target.url() === 'chrome-extension://' + id + '/background.js', { timeout: 15_000 });
    const workerSession = await workerTarget.createCDPSession();
    receipt.workerMessages = [];
    workerSession.on('Runtime.consoleAPICalled', event => {
        if (!['error','warning','warn'].includes(event.type) || receipt.workerMessages.length >= 100) return;
        receipt.workerMessages.push({ type: event.type, args: event.args.map(arg => String(arg.value ?? arg.description ?? '').slice(0, 500)) });
    });
    workerSession.on('Runtime.exceptionThrown', event => {
        if (receipt.workerMessages.length < 100) receipt.workerMessages.push({ type: 'exception', text: String(event.exceptionDetails?.text ?? '').slice(0, 500), description: String(event.exceptionDetails?.exception?.description ?? '').slice(0, 500) });
    });
    await workerSession.send('Runtime.enable');
    receipt.workerDiagnostics = 'Passive console observer attached; not a worker-lifetime test';
    await save();
    const control = await browser.newPage();
    receipt.stage = 'navigate options'; await save();
            await control.goto('chrome-extension://' + id + '/options.html');
    receipt.stage = 'await options initialization'; await save();
            await control.waitForFunction(() => !!document.querySelector('#defaultSpaceName option'));
    const rows = {};
    const alarmName = 'autoArchiveTabsAlarm';
    const observe = () => control.evaluate(async rows => {
        const [{ tabLastActivitySessionV1 = {} }, { archivedTabs = [] }] = await Promise.all([chrome.storage.session.get('tabLastActivitySessionV1'), chrome.storage.local.get('archivedTabs')]);
        const tabs = await chrome.tabs.query({}), state = { observedAt: Date.now() };
        for (const [name, expected] of Object.entries(rows)) {
            const tab = tabs.find(tab => tab.id === expected.id);
            if (tab && tab.url !== expected.url) throw Error('Exact tab ID changed URL: ' + name);
            const matching = archivedTabs.filter(entry => entry.url === expected.url);
            if (matching.some(entry => entry.spaceId !== expected.spaceId || !entry.entryId))
                throw Error('Archive entry lacks exact Space/record identity: ' + name);
            state[name] = { live: Boolean(tab), active: Boolean(tab?.active), native: tab?.lastAccessed ?? null,
                stamp: tabLastActivitySessionV1[expected.id] ?? null, archiveCount: matching.length };
        }
        return state;
    }, rows);
    await runObservedAutoArchiveScenario({
        async setup() {
            receipt.stage = 'create exact synthetic tabs'; await save();
            const actual = await control.evaluate(async origin => {
                const controller = await chrome.tabs.getCurrent();
                const created = {};
                for (const name of ['grace', 'recent', 'first-control', 'second-control']) {
                    const url = origin + '/' + name;
                    const tab = await chrome.tabs.create({ url, active: false, windowId: controller.windowId });
                    created[name] = { id: tab.id, url };
                }
                return { created, createdAt: Date.now() };
            }, origin);
            Object.assign(rows, actual.created);
            const selected = Object.values(rows).map(row => row.id);
            receipt.stage = 'read exact Space ownership'; await save();
            const owners = await poll(() => control.evaluate(async ids => {
                const result = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'get' });
                const tabs = await chrome.tabs.query({});
                if (!result.success) return null;
                const map = {};
                for (const id of ids) {
                    if (!tabs.some(tab => tab.id === id && tab.status === 'complete' && !tab.active)) return null;
                    const owners = result.spaces.filter(space => space.temporaryTabs.includes(id));
                    if (owners.length !== 1) return null;
                    map[id] = owners[0].id;
                }
                return map;
            }, selected), Boolean, 'complete native tabs with one real Today Space owner each');
            for (const row of Object.values(rows)) row.spaceId = owners[row.id];
            receipt.stage = 'verify archive initially disabled'; await save();
            assert.equal(await control.$eval('#autoArchiveEnabled', item => item.checked), false);
            // A previous browser's numeric ID may be reused. Only a disposable
            // fixture's legacy local map is seeded; it must not grant idle permission.
            receipt.stage = 'seed old local grace clock'; await save();
            await control.evaluate(async id => {
                const { tabLastActivity = {} } = await chrome.storage.local.get('tabLastActivity');
                tabLastActivity[id] = Date.now() - 60 * 60_000;
                await chrome.storage.local.set({ tabLastActivity });
            }, rows.grace.id);
            receipt.stage = 'initial setup complete'; await save();
            return actual;
        },
        observe,
        waitUntil: async deadline => {
            receipt.stage = 'wait until real idle boundary'; await save();
            await wait(Math.max(0, deadline - Date.now()));
        },
        async setInterval(minutes) {
            receipt.stage = 'return to options for interval ' + minutes; await save();
            await control.bringToFront();
            await control.waitForFunction(() => document.visibilityState === 'visible' &&
                document.hasFocus() && Boolean(document.querySelector('#autoArchiveEnabled')));
            receipt.stage = 'read enabled control'; await save();
            if (!(await control.$eval('#autoArchiveEnabled', item => item.checked)))
                await control.click('label.toggle-label[for="autoArchiveEnabled"]');
            receipt.stage = 'fill interval control'; await save();
            await control.locator('#autoArchiveIdleMinutes').fill(String(minutes));
            receipt.stage = 'confirm persisted interval and toast'; await save();
            await poll(() => control.evaluate(async () => ({
                sync: await chrome.storage.sync.get(['autoArchiveEnabled', 'autoArchiveIdleMinutes']),
                toast: document.querySelector('#saveToast.show .toast-message')?.textContent
            })), state => state.sync.autoArchiveEnabled === true && state.sync.autoArchiveIdleMinutes === minutes
                && state.toast === 'Settings saved', 'Options UI saving ' + minutes + '-minute interval');
            await poll(() => control.evaluate(async name => await chrome.alarms.get(name) || null, alarmName),
                alarm => alarm?.periodInMinutes === Math.max(1, minutes / 2), 'normal repeating alarm after Options save');
        },
        async seedControl(name, timestamp) {
            assert(name.endsWith('-control'));
            await control.evaluate(async ({ id, timestamp }) => {
                const { tabLastActivitySessionV1 = {} } = await chrome.storage.session.get('tabLastActivitySessionV1');
                tabLastActivitySessionV1[id] = timestamp;
                await chrome.storage.session.set({ tabLastActivitySessionV1 });
            }, { id: rows[name].id, timestamp });
        },
        async quickVisit(name) {
            const before = (await observe())[name].stamp;
            const timestamps = await control.evaluate(async ({ id }) => {
                const controller = await chrome.tabs.getCurrent();
                const start = Date.now();
                const selected = await chrome.tabs.update(id, { active: true });
                if (!selected.active) throw Error('Native tab activation was not confirmed');
                const returnTab = await chrome.tabs.update(controller.id, { active: true });
                if (!returnTab.active) throw Error('Native selection did not return to Options');
                return { start, finished: Date.now() };
            }, rows[name]);
            const row = await poll(async () => (await observe())[name],
                row => row.live && !row.active && row.stamp > before && row.native >= timestamps.start - 10,
                'actual visit and immediate native switch away');
            receipt.notes.push({ type: 'native-visit', ...timestamps, stamp: row.stamp, native: row.native });
            return { nativeAt: row.native, recordedAt: row.stamp };
        },
        async sweep(positives, ready = () => true) {
            const before = await observe();
            for (const name of positives) assert(before[name].live && !before[name].active && before[name].archiveCount === 0,
                'Positive control must be live, inactive and unarchived before its one-shot alarm: ' + name);
            receipt.stage = 'verify real alarm and positive tab state'; await save();
            const preflight = await control.evaluate(async ids => {
                const settings = await chrome.storage.sync.get(['autoArchiveEnabled', 'autoArchiveIdleMinutes']);
                const local = await chrome.storage.local.get(['pinnedTabStatesById', 'persistentFavorites']);
                const result = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'get' });
                const tree = await chrome.bookmarks.search({ title: 'Arcify' });
                const tabs = await Promise.all(ids.map(id => chrome.tabs.get(id)));
                return { settings, roots: tree.filter(node => !node.url).map(node => node.id),
                    owners: (result.spaces ?? []).map(space => ({ id: space.id, bookmarkFolderId: space.bookmarkFolderId,
                        today: space.temporaryTabs.filter(id => ids.includes(id)), pinned: space.spaceBookmarks.filter(id => ids.includes(id)) })),
                    tabs: tabs.map(({ id, windowId, pinned, active, audible, status, splitViewId, pendingUrl, lastAccessed }) =>
                        ({ id, windowId, pinned, active, audible, status, splitViewId, pendingUrl: Boolean(pendingUrl), lastAccessed })),
                    bindings: ids.filter(id => local.pinnedTabStatesById?.[id]?.bookmarkId),
                    savedFavoritesCount: local.persistentFavorites?.length ?? 0 };
            }, positives.map(name => rows[name].id));
            receipt.alarmPreflights ??= [];
            receipt.alarmPreflights.push(preflight);
            await save();
            const alarm = await control.evaluate(runGuardedAutoArchiveAlarm,
                { name: alarmName, targets: positives.map(name => ({ ...rows[name], name })) });
            receipt.alarmDeliveries.push({ ...alarm, positiveCandidates: positives, before });
            // A delivered alarm alone is not completion. Each sweep must produce a native positive control.
            return poll(observe, state => positives.every(name => !state[name].live && state[name].archiveCount > 0) && ready(state),
                'native tab closure and archive receipt after real alarm');
        },
        async record(label, state) { receipt.checks.push({ label, state }); await save(); }
    });
    assert.deepEqual(await inventory(extension), receipt.inventory, 'Production package must stay unmodified');
    receipt.status = 'passed';
} catch (error) {
    receipt.status = 'failed';
    receipt.error = error.message;
    receipt.errorStack = error.stack;
    process.exitCode = 1;
} finally {
    try { await browser?.close(); await rm(scratch, { force: true, recursive: true }); }
    finally { server.close(); await save(); }
}
console.log(JSON.stringify({ status: receipt.status, checks: receipt.checks.map(row => row.label), ...(receipt.error ? { error: receipt.error } : {}) }));
