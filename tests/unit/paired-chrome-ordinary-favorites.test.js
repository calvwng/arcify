import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { serveOrdinaryFavoriteFixture, assertOrdinaryFavoriteState, assertOnlyNativeFavoriteClosed,
    assertOrdinaryFavoriteReopened, assertCommittedFavoriteWitness, assertSameBrowserFavoriteContinuity, assertReloadGroupContinuity, assertPostReloadGroupObservation,
    readOrdinaryFavoriteRender, observedOwnershipFingerprint, summarizeFavoriteOwnership,
    seedFocusedReloadSpacePins, assertFocusedReloadSpacePins, captureOrdinaryFavoriteSpaceHandoff, assertOrdinaryFavoriteSpaceHandoff } from '../../scripts/paired-chrome-ordinary-favorites.mjs';

const arcifyId = 'a'.repeat(32), spotlightId = 'b'.repeat(32), nonce = 'c'.repeat(32);
const source = { id: 'source-1', parentId: 'folder-1', index: 0, title: 'Ordinary Favorite', url: `http://127.0.0.1/favorite-ordinary/${nonce}` };
const record = { id: 'saved-1', title: source.title, url: source.url, sourceBookmarkId: source.id };
const target = { favoriteId: record.id, tabId: 33, windowId: 10, url: source.url };
const ids = { arcifyId, spotlightId };

test('paired Spotlight Favorite click reacquires only its exact row through the bounded real-input helper', () => {
    const source = readFileSync(new URL('../../scripts/paired-chrome-ordinary-favorites.mjs', import.meta.url), 'utf8');
    assert.match(source, /import \{ clickFreshResult \} from '\.\/paired-chrome-ui\.mjs';/);
    const start = source.indexOf('const resultSelector =');
    const end = source.indexOf("await checkpoint('paired-spotlight-reuses-same-global-reference')", start);
    assert(start >= 0 && end > start);
    const selection = source.slice(start, end);
    assert(selection.includes('const resultSelector = `[data-result-type="arcify-favorite"][data-favorite-id="${favorite.id}"]`;'));
    assert.match(selection, /await ui\(helper\.page, 'Select exact ordinary Favorite from paired Spotlight', \(\) => clickFreshResult\(/);
    assert.match(selection, /timeout => helper\.page\.waitForSelector\(resultSelector, \{ visible: true, timeout \}\)/);
    assert.match(selection, /observation => checkpoint\('fresh-ordinary-favorite-result-click', \{ favoriteId: favorite\.id, observation \}\)/);
    assert.doesNotMatch(selection, /helper\.page\.click\(/);
    assert.match(selection, /assertOrdinaryFavoriteState\(searchAfter/);
    assert.match(selection, /assert\.deepEqual\(identities\(searchAfter\.tabs\), identities\(searchBefore\.tabs\.filter\(item => item\.id !== helper\.tab\.id\)\)\)/);
});

function state() {
    const live = { id: 33, windowId: 10, url: source.url, pinned: false, incognito: false, groupId: -1, index: 0, active: true, status: 'complete' };
    const other = { id: 44, windowId: 20, url: 'http://127.0.0.1/other', pinned: false, incognito: false, groupId: 8, index: 0, active: true, status: 'complete' };
    const value = { favorites: [{ ...record, tabId: 33 }], durable: [structuredClone(record)], iconCache: { entries: [{ favoriteId: record.id, faviconDataUrl: 'exact-bytes' }] },
        sources: [structuredClone(source)], tabs: [live, other],
        groupState: { windows: [{ id: 10, type: 'normal', incognito: false }, { id: 20, type: 'normal', incognito: false }], syncTabGroups: true, activeSpaces: { 10: 'work', 20: 'personal' },
            spaces: [{ id: 'work', name: 'Work', color: 'blue', bookmarkFolderId: 'folder-1', spaceBookmarks: [], temporaryTabs: [] },
                { id: 'personal', name: 'Personal', color: 'red', bookmarkFolderId: 'folder-2', spaceBookmarks: [], temporaryTabs: [44] }],
            groups: [{ id: 8, windowId: 20, title: 'Personal', color: 'red', collapsed: false }] },
        session: { version: 1, bindings: [{ favoriteId: record.id, windowId: 10, tabId: 33, mode: 'ordinary' }], attempts: [] },
        snapshot: { windowId: 10, favorites: [{ ...record, tabId: 33 }], tabs: [{ ...live, spaceId: null }], activeSpaceId: 'work',
            spaces: [{ id: 'work', tabIds: [], pinnedTabIds: [], temporaryTabIds: [] }, { id: 'personal', tabIds: [], pinnedTabIds: [], temporaryTabIds: [] }] },
        render: { favoriteId: record.id, matches: 1, tabId: 33, closed: false, nativeDuplicates: [], spaceDuplicates: [] },
    };
    return witness(value);
}
function witness(value, revision = 5) {
    const journal = { version: 1, schema: 'exact-global-favorites-v2', phase: 'committed', epoch: 'browser-epoch', revision,
        peerId: spotlightId, generation: 'arcify-generation', peerGeneration: 'spotlight-generation',
        fingerprint: observedOwnershipFingerprint(value.session),
        items: value.durable.map(({ id, url, sourceBookmarkId }) => [id, url, sourceBookmarkId]), state: structuredClone(value.session) };
    value.continuity = journal;
    value.receipt = Object.fromEntries(['version', 'schema', 'epoch', 'revision', 'peerId', 'generation', 'fingerprint'].map(key => [key, journal[key]]));
    value.witness = { version: 1, peerId: arcifyId, peerGeneration: journal.peerGeneration, epoch: journal.epoch, writerGeneration: journal.generation, revision };
    return value;
}

test('independent witness evidence hashes canonical objects with the exact ownership values', () => {
    const value = state(), expected = '{"attempts":[],"bindings":[{"favoriteId":"saved-1","mode":"ordinary","tabId":33,"windowId":10}],"version":1}';
    assert.equal(observedOwnershipFingerprint(value.session), createHash('sha256').update(expected).digest('hex'));
    value.session = { attempts: [], bindings: [{ tabId: 33, mode: 'ordinary', windowId: 10, favoriteId: record.id }], version: 1 };
    assertCommittedFavoriteWitness(value, ids);
    value.continuity.schema = 'exact-global-favorites-v1';
    assert.throws(() => assertCommittedFavoriteWitness(value, ids));
});

test('worker restart evidence records exact ownership and raw/canonical fingerprints without links or icon bytes', () => {
    const value = state(); value.session.attempts.push({ favoriteId: 'pending', windowId: 10, tabId: null, mode: 'ordinary', url: source.url });
    const evidence = summarizeFavoriteOwnership(value);
    assert.deepEqual(evidence.session.keys, ['version', 'bindings', 'attempts']);
    assert.equal(evidence.session.bindings[0].tabId, 33);
    assert.equal(evidence.session.attempts[0].tabId, null);
    assert.equal(evidence.session.rawFingerprint, createHash('sha256').update(JSON.stringify(value.session)).digest('hex'));
    assert.equal(evidence.session.canonicalFingerprint, observedOwnershipFingerprint(value.session));
    assert.notEqual(evidence.session.rawFingerprint, evidence.session.canonicalFingerprint);
    assert(!JSON.stringify(evidence).includes(source.url)); assert(!JSON.stringify(evidence).includes('exact-bytes'));
    assert.equal(evidence.receipt.fingerprint, value.receipt.fingerprint);
    assert.equal(evidence.mirror.revision, value.continuity.revision);
});
function closedState(before = state()) {
    const value = structuredClone(before);
    value.tabs = value.tabs.filter(tab => tab.id !== 33);
    value.favorites[0].tabId = null;
    value.session.bindings = [];
    value.removed = [{ tabId: 33, windowId: 10, isWindowClosing: false }];
    value.destroyedPageTargets = ['target-33'];
    value.rawTargets = [{ type: 'page', targetId: 'target-44' }];
    return value;
}
function reopenedState() {
    const value = state();
    value.tabs[0].id = 55; value.favorites[0].tabId = 55;
    value.snapshot.favorites[0].tabId = 55; value.snapshot.tabs[0].id = 55;
    value.session.bindings[0].tabId = 55; value.render.tabId = 55;
    return witness(value);
}

test('localhost nonce route supplies the exact real document title and deterministic icon', () => {
    const calls = [];
    const response = { writeHead: (...args) => calls.push(args), end: text => calls.push(text) };
    assert.equal(serveOrdinaryFavoriteFixture({ url: `/favorite-ordinary/${nonce}` }, response), true);
    assert.match(calls[1], new RegExp(`<title>Ordinary Favorite ${nonce}</title>`));
    assert.match(calls[1], /href="\/favorite-retained-icon.png"/);
    assert.equal(calls[0][1]['Cache-Control'], 'no-store');
    for (const path of ['/other', '/favorite-ordinary/short', `/favorite-ordinary/${nonce}<script>`]) {
        assert.equal(serveOrdinaryFavoriteFixture({ url: path }, response), false);
    }
    assert.equal(calls.length, 2);
});
test('ordinary Favorite proof requires exact saved/native/session/snapshot/render identity', () => {
    assert.equal(assertOrdinaryFavoriteState(state(), { ...target, activeSpaceId: 'work', active: true }).id, 33);
});
for (const [label, mutate] of [
    ['native pin', value => { value.tabs[0].pinned = true; }],
    ['wrong native window', value => { value.tabs[0].windowId = 20; }],
    ['group ownership', value => { value.tabs[0].groupId = 7; }],
    ['duplicate URL', value => { value.tabs.push({ ...value.tabs[0], id: 999 }); }],
    ['Space membership', value => { value.snapshot.spaces[1].temporaryTabIds.push(33); }],
    ['Space owner', value => { value.snapshot.tabs[0].spaceId = 'work'; }],
    ['legacy binding mode', value => { delete value.session.bindings[0].mode; }],
    ['wrong binding', value => { value.session.bindings[0].tabId = 999; }],
    ['pending open receipt', value => { value.session.attempts.push({ favoriteId: record.id, windowId: 10, tabId: 33 }); }],
    ['native duplicate rendering', value => { value.render.nativeDuplicates.push(33); }],
    ['Space duplicate rendering', value => { value.render.spaceDuplicates.push(33); }],
    ['duplicate saved row', value => { value.render.matches = 2; }],
    ['different selected Space', value => { value.snapshot.activeSpaceId = 'personal'; }],
]) {
    test(`ordinary proof rejects ${label}`, () => {
        const value = state(); mutate(value);
        assert.throws(() => assertOrdinaryFavoriteState(value, { ...target, activeSpaceId: 'work', active: true }));
    });
}
test('native closure requires both actual removal and raw destruction while saved data stays exact', () => {
    const before = state(), after = closedState(before);
    assert.doesNotThrow(() => assertOnlyNativeFavoriteClosed(before, after, { ...target, targetId: 'target-33' }));
});
for (const [label, mutate] of [
    ['wrong removed tab', value => { value.removed[0].tabId = 44; }],
    ['extra removal event', value => { value.removed.push({ tabId: 999, windowId: 10, isWindowClosing: false }); }],
    ['closing whole window', value => { value.removed[0].isWindowClosing = true; }],
    ['unrelated raw page destruction', value => { value.destroyedPageTargets.push('target-44'); }],
    ['target still exists', value => { value.rawTargets.push({ type: 'page', targetId: 'target-33' }); }],
    ['another tab also closed', value => { value.tabs = []; }],
    ['another tab changed', value => { value.tabs[0].url += '-changed'; }],
    ['saved binding retained', value => { value.session.bindings.push({ favoriteId: record.id, windowId: 10, tabId: 33 }); }],
    ['source modified', value => { value.sources[0].parentId = 'other-folder'; }],
    ['icon bytes changed', value => { value.iconCache.entries[0].faviconDataUrl = 'other-bytes'; }],
    ['saved ID changed', value => { value.durable[0].id = 'different'; }],
]) {
    test(`native closure proof rejects ${label}`, () => {
        const before = state(), after = closedState(before); mutate(after);
        assert.throws(() => assertOnlyNativeFavoriteClosed(before, after, { ...target, targetId: 'target-33' }));
    });
}
test('one real reopen requires one new unpinned exact tab and retains every source/icon/other tab', () => {
    assert.equal(assertOrdinaryFavoriteReopened(closedState(), reopenedState(), { favoriteId: record.id, previousTabId: 33, windowId: 10, url: source.url }).id, 55);
    for (const mutate of [value => { value.tabs.push({ ...value.tabs[0], id: 77 }); }, value => { value.tabs[0].pinned = true; }, value => { value.sources[0].url += '?changed'; }]) {
        const after = reopenedState(); mutate(after);
        assert.throws(() => assertOrdinaryFavoriteReopened(closedState(), after, { favoriteId: record.id, previousTabId: 33, windowId: 10, url: source.url }));
    }
});
test('reload witness proof matches peer, epoch, revision, fingerprint, full exact session and saved identities', () => {
    assert.equal(assertCommittedFavoriteWitness(state(), ids).revision, 5);
});
for (const [label, mutate] of [
    ['invalid journal phase', value => { value.continuity.phase = 'invalid'; }],
    ['missing peer witness', value => { value.witness = null; }],
    ['different witness revision', value => { value.witness.revision++; }],
    ['different witness epoch', value => { value.witness.epoch = 'fresh-browser'; }],
    ['different writer generation', value => { value.witness.writerGeneration = 'different'; }],
    ['different peer generation', value => { value.witness.peerGeneration = 'different'; }],
    ['different paired extension', value => { value.witness.peerId = 'c'.repeat(32); }],
    ['session fingerprint mismatch', value => { value.session.bindings[0].tabId = 99; }],
    ['uncommitted own receipt', value => { value.receipt.phase = 'recovering'; }],
    ['different source provenance', value => { value.continuity.items[0][2] = 'another-bookmark'; }],
]) {
    test(`witness proof rejects ${label}`, () => {
        const value = state(); mutate(value); assert.throws(() => assertCommittedFavoriteWitness(value, ids));
    });
}
test('same-browser reload preserves exact state and native IDs with an advancing committed receipt', () => {
    const before = state(), after = witness(state(), 6);
    assert.doesNotThrow(() => assertSameBrowserFavoriteContinuity(before, after, ids));
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, state(), ids));
    assert.doesNotThrow(() => assertSameBrowserFavoriteContinuity(before, state(), ids, { requireNewRevision: false }));
    const fresh = witness(state(), 6); fresh.continuity.epoch = fresh.receipt.epoch = fresh.witness.epoch = 'new-browser-epoch';
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, fresh, ids), /session epoch/);
    const duplicate = witness(state(), 6); duplicate.tabs.push({ ...duplicate.tabs[0], id: 99 });
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, duplicate, ids), /existing web tabs/);
});
test('render reader stays read-only and distinguishes closed from duplicate/native/Space projections', () => {
    const saved = { dataset: { favoriteId: record.id, tabId: '33' }, classList: { contains: () => false } };
    const old = globalThis.document;
    try {
        globalThis.document = { querySelectorAll: selector => selector.endsWith('.saved-favorite') ? [saved] : [] };
        assert.deepEqual(readOrdinaryFavoriteRender(record.id), { favoriteId: record.id, matches: 1, tabId: 33, closed: false, nativeDuplicates: [], spaceDuplicates: [] });
        delete saved.dataset.tabId; saved.classList.contains = () => true;
        assert.equal(readOrdinaryFavoriteRender(record.id).closed, true);
        assert.equal(readOrdinaryFavoriteRender(record.id).tabId, null);
    } finally { if (old === undefined) delete globalThis.document; else globalThis.document = old; }
});

function groupedReloadState() {
    const value = state();
    // Equal URLs intentionally cannot identify a Space, group or tab.
    const page = (id, windowId, index, groupId) => ({ id, windowId, index, groupId,
        url: 'https://same.test/', pinned: false, incognito: false });
    value.tabs.push(page(41, 10, 1, 80), page(42, 10, 2, 80), page(43, 10, 3, 81), page(45, 20, 1, 8));
    value.tabs.find(tab => tab.id === 44).url = 'https://same.test/';
    value.groupState.spaces[0].spaceBookmarks = [41]; value.groupState.spaces[0].temporaryTabs = [42];
    value.groupState.spaces[1].temporaryTabs = [43, 44, 45];
    value.groupState.groups.push({ id: 80, windowId: 10, title: 'Work', color: 'blue', collapsed: false },
        { id: 81, windowId: 10, title: 'Personal', color: 'red', collapsed: true });
    value.snapshot.spaces[0].tabIds = [41, 42]; value.snapshot.spaces[0].pinnedTabIds = [41]; value.snapshot.spaces[0].temporaryTabIds = [42];
    value.snapshot.spaces[1].tabIds = [43]; value.snapshot.spaces[1].temporaryTabIds = [43];
    value.snapshot.tabs.push(...value.tabs.filter(tab => tab.windowId === 10 && tab.groupId !== -1)
        .map(tab => ({ ...tab, spaceId: tab.groupId === 80 ? 'work' : 'personal' })));
    return value;
}
function renumberGroups(value) {
    for (const group of value.groupState.groups) {
        const oldId = group.id; group.id += 1000;
        for (const tab of value.tabs) if (tab.groupId === oldId) tab.groupId = group.id;
    }
    return witness(value, 6);
}

const focusedPinSetup = () => ({ windowId: 10, spaceId: 'work', pins: [
    { tabId: 42, bookmarkId: 'twin-two', title: 'Pair Twin Two', url: 'https://same.test/', order: 0 },
    { tabId: 41, bookmarkId: 'twin-one', title: 'Pair Twin One', url: 'https://same.test/', order: 1 }
] });
function focusedPinState() {
    const value = groupedReloadState(), setup = focusedPinSetup(), pinIds = setup.pins.map(pin => pin.tabId);
    value.groupState.spaces[0].spaceBookmarks = pinIds; value.groupState.spaces[0].temporaryTabs = [];
    Object.assign(value.snapshot.spaces[0], { tabIds: pinIds, pinnedTabIds: pinIds, temporaryTabIds: [] });
    value.snapshot.bookmarks = [];
    value.spacePinMetadata = { pinnedTabStatesById: {}, tabNameOverridesById: {}, spaceTabSnapshot: [] };
    for (const pin of setup.pins) {
        Object.assign(value.tabs.find(tab => tab.id === pin.tabId), { index: pin.order + 1, title: 'Pair Shared URL', status: 'complete' });
        value.snapshot.bookmarks.push({ id: pin.bookmarkId, spaceId: setup.spaceId, title: pin.title, url: pin.url, tabId: pin.tabId });
        const pinnedState = { bookmarkId: pin.bookmarkId, pinnedUrl: pin.url };
        const nameOverride = { name: pin.title, originalDomain: 'same.test' };
        value.spacePinMetadata.pinnedTabStatesById[pin.tabId] = pinnedState;
        value.spacePinMetadata.tabNameOverridesById[pin.tabId] = nameOverride;
        value.spacePinMetadata.spaceTabSnapshot.push({ tabId: pin.tabId, spaceId: setup.spaceId, section: 'spaceBookmarks',
            order: pin.order, url: pin.url, pinnedState: structuredClone(pinnedState), nameOverride: structuredClone(nameOverride), tabIndex: pin.order + 1, windowKey: 'native-window-key' });
    }
    return value;
}

test('focused setup opens both exact saved duplicate bookmarks in declared order using existing bridge operations', async () => {
    const setup = focusedPinSetup(), calls = [];
    const result = await seedFocusedReloadSpacePins({
        fixture: { windowA: 10, spaces: { work: 'work' }, bookmarks: { one: 'twin-one', two: 'twin-two' } },
        snapshot: async windowId => {
            assert.equal(windowId, 10);
            return { activeSpaceId: 'personal', spaces: [{ id: 'work', pinnedTabIds: [] }],
                bookmarks: setup.pins.map(pin => ({ id: pin.bookmarkId, spaceId: 'work', title: pin.title, url: pin.url, tabId: null })) };
        },
        bridge: async (command, payload) => { calls.push([command, payload]); return { tabId: setup.pins[calls.length - 1]?.tabId }; }
    });
    assert.deepEqual(result, setup);
    assert.deepEqual(calls, [
        ['openBookmark', { windowId: 10, spaceId: 'work', bookmarkId: 'twin-two' }],
        ['openBookmark', { windowId: 10, spaceId: 'work', bookmarkId: 'twin-one' }],
        ['activateSpace', { windowId: 10, spaceId: 'personal' }]
    ]);
});

for (const name of ['arcify', 'spotlight']) test(`focused duplicate Space pins enter the strict ${name} reload assertion`, () => {
    const before = focusedPinState(), after = renumberGroups(structuredClone(before));
    assertFocusedReloadSpacePins(before, focusedPinSetup());
    assertSameBrowserFavoriteContinuity(before, after, ids, { requireNewRevision: name === 'arcify', spacePinSetup: focusedPinSetup() });
    delete after.spacePinMetadata;
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, after, ids,
        { requireNewRevision: name === 'arcify', spacePinSetup: focusedPinSetup() }), /metadata observations/);
});

for (const [label, mutate] of [
    ['empty pinned section', value => { value.groupState.spaces[0].spaceBookmarks = []; }],
    ['reordered exact pins', value => { value.groupState.spaces[0].spaceBookmarks.reverse(); }],
    ['missing published pin', value => { value.snapshot.spaces[0].pinnedTabIds = [42]; }],
    ['swapped duplicate bookmark bindings', value => { value.snapshot.bookmarks.reverse().forEach((bookmark, index) => { bookmark.tabId = [42, 41][index]; }); }],
    ['swapped raw saved bookmark IDs', value => { value.spacePinMetadata.pinnedTabStatesById[42].bookmarkId = 'twin-one'; value.spacePinMetadata.pinnedTabStatesById[41].bookmarkId = 'twin-two'; }],
    ['changed raw saved URL', value => { value.spacePinMetadata.pinnedTabStatesById[42].pinnedUrl += '?changed'; }],
    ['swapped raw aliases', value => { value.spacePinMetadata.tabNameOverridesById[42].name = 'Pair Twin One'; value.spacePinMetadata.tabNameOverridesById[41].name = 'Pair Twin Two'; }],
    ['empty raw alias', value => { value.spacePinMetadata.tabNameOverridesById[42].name = ''; }],
    ['changed alias domain', value => { value.spacePinMetadata.tabNameOverridesById[42].originalDomain = 'other.test'; }],
    ['missing persisted pin', value => { value.spacePinMetadata.spaceTabSnapshot.pop(); }],
    ['duplicated persisted pin', value => { value.spacePinMetadata.spaceTabSnapshot.push(structuredClone(value.spacePinMetadata.spaceTabSnapshot[0])); }],
    ['wrong persisted section', value => { value.spacePinMetadata.spaceTabSnapshot[0].section = 'temporaryTabs'; }],
    ['wrong persisted order', value => { value.spacePinMetadata.spaceTabSnapshot[0].order = 1; }],
    ['wrong persisted bookmark', value => { value.spacePinMetadata.spaceTabSnapshot[0].pinnedState.bookmarkId = 'twin-one'; }],
    ['wrong persisted alias', value => { value.spacePinMetadata.spaceTabSnapshot[0].nameOverride.name = 'Pair Twin One'; }]
]) test(`focused reload rejects ${label} through the existing continuity gate`, () => {
    const before = focusedPinState(), after = renumberGroups(structuredClone(before)); mutate(after);
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, after, ids, { spacePinSetup: focusedPinSetup() }));
});

test('focused pin preconditions are required before reload and cannot be made vacuous', () => {
    const before = focusedPinState(), after = renumberGroups(structuredClone(before));
    before.spacePinMetadata.tabNameOverridesById = {};
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, after, ids, { spacePinSetup: focusedPinSetup() }));
    const setup = focusedPinSetup(); setup.pins = [];
    assert.throws(() => assertFocusedReloadSpacePins(focusedPinState(), setup));
});

test('only supplemental setup seeds exact Space pins and both reloads retain the shared strict gate', () => {
    const smoke = readFileSync(new URL('../../scripts/paired-chrome-smoke.mjs', import.meta.url), 'utf8');
    const source = readFileSync(new URL('../../scripts/paired-chrome-ordinary-favorites.mjs', import.meta.url), 'utf8');
    assert.match(smoke, /prepareReloadSpacePins:report\.runMode === 'favorite-lifecycle' \? \(\) => seedFocusedReloadSpacePins\(\{ fixture,snapshot,bridge \}\) : undefined/);
    const seed = source.indexOf('evidence.spacePinSetup = await prepareReloadSpacePins()');
    const precondition = source.indexOf('accepts(value => assertFocusedReloadSpacePins(value, evidence.spacePinSetup))');
    const loop = source.indexOf("for (const [name, reload] of [['arcify', reloadArcify], ['spotlight', reloadSpotlight]])");
    assert(seed > 0 && precondition > seed && loop > precondition);
    assert.match(source.slice(loop), /assertSameBrowserFavoriteContinuity\(before, after, ids, \{ requireNewRevision: name === 'arcify', fixtureReload, spacePinSetup: evidence\.spacePinSetup \}\)/);
    assert.match(source, /includeSpacePins: includeWitness && Boolean\(evidence\.spacePinSetup\)/);
});

test('same-browser reload allows only numeric projection renumbering with exact all-window semantic groups', () => {
    const before = groupedReloadState(), after = renumberGroups(structuredClone(before));
    // API enumeration and absolute group indices are not ordering contracts.
    after.tabs.reverse(); after.groupState.groups.reverse();
    for (const tab of after.tabs) tab.index += 2;
    assert.doesNotThrow(() => assertSameBrowserFavoriteContinuity(before, after, ids));
});
for (const [label, mutate] of [
    ['merged groups', value => { value.tabs.find(tab => tab.id === 43).groupId = 1080; value.groupState.groups = value.groupState.groups.filter(group => group.id !== 1081); }],
    ['split group', value => { value.tabs.find(tab => tab.id === 42).groupId = 2000; value.groupState.groups.push({ ...value.groupState.groups.find(group => group.id === 1080), id: 2000 }); }],
    ['cross-window group', value => { value.groupState.groups.find(group => group.id === 1080).windowId = 20; }],
    ['wrong Space membership', value => { value.groupState.spaces[0].temporaryTabs = [43]; value.groupState.spaces[1].temporaryTabs[0] = 42; }],
    ['changed logical section', value => { value.groupState.spaces[0].spaceBookmarks = []; value.groupState.spaces[0].temporaryTabs = [41, 42]; }],
    ['changed logical order', value => { value.groupState.spaces.reverse(); }],
    ['changed logical title', value => { value.groupState.spaces[0].name += ' changed'; }],
    ['changed native title', value => { value.groupState.groups[0].title += ' changed'; }],
    ['changed native color', value => { value.groupState.groups[0].color = 'green'; }],
    ['changed native collapse', value => { value.groupState.groups[0].collapsed = true; }],
    ['lost active Space map', value => { value.groupState.activeSpaces = {}; }],
    ['changed snapshot active Space', value => { value.snapshot.activeSpaceId = 'personal'; }],
    ['changed snapshot membership', value => { value.snapshot.spaces[1].temporaryTabIds.push(41); }],
    ['changed published Space owner', value => { value.snapshot.tabs.find(tab => tab.id === 41).spaceId = 'personal'; }],
    ['global Favorite grouping', value => { value.tabs.find(tab => tab.id === 33).groupId = 1080; }],
    ['global Favorite Space ownership', value => { value.groupState.spaces[0].temporaryTabs.push(33); }],
    ['dropped native member', value => { value.tabs.find(tab => tab.id === 41).groupId = -1; }],
    ['native member reorder', value => { value.tabs.find(tab => tab.id === 41).index = 2; value.tabs.find(tab => tab.id === 42).index = 1; }],
    ['native group reorder', value => { value.tabs.find(tab => tab.id === 43).index = 1; value.tabs.find(tab => tab.id === 41).index = 2; value.tabs.find(tab => tab.id === 42).index = 3; }],
    ['missing group observation', value => { value.groupState.groups.pop(); }],
    ['missing logical observations', value => { delete value.groupState; }],
    ['web tab replacement', value => { value.tabs.find(tab => tab.id === 41).id = 99; }],
    ['web tab close', value => { value.tabs = value.tabs.filter(tab => tab.id !== 41); }],
    ['web tab duplicate', value => { value.tabs.push({ ...value.tabs[0], id: 99 }); }],
    ['web tab navigation', value => { value.tabs.find(tab => tab.id === 41).url += '?changed'; }],
    ['web tab window move', value => { value.tabs.find(tab => tab.id === 41).windowId = 20; }],
    ['web tab pin', value => { value.tabs.find(tab => tab.id === 41).pinned = true; }],
    ['web tab private change', value => { value.tabs.find(tab => tab.id === 41).incognito = true; }],
]) {
    test(`reload semantic continuity rejects ${label}`, () => {
        const before = groupedReloadState(), after = renumberGroups(structuredClone(before)); mutate(after);
        assert.throws(() => assertSameBrowserFavoriteContinuity(before, after, ids));
    });
}
test('disabled sync preserves native group IDs and metadata rather than allowing unowned renumbering', () => {
    const before = groupedReloadState(); before.groupState.syncTabGroups = false;
    assert.doesNotThrow(() => assertSameBrowserFavoriteContinuity(before, witness(structuredClone(before), 6), ids));
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, renumberGroups(structuredClone(before)), ids));
});
test('unrelated native groups retain exact IDs even while Space sync is enabled', () => {
    const before = groupedReloadState();
    before.groupState.windows.push({ id: 30, type: 'normal', incognito: false });
    before.tabs.push({ id: 60, windowId: 30, index: 0, url: 'about:blank', groupId: 90, pinned: false, incognito: false });
    before.groupState.groups.push({ id: 90, windowId: 30, title: 'Unowned', color: 'grey', collapsed: false });
    assert.doesNotThrow(() => assertSameBrowserFavoriteContinuity(before, witness(structuredClone(before), 6), ids));
    const after = witness(structuredClone(before), 6);
    after.tabs.find(tab => tab.id === 60).groupId = 91; after.groupState.groups.find(group => group.id === 90).id = 91;
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, after, ids));
});
test('reload validator rejects preexisting incorrect collapse relative to the active Space', () => {
    const before = groupedReloadState(); before.groupState.groups.find(group => group.id === 80).collapsed = true;
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, renumberGroups(structuredClone(before)), ids), /collapse/);
});

test('reload evidence persists raw before and after observations before semantic assertions', () => {
    const source = readFileSync(new URL('../../scripts/paired-chrome-ordinary-favorites.mjs', import.meta.url), 'utf8');
    const reloadLoop = source.slice(source.indexOf("for (const [name, reload] of"));
    assert(reloadLoop.indexOf('evidence.reloads.push(reloadEvidence)') < reloadLoop.indexOf('const lifecycle = await reload()'));
    assert(reloadLoop.indexOf("await checkpoint('before-same-browser-reload'") < reloadLoop.indexOf('const lifecycle = await reload()'));
    assert(reloadLoop.indexOf('reloadEvidence.after = value') < reloadLoop.indexOf("await checkpoint('observed-same-browser-reload'"));
    assert(reloadLoop.indexOf("await checkpoint('observed-same-browser-reload'") < reloadLoop.indexOf('assertSameBrowserFavoriteContinuity(before, after'));
});

test('known-ID pending Favorite receipts remain global and explicitly ungrouped during reload', () => {
    const before = groupedReloadState();
    before.groupState.windows.push({ id: 30, type: 'normal', incognito: false });
    before.tabs.push({ id: 61, windowId: 30, index: 0, url: 'https://pending.test/', groupId: -1, pinned: false, incognito: false });
    before.session.attempts.push({ favoriteId: 'pending', tabId: 61, windowId: 30, mode: 'ordinary', kind: 'create' });
    before.session.attempts.push({ favoriteId: 'unknown', tabId: null, windowId: 30, mode: 'ordinary', kind: 'create' });
    witness(before);
    assert.doesNotThrow(() => assertSameBrowserFavoriteContinuity(before, renumberGroups(structuredClone(before)), ids));
    const after = renumberGroups(structuredClone(before)); after.tabs.find(tab => tab.id === 61).groupId = 1080;
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, after, ids), /explicitly ungrouped/);
});

function fixtureReloadPair(name = 'spotlight') {
    const before = groupedReloadState();
    before.groupState.windows.push({ id: 30, type: 'normal', incognito: false });
    before.groupState.activeSpaces[30] = 'home';
    before.groupState.spaces.push({ id: 'home', name: 'Home', color: 'grey', bookmarkFolderId: 'home-folder', spaceBookmarks: [], temporaryTabs: [60, 71, 73] });
    const native = (id, url, groupId, index) => ({ id, url, groupId, index, windowId: 30, pinned: false, incognito: false });
    before.tabs.push(native(60, 'about:blank', 90, 2), native(70, `chrome-extension://${arcifyId}/options.html`, -1, 0),
        native(71, `chrome-extension://${spotlightId}/options.html`, 90, 3),
        native(72, `chrome-extension://${arcifyId}/installation-onboarding.html`, -1, 1),
        native(73, `chrome-extension://${spotlightId}/installation-onboarding.html`, 90, 4));
    before.groupState.groups.push({ id: 90, windowId: 30, title: 'Home', color: 'grey', collapsed: false });
    const capture = state => ({ controlWindowId: 30, pages: state.tabs.filter(tab => [70, 71, 72, 73, 80, 81, 82, 83].includes(tab.id)).map(tab => ({
        extensionId: tab.url.split('/')[2], documentUrl: tab.url,
        tab: Object.fromEntries(['id', 'windowId', 'url', 'pinned', 'incognito'].map(key => [key, tab[key]])) })) });
    before.fixturePages = capture(before);
    const after = structuredClone(before), oldIds = name === 'arcify' ? [70, 72] : [71, 73];
    for (const tab of after.tabs) if (oldIds.includes(tab.id)) tab.id += 10;
    if (name === 'arcify') {
        after.tabs.find(tab => tab.id === 80).groupId = 90;
        [82, 60, 71, 73, 80].forEach((id, index) => { after.tabs.find(tab => tab.id === id).index = index; });
    } else after.groupState.spaces.at(-1).temporaryTabs = [60, 81, 83];
    after.fixturePages = capture(after);
    const sourceId = ids[`${name}Id`], peerId = ids[name === 'arcify' ? 'spotlightId' : 'arcifyId'];
    const workerUrl = `chrome-extension://${sourceId}/background.js`;
    const fixtureReload = { name, controlWindowId: 30,
        lifecycle: { name, view: { url: `chrome-extension://${sourceId}/options.html`, closed: true },
            identity: { id: sourceId, url: workerUrl, globalType: 'ServiceWorkerGlobalScope' },
            observations: [{ phase: 'before-reload', target: { targetId: 'old-worker', type: 'service_worker', url: workerUrl } }],
            replacement: { targetId: 'new-worker', type: 'service_worker', url: workerUrl } },
        observerBefore: before.fixturePages.pages.find(page => page.documentUrl === `chrome-extension://${peerId}/options.html`),
        observerAfter: after.fixturePages.pages.find(page => page.documentUrl === `chrome-extension://${peerId}/options.html`),
        nativeEvents: { removed: oldIds.map(tabId => ({ tabId, windowId: 30, isWindowClosing: false })),
            created: oldIds.map((id, index) => ({ id: id + 10, windowId: 30, url: index ? `chrome-extension://${sourceId}/installation-onboarding.html` : 'about:blank' })) } };
    witness(after, 6);
    return { before, after, fixtureReload };
}
const checkFixturePair = ({ before, after, fixtureReload }) => assertSameBrowserFavoriteContinuity(before, after, ids, { fixtureReload });

test('proven Spotlight fixture replacement changes only exact setup member IDs', () => {
    const value = fixtureReloadPair();
    assert.throws(() => assertSameBrowserFavoriteContinuity(value.before, value.after, ids), /section membership/);
    assert.doesNotThrow(() => checkFixturePair(value));
    assert(value.after.groupState.spaces.at(-1).temporaryTabs.includes(60), 'The control about:blank tab is retained');
});
test('proven fresh Arcify options may inherit a native group without logical ownership', () => {
    const value = fixtureReloadPair('arcify');
    assert.doesNotThrow(() => checkFixturePair(value));
    assert.doesNotThrow(() => assertReloadGroupContinuity(value.after, value.after, { ids }));
});
test('new onboarding addition requires exact creation provenance even with no old onboarding', () => {
    const value = fixtureReloadPair();
    value.before.tabs = value.before.tabs.filter(tab => tab.id !== 73);
    value.before.fixturePages.pages = value.before.fixturePages.pages.filter(page => page.tab.id !== 73);
    value.before.groupState.spaces.at(-1).temporaryTabs = [60, 71];
    value.fixtureReload.nativeEvents.removed = value.fixtureReload.nativeEvents.removed.filter(event => event.tabId !== 73);
    assert.doesNotThrow(() => checkFixturePair(value));
});
for (const [label, mutate] of [
    ['wrong extension', v => { v.after.fixturePages.pages.find(p => p.tab.id === 81).extensionId = 'c'.repeat(32); }],
    ['wrong exact path', v => { const page = v.after.fixturePages.pages.find(p => p.tab.id === 81); page.documentUrl = page.tab.url = `chrome-extension://${spotlightId}/other.html`; v.after.tabs.find(t => t.id === 81).url = page.tab.url; }],
    ['options URL query suffix', v => { const page = v.after.fixturePages.pages.find(p => p.tab.id === 81); page.documentUrl += '?fake'; page.tab.url = page.documentUrl; v.after.tabs.find(t => t.id === 81).url = page.tab.url; }],
    ['wrong helper window', v => { v.after.fixturePages.pages.find(p => p.tab.id === 81).tab.windowId = 20; v.after.tabs.find(t => t.id === 81).windowId = 20; }],
    ['unobserved fixture ID', v => { v.after.fixturePages.pages.find(p => p.tab.id === 81).tab.id = 999; }],
    ['missing options creation', v => { v.fixtureReload.nativeEvents.created.shift(); }],
    ['duplicate options creation', v => { v.fixtureReload.nativeEvents.created.push({ ...v.fixtureReload.nativeEvents.created[0] }); }],
    ['wrong creation window', v => { v.fixtureReload.nativeEvents.created[0].windowId = 20; }],
    ['wrong onboarding source', v => { v.fixtureReload.nativeEvents.created[1].url = 'about:blank'; }],
    ['missing old options removal', v => { v.fixtureReload.nativeEvents.removed.shift(); }],
    ['closing control window', v => { v.fixtureReload.nativeEvents.removed[0].isWindowClosing = true; }],
    ['wrong removed tab', v => { v.fixtureReload.nativeEvents.removed[0].tabId = 60; }],
    ['changed observer realm', v => { v.fixtureReload.observerAfter = { ...v.fixtureReload.observerAfter, extensionId: spotlightId }; }],
    ['wrong reload identity', v => { v.fixtureReload.lifecycle.identity.id = arcifyId; }],
    ['same worker reused', v => { v.fixtureReload.lifecycle.replacement.targetId = 'old-worker'; }],
    ['source realm never invalidated', v => { v.fixtureReload.lifecycle.view.closed = false; }],
    ['duplicate exact endpoint', v => { v.after.tabs.push({ ...v.after.tabs.find(t => t.id === 81), id: 999 }); }],
    ['helper assigned wrong Space', v => { v.after.groupState.spaces.at(-1).temporaryTabs = [60, 83]; v.after.groupState.spaces[0].temporaryTabs.push(81); }],
    ['helper converted to saved pin', v => { v.after.groupState.spaces.at(-1).spaceBookmarks = [81]; v.after.groupState.spaces.at(-1).temporaryTabs = [60, 83]; }],
    ['real control tab closed', v => { v.after.tabs = v.after.tabs.filter(t => t.id !== 60); v.after.groupState.spaces.at(-1).temporaryTabs = [81, 83]; }],
    ['control Space removed', v => { v.after.groupState.spaces.pop(); }],
    ['control group collapse changed', v => { v.after.groupState.groups.at(-1).collapsed = true; }],
    ['control group color changed', v => { v.after.groupState.groups.at(-1).color = 'green'; }],
    ['real group members reordered', v => { v.after.tabs.find(t => t.id === 41).index = 2; v.after.tabs.find(t => t.id === 42).index = 1; }],
    ['control group title changed', v => { v.after.groupState.groups.at(-1).title = 'Different'; }],
    ['real web tab changed', v => { v.after.tabs.find(t => t.id === 41).url += '?changed'; }],
    ['real web tab moved Space', v => { v.after.groupState.spaces[0].spaceBookmarks = []; v.after.groupState.spaces[1].temporaryTabs.push(41); }],
    ['live selected Space changed', v => { v.after.groupState.activeSpaces[10] = 'personal'; }],
]) {
    test(`fixture provenance normalization rejects ${label}`, () => {
        const value = fixtureReloadPair(); mutate(value); assert.throws(() => checkFixturePair(value));
    });
}
test('own-helper first member cannot hide a changed real partition or noncontiguity', () => {
    const value = fixtureReloadPair('arcify');
    [82, 80, 60, 71, 73].forEach((id, index) => { value.after.tabs.find(t => t.id === id).index = index; });
    assert.doesNotThrow(() => checkFixturePair(value));
    value.after.tabs.find(tab => tab.id === 60).index = 10;
    assert.throws(() => checkFixturePair(value), /contiguous/);
});
test('only already-closed-window selected-Space garbage may disappear', () => {
    const before = groupedReloadState(); before.groupState.activeSpaces[999] = 'work';
    const after = renumberGroups(structuredClone(before)); delete after.groupState.activeSpaces[999];
    assert.doesNotThrow(() => assertSameBrowserFavoriteContinuity(before, after, ids));
    const unchanged = renumberGroups(structuredClone(before));
    assert.doesNotThrow(() => assertSameBrowserFavoriteContinuity(before, unchanged, ids));
});
for (const [label, mutate] of [
    ['new stale key', after => { after.groupState.activeSpaces[999] = 'work'; }],
    ['missing complete window evidence', after => { delete after.groupState.windows; }],
    ['new live empty window', after => { after.groupState.windows.push({ id: 999, type: 'normal', incognito: false }); }],
    ['disappeared live window', after => { after.groupState.windows.pop(); }],
    ['changed window type', after => { after.groupState.windows[0].type = 'popup'; }],
    ['missing window type', after => { delete after.groupState.windows[0].type; }],
    ['changed private window', after => { after.groupState.windows[0].incognito = true; }],
    ['lost live selection', after => { delete after.groupState.activeSpaces[20]; }],
]) {
    test(`selected-Space garbage normalization rejects ${label}`, () => {
        const before = groupedReloadState(), after = renumberGroups(structuredClone(before)); mutate(after);
        assert.throws(() => assertSameBrowserFavoriteContinuity(before, after, ids));
    });
}
test('a changed stale selected-Space value is not normalized', () => {
    const before = groupedReloadState(); before.groupState.activeSpaces[999] = 'work';
    const after = renumberGroups(structuredClone(before)); after.groupState.activeSpaces[999] = 'personal';
    assert.throws(() => assertSameBrowserFavoriteContinuity(before, after, ids), /stale selected Space/);
});

function ungroupedFixtureReloadPair(ungroupedIds = [81, 83]) {
    const value = fixtureReloadPair();
    for (const id of ungroupedIds) value.after.tabs.find(tab => tab.id === id).groupId = -1;
    const groupedIds = [60, 81, 83].filter(id => !ungroupedIds.includes(id));
    [...groupedIds, ...ungroupedIds].forEach((id, index) => { value.after.tabs.find(tab => tab.id === id).index = index + 2; });
    return value;
}
const checkPostReloadObservation = ({ before, after, fixtureReload }) => assertPostReloadGroupObservation(before, after, { ids, fixtureReload });

for (const ungroupedIds of [[81], [83], [81, 83]]) {
    test('only actually ungrouped receipt-proven Spotlight replacements are omitted: ' + ungroupedIds.join(','), () => {
        const value = ungroupedFixtureReloadPair(ungroupedIds), original = structuredClone(value);
        assert.doesNotThrow(() => checkPostReloadObservation(value));
        assert.doesNotThrow(() => checkFixturePair(value));
        assert.throws(() => assertReloadGroupContinuity(value.after, value.after, { ids }), /remain grouped/);
        assert.deepEqual(value, original, 'Validation must not rewrite observations or receipts');
    });
}

test('grouped replacement helpers remain part of the exact native partition', () => {
    const value = ungroupedFixtureReloadPair([83]);
    [60, 81].forEach((id, index) => { value.after.tabs.find(tab => tab.id === id).index = 3 - index; });
    assert.throws(() => checkPostReloadObservation(value), /ordered Space/);
    assert.throws(() => checkFixturePair(value), /ordered Space/);
});

for (const [label, mutate] of [
    ['missing reload receipt', value => { delete value.fixtureReload; }],
    ['missing creation receipt', value => { delete value.fixtureReload.nativeEvents.created; }],
    ['malformed creation receipt', value => { value.fixtureReload.nativeEvents.created = {}; }],
    ['missing options creation', value => { value.fixtureReload.nativeEvents.created.shift(); }],
    ['missing onboarding creation', value => { value.fixtureReload.nativeEvents.created.pop(); }],
    ['duplicate creation', value => { value.fixtureReload.nativeEvents.created.push({ ...value.fixtureReload.nativeEvents.created[0] }); }],
    ['creation in wrong window', value => { value.fixtureReload.nativeEvents.created[0].windowId = 20; }],
    ['malformed created ID', value => { value.fixtureReload.nativeEvents.created[0].id = '81'; }],
    ['wrong onboarding origin', value => { value.fixtureReload.nativeEvents.created[1].url = 'about:blank'; }],
    ['missing removal receipt', value => { delete value.fixtureReload.nativeEvents.removed; }],
    ['malformed removal receipt', value => { value.fixtureReload.nativeEvents.removed = {}; }],
    ['missing options removal', value => { value.fixtureReload.nativeEvents.removed.shift(); }],
    ['missing onboarding removal', value => { value.fixtureReload.nativeEvents.removed.pop(); }],
    ['duplicate removal', value => { value.fixtureReload.nativeEvents.removed.push({ ...value.fixtureReload.nativeEvents.removed[0] }); }],
    ['removal in wrong window', value => { value.fixtureReload.nativeEvents.removed[0].windowId = 20; }],
    ['window-closing removal', value => { value.fixtureReload.nativeEvents.removed[0].isWindowClosing = true; }],
    ['unchanged worker target', value => { value.fixtureReload.lifecycle.replacement.targetId = 'old-worker'; }],
    ['source realm never invalidated', value => { value.fixtureReload.lifecycle.view.closed = false; }],
    ['ordinary control member ungrouped', value => { value.after.tabs.find(tab => tab.id === 60).groupId = -1; }],
    ['ordinary test member ungrouped', value => { value.after.tabs.find(tab => tab.id === 41).groupId = -1; }],
    ['helper in wrong native group', value => { value.after.tabs.find(tab => tab.id === 81).groupId = 80; }],
    ['helper in unobserved native group', value => { value.after.tabs.find(tab => tab.id === 81).groupId = 999; }],
    ['helper pinned', value => { value.after.tabs.find(tab => tab.id === 81).pinned = true; }],
    ['control native title changed', value => { value.after.groupState.groups.at(-1).title += ' changed'; }],
    ['control native color changed', value => { value.after.groupState.groups.at(-1).color = 'blue'; }],
    ['control native collapse changed', value => { value.after.groupState.groups.at(-1).collapsed = true; }],
    ['ordinary member order changed', value => { value.after.tabs.find(tab => tab.id === 41).index = 2; value.after.tabs.find(tab => tab.id === 42).index = 1; }],
    ['ordinary group order changed', value => { value.after.tabs.find(tab => tab.id === 43).index = 1; value.after.tabs.find(tab => tab.id === 41).index = 2; value.after.tabs.find(tab => tab.id === 42).index = 3; }],
    ['selected Space changed without collapse', value => { value.after.groupState.activeSpaces[10] = 'personal'; }],
    ['control selected Space changed', value => { value.after.groupState.activeSpaces[30] = 'personal'; }],
]) {
    test('receipt-backed ungrouped helper exception rejects ' + label, () => {
        const value = ungroupedFixtureReloadPair(); mutate(value);
        assert.throws(() => checkPostReloadObservation(value));
        assert.throws(() => checkFixturePair(value));
    });
}

test('an ordinary extension URL is never an ungrouped fixture exception', () => {
    const value = ungroupedFixtureReloadPair();
    for (const state of [value.before, value.after]) {
        state.tabs.push({ ...state.tabs.find(tab => tab.id === 60), id: 64, index: 5, groupId: -1,
            url: 'chrome-extension://' + spotlightId + '/newtab.html' });
        state.groupState.spaces.at(-1).temporaryTabs.push(64);
    }
    assert.throws(() => checkPostReloadObservation(value), /remain grouped/);
    assert.throws(() => checkFixturePair(value), /remain grouped/);
});

test('unaffected peer helpers get no ungrouped exception from an Arcify reload receipt', () => {
    const value = fixtureReloadPair('arcify');
    value.after.tabs.find(tab => tab.id === 71).groupId = -1;
    assert.throws(() => checkPostReloadObservation(value), /remain grouped/);
    assert.throws(() => checkFixturePair(value), /remain grouped/);
});

test('a receipt cannot excuse a preexisting ungrouped source helper', () => {
    const value = ungroupedFixtureReloadPair();
    for (const id of [71, 73]) value.before.tabs.find(tab => tab.id === id).groupId = -1;
    assert.throws(() => assertReloadGroupContinuity(value.before, value.before, { ids }), /remain grouped/);
    assert.throws(() => checkFixturePair(value), /remain grouped/);
});

for (const ungrouped of [false, true]) test('helper-only control partitions cannot make continuity vacuous: ' + ungrouped, () => {
    const value = ungrouped ? ungroupedFixtureReloadPair() : fixtureReloadPair();
    for (const state of [value.before, value.after]) {
        state.tabs = state.tabs.filter(tab => tab.id !== 60);
        state.groupState.spaces.at(-1).temporaryTabs = state.groupState.spaces.at(-1).temporaryTabs.filter(id => id !== 60);
    }
    if (ungrouped) value.after.groupState.groups.pop();
    assert.throws(() => checkPostReloadObservation(value), /non-helper control Space member/);
    assert.throws(() => checkFixturePair(value), /non-helper control Space member/);
});

for (const [label, mutate] of [
    ['consistent title change', after => { after.groupState.spaces[0].name = 'Changed'; after.groupState.groups.find(group => group.id === 80).title = 'Changed'; }],
    ['consistent color change', after => { after.groupState.spaces[0].color = 'green'; after.groupState.groups.find(group => group.id === 80).color = 'green'; }],
    ['consistent section change', after => { after.groupState.spaces[0].spaceBookmarks = []; after.groupState.spaces[0].temporaryTabs = [41, 42]; }],
    ['consistent member order change', after => { after.groupState.spaces[0].spaceBookmarks = [42]; after.groupState.spaces[0].temporaryTabs = [41]; after.tabs.find(tab => tab.id === 42).index = 1; after.tabs.find(tab => tab.id === 41).index = 2; }],
    ['consistent Space order change', after => { after.groupState.spaces.reverse(); after.tabs.find(tab => tab.id === 43).index = 1; after.tabs.find(tab => tab.id === 41).index = 2; after.tabs.find(tab => tab.id === 42).index = 3; }],
    ['consistent live selection change', after => { after.groupState.activeSpaces[10] = 'personal'; after.groupState.groups.find(group => group.id === 80).collapsed = true; after.groupState.groups.find(group => group.id === 81).collapsed = false; }],
    ['published snapshot membership change', after => { after.snapshot.spaces[0].tabIds.pop(); }],
    ['published snapshot selection change', after => { after.snapshot.activeSpaceId = 'personal'; }],
]) {
    test('poll accepts current consistency but final continuity rejects ' + label, () => {
        const value = ungroupedFixtureReloadPair(); mutate(value.after);
        assert.doesNotThrow(() => checkPostReloadObservation(value));
        assert.throws(() => checkFixturePair(value));
    });
}

test('a substituted ordinary control member cannot satisfy final continuity', () => {
    const value = ungroupedFixtureReloadPair();
    value.after.tabs.find(tab => tab.id === 60).id = 64;
    value.after.groupState.spaces.at(-1).temporaryTabs[0] = 64;
    assert.doesNotThrow(() => checkPostReloadObservation(value), 'Current consistency alone must not poll away a continuity mismatch');
    assert.throws(() => checkFixturePair(value), /section membership/);
});

test('post-reload poll derives provenance from original before and leaves continuity outside polling', () => {
    const source = readFileSync(new URL('../../scripts/paired-chrome-ordinary-favorites.mjs', import.meta.url), 'utf8');
    const loop = source.slice(source.indexOf("for (const [name, reload] of [['arcify'"));
    const afterStart = loop.indexOf('const after = await poll(');
    const afterEnd = loop.indexOf('// Persist both raw observations', afterStart);
    assert.match(loop.slice(0, afterStart), /assertReloadGroupContinuity\(value, value, \{ ids \}\)/);
    const polling = loop.slice(afterStart, afterEnd);
    assert(polling.includes('fixtureReload.nativeEvents = await observerPage.evaluate'));
    assert(polling.includes('assertPostReloadGroupObservation(before, value, { ids, fixtureReload })'));
    assert.doesNotMatch(polling, /assertReloadGroupContinuity|assertSameBrowserFavoriteContinuity/);
    assert(loop.indexOf('assertSameBrowserFavoriteContinuity(before, after', afterEnd) > afterEnd);
});

const handoffRoute = { windowId: 10, sidebarTabId: 91, sidebarUrl: `chrome-extension://${arcifyId}/sidebar.html`, fixtureBase: 'http://localhost', spaceId: 'work' };
function handoffState() {
    const native = (id, windowId, url) => ({ id, windowId, url, pinned: false, incognito: false, active: id === 91, status: 'complete' });
    const state = {
        tabs: [native(91, 10, handoffRoute.sidebarUrl), native(50, 10, 'http://localhost/work'), native(51, 10, 'http://localhost/work-two'),
            native(52, 10, 'http://localhost/personal'), native(53, 10, source.url), native(54, 20, 'http://localhost/other-window')],
        sidebar: { id: 91, windowId: 10, url: handoffRoute.sidebarUrl, visibility: 'visible', focused: true },
        spaces: [{ id: 'work', bookmarkFolderId: 'a', spaceBookmarks: [51], temporaryTabs: [50, 54] },
            { id: 'personal', bookmarkFolderId: 'b', spaceBookmarks: [], temporaryTabs: [52] }],
        activeSpaces: { 10: 'work' },
        snapshot: { windowId: 10, activeSpaceId: 'work', favorites: [{ id: 'f', tabId: 53 }],
            spaces: [{ id: 'work', bookmarkFolderId: 'a', tabIds: [50, 51] },
                { id: 'personal', bookmarkFolderId: 'b', tabIds: [52] }], tabs: [] }
    };
    state.snapshot.tabs = state.tabs.filter(tab => tab.windowId === 10).map(tab => ({ ...tab,
        spaceId: [50,51].includes(tab.id) ? 'work' : tab.id === 52 ? 'personal' : null }));
    return state;
}
function handoffAfter(id = 50) {
    const value = handoffState();
    for (const tab of [...value.tabs, ...value.snapshot.tabs]) tab.active = tab.id === id;
    value.sidebar.visibility = 'hidden';
    value.sidebar.focused = false;
    return value;
}

test('already-selected Space is not a completed native handoff; exact before/after content activation is required', () => {
    const pre = handoffState();
    const before = captureOrdinaryFavoriteSpaceHandoff(pre, handoffRoute);
    assert.equal(before.activeSpaceId, 'work');
    assert.deepEqual(before.eligibleIds, [50, 51]);
    assert.throws(() => assertOrdinaryFavoriteSpaceHandoff(pre, handoffRoute, before));
    assert.equal(assertOrdinaryFavoriteSpaceHandoff(handoffAfter(), handoffRoute, before).nativeActiveId, 50);
    assert.equal(assertOrdinaryFavoriteSpaceHandoff(handoffAfter(51), handoffRoute, before).nativeActiveId, 51);
    pre.snapshot.activeSpaceId = 'personal'; pre.activeSpaces[10] = 'personal';
    assert.equal(assertOrdinaryFavoriteSpaceHandoff(handoffAfter(), handoffRoute, captureOrdinaryFavoriteSpaceHandoff(pre, handoffRoute)).nativeActiveId, 50);
});

for (const [description, mutate] of [
    ['inactive helper before Space input', s => { s.tabs[0].active = false; s.tabs[1].active = true; }],
    ['hidden helper before Space input', s => { s.sidebar.visibility = 'hidden'; }],
    ['unfocused helper before Space input', s => { s.sidebar.focused = false; }],
    ['wrong current helper identity', s => { s.sidebar.id = 999; }],
    ['wrong current helper window', s => { s.sidebar.windowId = 20; }],
    ['wrong helper URL', s => { s.sidebar.url = 'http://localhost/other'; }],
    ['missing canonical and authenticated folder identities', s => { delete s.spaces[0].bookmarkFolderId; delete s.snapshot.spaces[0].bookmarkFolderId; }],
    ['blank matching folder identities', s => { s.spaces[0].bookmarkFolderId = s.snapshot.spaces[0].bookmarkFolderId = ' '; }],
    ['duplicate native content ID', s => { s.tabs.push({ ...s.tabs[1] }); }],
    ['duplicate projected ID with different ownership', s => { s.snapshot.tabs.push({ ...s.snapshot.tabs[1], spaceId: 'personal' }); }]
]) test('native handoff refuses '+description, () => {
    const value = handoffState(); mutate(value);
    assert.throws(() => captureOrdinaryFavoriteSpaceHandoff(value, handoffRoute));
});

for (const [description, create] of [
    ['logical selection only (helper still native-active)', () => handoffAfter(91)],
    ['other Space content', () => handoffAfter(52)],
    ['global Favorite', () => handoffAfter(53)],
    ['global Favorite also listed as same-origin Space content', () => { const s = handoffAfter(); s.snapshot.favorites.push({ id: 'conflicting-global', tabId: 50 }); return s; }],
    ['other-window content', () => handoffAfter(54)],
    ['hidden state not reached', () => { const s = handoffAfter(); s.sidebar.visibility = 'visible'; return s; }],
    ['hidden helper still focused', () => { const s = handoffAfter(); s.sidebar.focused = true; return s; }],
    ['stale logical Space', () => { const s = handoffAfter(); s.snapshot.activeSpaceId = 'personal'; return s; }],
    ['stale session Space', () => { const s = handoffAfter(); s.activeSpaces[10] = 'personal'; return s; }],
    ['stale authenticated active ID', () => { const s = handoffAfter(); s.snapshot.tabs.find(t => t.id === 50).active = false; return s; }],
    ['native pinned destination', () => { const s = handoffAfter(); s.tabs.find(t => t.id === 50).pinned = true; return s; }],
    ['ambiguous canonical owner', () => { const s = handoffAfter(); s.spaces[1].temporaryTabs.push(50); return s; }],
    ['ambiguous authenticated owner', () => { const s = handoffAfter(); s.snapshot.spaces[1].tabIds.push(50); return s; }],
    ['native destination with no canonical membership', () => { const s = handoffAfter(); s.spaces[0].temporaryTabs = [54]; return s; }],
    ['native destination with no authenticated membership', () => { const s = handoffAfter(); s.snapshot.spaces[0].tabIds = [51]; return s; }],
    ['same Space folder id reassociation', () => { const s = handoffAfter(); s.spaces[0].bookmarkFolderId = s.snapshot.spaces[0].bookmarkFolderId = 'different'; return s; }],
    ['duplicate occurrence in stored same Space', () => { const s = handoffAfter(); s.spaces[0].spaceBookmarks.push(50); return s; }],
    ['duplicate occurrence in projected same Space', () => { const s = handoffAfter(); s.snapshot.spaces[0].tabIds.push(50); return s; }],
    ['destination navigating to non-content helper', () => { const s = handoffAfter(); s.tabs.find(t => t.id === 50).pendingUrl = `chrome-extension://${arcifyId}/startup-launcher.html`; return s; }],
    ['destination with a new loaded fixture URL under same ID', () => { const s = handoffAfter(); [s.tabs,s.snapshot.tabs].forEach(tabs => { tabs.find(t => t.id === 50).url = 'http://localhost/changed'; }); return s; }],
    ['fresh replacement not observed before input', () => {
        const s = handoffAfter(); [s.tabs, s.snapshot.tabs].forEach(tabs => { tabs.find(t => t.id === 50).id = 100; });
        s.spaces[0].temporaryTabs = [100,54]; s.snapshot.spaces[0].tabIds = [100,51]; return s;
    }]
]) test('native handoff refuses '+description, () => {
    const before = captureOrdinaryFavoriteSpaceHandoff(handoffState(), handoffRoute);
    assert.throws(() => assertOrdinaryFavoriteSpaceHandoff(create(), handoffRoute, before));
});

test('real Favorite fixture waits for native handoff before a single normal Favorite click', () => {
    const text = readFileSync(new URL('../../scripts/paired-chrome-ordinary-favorites.mjs', import.meta.url), 'utf8');
    const start = text.indexOf('for (const spaceId of [fixture.spaces.work, fixture.spaces.personal])');
    const end = text.indexOf('evidence.crossSpace.push(proof)', start);
    const loop = text.slice(start,end);
    assert(loop.includes('beforeHandoff = captureOrdinaryFavoriteSpaceHandoff(await readHandoff(), route)'));
    assert.match(loop, /beforeHandoff = captureOrdinaryFavoriteSpaceHandoff[\s\S]+await clickExactSpaceChip[\s\S]+await poll\(readHandoff,[\s\S]+assertOrdinaryFavoriteSpaceHandoff\(value, route, beforeHandoff\)[\s\S]+await clickFavorite\(favorite.id\)/);
    assert.equal(loop.match(/await clickExactSpaceChip/g).length, 1);
    assert.equal(loop.match(/await clickFavorite/g).length, 1);
    assert.match(loop, /assertOrdinaryFavoriteState\(value,/);
    assert.match(loop, /assert.deepEqual\(identities\(after.tabs\), identities\(before.tabs\)\)/);
    assert.doesNotMatch(loop,/bringToFront|setTimeout|chrome\.tabs\.update/);
});

test('fixture-origin eligibility rejects helper impersonation even in both membership stores', () => {
    for (const url of [`chrome-extension://${arcifyId}/startup-launcher.html`, handoffRoute.sidebarUrl,
        'about:blank', 'https://example.com/not-fixture', 'http://localhost.example.com/work']) {
        const pre = handoffState();
        [pre.tabs,pre.snapshot.tabs].forEach(tabs => { tabs.find(t => t.id === 50).url = url; });
        const before = captureOrdinaryFavoriteSpaceHandoff(pre, handoffRoute);
        assert.deepEqual(before.eligibleIds, [51]);
        const after = handoffAfter();
        [after.tabs,after.snapshot.tabs].forEach(tabs => { tabs.find(t => t.id === 50).url = url; });
        assert.throws(() => assertOrdinaryFavoriteSpaceHandoff(after, handoffRoute, before));
    }
});
