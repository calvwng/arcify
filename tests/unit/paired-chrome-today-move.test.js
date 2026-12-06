import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sealDurableLayout } from '../../durable-today-layout.js';
import { encodeFavoriteContinuityState } from '../../favorite-continuity.js';
import { readTodayOrderProjectionInputs } from '../../scripts/paired-chrome-today-order.mjs';
import { parseHTML } from 'linkedom';
import { readSourceText } from '../source-text.js';
import { waitForConfirmedTodayMove, assertTodayMoved, assertTodayMoveUnchanged, assertTodayMoveRejected, assertTodayMoveTrace, assertTodayMoveReload, assertTodayMoveHelperClosed, waitForTodayMoveHelperCleanup, todayMoveReloadVerdict, readTodayMoveSpaceTarget, waitForTodayMoveSpaceSelection,
    installTodayMoveTrace, installTodayMoveNativeTrace, assertTodayMoveNativeQuiet, readTodayMovePage, serveTodayMoveFixture, todayMoveDestination } from '../../scripts/paired-chrome-today-move.mjs';

function sample({ groupSync = false, inverted = false } = {}) {
    const tabs = [11, 12, 13, 21, 22, 90].map((id, index) => ({ id, windowId: id === 90 ? 8 : 7, index, url: `http://127.0.0.1/${id === 12 ? 11 : id}`,
        pendingUrl: null, title: String(id), pinned: false, incognito: false, active: id === 11 || id === 90, splitViewId: -1, groupId: -1 }));
    const before = { tabs, spaces: [{ id: 'source', bookmarkFolderId: 'root', spaceBookmarks: [], temporaryTabs: [11, 12, 13] },
        { id: 'destination', bookmarkFolderId: 'dest-root', spaceBookmarks: [], temporaryTabs: [21, 22] },
        { id: 'other', bookmarkFolderId: 'other-root', spaceBookmarks: [], temporaryTabs: [90] }],
        bookmarks: [{ id: 'kept-bookmark' }], bindings: {}, aliases: { 11: 'kept-alias' }, favorites: [{ id: 'global-kept' }],
        activeSpaces: { 7: 'source', 8: 'other' }, activeSpaceId: 'source',
        windows: [{ id: 7, type: 'normal', incognito: false, focused: true, state: 'normal' }, { id: 8, type: 'normal', incognito: false, focused: false, state: 'normal' }],
        pageStates: { 11: { documentId: 'first', value: 'kept-11', timeOrigin: 123 }, 12: { documentId: 'equal-url-but-distinct-document', value: 'kept-12', timeOrigin: 456 } }, groups: [], projection: {} };
    const project = state => ({ windowId: 7, activeSpaceId: state.activeSpaceId, spaces: state.spaces.map(space => ({ id: space.id, tabIds: [...space.spaceBookmarks, ...space.temporaryTabs], pinnedTabIds: [...space.spaceBookmarks], temporaryTabIds: [...space.temporaryTabs] })),
        tabs: state.tabs.map(tab => ({ ...tab, spaceId: state.spaces.find(space => [...space.temporaryTabs, ...space.spaceBookmarks].includes(tab.id))?.id })) });
    before.snapshot = project(before);
    const after = structuredClone(before), tabIds = inverted ? [12, 11] : [11, 12];
    after.spaces[0].temporaryTabs = [13]; after.spaces[1].temporaryTabs = inverted ? [11, 12, 21, 22] : [21, 22, 11, 12];
    if (groupSync) {
        const groupId = 71; after.projection['destination:7'] = groupId;
        after.groups = [{ id: groupId, windowId: 7, collapsed: false }];
        for (const [index, id] of after.spaces[1].temporaryTabs.entries()) Object.assign(after.tabs.find(tab => tab.id === id), { index, groupId });
    }
    after.snapshot = project(after);
    return { before, after, request: { tabIds, sourceId: 'source', destinationId: 'destination', windowId: 7, inverted, groupSync } };
}

const fixtureBase = `http://127.0.0.1:12345/today-move/${'a'.repeat(32)}`;
function diagnosticSample() {
    const s = sample({ groupSync: true });
    for (const state of [s.before, s.after]) for (const tab of [...state.tabs, ...state.snapshot.tabs]) {
        if (s.request.tabIds.includes(tab.id)) tab.url = `${fixtureBase}/twin`;
    }
    return s;
}
function unsetProjection(state) {
    state.projection = {}; state.groups = [];
    for (const t of state.tabs) t.groupId = -1;
    return state;
}
async function observeTimeout(s, { reads = [s.after], base = fixtureBase, readInputs = () => undefined,
    deadlineMs, message, beforeThrow, onRetain } = {}) {
    let polls = 0, nativeReads = 0, storedReads = 0;
    const retained = [], original = Error(message || 'Timed out waiting for exact identity/order move and settled native projection; last observation: SECRET');
    const args = { before: s.before, request: s.request, base, deadlineMs,
        read: () => reads[nativeReads++], readInputs: () => { storedReads++; return readInputs(); },
        retain: summary => { retained.push(summary); onRetain?.(); },
        poll: async (read, accepts) => {
            polls++;
            for (const _ of reads) { const state = await read(); if (accepts(state)) return state; }
            beforeThrow?.(); throw original;
        } };
    let value, failure;
    try { value = await waitForConfirmedTodayMove(args); } catch (error) { failure = error; }
    return { polls, nativeReads, storedReads, retained, original, value, failure };
}

async function sealedSample(s) {
    const epoch = { kind: 'session', epoch: 'SECRET epoch' };
    const cohort = (id, tabId, url, root) => ({ id, signature: [{ index: 0, url, pinned: false }],
        placements: [{ index: 0, spaceId: root === 'root' ? 'source' : 'destination', bookmarkFolderId: root, order: 0 }],
        binding: { epoch, windowId: 7, tabIds: [tabId] }, overrides: [] });
    const url = s.after.tabs[0].url, first = cohort('SECRET original', 11, url, 'root');
    const next = { ...cohort('SECRET newer', 11, url, 'dest-root'), contextSubset: true, explicitOnly: true, choiceRevision: 2 };
    const retired = { ...cohort('SECRET closed', 11, url, 'dest-root'), contextSubset: true, explicitOnly: true, choiceRevision: 3 };
    first.blockedBy = [next.id, retired.id];
    const differentURL = { ...cohort('SECRET stale URL', 11, 'https://private.invalid/never-copy', 'dest-root'), contextSubset: true };
    const otherWindow = cohort('SECRET other window', 11, url, 'root'); otherWindow.binding.windowId = 9;
    const unbound = cohort('SECRET no binding', 11, url, 'root'); unbound.binding = null;
    const fingerprint = createHash('sha256').update(encodeFavoriteContinuityState(retired)).digest('hex');
    return sealDurableLayout(4, [first, next, retired, differentURL, otherWindow, unbound], null, [{ cohortId: retired.id, cohortFingerprint: fingerprint,
        reason: 'observed-individual-close', revision: 4, closed: [{ index: 0, tabId: 11, witness: { version: 1, epoch, incarnation: 'SECRET inc',
            transaction: 'SECRET txn', windowId: 7, spaceId: 'destination', bookmarkFolderId: 'dest-root' } }] }]);
}
const entry = value => ({ source: 'persisted-inputs-only', schemaVersion: 1, atomic: false, complete: true, unknownFields: 0, truncated: 0,
    data: { local: { spaceDurableTodayLayout: { present: true, value } } } });

test('confirmed group-only timeout retains counts once, on the original failed gate, not IDs/URLs/epochs or a worker verdict', async () => {
    const s = diagnosticSample(); unsetProjection(s.after);
    const ledger = await sealedSample(s), pristine = structuredClone({ s, ledger }); let stopped = false;
    const result = await observeTimeout(s, { reads: [s.after, s.after], beforeThrow: () => { stopped = true; },
        readInputs: () => { assert(stopped); return entry(ledger); } });
    assert.equal(result.failure, result.original); assert.equal(result.polls, 1); assert.equal(result.nativeReads, 2); assert.equal(result.storedReads, 1);
    assert.deepEqual(result.retained, [{ schemaVersion: 1, scope: 'confirmed-move-projection-timeout', atomic: false,
        runtimeProjectionDecision: 'not-observed', identityAndOwnershipMatched: true, requested: 2, requestedGrouped: 0, mappedDestination: false,
        requestedInMappedDestination: 0, mappedOrderMatched: null, activeDestinationCollapsed: null, storedLayout: { status: 'validated', version: 4,
            targetHistory: { ordinary: 1, contextSubset: 1, explicitChoice: 1, retired: 1 }, edgesFromTarget: { toUnretired: 1, toRetired: 1 },
            matchedSlots: { source: 1, destination: 1, other: 0, unplaced: 0 } } }]);
    assert.doesNotMatch(JSON.stringify(result.retained), /SECRET|127\.0\.0\.1|private\.invalid|dest-root/);
    assert.deepEqual({ s, ledger }, pristine);
});

test('no extra storage or native read when projection settles; one successful gate even after an unsettled sample', async () => {
    const s = diagnosticSample(), wrong = unsetProjection(structuredClone(s.after));
    const result = await observeTimeout(s, { reads: [wrong, s.after] });
    assert.equal(result.value, s.after); assert.equal(result.failure, undefined); assert.equal(result.polls, 1); assert.equal(result.nativeReads, 2);
    assert.equal(result.storedReads, 0); assert.deepEqual(result.retained, []);
});

for (const [name, edit, options] of [
    ['sync off', s => { s.request.groupSync = false; s.after.tabs[0].index = 99; }],
    ['non-projection timeout', () => {}, { message: 'Timed out waiting for different gate; last observation: SECRET' }],
    ['unrelated tab', s => { s.before.tabs[0].url = s.after.tabs[0].url = 'https://private.invalid'; }],
    ['out-of-profile base', () => {}, { base: 'http://elsewhere.invalid/today-move/' + 'a'.repeat(32) }],
    ['wrong nonce', () => {}, { base: fixtureBase.replace(/a{32}$/, 'b'.repeat(32)) }],
    ['wrong snapshot window', s => { s.after.snapshot.windowId = 9; }],
    ['private window', s => { for (const v of [s.before, s.after]) v.windows[0].incognito = true; }],
    ['local ownership mismatch', s => { s.after.spaces[1].temporaryTabs.pop(); }],
    ['stale Spotlight owner', s => { s.after.snapshot.tabs[0].spaceId = 'source'; }],
    ['different document', s => { s.after.pageStates[11].documentId = 'changed'; }],
    ['no completed native observation', () => {}, { reads: [] }]
]) test(`Move timeout never reads a ledger for ${name}`, async () => {
    const s = diagnosticSample(); unsetProjection(s.after); edit(s);
    const result = await observeTimeout(s, options);
    assert.equal(result.failure, result.original); assert.equal(result.storedReads, 0); assert.deepEqual(result.retained, []);
});

test('counts distinguish an existing-but-misordered group from an active collapsed group', async () => {
    const sorted = diagnosticSample(); sorted.after.groups[0].collapsed = true;
    const collapsed = (await observeTimeout(sorted)).retained[0];
    assert.equal(collapsed.requestedInMappedDestination, 2); assert.equal(collapsed.mappedOrderMatched, true); assert.equal(collapsed.activeDestinationCollapsed, true);
    const unordered = diagnosticSample(); unordered.after.tabs[0].index = -3;
    const wrongOrder = (await observeTimeout(unordered)).retained[0];
    assert.equal(wrongOrder.requestedInMappedDestination, 2); assert.equal(wrongOrder.mappedOrderMatched, false); assert.equal(wrongOrder.activeDestinationCollapsed, false);
});

test('missing, invalid, truncated, failed and slow inputs never become zero history or mask the original failure', async () => {
    const s = diagnosticSample(); unsetProjection(s.after);
    const ledger = await sealedSample(s), absent = entry(null); absent.data.local.spaceDurableTodayLayout = { present: false };
    const truncated = entry(ledger); truncated.complete = false; truncated.truncated = 1;
    for (const [status, readInputs] of [['absent', () => absent], ['invalid-layout', () => entry({ ...ledger, fingerprint: 'SECRET tampered' })],
        ['incomplete-input', () => truncated], ['incomplete-input', () => ({})], ['read-failed', () => { throw Error('SECRET error'); }],
        ['read-timeout', () => new Promise(() => {})]]) {
        const result = await observeTimeout(s, { readInputs, deadlineMs: 50 });
        assert.equal(result.failure, result.original); assert.deepEqual(result.retained[0].storedLayout, { status });
    }
    const result = await observeTimeout(s, { readInputs: () => absent, onRetain: () => { throw Error('Retention failed'); } });
    assert.equal(result.failure, result.original);
});

test('failure-only reader touches only the single local layout key and scrubs unexpected keys before transfer', async () => {
    const prior = globalThis.chrome, calls = [];
    globalThis.chrome = { storage: { local: { get: async keys => { calls.push(keys); return { spaceDurableTodayLayout: { secretExtra: 'SECRET nested' },
        pairingToken: 'SECRET token' }; } } } };
    try {
        const result = await readTodayOrderProjectionInputs('sealed-layout-only');
        assert.deepEqual(calls, [['spaceDurableTodayLayout']]); assert.equal(result.complete, false);
        assert.deepEqual(Object.keys(result.data.local), ['spaceDurableTodayLayout']);
        assert.deepEqual(result.data.session, {}); assert.deepEqual(result.data.sync, {}); assert.doesNotMatch(JSON.stringify(result), /SECRET|secretExtra|pairingToken/);
    } finally { if (prior === undefined) delete globalThis.chrome; else globalThis.chrome = prior; }
});

for (const groupSync of [false, true]) for (const inverted of [false, true]) test(`Move validator requires exact IDs/order with groupSync=${groupSync}, inverted=${inverted}`, () => {
    const { before, after, request } = sample({ groupSync, inverted });
    const proof = assertTodayMoved(before, after, request);
    assert.equal(proof.activeTabId, 11); assert.deepEqual(proof.tabIds, request.tabIds);
});
for (const [name, change] of Object.entries({
    closedTab: s => s.after.tabs.pop(), createdTab: s => s.after.tabs.push({ ...s.after.tabs[0], id: 99 }),
    duplicatedTab: s => s.after.tabs.push(s.after.tabs[0]), replacedTab: s => s.after.tabs[0].id = 100,
    navigated: s => s.after.tabs[0].url = 'https://elsewhere.test', pendingNavigation: s => s.after.tabs[0].pendingUrl = 'https://elsewhere.test',
    reloadedDocument: s => s.after.pageStates[11].documentId = 'new-document', erasedInput: s => s.after.pageStates[12].value = '',
    changedWindow: s => s.after.tabs[0].windowId = 8, nativeActivated: s => s.after.tabs[0].active = false,
    windowFocused: s => s.after.windows[1].focused = true, windowRemoved: s => s.after.windows.pop(),
    selectedDestination: s => s.after.activeSpaceId = 'destination', otherWindowSelection: s => s.after.activeSpaces[8] = 'destination',
    sourceRetained: s => s.after.spaces[0].temporaryTabs.push(11), reorderedSurvivor: s => s.after.spaces[0].temporaryTabs = [12],
    destinationPrepended: s => s.after.spaces[1].temporaryTabs = [11, 12, 21, 22],
    destinationReversed: s => s.after.spaces[1].temporaryTabs = [21, 22, 12, 11],
    destinationDuplicated: s => s.after.spaces[1].temporaryTabs.push(11), unrelatedMembership: s => s.after.spaces[2].temporaryTabs = [],
    pinnedByMove: s => s.after.tabs[0].pinned = true, savedAsPin: s => s.after.spaces[1].spaceBookmarks = [11],
    favoriteMutation: s => s.after.favorites = [], bookmarkMutation: s => s.after.bookmarks = [],
    newBinding: s => s.after.bindings[11] = { bookmarkId: 'new' }, aliasMutation: s => s.after.aliases[11] = 'new',
    staleSnapshotOwner: s => s.after.snapshot.tabs[0].spaceId = 'source', staleSnapshotSource: s => s.after.snapshot.spaces[0].temporaryTabIds = [11, 12, 13],
    staleSnapshotDestination: s => s.after.snapshot.spaces[1].temporaryTabIds = [21, 22],
    offNativeReorder: s => s.after.tabs[0].index = 99, offNativeGroup: s => s.after.tabs[0].groupId = 77,
    offNativeGroupMetadata: s => s.after.groups = [{ id: 7, collapsed: false }], offProjection: s => s.after.projection['source:7'] = 71,
    duplicateInput: s => s.request.tabIds = [11, 11], wrongVisibleOrder: s => s.request.tabIds = [12, 11],
    sameSpace: s => s.request.destinationId = 'source', wrongWindow: s => s.request.windowId = 8,
    savedPinInput: s => { s.before.bindings[11] = { bookmarkId: 'pin' }; s.after.bindings[11] = { bookmarkId: 'pin' }; },
    nativeSplitInput: s => { s.before.tabs[0].splitViewId = 4; s.after.tabs[0].splitViewId = 4; }
})) test(`Move validator rejects ${name}`, () => { const s = sample(); change(s); assert.throws(() => assertTodayMoved(s.before, s.after, s.request)); });
for (const [name, change] of Object.entries({ collapsedActive: s => s.after.groups[0].collapsed = true, missingProjection: s => s.after.projection = {},
    wrongNativeOrder: s => s.after.tabs[0].index = -3, missingGroupMember: s => s.after.tabs[0].groupId = -1 })) test(`Enabled projection rejects ${name}`, () => {
    const s = sample({ groupSync: true }); change(s); assert.throws(() => assertTodayMoved(s.before, s.after, s.request));
});

test('negative probes require exact writer rejection receipts and cannot pass on sender denial', () => {
    const request = { destinationSpaceId: 'destination', entries: [{ tabId: 11, url: 'https://example.test' }] };
    const reply = { success: false, error: 'The selected tab or Space changed.', batch: { total: 1, completed: [], remaining: [11], uncertain: false, destinationSpaceId: 'destination' } };
    assertTodayMoveRejected(reply, request);
    for (const change of [r => delete r.batch, r => r.batch.completed.push(11), r => r.batch.remaining = [], r => r.batch.uncertain = true,
        r => r.batch.destinationSpaceId = 'wrong', r => r.success = true]) {
        const wrong = structuredClone(reply); change(wrong); assert.throws(() => assertTodayMoveRejected(wrong, request));
    }
});

test('cancellation/rejection requires all captured identities unchanged', () => {
    const { before } = sample(); assertTodayMoveUnchanged(before, structuredClone(before));
    for (const key of ['tabs', 'spaces', 'bookmarks', 'bindings', 'aliases', 'favorites', 'activeSpaces', 'activeSpaceId', 'pageStates', 'groups', 'projection', 'windows']) {
        const after = structuredClone(before); after[key] = null; assert.throws(() => assertTodayMoveUnchanged(before, after));
    }
});
function trace() { return [
    { type: 'click', tabId: 11, ctrl: true, trusted: true }, { type: 'click', tabId: 12, ctrl: true, trusted: true },
    { type: 'contextmenu', tabId: 11, trusted: true }, { type: 'click', action: 'moveTodayTabsToSpace', trusted: true },
    { type: 'click', action: 'moveTodayToDestination', spaceId: 'destination', trusted: true }
]; }
const traceRequest = { tabIds: [11, 12], contextTabId: 11, destinationId: 'destination', multi: true };
test('positive UI evidence requires exact trusted context/menu/destination and modifier input', () => assertTodayMoveTrace(trace(), traceRequest));
for (const [name, change] of Object.entries({ syntheticContext: e => e[2].trusted = false, syntheticDestination: e => e[4].trusted = false,
    wrongContext: e => e[2].tabId = 99, wrongDestination: e => e[4].spaceId = 'source', omittedDestination: e => e.pop(),
    duplicateDestination: e => e.push(e[4]), omittedMenu: e => e.splice(3, 1), wrongSelectionOrder: e => [e[0], e[1]] = [e[1], e[0]],
    missingControl: e => e[0].ctrl = false })) test(`trusted trace rejects ${name}`, () => { const e = trace(); change(e); assert.throws(() => assertTodayMoveTrace(e, traceRequest)); });

test('passive lifecycle guard rejects transient activation, replacement and window changes even if final state matches', () => {
    assertTodayMoveNativeQuiet([]);
    for (const type of ['activated', 'created', 'removed', 'replaced', 'attached', 'detached', 'window-focus', 'window-created', 'window-removed']) {
        assert.throws(() => assertTodayMoveNativeQuiet([{ type, details: [] }]));
    }
    const prior = globalThis.chrome, listeners = {};
    const event = key => ({ addListener: listener => { listeners[key] = listener; } });
    globalThis.chrome = { tabs: Object.fromEntries(['onActivated', 'onCreated', 'onRemoved', 'onReplaced', 'onAttached', 'onDetached'].map(key => [key, event(`tabs.${key}`)])),
        windows: Object.fromEntries(['onFocusChanged', 'onCreated', 'onRemoved'].map(key => [key, event(`windows.${key}`)])) };
    try { installTodayMoveNativeTrace(); assert.equal(Object.keys(listeners).length, 9); listeners['tabs.onActivated']({ tabId: 11, windowId: 7 });
        assert.deepEqual(globalThis.__todayMoveNativeTrace.events, [{ type: 'activated', details: [{ tabId: 11, windowId: 7 }] }]); }
    finally { if (prior === undefined) delete globalThis.chrome; else globalThis.chrome = prior; delete globalThis.__todayMoveNativeTrace; }
});

function selectionReadback() {
    return { snapshot: { windowId: 7, activeSpaceId: 'destination', tabs: [{ id: 11, windowId: 7, active: true, spaceId: 'destination' }] },
        rendered: { url: 'chrome-extension://arcify/sidebar.html', visibility: 'visible', width: 350, height: 800, devicePixelRatio: 1,
            switcher: { x: 8, y: 750, width: 330, height: 40, visible: true }, selectedSpaces: ['destination'], selectedVisible: true, visibleSpaces: ['destination'] },
        target: { count: 1, spaceId: 'source', nodeId: 1, connected: true, enabled: true, visible: true, x: 80, y: 750, width: 90, height: 40 } };
}
const selectionOptions = { spaceId: 'destination', windowId: 7, extensionId: 'arcify', targetSpaceId: 'source', activeTabId: 11 };
const boundedPoll = async (read, accept) => { for (let index = 0; index < 8; index++) { const state = await read(); if (accept(state)) return state; } throw new Error('Selection did not settle'); };
for (const [name, change] of Object.entries({
    staleAuthority: s => s.snapshot.activeSpaceId = 'source', wrongWindow: s => s.snapshot.windowId = 8,
    wrongActiveTab: s => s.snapshot.tabs[0].id = 12, staleActiveOwner: s => s.snapshot.tabs[0].spaceId = 'source',
    staleChipSelection: s => s.rendered.selectedSpaces = ['source'], staleContent: s => s.rendered.visibleSpaces = ['source'],
    hiddenPanel: s => s.rendered.visibility = 'hidden', ordinarySidebar: s => s.rendered.url = 'https://example.test/sidebar.html',
    missingChip: s => s.target.count = 0, duplicateChip: s => s.target.count = 2, wrongChip: s => s.target.spaceId = 'destination',
    detachedChip: s => s.target.connected = false, obscuredChip: s => s.target.visible = false, disabledChip: s => s.target.enabled = false
})) test(`Space transition cannot authorize input with ${name}`, async () => {
    const stale = selectionReadback(); change(stale); const pristine = structuredClone(stale); let clicks = 0;
    await assert.rejects(async () => { await waitForTodayMoveSpaceSelection({ ...selectionOptions, read: async () => stale, poll: boundedPoll }); clicks++; }, /Selection did not settle/);
    assert.equal(clicks, 0); assert.deepEqual(stale, pristine);
});

test('Space transition waits for exact authoritative/rendered destination and stable chip incarnation before one click', async () => {
    const first = selectionReadback(), stale = structuredClone(first), replacement = structuredClone(first);
    stale.snapshot.activeSpaceId = 'source'; replacement.target.nodeId++;
    const states = [stale, first, replacement, replacement]; let reads = 0, clicks = 0;
    const result = await waitForTodayMoveSpaceSelection({ ...selectionOptions, read: async () => states[reads++], poll: boundedPoll });
    clicks++; assert.equal(result, replacement); assert.equal(reads, 4); assert.equal(clicks, 1);
    // A nonready observation must reset stability, even if the same chip later returns.
    reads = 0; const interrupted = [first, stale, first, first];
    await waitForTodayMoveSpaceSelection({ ...selectionOptions, read: async () => interrupted[reads++], poll: boundedPoll }); assert.equal(reads, 4);
    clicks = 0;
    await assert.rejects(async () => {
        await waitForTodayMoveSpaceSelection({ ...selectionOptions, read: async () => first, poll: boundedPoll });
        clicks++; throw new Error('Click failed after readiness');
    }, /Click failed after readiness/);
    assert.equal(clicks, 1, 'A failed input must propagate without replay.');
    const source = selectionReadback(); source.snapshot.activeSpaceId = 'source'; source.rendered.selectedSpaces = ['source']; source.rendered.visibleSpaces = ['source'];
    await waitForTodayMoveSpaceSelection({ ...selectionOptions, spaceId: 'source', activeTabId: undefined, read: async () => source, poll: boundedPoll });
});

test('read-only chip probe detects replacement despite identical labels and geometry', () => {
    const { document } = parseHTML('<html><body><div id="spaceSwitcher"><button data-space-id="source">Source</button></div></body></html>');
    const keys = ['document', 'getComputedStyle', 'innerWidth', 'innerHeight', '__todayMoveChipIdentity'];
    const prior = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
    Object.assign(globalThis, { document, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }), innerWidth: 350, innerHeight: 800 });
    delete globalThis.__todayMoveChipIdentity;
    const mount = node => { node.getBoundingClientRect = () => ({ x: 80, y: 750, width: 90, height: 40 }); document.elementFromPoint = () => node; };
    try {
        const node = document.querySelector('button'); mount(node); const first = readTodayMoveSpaceTarget('source');
        assert.equal(first.visible, true); assert.equal(first.connected, true); assert.deepEqual(readTodayMoveSpaceTarget('source'), first);
        const replacement = node.cloneNode(true); node.replaceWith(replacement); mount(replacement);
        assert.notEqual(readTodayMoveSpaceTarget('source').nodeId, first.nodeId);
        assert.deepEqual(readTodayMoveSpaceTarget('absent'), { count: 0 }); replacement.after(replacement.cloneNode(true));
        assert.deepEqual(readTodayMoveSpaceTarget('source'), { count: 2 });
    } finally { for (const key of keys) { if (prior[key] === undefined) delete globalThis[key]; else globalThis[key] = prior[key]; } }
});

test('helper cleanup readiness requires native, canonical and authenticated snapshot convergence without exemptions', () => {
    const state = sample().after, receipt = { tabId: 100, windowId: 7 };
    assert.equal(assertTodayMoveHelperClosed(state, receipt), state);
    for (const change of [s => s.tabs.push({ id: 100 }), s => s.spaces[0].temporaryTabs.push(100), s => s.spaces[1].spaceBookmarks.push(100),
        s => s.snapshot.tabs.push({ id: 100 }), ...['tabIds', 'pinnedTabIds', 'temporaryTabIds'].map(key => s => s.snapshot.spaces[1][key].push(100))]) {
        const stale = structuredClone(state); change(stale); const untouched = structuredClone(stale);
        assert.throws(() => assertTodayMoveHelperClosed(stale, receipt)); assert.deepEqual(stale, untouched, 'Readiness may not filter stale membership.');
    }
    for (const bad of [null, {}, { tabId: 100, windowId: 8 }, { tabId: '100', windowId: 7 }]) assert.throws(() => assertTodayMoveHelperClosed(state, bad));
});

test('native-only helper removal cannot authorize reload; the exact settled readback can', async () => {
    const settled = sample().after, receipt = { tabId: 100, windowId: 7 };
    const stale = structuredClone(settled); stale.spaces[0].temporaryTabs.push(receipt.tabId);
    const reads = [structuredClone(stale), structuredClone(stale), settled];
    const pristine = structuredClone(reads); let calls = 0, reloads = 0;
    const poll = async (read, accept) => { for (let index = 0; index < 3; index++) { const state = await read(); if (accept(state)) return state; } throw new Error('No settled helper baseline'); };
    const before = await waitForTodayMoveHelperCleanup({ closedHelper: receipt, poll, read: async () => reads[calls++] });
    reloads++; assert.equal(calls, 3); assert.equal(before, settled); assert.equal(reloads, 1); assert.deepEqual(reads, pristine);
    reloads = 0;
    await assert.rejects(async () => { await waitForTodayMoveHelperCleanup({ closedHelper: receipt, poll, read: async () => stale }); reloads++; }, /No settled helper baseline/);
    assert.equal(reloads, 0, 'An unsettled baseline cannot reach the reload action.');
});

test('reload diagnostics retain the failing complete comparison instead of swallowing the assertion', () => {
    const before = sample().after, after = structuredClone(before); before.spaces[0].temporaryTabs.push(100);
    const verdict = todayMoveReloadVerdict(before, after, [11, 12]);
    assert.equal(verdict.passed, false); assert.match(verdict.assertion.message, /Reload must retain spaces/);
    assert.deepEqual(verdict.assertion.expected, before.spaces); assert.deepEqual(verdict.assertion.actual, after.spaces);
    assert.deepEqual(todayMoveReloadVerdict(after, after, [11, 12]), { passed: true });
});

test('reload requires identical moved IDs, pages, selection and canonical membership', () => {
    const { after: before } = sample(); const after = structuredClone(before);
    // Native group IDs and indices may be rebuilt, without guessing URL-based ownership.
    after.tabs[0].groupId = 123; after.tabs[0].index = 99; after.tabs[0].active = false; after.windows[0].focused = false;
    assertTodayMoveReload(before, after, [11, 12]);
    for (const change of [s => s.spaces[1].temporaryTabs.reverse(), s => s.tabs[0].id = 555, s => s.pageStates[12].documentId = 'different',
        s => s.activeSpaces[7] = 'destination', s => s.snapshot.tabs[0].spaceId = 'source', s => s.windows.pop()]) {
        const wrong = structuredClone(after); change(wrong); assert.throws(() => assertTodayMoveReload(before, wrong, [11, 12]));
    }
});

test('server matches only nonce-scoped fixture URLs and gives each navigation a distinct real document', () => {
    const call = url => { let status, headers, body; const served = serveTodayMoveFixture({ url }, { writeHead: (s, h) => { status = s; headers = h; }, end: b => { body = b; } }); return { served, status, headers, body }; };
    assert.equal(call('/today-move/bad/active').served, false); assert.equal(call('/other').served, false);
    const path = `/today-move/${'a'.repeat(32)}/twin`, one = call(path), two = call(path);
    assert(one.served && two.served); assert.equal(one.status, 200); assert.equal(one.headers['Cache-Control'], 'no-store');
    assert.match(one.headers['Content-Security-Policy'], /default-src 'none'/); assert.notEqual(one.body, two.body);
    assert.match(one.body, /id="move-input"/); assert.equal(todayMoveDestination('space-1'), '#tab-context-menu [data-action="moveTodayToDestination"][data-space-id="space-1"]');
});

test('passive DOM probes retain real event trust and content-document identity without dispatch', () => {
    const { document, window } = parseHTML('<html><body data-document-id="response-id"><div class="tab" data-tab-id="11"><span id="target">Tab</span></div><input id="move-input" value="typed"></body></html>');
    const prior = { document: globalThis.document, window: globalThis.window, location: globalThis.location };
    Object.assign(globalThis, { document, window, location: { href: 'http://127.0.0.1/fixture' } });
    try {
        installTodayMoveTrace(); const event = new window.Event('contextmenu', { bubbles: true });
        Object.defineProperty(event, 'isTrusted', { value: false }); document.getElementById('target').dispatchEvent(event);
        assert.equal(globalThis.__todayMoveTrace[0].trusted, false); assert.equal(globalThis.__todayMoveTrace[0].tabId, 11);
        const state = readTodayMovePage(); assert.equal(state.documentId, 'response-id'); assert.equal(state.value, 'typed');
    } finally { for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } delete globalThis.__todayMoveTrace; }
});

const helper = readSourceText(new URL('../../scripts/paired-chrome-today-move.mjs', import.meta.url));
const runner = readSourceText(new URL('../../scripts/paired-chrome-smoke.mjs', import.meta.url));
const native = readSourceText(new URL('../../scripts/paired-chrome-native-split.mjs', import.meta.url));
const workflow = readSourceText(new URL('../../.github/workflows/paired-extension-smoke.yml', import.meta.url));
test('passive Move capture is wired after the real success toast, before the native gate proof, using only the already-open Options page', () => {
    const from = helper.indexOf("const request = { tabIds: ids, sourceId:");
    const text = helper.slice(from, helper.indexOf('const proof = assertTodayMoved(before, after, request)', from));
    assert.match(text, /native\.page\.waitForFunction[\s\S]*Moved [\s\S]*await waitForConfirmedTodayMove/);
    assert.match(text, /apiPage\.evaluate\(readTodayOrderProjectionInputs, 'sealed-layout-only'\)/);
    assert.match(text, /retain: summary => \{ evidence\.moveProjectionTimeout = summary; \}/);
    assert.doesNotMatch(text, /sendMessage|newPage|nativeSidebar\(|screenshot|checkpoint\(|storage\.|retry/);
});

test('new full cases retain existing stable IDs and real native host, paired refresh, reload and safety gates', () => {
    assert.match(runner, /await step\(stepNames\[40\][\s\S]*?groupSync:false/); assert.match(runner, /await step\(stepNames\[41\][\s\S]*?groupSync:true/);
    assert.match(runner, /nativeSidebar:nativeTodayMoveSidebar/); assert.match(runner, /reloadArcify:\(\)=>reloadPairedExtension\('arcify'\)/);
    const setup = runner.slice(runner.indexOf('async function nativeTodayMoveSidebar'), runner.indexOf('async function reloadPairedExtension'));
    assert.match(setup, /sidebarEnter\(helper.page/); assert.match(setup, /captureNativeSidebar\(eventCount/); assert.match(setup, /resolveNativeSidebarTarget\(\)/);
    const resolver = runner.slice(runner.indexOf('async function resolveNativeSidebarTarget'), runner.indexOf('async function captureNativeSidebar'));
    assert.match(resolver, /hosting.tab === null && hosting.windowId === fixture.windowA/);
    assert.match(resolver, /matching.length <= 1/); assert.match(resolver, /target.asPage\(\)/);
    assert.match(helper, /assert.equal\(hosting.tab, null\)/); assert.match(helper, /assert.equal\(hosting.windowId, windowId\)/);
    assert.match(helper, /page.click\(todayRow\(id\), \{ button: 'right' \}\)/); assert.match(helper, /clickBookmarkFixtureRow\(native.page/);
    assert.match(helper, /assertTodayMoveNativeQuiet\(nativeEvents\)/);
    const transition = helper.slice(helper.indexOf('// Visiting the moved page intentionally'), helper.indexOf('const savedPin ='));
    assert.match(transition, /spaceId: destination.id, activeTabId: seed\[0\]/);
    assert.match(transition, /foreground-destination-selection-settled/); assert.match(transition, /source-selection-settled-for-rejections/);
    const destinationReady = transition.indexOf('await waitForTodayMoveSpaceSelection');
    const sourceClick = transition.indexOf("await input('Return to source Space");
    const sourceReady = transition.lastIndexOf('await waitForTodayMoveSpaceSelection');
    assert(destinationReady >= 0 && destinationReady < sourceClick && sourceClick < sourceReady);
    assert.equal((transition.match(/native\.page\.click\(/g) || []).length, 1);
    assert.doesNotMatch(transition, /catch|setTimeout|sleep|retry/);

    assert.match(helper, /assertTodayMoveTrace\(trace/); assert.match(helper, /watchTodayInvalidation/); assert.match(helper, /readSpotlightRows/);
    assert.match(helper, /const closedHelper = await native.close\(\)/);
    const baseline = helper.indexOf('const beforeReload = await waitForTodayMoveHelperCleanup');
    assert(baseline > 0 && baseline < helper.indexOf('const reloaded = await reloadArcify'));
    assert.match(helper, /before-witnessed-extension-reload/); assert.match(helper, /evidence.reload.lastObservation = \{ state, verdict \}/);
    assert.match(setup, /return \{ tabId: helper.tab.id, windowId: helper.tab.windowId \}/);
    assert.match(helper, /await reloadArcify\(\)/); assert.match(helper, /assertTodayMoveReload\(beforeReload/);
    assert.doesNotMatch(helper, /dispatchEvent|\.click\(\)\s*;|puppeteer\.launch|no-sandbox|disable-web-security|emulateFocus|setViewport/);
    for (const path of ['scripts/paired-chrome-today-move.mjs', 'tests/unit/paired-chrome-today-move.test.js']) assert(workflow.includes(`- '${path}'`));
    assert.match(helper, /native.page.evaluate\(message => chrome.runtime.sendMessage\(message\), rejectedRequest\)/);
    assert.match(native, /sidebar.page.evaluate\(message=>chrome.runtime.sendMessage\(message\),rejectedMoveRequest\)/);
    assert.match(native, /native-split-today-move-rejected/); assert.match(native, /assertNativeSplitRejected\(beforeMoveRejection,afterMoveRejection\)/);
    assert.match(runner, /assertNoTargetCrashes\(report.targetLifecycle\)/); assert.match(runner, /assertNoPageErrors\(report.diagnostics\)/);
});
