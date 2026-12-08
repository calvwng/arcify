import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const MARKER = '__arcifyGroupingDecisionReceiptV1';

// One path source for installation and every strict registry/reload/restart
// expectation. A diagnostic package is never passed as the normal dist.
export function pairedExtensionDistribution(name, { root, companion, diagnosticOnly = false }) {
    assert(name === 'arcify' || name === 'spotlight', 'Require a known paired extension.');
    return name === 'arcify'
        ? resolve(root, diagnosticOnly ? 'dist-grouping-receipt-diagnostic' : 'dist')
        : resolve(companion, 'dist');
}

const decisions = new Set(['deferred', 'not-layout-deferred', 'unknown']);
const reasons = new Set(['invalid-window', 'worker-ambiguous', 'no-existing-session', 'session-not-established-at-start',
    'worker-or-session-changed', 'reader-absent', 'invalid-reader-result', 'read-failed', 'read-timeout', 'invalid-receipt']);
const fixed = (decision, status, reason) => ({
    schemaVersion: 1, source: 'existing-worker-latest-retained-pass', atomic: false, actionCorrelated: false,
    status, decision, reason
});
const unavailable = reason => fixed('unknown', 'unavailable', reason);
const observed = decision => fixed(decision, 'observed', null);

// Retain only fixed enum/labels even if a diagnostic caller is malformed.
// The old runtimeProjectionDecision field remains about the unobserved
// decision at the actual Move, not about this later read.
export function sanitizeGroupingReceipt(value) {
    if (value?.schemaVersion !== 1 || value.source !== 'existing-worker-latest-retained-pass' ||
        value.atomic !== false || value.actionCorrelated !== false) return unavailable('invalid-receipt');
    if (value.status === 'observed' && decisions.has(value.decision) && value.reason === null) return observed(value.decision);
    if (value.status === 'unavailable' && value.decision === 'unknown' && reasons.has(value.reason)) return unavailable(value.reason);
    return unavailable('invalid-receipt');
}

// Call only after the original failure has proven exact synthetic scope.
// The injected selectors are cached harness bookkeeping, not native queries.
// Snapshot the already-resolved sessions *before* awaiting their existing map
// promise: setup still in flight when the sample begins never authorizes a read.
export async function readExistingGroupingReceipt({ windowId, workerUrl, listTargets, getExistingSession,
    listAttachedSessions, timeoutMs = 350, now = () => performance.now() }) {
    if (!Number.isSafeInteger(windowId) || windowId <= 0) return unavailable('invalid-window');
    const limit = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(350, timeoutMs)) : 350;
    let expired = false, timer;
    const deadline = now() + limit;
    const timedOut = () => expired || now() >= deadline;
    const matching = () => listTargets().filter(target => target.type() === 'service_worker' && target.url() === workerUrl);
    const probe = async () => {
        try {
            const matches = matching();
            if (matches.length !== 1) return unavailable('worker-ambiguous');
            const [target] = matches, existing = getExistingSession(target);
            if (!existing) return unavailable('no-existing-session');
            const attachedAtStart = new Set(listAttachedSessions());
            const session = await existing;
            if (timedOut()) return unavailable('read-timeout');
            if (!attachedAtStart.has(session)) return unavailable('session-not-established-at-start');
            const continuous = () => {
                const current = matching();
                return current.length === 1 && current[0] === target &&
                    getExistingSession(target) === existing && session?.detached === false;
            };
            if (!continuous()) return unavailable('worker-or-session-changed');
            if (timedOut()) return unavailable('read-timeout');
            // Fixed expression, fixture-attested positive integer only. No
            // Runtime enable, remote properties, worker lookup, attach or retry.
            const expression = `typeof globalThis.${MARKER} === "function" ? globalThis.${MARKER}(${windowId}) : "reader-absent"`;
            if (timedOut()) return unavailable('read-timeout');
            const reply = await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: false, silent: true, userGesture: false });
            if (timedOut()) return unavailable('read-timeout');
            if (!continuous()) return unavailable('worker-or-session-changed');
            if (timedOut()) return unavailable('read-timeout');
            if (reply?.exceptionDetails || reply?.result?.type !== 'string') return unavailable('invalid-reader-result');
            const value = reply.result.value;
            if (value === 'reader-absent') return unavailable('reader-absent');
            return decisions.has(value) ? observed(value) : unavailable('invalid-reader-result');
        } catch { return unavailable('read-failed'); }
    };
    try {
        return await Promise.race([probe(), new Promise(resolve => {
            timer = setTimeout(() => { expired = true; resolve(unavailable('read-timeout')); }, limit);
        })]);
    } finally { clearTimeout(timer); }
}

// Separate opt-in path only: prove which local package will actually be
// installed, no native/live worker probe even on a successful test. Refuse
// symlinks and a missing/duplicate marker; hash sorted regular file paths.
export async function groupingDiagnosticBuildReceipt(root) {
    const stat = await lstat(root);
    assert(stat.isDirectory() && !stat.isSymbolicLink(), 'Require an exact regular diagnostic distribution directory.');
    const entries = [], marked = [];
    async function walk(directory, prefix = '') {
        for (const item of await readdir(directory, { withFileTypes: true })) {
            const path = prefix + item.name, local = resolve(directory, item.name);
            if (item.isDirectory()) await walk(local, path + '/');
            else {
                assert(item.isFile(), 'Non-regular file in grouping diagnostic distribution.');
                const bytes = await readFile(local);
                entries.push([path, createHash('sha256').update(bytes).digest('hex')]);
                if (path.endsWith('.js') && bytes.includes(Buffer.from(MARKER))) marked.push(path);
            }
        }
    }
    await walk(root);
    entries.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    assert(entries.some(([path]) => path === 'manifest.json'), 'Require packaged diagnostic extension.');
    assert.equal(marked.length, 1, 'Require one explicit opt-in grouping receipt marker.');
    return { diagnosticOnly: true, files: entries.length, markerFile: marked[0],
        sha256: createHash('sha256').update(JSON.stringify(entries)).digest('hex') };
}
