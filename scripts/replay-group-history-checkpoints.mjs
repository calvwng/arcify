/**
 * Offline comparison of four SHA-pinned synthetic paired-smoke artifacts.
 * Usage: node scripts/replay-group-history-checkpoints.mjs <zip1> <zip2> <zip3> <zip4> [#159-holdout.zip]
 * Requires Node 22+ and unzip. No browser launch, network, profile, mutation or retries.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { encodeFavoriteContinuityState as encode } from '../favorite-continuity.js';
import { explicitTodayOwner, readExplicitCheckpoint, restoreExplicitToday } from '../explicit-today-ownership.js';
import { initializeDurableLayout, pendingLayoutWindowIds, readDurableLayout, restoreDurableLayout } from '../durable-today-layout.js';

const known = new Map([
    ['2ec993b17b817d5fcad9e88e8b577f53553c9e72917ef7c334fd2d657c753c1b', ['#101 red', 'failed']],
    ['1cb5cac51e4394863b439e2213cd56ffdfd12cfec425047baeb09db909a8c9ef', ['#142 green', 'passed']],
    ['64e4086a99abbf789b82a70c3f34e568062162b4a7883e41d062f9f35c0de9c1', ['#142 red', 'failed']],
    ['87a1211c7439886d7e1410b7e780508a7f59c25905b20f5b9645b369e6bbd033', ['#148 green', 'passed']]
]);
// Added only after the four-artifact model above was frozen. This entry
// supplies a new fixture, not another predicate or a per-artifact override.
const holdout = ['981de7a988a1de85d118343cf3ebb41511e54fd48b3a111f31c6d484bae69807', ['#159 holdout red', 'failed']];
const clone = structuredClone;
const values = (receipt, area) => Object.fromEntries(Object.entries(receipt.data[area]).filter(([, v]) => v.present).map(([k, v]) => [k, v.value]));
function artifact(file) {
    const size = statSync(file).size;
    assert(size > 0 && size < 32 * 1024 * 1024, 'Expected an original bounded paired report ZIP.');
    const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex');
    const hash = digest(), info = known.get(hash) || (hash === holdout[0] && holdout[1]);
    assert(info, 'Unknown artifact SHA-256. Refusing to open it.');
    const bytes = execFileSync('unzip', ['-p', resolve(file), 'report.json'], { maxBuffer: 128 * 1024 * 1024, stdio: ['ignore','pipe','pipe'] });
    assert.equal(hash, digest(), 'Artifact changed while reading.');
    const report = JSON.parse(bytes);
    assert.equal(report.status, info[1]);
    return { hash, info, report };
}
function readOnlyStorage(data) {
    return { get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => Object.hasOwn(data, k)).map(k => [k, clone(data[k])])) };
}
const epochsMatch = (c, r) => ['epoch','generation','peerId','revision','fingerprint','selectionFingerprint'].every(k => c[k] === r[k]);

async function replay(native, identity, ledgerReceipt) {
    const n = native.before, tabs = clone(n.tabs), target = n.snapshot.windowId;
    assert(identity.inputsBefore.complete && ledgerReceipt.complete);
    const local = values(identity.inputsBefore, 'local'), session = values(identity.inputsBefore, 'session');
    const explicit = await readExplicitCheckpoint(local), ledger = values(ledgerReceipt, 'local').spaceDurableTodayLayout;
    assert(explicit && await readDurableLayout(ledger), 'Both original inputs must pass production validation individually.');
    const rankAgrees = ledger.snapshotProof.rankFingerprint === local.spaceRankCheckpoint.fingerprint
        && ledger.snapshotProof.liveCount === explicit.live.length;
    local.spaceDurableTodayLayout = clone(ledger); local.pinnedTabStatesById = clone(n.bindings);
    const { continuity, receipt } = identity.before.selectionRecovery;
    assert.equal(continuity.phase, 'committed'); assert(epochsMatch(continuity, receipt));
    assert.deepEqual(continuity.state.bindings, []); assert.deepEqual(continuity.state.attempts, []);
    assert.deepEqual(session.spaceRecoveryCandidates, []);
    assert(n.windows.every(w => w.type === 'normal' && !w.incognito) && tabs.every(t => !t.incognito));
    assert.equal(tabs.filter(t => t.windowId === target && n.bindings[t.id]?.bookmarkId).length, 2);
    const nodes = []; const visit = node => { nodes.push(node); (node.children || []).forEach(visit); }; n.bookmarks.forEach(visit);

    // A real recovery handoff and worker-only memory are NOT present. Model a
    // fresh worker accepting the recorded epoch, with no queued creations,
    // live transient tabs, close witnesses, additional peer replay or writes.
    const store = { spaces: clone(n.spaces), favoriteStore: { ownershipPersistence: { browserIdentity: async () => ({ epoch: receipt.epoch, generation: receipt.generation }) } },
        provisional: new Set(), recoveryCandidates: new Set(), restoredRanks: new Map(), snapshotByTab: new Map(),
        queryTabs: async () => clone(tabs), isGlobalTab: () => false, isTransientTab: () => false, todayOrderInverted: n.representation.inverted };
    const priorChrome = globalThis.chrome;
    globalThis.chrome = { storage: { local: readOnlyStorage(local), session: readOnlyStorage(session) },
        windows: { get: async id => clone(n.windows.find(w => w.id === id)) },
        bookmarks: { get: async id => clone(nodes.filter(x => x.id === id)), search: async ({title}) => clone(nodes.filter(x => x.title === title)) } };
    try {
        const spaces = encode(store.spaces);
        await restoreExplicitToday(store, local, tabs);
        assert.equal(encode(store.spaces), spaces);
        assert.equal(tabs.filter(t => t.windowId === target && explicitTodayOwner(store, t)).length, 5);
        const witnesses = encode([...store.explicitToday]);
        await initializeDurableLayout(store, local, tabs);
        await restoreDurableLayout(store, tabs);
        const reserved = pendingLayoutWindowIds(store, tabs, store.explicitTodayEpochs);
        assert.equal(encode(store.spaces), spaces); assert.equal(encode([...store.explicitToday]), witnesses);
        for (const w of n.windows.filter(w => w.id !== target)) assert(!reserved.has(w.id), 'Other windows must remain available.');
        return { reserved: reserved.has(target), rankAgrees };
    } finally {
        if (priorChrome === undefined) delete globalThis.chrome; else globalThis.chrome = priorChrome;
    }
}

function strip(cp) {
    const n = cp.before, target = n.snapshot.windowId;
    const tabs = n.tabs.filter(t => t.windowId === target).map(({id,index,url,pendingUrl,pinned,splitViewId}) => ({id,index,url,pendingUrl,pinned,splitViewId}));
    const ids = new Set(tabs.map(t => t.id));
    // The scenario names an empty scratch Space afresh. Compare actual
    // target-window owners, not unrelated empty fixture roots.
    const membership = n.spaces.map(s => [s.id,s.bookmarkFolderId,s.spaceBookmarks.filter(id => ids.has(id)),s.temporaryTabs.filter(id => ids.has(id))])
        .filter(([, , pins, today]) => pins.length || today.length);
    const pins = Object.entries(n.bindings).filter(([id]) => ids.has(Number(id)));
    return { tabs, membership, pins };
}

export async function compareRecordedHistory(files) {
    assert([4,5].includes(files.length), 'Supply all four original ZIPs, optionally with the registered holdout; no download is performed.');
    const seen = new Set(), rows = [];
    for (const file of files) {
        const { hash, info: [label, status], report } = artifact(file); assert(!seen.has(hash), 'Duplicate input.'); seen.add(hash);
        const off = report.todayOrderSyncOff.checkpoints.filter(c => c.inputsBefore && c.inputsAfter);
        const early = off[0], late = report.todayOrderSyncOn.checkpoints.find(c => c.inputsBefore && c.inputsAfter);
        assert.equal(off.length, 7); assert.equal(strip(early).tabs.length, 7);
        assert.equal(encode(strip(early)) === encode(strip(late)), true, 'Target strip or ownership changed.');
        const earlyReceipt = early.before.selectionRecovery.receipt, lateReceipt = late.before.selectionRecovery.receipt;
        assert(earlyReceipt.epoch !== lateReceipt.epoch && earlyReceipt.generation !== lateReceipt.generation, 'Expected a changed paired identity.');
        const points = { early, late }, matrix = { early: {}, late: {} };
        for (const [i, identity] of Object.entries(points)) for (const [j, ledger] of Object.entries(points)) {
            const withEarly = await replay(early, identity, ledger.inputsBefore);
            const withLate = await replay(late, identity, ledger.inputsBefore);
            assert.deepEqual(withEarly, withLate, 'Native observation swap changed the verdict.');
            assert.equal(withLate.rankAgrees, i === j, 'Cross-time cells are not a compatible complete startup snapshot.');
            assert.equal(withLate.reserved, status === 'failed' && i === 'late' && j === 'late');
            matrix[i][j] = withLate.reserved ? 'defer' : 'allow';
        }
        // Preserve the full persisted ledgers from all seven sync-off creations;
        // never remove an edge, witness, retirement or saved pin. Use the late
        // shortened native strip and the late witness bundle as fixed controls.
        const revisions = new Set();
        for (const c of off) for (const snapshot of [c.inputsBefore,c.inputsAfterAction,c.inputsAfter]) {
            const layout = values(snapshot, 'local').spaceDurableTodayLayout;
            if (revisions.has(layout.fingerprint)) continue;
            revisions.add(layout.fingerprint);
            const v = await replay(late, late, snapshot);
            assert.equal(v.reserved, layout.fingerprint !== values(early.inputsBefore, 'local').spaceDurableTodayLayout.fingerprint);
        }
        assert.equal(revisions.size, 9);
        rows.push({ source: label, native: 'early and late', earlyIdentityEarlyLedger: matrix.early.early, earlyIdentityLateLedger: matrix.early.late,
            lateIdentityEarlyLedger: matrix.late.early, lateIdentityLateLedger: matrix.late.late, distinctSyncOffLedgers: revisions.size });
    }
    assert([...known.keys()].every(hash => seen.has(hash)), 'All four original registered artifacts are required.');
    assert.equal(seen.has(holdout[0]), files.length === 5);
    return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try { console.table(await compareRecordedHistory(process.argv.slice(2))); }
    catch {
        // File-system errors include local paths, and assertion diffs can include
        // synthetic receipt details. Keep both off the public CI/terminal output.
        console.error('Historical replay refused an input or failed an invariant. No path or record details were printed.');
        process.exitCode = 1;
    }
}
