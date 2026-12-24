import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { waitForExtensionWorkerIdentity } from '../../../scripts/paired-chrome-worker.mjs';

const arcifyName = 'Arcify: Arc like vertical tab spaces';
const selectors = manifest => ({ name: manifest.name, version: manifest.version, mv: manifest.manifest_version,
    worker: manifest.background?.service_worker, type: manifest.background?.type,
    options: manifest.options_page, sidebar: manifest.side_panel?.default_path });

// Chromium's unpacked ID hashes a manifest key when supplied; otherwise it
// hashes the native bytes of the exact canonical path passed to --load-extension.
// See chromium/src/components/crx_file/id_util.cc (GenerateIdForPath).
export function expectedArcifyPackage(directory, manifest, platform = process.platform) {
    const identity = selectors(manifest);
    assert.deepEqual(identity, { name: arcifyName, version: manifest.version, mv: 3, worker: 'background.js',
        type: 'module', options: 'options.html', sidebar: 'sidebar.html' }, 'Expected an Arcify MV3 package.');
    assert.equal(typeof identity.version, 'string'); assert(identity.version.length > 0);
    let bytes;
    if (Object.hasOwn(manifest, 'key')) {
        assert.equal(typeof manifest.key, 'string');
        const encoded = manifest.key.replace(/\s+/g, '');
        bytes = Buffer.from(encoded, 'base64');
        assert(bytes.length && bytes.toString('base64') === encoded, 'Invalid packaged extension key.');
    } else {
        const nativePath = platform === 'win32' ? directory.replace(/^[a-z](?=:)/, c => c.toUpperCase()) : directory;
        bytes = Buffer.from(nativePath, platform === 'win32' ? 'utf16le' : 'utf8');
    }
    const id = Array.from(createHash('sha256').update(bytes).digest('hex').slice(0, 32), digit =>
        String.fromCharCode(97 + parseInt(digit, 16))).join('');
    return { id, url: `chrome-extension://${id}/${identity.worker}`, identity };
}

async function bounded(operation, ms, message) {
    let timer;
    try { return await Promise.race([operation,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]); }
    finally { clearTimeout(timer); }
}

// This is cached local driver state, not a browser command or liveness proof.
// Missing, unsupported or throwing interfaces report unknown.
function contextSnapshot(worker) {
    try {
        const result = worker?.mainRealm?.()?.hasContext?.();
        return typeof result === 'boolean' ? result : null;
    } catch { return null; }
}

// Puppeteer Core 24.37.1 formats pending callbacks as errors, even before
// expiry. Inspect only the selected session's local registry. A pending call
// does not prove Chrome received it. Never retain the messages or traces.
function pendingSnapshot(worker) {
    try {
        const client = worker?.client;
        const pending = client?.getPendingProtocolErrors?.();
        if (!Array.isArray(pending)) return null;
        const labels = new Set();
        for (const error of pending) {
            const message = error?.message;
            const match = typeof message === 'string' && /^(\w+\.\w+) timed out\. Trace: /.exec(message);
            if (!match) return null;
            labels.add(match[1]);
        }
        const detached = client.detached;
        return { enable: labels.has('Runtime.enable'), callFunctionOn: labels.has('Runtime.callFunctionOn'),
            detached: typeof detached === 'boolean' ? detached : null };
    } catch { return null; }
}

// Race each operation against the same deadline. Racing the whole setup instead
// lets a late target, attachment or evaluation continue after cleanup has begun.
function startupBudget(timeout, message = 'Timed out confirming the exact packaged Arcify extension worker.') {
    const stop = new AbortController();
    const deadline = performance.now() + timeout;
    const failure = new Error(message);
    let timer;
    const expired = new Promise((_, reject) => { timer = setTimeout(() => reject(failure), timeout); });
    const remaining = () => {
        const ms = deadline - performance.now();
        if (stop.signal.aborted || ms <= 0) throw failure;
        return Math.ceil(ms);
    };
    return {
        async run(operation) {
            const value = await Promise.race([expired, operation({ timeout: remaining(), signal: stop.signal })]);
            remaining();
            return value;
        },
        end() { clearTimeout(timer); stop.abort(); }
    };
}

// A page target can be announced while Chrome is still attaching it to
// the extension worker. Avoid a second, overlapping attachment. Keep the
// private Chrome IDs here and in the cold fixture, never in diagnostics.
async function waitForColdAttachment(browser, url, installUrl, budget, state) {
    const opening = browser.target().createCDPSession();
    let session, firstWorker, firstPage, failed;
    try {
        session = await budget.run(() => opening);
        while (true) {
            const { targetInfos } = await budget.run(() => session.send('Target.getTargets'));
            const workers = targetInfos.filter(t => t.type === 'service_worker' && t.url === url);
            const pages = targetInfos.filter(t => t.type === 'page' && t.url === installUrl);
            assert(workers.length === 1 && pages.length === 1, 'Expected one worker and one exact install tab.');
            const [worker] = workers, [page] = pages;
            assert(typeof worker.targetId === 'string' && worker.targetId && typeof page.targetId === 'string'
                && page.targetId && worker.targetId !== page.targetId, 'Missing startup target identity.');
            firstWorker ??= worker.targetId;
            firstPage ??= page.targetId;
            assert(firstWorker === worker.targetId && firstPage === page.targetId, 'Startup target was replaced before attachment.');
            state.attached = typeof worker.attached === 'boolean' ? worker.attached : null;
            state.titled = page.title === 'Welcome to Arcify';
            if (state.titled && state.attached === false) return firstWorker;
            await budget.run(({ signal }) => delay(50, undefined, { signal }));
        }
    } catch (error) {
        failed = error;
        throw error;
    } finally {
        if (!session) {
            opening.then(late => late.detach()).catch(() => {});
        } else {
            try {
                // Attempt release even after expiry. The caller closes the
                // browser if no budget remains to await completion.
                const release = session.detach();
                release.catch(() => {});
                await budget.run(() => release);
            } catch (cleanup) {
                if (!failed || cleanup === failed) throw cleanup;
                throw new AggregateError([failed, cleanup], 'Worker preflight and observer release failed.', { cause: failed });
            }
        }
    }
}

async function readInstallTab() {
    const url = chrome.runtime.getURL('installation-onboarding.html');
    const tabs = (await chrome.tabs.query({})).filter(t => t.url === url || t.pendingUrl === url);
    return {
        count: tabs.length,
        complete: tabs.length === 1 && tabs[0].url === url && tabs[0].status === 'complete',
        navigating: tabs.some(t => Boolean(t.pendingUrl && t.pendingUrl !== url))
    };
}

// A terminated worker's Puppeteer wrapper can outlive its Chrome target. Read
// the disposable browser's target inventory just as the paired fixtures do.
// Never accept a cached wrapper or a stopped notification as proof of exit.
function coldStartOnce(browser, target, worker, matches, unique, reportFailure, originalId) {
    let used = false;
    return async (wake, checkColdState) => {
        assert(!used, 'A cold start can run only once.');
        used = true;
        unique();
        assert.equal(worker.client.detached, false, 'Cold worker session was lost before close.');
        const url = target.url();
        let observer, opening, waking = false, premature = false, originalPresent = null, attached = null, count = null;
        let phase = 'before-stop', closed = false, failed;
        const read = async () => {
            const { targetInfos } = await observer.send('Target.getTargets');
            const exact = targetInfos.filter(t => t.type === 'service_worker' && t.url === url);
            assert(exact.every(t => typeof t.targetId === 'string' && t.targetId), 'Missing exact worker identity.');
            count = exact.length;
            if (originalId) {
                const original = targetInfos.find(t => t.targetId === originalId);
                originalPresent = Boolean(original);
                attached = original?.attached ?? null;
            }
            return exact;
        };
        const observe = t => { if (!waking && t !== target && matches(t)) premature = true; };
        // Core 24 can discover a worker before its public targetcreated event.
        // This extra local signal can only veto a wake, never authorize one.
        const discovered = info => { if (!waking && info.type === 'service_worker' && info.url === url) premature = true; };
        const budget = startupBudget(15_000, 'Timed out waiting for the cold worker target to be destroyed.');
        browser.on('targetdiscovered', discovered);
        browser.on('targetcreated', observe);
        browser.on('targetchanged', observe);
        try {
            opening = browser.target().createCDPSession();
            observer = await budget.run(() => opening);
            const before = await budget.run(read);
            assert(before.length === 1 && before[0].attached === true, 'Expected exactly one attached Arcify worker before stop.');
            assert(before[0].targetId === originalId, 'Cold worker changed before stop.');
            unique();
            assert(!premature && !worker.client.detached, 'Cold worker session changed before stop.');
            phase = 'stop';
            await budget.run(() => worker.close());
            closed = true;
            phase = 'confirm-stop';
            while (true) {
                const current = await budget.run(read);
                assert(!premature && current.every(t => t.targetId === originalId), 'Replacement worker appeared before wake.');
                if (!originalPresent) break;
                await budget.run(({ signal }) => delay(100, undefined, { signal }));
            }
            phase = 'cold-seed';
            if (checkColdState) await budget.run(() => checkColdState());
            const ready = await budget.run(read);
            assert(!originalPresent && !ready.length && !premature
                && !browser.targets().some(t => t !== target && matches(t)), 'Expected no Arcify worker before wake.');
            budget.end();
            phase = 'cold-read';
            waking = true;
            const result = await wake();
            phase = 'confirm-wake';
            const live = await bounded(read(), 15_000, 'Cannot observe the new Arcify worker.');
            // A successful read may precede the new driver's target event.
            // Absence here is inconclusive. The final inventory must be exact.
            assert(!originalPresent && live.length <= 1, 'Expected one distinct Arcify worker after wake.');
            const next = await browser.waitForTarget(t => t !== target && matches(t), { timeout: 15_000 });
            const after = await bounded(read(), 15_000, 'Cannot confirm the new Arcify worker.');
            const current = browser.targets().filter(t => t !== target && matches(t));
            assert(!originalPresent && after.length === 1 && (!live.length || after[0].targetId === live[0].targetId)
                && current.length === 1 && current[0] === next, 'Expected one distinct Arcify worker after wake.');
            return result;
        } catch (error) {
            failed = error;
            try { reportFailure({ phase, closed, originalPresent, attached, count, premature }); } catch { /* Preserve the failure. */ }
            throw error;
        } finally {
            budget.end();
            browser.off('targetdiscovered', discovered);
            browser.off('targetcreated', observe);
            browser.off('targetchanged', observe);
            if (!observer && opening) opening.then(late => late.detach()).catch(() => {});
            try { if (observer) await bounded(observer.detach(), 5_000, 'Cannot release the cold worker observer.'); }
            catch (cleanup) {
                if (!failed) throw cleanup;
                throw new AggregateError([failed, cleanup], 'Cold restart and observer cleanup failed.', { cause: failed });
            }
        }
    };
}

// Board a single, already launched disposable browser. Predicate is synchronous:
// neither open a management page nor attach to an unrelated extension to guess.
export async function connectArcifyWorker(browser, expected, {
    timeout = 15_000,
    forColdStart = false,
    reportColdFailure = receipt => console.warn('[arcify-cold-restore]', JSON.stringify(receipt)),
    reportFailure = receipt => console.warn('[arcify-worker-startup]', JSON.stringify(receipt))
} = {}) {
    // Only report a fixed phase, sample count and local driver flags.
    const coldState = {};
    let phase = 'wait-target', completedBindingSamples = 0, selectedWorker, contextAtReadStart;
    const matches = t => t.type() === 'service_worker' && t.url() === expected.url;
    const budget = startupBudget(timeout);
    const waitFor = predicate => budget.run(options => browser.waitForTarget(predicate, options));
    try {
        const target = await waitFor(matches);
        const unique = () => {
            const found = browser.targets().filter(matches);
            assert.equal(found.length, 1, 'Expected exactly one worker for the packaged Arcify identity.');
            assert(found[0] === target, 'Packaged Arcify worker was replaced during its identity check.');
        };
        phase = 'verify-initial-target';
        unique();
        // These suites launch a fresh profile. Arcify's onInstalled handler opens
        // this page after reading the manifest and storage. A worker target alone
        // can appear before the script runs. Never create or navigate a page here.
        phase = 'wait-install';
        const installUrl = `chrome-extension://${expected.id}/installation-onboarding.html`;
        const installed = t => t.type() === 'page' && t.url() === installUrl;
        const page = await waitFor(installed);
        const samePage = () => {
            const pages = browser.targets().filter(installed);
            assert(pages.length === 1 && pages[0] === page, 'Expected one unchanged Arcify install page.');
        };
        samePage();
        let originalId;
        if (forColdStart) {
            phase = 'wait-unattached-worker';
            originalId = await waitForColdAttachment(browser, expected.url, installUrl, budget, coldState);
            samePage();
        }
        phase = 'verify-ready-target';
        unique();
        phase = 'attach-worker';
        const worker = await budget.run(() => target.worker());
        assert(worker, 'Packaged Arcify worker is unavailable.');
        phase = 'read-bindings';
        selectedWorker = worker;
        contextAtReadStart = contextSnapshot(worker);
        const reader = { evaluate: fn => budget.run(() => worker.evaluate(fn)) };
        const proof = await waitForExtensionWorkerIdentity(reader, expected.id, () => { completedBindingSamples++; },
            { timeout, evaluationTimeout: timeout, sleep: ms => budget.run(({ signal }) => delay(ms, undefined, { signal })) });
        phase = 'verify-manifest';
        assert.deepEqual(selectors(proof.manifest), expected.identity, 'Loaded worker manifest does not match the packaged Arcify build.');
        phase = 'verify-final-target';
        unique();
        if (forColdStart) {
            // Read through the already authenticated worker. Do not open,
            // initialize or drive the onboarding renderer to infer readiness.
            phase = 'verify-install-tab';
            while (true) {
                const tab = await reader.evaluate(readInstallTab);
                assert(tab?.count === 1 && tab.navigating === false, 'Expected one stable Arcify installation tab.');
                if (tab.complete === true) break;
                await budget.run(({ signal }) => delay(50, undefined, { signal }));
            }
            samePage();
            unique();
            assert.equal(worker.client.detached, false, 'Cold worker session lost during startup.');
            budget.end();
            return { browser, extensionId: expected.id, coldStart: coldStartOnce(browser, target, worker, matches, unique, reportColdFailure, originalId) };
        }
        // An attached Puppeteer session keeps an MV3 worker alive, including
        // during a cold-start test. Release only this launcher's observer.
        // Puppeteer caches the detached wrapper on this target, so hand off
        // the browser and extension ID only, never the worker.
        phase = 'release-worker';
        const session = worker.client;
        assert.equal(session.detached, false, 'Arcify worker session lost before release.');
        await budget.run(() => session.detach());
        assert.equal(session.detached, true, 'Arcify worker session still attached after release.');
        phase = 'verify-released-target';
        unique();
        budget.end();
        return { browser, extensionId: expected.id };
    } catch (error) {
        budget.end();
        const receipt = { phase, completedBindingSamples };
        if (phase === 'wait-unattached-worker') Object.assign(receipt, coldState);
        if (phase === 'read-bindings') {
            receipt.contextAtReadStart = contextAtReadStart;
            receipt.contextAtFailure = contextSnapshot(selectedWorker);
            if (completedBindingSamples === 0) receipt.pendingAtFailure = pendingSnapshot(selectedWorker);
        }
        try { reportFailure(receipt); } catch { /* Diagnostics must not mask the failure or skip cleanup. */ }
        try { await bounded(browser.close(), 5_000, 'Timed out closing the failed disposable browser.'); }
        catch (cleanup) { throw new AggregateError([error, cleanup], 'Arcify startup and browser cleanup both failed.', { cause: error }); }
        throw error;
    }
}
