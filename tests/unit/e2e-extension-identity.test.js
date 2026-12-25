import test from 'node:test';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { expectedArcifyPackage, connectArcifyWorker } from '../e2e/helpers/extension-identity.js';

const manifest = { name: 'Arcify: Arc like vertical tab spaces', version: '5.1.0', manifest_version: 3,
    background: { service_worker: 'background.js', type: 'module' }, options_page: 'options.html', side_panel: { default_path: 'sidebar.html' } };
const path = '/home/runner/work/arcify/arcify/arcify/dist';
const expected = expectedArcifyPackage(path, manifest, 'linux');
const installedUrl = `chrome-extension://${expected.id}/installation-onboarding.html`;
const installedPage = () => ({ type: () => 'page', url: () => installedUrl });
const valid = (overrides = {}) => ({ id: expected.id, url: expected.url, hasRuntime: true, manifest, ...overrides });
const missing = () => ({ id: null, url: expected.url, hasRuntime: false, manifest: null });

test('unpacked path matches the actual Linux hosted Chrome Arcify registry; Windows drive normalization and keyed builds are explicit', () => {
    assert.equal(expected.id, 'hgpbgfcpafeihhllphnmhkmpdopcpkhl');
    assert.equal(expectedArcifyPackage('c:\\Arcify\\dist', manifest, 'win32').id, 'bdffacidgejpkjljeiniojkichbkffkk');
    assert.notEqual(expectedArcifyPackage(path + '-other', manifest, 'linux').id, expected.id);
    const keyed = { ...manifest, key: Buffer.from('synthetic fixture key').toString('base64') };
    assert.equal(expectedArcifyPackage('/another', keyed).id, 'cogfokgbhcaohicdjapnlanbbeddpidd');
    for (const key of ['', 'not%%%base64']) assert.throws(() => expectedArcifyPackage(path, { ...manifest, key }));
    assert.throws(() => expectedArcifyPackage(path, { ...manifest, name: 'Arcify Spotlight' }), /Arcify MV3/);
});

function fixture({ reports = [valid()], candidates, changeAfterRead, delayedTargets = false, waitError, closeError,
    stall, localContext, client, installPages = [installedPage()], onInstall } = {}) {
    const failures = [];
    const count = { waits: 0, installs: 0, attaches: 0, observed: 0, releases: 0, closes: 0, timeout: null, snapshots: 0 };
    const worker = { evaluate: async () => {
        count.observed++;
        if (stall === 'evaluation') return new Promise(() => {});
        const r = reports.length > 1 ? reports.shift() : reports[0];
        if (r instanceof Error) throw r;
        return r;
    } };
    if (localContext) worker.mainRealm = () => ({ hasContext: localContext });
    worker.client = client ?? { detached: false, async detach() {
        count.releases++;
        this.detached = true;
    } };
    const own = { type: () => 'service_worker', url: () => expected.url,
        worker: async () => { count.attaches++; return stall === 'attach' ? await new Promise(() => {}) : worker; } };
    const foreign = { type: () => 'service_worker', url: () => 'chrome-extension://' + 'a'.repeat(32) + '/background.js',
        worker: async () => assert.fail('Do not enter the wrong extension.') };
    const wrongType = { type: () => 'page', url: () => expected.url };
    const wrongScript = { type: () => 'service_worker', url: () => expected.url + '?also-not-exact' };
    const all = [foreign, wrongType, wrongScript, own, ...installPages];
    let available = delayedTargets ? all.slice(0, 3) : all;
    const browser = { waitForTarget: async (predicate, { timeout }) => {
        if (!predicate(own)) {
            count.installs++;
            if (onInstall) await onInstall({ available, own, count });
            return available.find(predicate) || new Promise(() => {});
        }
        count.waits++; count.timeout = timeout;
        if (stall === 'target') return new Promise(() => {});
        assert.equal(predicate(foreign), false); assert.equal(predicate(wrongScript), false); assert.equal(predicate(wrongType), false);
        if (waitError) throw waitError;
        if (delayedTargets) {
            assert(!available.find(predicate));
            await Promise.resolve(); available = all;
        }
        return available.find(predicate);
    }, targets: () => {
        count.snapshots++;
        if (changeAfterRead && count.observed) return available.filter(t => t !== own);
        return candidates === 'duplicate' ? [...available, { ...own }] : available;
    }, close: async () => { count.closes++; if (closeError) throw closeError; } };
    return { count, browser, failures, session: worker.client, connect: (timeout, reportFailure = receipt => failures.push(receipt)) =>
        connectArcifyWorker(browser, expected, { timeout, reportFailure }) };
}

// The test clock advances only after the asynchronous fixture reaches its
// blocked step. Slow CI scheduling must not decide which phase times out.
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
async function advanceToDeadline(t) {
    // The total deadline starts before the per-evaluation timeout.
    t.mock.timers.tick(1);
    await nextTurn();
    t.mock.timers.tick(14_999);
}

async function expire(t, f, reportFailure) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const rejected = assert.rejects(f.connect(undefined, reportFailure), /Timed out confirming/);
        await advanceToDeadline(t);
        await rejected;
    } finally { t.mock.timers.reset(); }
}

test('the exact fresh install page must appear before attachment and cannot stand in for worker identity', async () => {
    const f = fixture({ installPages: [], onInstall: async ({ available, count }) => {
        await Promise.resolve();
        assert.equal(count.attaches, 0);
        assert.equal(count.observed, 0);
        available.push(installedPage());
    } });
    assert.deepEqual(await f.connect(), { browser: f.browser, extensionId: expected.id });
    assert.equal(f.count.installs, 1);
    assert.equal(f.count.attaches, 1);
    assert.equal(f.count.observed, 1);
    assert.equal(f.count.releases, 1);
    assert.equal(f.session.detached, true);
    assert.equal(f.count.closes, 0);
});

test('unrelated install pages, lookalike URLs and non-page targets do not trigger attachment', async t => {
    const f = fixture({ installPages: [
        { type: () => 'page', url: () => installedUrl.replace(expected.id, 'a'.repeat(32)) },
        { type: () => 'page', url: () => installedUrl + '?other' },
        { type: () => 'page', url: () => installedUrl + '#other' },
        { type: () => 'service_worker', url: () => installedUrl }
    ] });
    await expire(t, f);
    assert.deepEqual(f.failures, [{ phase: 'wait-install', completedBindingSamples: 0 }]);
    assert.equal(f.count.attaches, 0);
    assert.equal(f.count.closes, 1);
});

test('duplicate install targets or a replaced worker during installation fail before attachment', async () => {
    for (const [options, pattern] of [
        [{ installPages: [installedPage(), installedPage()] }, /install page/],
        [{ onInstall: ({ available, own }) => { available[available.indexOf(own)] = { ...own }; } }, /replaced/]
    ]) {
        const f = fixture(options);
        await assert.rejects(f.connect(), pattern);
        assert.equal(f.count.attaches, 0);
        assert.equal(f.count.closes, 1);
    }
});

test('late exact worker and temporarily missing bindings succeed without probing unrelated extensions or closing the browser', async () => {
    const f = fixture({ delayedTargets: true, reports: [missing(), valid()] });
    assert.deepEqual(await f.connect(), { browser: f.browser, extensionId: expected.id });
    assert.deepEqual(f.failures, []);
    assert.equal(f.count.waits, 1); assert.equal(f.count.closes, 0); assert.equal(f.count.observed, 2);
    assert.equal(f.count.releases, 1);
});
for (const [name, options, pattern] of [
    ['wrong runtime ID', { reports: [valid({ id: 'a'.repeat(32) })] }, /runtime ID/],
    ['wrong worker location', { reports: [valid({ url: 'https:\/\/invalid.example/' })] }, /execution context/],
    ['wrong package name', { reports: [valid({ manifest: { ...manifest, name: 'Arcify Companion' } })] }, /manifest does not match/],
    ['wrong package version', { reports: [valid({ manifest: { ...manifest, version: '5.0.0' } })] }, /manifest does not match/],
    ['wrong packaged route', { reports: [valid({ manifest: { ...manifest, options_page: 'other.html' } })] }, /manifest does not match/],
    ['duplicate exact target', { candidates: 'duplicate' }, /exactly one/],
    ['worker disappeared after verification', { changeAfterRead: true }, /exactly one/],
    ['driver failure', { reports: [new Error('driver failed')] }, /driver failed/],
    ['no matching worker event', { waitError: new Error('target wait expired') }, /target wait expired/],
    ['unresponsive worker attachment', { stall: 'attach' }, /Timed out confirming/],
]) test('startup rejects ' + name + ' and closes only this disposable browser once', async t => {
    const f = fixture(options);
    if (options.stall) await expire(t, f);
    else await assert.rejects(f.connect(), pattern);
    assert.equal(f.count.waits, 1); assert.equal(f.count.closes, 1);
    assert.equal(f.count.releases, 0);
});

test('cleanup failure preserves setup as the cause and both errors as evidence', async () => {
    const primary = new Error('no target'), cleanup = new Error('cannot close');
    const f = fixture({ waitError: primary, closeError: cleanup });
    await assert.rejects(f.connect(), error => error.cause === primary && error.errors[1] === cleanup);
    assert.equal(f.count.closes, 1);
});

for (const [name, options, phase, completedBindingSamples] of [
    ['missing worker target', { stall: 'target' }, 'wait-target', 0],
    ['unresponsive selected target', { stall: 'attach' }, 'attach-worker', 0],
    ['unresponsive evaluation', { stall: 'evaluation' }, 'read-bindings', 0],
    ['completed evaluation without bindings', { reports: [missing()] }, 'read-bindings', 1],
]) test('a bounded startup failure records a distinct phase or sample count for ' + name, async t => {
    const f = fixture(options);
    await expire(t, f);
    assert.deepEqual(f.failures, [{ phase, completedBindingSamples,
        ...(phase === 'read-bindings' ? { contextAtReadStart: null, contextAtFailure: null } : {}),
        ...(phase === 'read-bindings' && !completedBindingSamples ? { pendingAtFailure: null } : {}) }]);
    assert.equal(f.count.waits, 1); assert.equal(f.count.closes, 1);
});

test('the last check rejects a replaced target and telemetry cannot mask cleanup or the setup cause', async () => {
    const f = fixture({ changeAfterRead: true });
    await assert.rejects(f.connect(), /exactly one/);
    assert.deepEqual(f.failures, [{ phase: 'verify-final-target', completedBindingSamples: 1 }]);
    const primary = new Error('setup failed'), cleanup = new Error('close failed');
    const g = fixture({ waitError: primary, closeError: cleanup });
    await assert.rejects(g.connect(1_000, () => { throw Error('reporter failed'); }),
        error => error.cause === primary && error.errors[1] === cleanup);
    assert.equal(g.count.closes, 1);
});

for (const [start, end] of [[false, false], [false, true], [true, true], [true, false], [false, null]]) {
    test(`zero-sample read reports its two local driver snapshots: ${start}/${end}`, async t => {
        let reads = 0;
        const f = fixture({ stall: 'evaluation', localContext: () => {
            if (++reads === 1) return start;
            if (end === null) throw Error('disconnected driver');
            return end;
        } });
        await expire(t, f);
        assert.deepEqual(f.failures, [{ phase: 'read-bindings', completedBindingSamples: 0,
            contextAtReadStart: start, contextAtFailure: end, pendingAtFailure: null }]);
        assert.equal(reads, 2); assert.equal(f.count.observed, 1); assert.equal(f.count.closes, 1);
    });
}

test('a diagnostic getter is never used as an identity substitute or required for success', async () => {
    let reads = 0;
    const f = fixture({ localContext: () => { reads++; throw Error('snapshot unavailable'); } });
    assert.deepEqual(await f.connect(), { browser: f.browser, extensionId: expected.id });
    assert.deepEqual(f.failures, []); assert.equal(reads, 1); assert.equal(f.count.observed, 1);
});

for (const [name, labels, enable, callFunctionOn] of [
    ['before dispatch', ['Runtime.enable'], true, false],
    ['both outstanding', ['Runtime.enable', 'Runtime.callFunctionOn'], true, true],
    ['only the read outstanding', ['Runtime.callFunctionOn'], false, true],
    ['unrelated callback', ['Runtime.evaluate'], false, false],
    ['no callbacks', [], false, false]
]) test('zero-sample failure reports only selected worker callback flags: ' + name, async t => {
    let snapshots = 0;
    const client = { detached: false, getPendingProtocolErrors() {
        snapshots++;
        return labels.map(label => new Error(label + ' timed out. Trace: private Runtime.callFunctionOn timed out. Trace: private'));
    } };
    const f = fixture({ stall: 'evaluation', client });
    await expire(t, f);
    assert.deepEqual(f.failures, [{ phase: 'read-bindings', completedBindingSamples: 0,
        contextAtReadStart: null, contextAtFailure: null, pendingAtFailure: { enable, callFunctionOn, detached: false } }]);
    assert.equal(snapshots, 1);
    assert.equal(f.count.observed, 1);
    assert.equal(f.count.closes, 1);
});

test('unavailable or unfamiliar callback state is unknown and cannot mask timeout or cleanup', async t => {
    for (const client of [
        { getPendingProtocolErrors: () => [new Error('unknown driver format')] },
        { getPendingProtocolErrors: () => null },
        { getPendingProtocolErrors() { throw new Error('driver closed'); } }
    ]) {
        const f = fixture({ stall: 'evaluation', client });
        await expire(t, f);
        assert.equal(f.failures[0].pendingAtFailure, null);
        assert.equal(f.count.closes, 1);
    }
});

test('callback snapshot runs before close only on a failed first read', async t => {
    let snapshots = 0;
    const client = { detached: true, getPendingProtocolErrors() {
        snapshots++;
        return [];
    } };
    const success = fixture({ client: { ...client, detached: false, async detach() { this.detached = true; } } });
    await success.connect();
    const missingBindings = fixture({ client, reports: [missing()] });
    await expire(t, missingBindings);
    assert.equal(snapshots, 0);
    const f = fixture({ client, stall: 'evaluation' });
    let closedAtReport;
    await expire(t, f, receipt => {
        closedAtReport = f.count.closes;
        f.failures.push(receipt);
        throw new Error('reporter failed');
    });
    assert.equal(f.failures[0].pendingAtFailure.detached, true);
    assert.equal(closedAtReport, 0);
    assert.equal(snapshots, 1);
    assert.equal(f.count.closes, 1);
});

test('startup cannot hand off an already lost session or a worker still held open after detach', async () => {
    for (const detached of [true, false]) {
        let attempts = 0;
        const f = fixture({ client: { detached, async detach() { attempts++; } } });
        await assert.rejects(f.connect(), /worker session/);
        assert.deepEqual(f.failures, [{ phase: 'release-worker', completedBindingSamples: 1 }]);
        assert.equal(attempts, detached ? 0 : 1);
        assert.equal(f.count.closes, 1);
    }
});

test('a rejected observer release and failed cleanup retain both errors', async () => {
    const release = new Error('release failed'), close = new Error('close failed');
    let attempts = 0;
    const f = fixture({ client: { detached: false, async detach() { attempts++; throw release; } }, closeError: close });
    await assert.rejects(f.connect(), e => e.cause === release && e.errors[0] === release && e.errors[1] === close);
    assert.deepEqual(f.failures, [{ phase: 'release-worker', completedBindingSamples: 1 }]);
    assert.equal(attempts, 1);
    assert.equal(f.count.closes, 1);
});

test('startup rejects a worker replaced while releasing the verified session', async () => {
    const f = fixture({ client: { detached: false, async detach() {
        assert.equal(f.count.observed, 1);
        const original = f.browser.targets();
        f.browser.targets = () => original.map(t => t.url() === expected.url ? { ...t } : t);
        this.detached = true;
    } } });
    await assert.rejects(f.connect(), /replaced/);
    assert.deepEqual(f.failures, [{ phase: 'verify-released-target', completedBindingSamples: 1 }]);
    assert.equal(f.count.closes, 1);
});

for (const stage of ['worker', 'install', 'attach', 'read', 'release']) {
    test('startup expiring during ' + stage + ' prevents more work while cleanup is pending', async t => {
        let resume, finishClose, closing;
        const held = new Promise(resolve => { resume = resolve; });
        const closed = new Promise(resolve => { finishClose = resolve; });
        const startedClose = new Promise(resolve => { closing = resolve; });
        const steps = [], reports = [], signals = [];
        const page = installedPage();
        const worker = { client: { detached: false, async detach() {
            steps.push('release');
            if (stage === 'release') await held;
            this.detached = true;
        } }, evaluate: async () => {
            steps.push('read');
            if (stage === 'read') await held;
            return valid();
        } };
        const target = { type: () => 'service_worker', url: () => expected.url, worker: async () => {
            steps.push('attach');
            if (stage === 'attach') await held;
            return worker;
        } };
        const browser = {
            waitForTarget: async (matches, { signal }) => {
                const step = matches(target) ? 'worker' : 'install';
                steps.push(step);
                signals.push(signal);
                if (stage === step) await held;
                return step === 'worker' ? target : page;
            },
            targets: () => { steps.push('snapshot'); return [target, page]; },
            close: async () => { steps.push('close'); closing(); await closed; }
        };
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const opening = connectArcifyWorker(browser, expected, { reportFailure: r => reports.push(r) });
        await advanceToDeadline(t);
        await startedClose;
        const atClose = [...steps];
        resume();
        await nextTurn();
        finishClose();
        await assert.rejects(opening, /Timed out confirming/);
        assert.equal(atClose.filter(step => step === 'close').length, 1);
        assert(atClose.includes(stage));
        assert.deepEqual(steps, atClose);
        assert.equal(reports.length, 1);
        if (stage === 'release') assert.deepEqual(reports[0], { phase: 'release-worker', completedBindingSamples: 1 });
        assert(signals.every(signal => signal.aborted));
    });
}

test('expiry interrupts binding polling even if browser cleanup is slow', async t => {
    const f = fixture({ reports: [missing(), valid()] });
    let finish, closing;
    const closed = new Promise(resolve => { finish = resolve; });
    const startedClose = new Promise(resolve => { closing = resolve; });
    const close = f.browser.close;
    f.browser.close = async () => { await close(); closing(); await closed; };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const opening = f.connect();
    await advanceToDeadline(t);
    await startedClose;
    // The helper's imported promise timer uses real time. Hold cleanup beyond
    // its 100 ms polling interval to catch a second read after expiry.
    await delay(120);
    finish();
    await assert.rejects(opening, /Timed out confirming/);
    assert.equal(f.count.observed, 1);
    assert.equal(f.count.closes, 1);
    assert.deepEqual(f.failures, [{ phase: 'read-bindings', completedBindingSamples: 1,
        contextAtReadStart: null, contextAtFailure: null }]);
});

// Only the cold-store fixture keeps its own verified worker until one stop.
async function coldFixture({ onReady, preflight, tab, trace = [] } = {}) {
    const browser = new EventEmitter();
    const calls = [];
    const worker = {
        evaluate: async fn => {
            if (fn.name === 'readInstallTab') {
                trace.push('tab');
                return tab ? tab() : { count: 1, complete: true, navigating: false };
            }
            trace.push('proof');
            return valid();
        },
        client: { detached: false, detach: async () => assert.fail('Detached before cold setup') },
        close: async () => { calls.push('stop'); }
    };
    const original = { type: () => 'service_worker', url: () => expected.url,
        worker: async () => { trace.push('attach'); return worker; } };
    const foreign = { ...original, url: () => expected.url + '?other' };
    const page = installedPage();
    const targets = [original, page, foreign];
    const inventory = { releases: 0, read: () => targets, detach: async () => { inventory.releases++; },
        async send(method) {
            assert.equal(method, 'Target.getTargets');
            return { targetInfos: inventory.read().map((t, i) => ({ type: t.type(), url: t.url(),
                targetId: t === original ? 'original' : 'other-' + i, attached: t === original && !worker.client.detached })) };
        }
    };
    let first = true;
    const startup = {
        async send(method) {
            assert.equal(method, 'Target.getTargets');
            trace.push('inspect');
            const rows = [{ type: 'service_worker', url: expected.url, targetId: 'original', attached: false },
                { type: 'page', url: installedUrl, targetId: 'page', title: 'Welcome to Arcify' }];
            if (preflight) preflight(rows);
            return { targetInfos: rows };
        },
        async detach() { trace.push('detach'); if (onReady) await onReady(targets); }
    };
    browser.target = () => ({ createCDPSession: async () => {
        if (!first) return inventory;
        first = false;
        return startup;
    } });
    browser.targets = () => [...targets];
    browser.waitForTarget = async matches => targets.find(matches) ?? new Promise(() => {});
    browser.close = async () => { calls.push('close-browser'); };
    const destroy = () => {
        targets.splice(targets.indexOf(original), 1);
        worker.client.detached = true;
        browser.emit('targetdestroyed', original);
    };
    const create = () => {
        const next = { ...original };
        targets.push(next);
        browser.emit('targetcreated', next);
    };
    const wake = async () => { calls.push('wake'); create(); return 'verified'; };
    const reports = [];
    const { coldStart } = await connectArcifyWorker(browser, expected, {
        forColdStart: true, reportFailure() {}, reportColdFailure: receipt => reports.push(receipt)
    });
    return { browser, calls, worker, targets, original, foreign, destroy, create, wake, coldStart, inventory, reports };
}

test('cold handoff waits for both close and exact destruction, then one wake with a distinct worker', async () => {
    for (const destructionFirst of [true, false]) {
        const f = await coldFixture();
        let release;
        const held = new Promise(resolve => { release = resolve; });
        if (destructionFirst) f.worker.close = async () => { f.calls.push('stop'); f.destroy(); await held; };
        const result = f.coldStart(f.wake);
        await nextTurn();
        f.browser.emit('targetdestroyed', f.foreign);
        await nextTurn();
        assert.deepEqual(f.calls, ['stop']);
        if (destructionFirst) release();
        else f.destroy();
        assert.equal(await result, 'verified');
        await assert.rejects(f.coldStart(f.wake), /once/);
        assert.deepEqual(f.calls, ['stop', 'wake']);
        assert.deepEqual(f.browser.eventNames(), []);
    }
});

test('cold handoff refuses stale, detached or ambiguous ownership without stopping a worker', async () => {
    for (const change of [f => f.worker.client.detached = true, f => f.create(), f => { f.destroy(); f.create(); }]) {
        const f = await coldFixture();
        change(f);
        await assert.rejects(f.coldStart(f.wake), /session|exactly one|replaced/);
        assert.deepEqual(f.calls, []);
        assert.deepEqual(f.browser.eventNames(), []);
    }
});

test('cold handoff rejects a failed close, surviving original or early replacement before wake', async () => {
    for (const change of [
        () => { throw Error('driver stop failed'); },
        f => { f.destroy(); f.targets.push(f.original); f.inventory.read = () => [f.original, { ...f.original }]; },
        f => { f.destroy(); f.create(); f.targets.pop(); }
    ]) {
        const f = await coldFixture();
        f.worker.close = async () => { f.calls.push('stop'); change(f); };
        await assert.rejects(f.coldStart(f.wake), /stop failed|before wake/);
        assert.deepEqual(f.calls, ['stop']);
        assert.deepEqual(f.browser.eventNames(), []);
    }
});

test('cold handoff requires an intact seed and no replacement during the read-only check', async () => {
    for (const mode of ['changed', 'early', 'discovered', 'valid']) {
        const f = await coldFixture();
        f.worker.close = async () => { f.calls.push('stop'); f.destroy(); };
        const request = f.coldStart(f.wake, async () => {
            assert(!f.targets.includes(f.original));
            f.calls.push('read');
            if (mode === 'changed') throw Error('seed changed');
            if (mode === 'early') f.create();
            f.browser.emit('targetdiscovered', { type: 'page', url: expected.url });
            f.browser.emit('targetdiscovered', { type: 'service_worker', url: mode === 'discovered' ? expected.url : f.foreign.url() });
        });
        if (mode === 'valid') assert.equal(await request, 'verified');
        else await assert.rejects(request, /seed changed|before wake/);
        assert.deepEqual(f.calls, mode === 'valid' ? ['stop', 'read', 'wake'] : ['stop', 'read']);
        assert.deepEqual(f.browser.eventNames(), []);
    }
});

test('cold handoff never wakes on a late destruction after timeout', async t => {
    const f = await coldFixture();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const failed = assert.rejects(f.coldStart(f.wake), /destroy/);
    await advanceToDeadline(t);
    await failed;
    f.destroy();
    await nextTurn();
    assert.deepEqual(f.calls, ['stop']);
    assert.deepEqual(f.browser.eventNames(), []);
});

test('cold handoff rejects a failed wake, original wrapper or ambiguous restart without replay', async () => {
    for (const change of [
        () => { throw Error('read failed'); },
        f => f.targets.push(f.original),
        f => { f.create(); f.create(); }
    ]) {
        const f = await coldFixture();
        f.worker.close = async () => { f.calls.push('stop'); f.destroy(); };
        await assert.rejects(f.coldStart(async () => { f.calls.push('wake'); change(f); }), /read failed|distinct/);
        assert.deepEqual(f.calls, ['stop', 'wake']);
        assert.deepEqual(f.browser.eventNames(), []);
    }
});

test('the cold install document cannot change while its readiness is being checked', async () => {
    await assert.rejects(coldFixture({ onReady: targets => { targets[1] = installedPage(); } }), /unchanged/);
});

test('cold preflight preserves both inventory and observer release errors', async () => {
    const primary = Error('inventory'), cleanup = Error('release'), trace = [];
    await assert.rejects(coldFixture({ trace, preflight() { throw primary; }, onReady() { throw cleanup; } }),
        error => error.cause === primary && error.errors[0] === primary && error.errors[1] === cleanup);
    assert.deepEqual(trace, ['inspect', 'detach']);
});

test('manual attachment follows exact page discovery and release of any automatic attachment', async () => {
    let reads = 0, tabs = 0;
    const trace = [];
    await coldFixture({ trace, preflight: rows => {
        if (++reads === 1) rows[1].title = '';
        if (reads === 2) rows[0].attached = true;
    }, tab: () => ({ count: 1, complete: ++tabs === 2, navigating: false }) });
    assert.deepEqual(trace, ['inspect', 'inspect', 'inspect', 'detach', 'attach', 'proof', 'tab', 'tab']);
});

test('the cold preflight releases its observer when the automatic attachment outlives startup', async t => {
    const trace = [];
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const failed = assert.rejects(coldFixture({ trace, preflight: rows => { rows[0].attached = true; } }), /Timed out/);
    await advanceToDeadline(t);
    await failed;
    assert.deepEqual(trace, ['inspect', 'detach']);
});

test('missing, duplicate or replaced cold-start targets cannot authorize attachment', async () => {
    for (const change of [
        rows => rows.pop(), rows => rows.push({ ...rows[0] }),
        rows => { rows[0].targetId = ''; }, rows => { rows[0].targetId = 'changed'; },
        rows => { rows[1].targetId = 'changed'; }
    ]) {
        const trace = [];
        let reads = 0;
        const preflight = rows => {
            if (++reads === 1) rows[0].attached = true;
            else change(rows);
        };
        await assert.rejects(coldFixture({ trace, preflight }), /one worker|identity|replaced/);
        assert.deepEqual(trace, ['inspect', 'inspect', 'detach']);
    }
});

test('a missing, ambiguous or navigating install tab fails after the full worker proof', async () => {
    for (const count of [0, 1, 2]) {
        const trace = [];
        await assert.rejects(coldFixture({ trace, tab: () => ({ count, complete: true, navigating: count === 1 }) }),
            /stable Arcify installation/);
        assert.deepEqual(trace, ['inspect', 'detach', 'attach', 'proof', 'tab']);
    }
});

test('changed native identity between startup and stop cannot be hidden by the original wrapper', async () => {
    const f = await coldFixture();
    f.inventory.send = async () => ({ targetInfos: [
        { targetId: 'different', type: 'service_worker', url: expected.url, attached: true }
    ] });
    await assert.rejects(f.coldStart(f.wake), /changed before stop/);
    assert.deepEqual(f.calls, []);
    assert.equal(f.inventory.releases, 1);
});

test('a stale cached wrapper can never prove or block a confirmed native restart', async () => {
    const f = await coldFixture();
    f.worker.close = async () => {
        f.calls.push('stop');
        f.worker.client.detached = true;
        // No driver destruction event. Only the native inventory loses the old ID.
        f.inventory.read = () => f.targets.filter(t => t !== f.original);
    };
    assert.equal(await f.coldStart(f.wake), 'verified');
    assert.deepEqual(f.calls, ['stop', 'wake']);
    assert.equal(f.inventory.releases, 1);
    assert.deepEqual(f.browser.eventNames(), []);
});

test('driver destruction cannot conceal a surviving native ID or authorize an early wake', async t => {
    const f = await coldFixture();
    f.worker.close = async () => {
        f.calls.push('stop');
        f.destroy();
        f.inventory.read = () => [f.original];
    };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const failed = assert.rejects(f.coldStart(f.wake), /destroy/);
    await advanceToDeadline(t);
    await failed;
    assert.deepEqual(f.calls, ['stop']);
    assert.equal(f.inventory.releases, 1);
    assert.deepEqual(f.reports, [{ phase: 'confirm-stop', closed: true, originalPresent: true,
        attached: false, count: 1, premature: false }]);
    assert.deepEqual(f.browser.eventNames(), []);
});

test('stale or competing native target IDs prevent a wake even after storage verification', async () => {
    for (const cached of [true, false]) {
        const f = await coldFixture();
        f.worker.close = async () => { f.calls.push('stop'); f.destroy(); };
        const check = async () => { f.inventory.read = () => [cached ? f.original : { ...f.original }]; };
        await assert.rejects(f.coldStart(f.wake, check), /before wake/);
        assert.deepEqual(f.calls, ['stop']);
        assert.equal(f.inventory.releases, 1);
    }
});

test('a new wrapper cannot hide reuse of the original native ID', async () => {
    const f = await coldFixture();
    f.worker.close = async () => { f.calls.push('stop'); f.destroy(); };
    await assert.rejects(f.coldStart(async () => {
        await f.wake();
        f.inventory.read = () => [f.original];
    }), /distinct/);
    assert.deepEqual(f.calls, ['stop', 'wake']);
    assert.equal(f.inventory.releases, 1);
});

test('the final worker inventory must confirm one stable replacement even if discovery is delayed', async () => {
    for (const mode of ['late', 'missing', 'changed']) {
        const f = await coldFixture();
        f.worker.close = async () => { f.calls.push('stop'); f.destroy(); };
        const request = f.coldStart(async () => {
            const value = await f.wake();
            let reads = 0;
            f.inventory.read = () => {
                if (mode === 'missing' || (mode === 'late' && !reads++)) return [];
                if (mode === 'changed' && reads++) return [f.targets.at(-1)];
                return f.targets;
            };
            return value;
        });
        if (mode === 'late') assert.equal(await request, 'verified');
        else await assert.rejects(request, /distinct/);
        assert.deepEqual(f.calls, ['stop', 'wake']);
        assert.equal(f.inventory.releases, 1);
    }
});

test('session acquisition after the deadline releases the observer without stopping a worker', async t => {
    const f = await coldFixture();
    let deliver;
    f.browser.target = () => ({ createCDPSession: () => new Promise(resolve => { deliver = resolve; }) });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const failed = assert.rejects(f.coldStart(f.wake), /destroy/);
    await advanceToDeadline(t);
    await failed;
    deliver(f.inventory);
    await nextTurn();
    assert.deepEqual(f.calls, []);
    assert.equal(f.inventory.releases, 1);
    assert.deepEqual(f.browser.eventNames(), []);
});
