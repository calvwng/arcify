import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { assertTabMenuFixtureEnvironment, serveTabMenuFixture, assertTabMenuCancelled, assertTabMenuClosedTargetGone, assertTabMenuAlias,
    assertTabMenuSavedEdit, assertUseCurrentUrlMenuAccessibility, assertTabMenuMuted, assertTabMenuDuplicated, assertTabMenuPinRemoved, watchTabMenuInvalidation, readRenamedTabSearch, openFreshTabMenu } from '../../scripts/paired-chrome-tab-menu.mjs';

function aliasSearchHarness({ stale = false, query = 'nonce', twinChanged = false, timeOrigin = 42 } = {}) {
    let visible = false;
    const calls = [], rows = () => [{ type: 'open-tab', title: visible && !stale ? 'alias' : 'source' },
        { type: 'open-tab', title: twinChanged ? 'alias' : 'source' }];
    const page = {
        async evaluate(fn) { if (fn.name === 'readSpotlightRows') { calls.push('rows'); return rows(); } calls.push('document'); return timeOrigin; },
        async $eval(selector, read) { assert.equal(selector, '[data-testid="spotlight-input"]'); calls.push('query'); return read({ value: query }); }
    };
    return { page, calls, query: 'nonce', alias: 'alias', sourceTitle: 'source', documentTimeOrigin: 42,
        async ui(actual, label, action) { assert.equal(actual, page); calls.push('return'); visible = true; return action(); },
        async poll(read, accept) { const observed = await read(); assert(accept(observed)); return observed; } };
}
test('alias evidence returns to the same mounted query before polling deferred results without replacement search', async () => {
    const h = aliasSearchHarness(); await readRenamedTabSearch(h);
    assert.deepEqual(h.calls, ['return', 'rows', 'query', 'document']);
});
for (const [name, options] of Object.entries({ stale: { stale: true }, twinChanged: { twinChanged: true }, queryChanged: { query: 'other' }, reloaded: { timeOrigin: 43 } })) {
    test(`alias query evidence rejects ${name} after foregrounding`, async () => {
        const h = aliasSearchHarness(options); await assert.rejects(readRenamedTabSearch(h));
        assert.equal(h.calls[0], 'return'); assert.equal(h.calls.filter(call => call === 'return').length, 1);
    });
}
test('alias invalidation observer accepts only the exact paired window and authenticated worker with strict message shape', () => {
    let receive;
    const context = { performance: { timeOrigin: 42 }, document: { visibilityState: 'hidden' },
        chrome: { runtime: { id: 'spotlight', getURL: path => `chrome-extension://spotlight/${path}`, onMessage: { addListener(fn) { receive = fn; } } } } };
    const original = runInNewContext(`(${watchTabMenuInvalidation.toString()})({ windowId: 7, peerId: 'arcify' })`, context);
    const message = { action: 'spotlightArcifyResultsChanged', windowId: 7, peerId: 'arcify' }, sender = { id: 'spotlight' };
    for (const invalid of [{ id: 'wrong' }, { ...sender, tab: {} }, { ...sender, url: 'https://wrong.test/' }, { ...sender, origin: 'https://wrong.test' }]) receive(message, invalid);
    for (const invalid of [null, [], { ...message, windowId: 8 }, { ...message, peerId: 'wrong' }, { ...message, unexpected: true }]) receive(invalid, sender);
    assert.equal(context.__pairedTabMenuSearch.changes.length, 0);
    receive(message, { ...sender, url: 'chrome-extension://spotlight/background.js', origin: 'chrome-extension://spotlight' });
    assert.equal(context.__pairedTabMenuSearch.changes.length, 1);
    assert.equal(context.__pairedTabMenuSearch.changes[0].visibility, 'hidden');
    assert.equal(context.__pairedTabMenuSearch.documentTimeOrigin, original.documentTimeOrigin);
});

function sample() {
    const tab = (id, windowId, index, url, title) => ({ id, windowId, index, url, pendingUrl: null, title, pinned: false, incognito: false, active: false, groupId: -1, muted: false });
    const before = {
        tabs: [tab(11, 7, 0, 'http://fixture/ordinary', 'Same page'), tab(12, 7, 1, 'http://fixture/ordinary', 'Same page'), tab(21, 7, 2, 'http://fixture/pin', 'Native pin page'), tab(99, 8, 0, 'http://fixture/other', 'Other window')],
        bookmarks: [{ id: 'closed', parentId: 'folder', index: 1, title: 'Closed URL twin', url: 'http://fixture/pin' },
            { id: 'folder', parentId: 'root', index: 2, title: 'Folder' }, { id: 'other', parentId: 'other-root', index: 0, title: 'Unrelated', url: 'http://fixture/other' },
            { id: 'pin', parentId: 'folder', index: 0, title: 'Saved Pin', url: 'http://fixture/pin' }],
        spaces: [{ id: 'work', bookmarkFolderId: 'root', temporaryTabs: [11, 12], spaceBookmarks: [21] }, { id: 'other-space', bookmarkFolderId: 'other-root', temporaryTabs: [], spaceBookmarks: [99] }],
        aliases: { 21: { name: 'Obsolete pin alias' }, 99: { name: 'Keep independent alias' } },
        bindings: { 21: { bookmarkId: 'pin', pinnedUrl: 'http://fixture/pin' }, 99: { bookmarkId: 'other', pinnedUrl: 'http://fixture/other' } },
        favorites: [{ id: 'favorite', title: 'Unchanged Favorite', url: 'http://fixture/favorite', sourceBookmarkId: null }],
        activeSpaceId: 'work', pageStates: { 11: { url: 'http://fixture/ordinary', title: 'Same page', documentId: 'original-document', value: 'user-kept-input' }, 21: { url: 'http://fixture/pin', title: 'Native pin page', documentId: 'pin-document', value: 'pin-kept-input' } }
    };
    before.snapshot = { tabs: before.tabs.map(tab => ({ id: tab.id, title: tab.id === 21 ? 'Saved Pin' : tab.title, url: tab.url, spaceId: tab.windowId === 7 ? 'work' : 'other-space' })),
        bookmarks: before.bookmarks.filter(node => node.url).map(node => ({ id: node.id, title: node.title, url: node.url, spaceId: node.id === 'other' ? 'other-space' : 'work', tabId: node.id === 'pin' ? 21 : node.id === 'other' ? 99 : null })),
        spaces: [{ id: 'work', temporaryTabIds: [11, 12], pinnedTabIds: [21] }, { id: 'other-space', temporaryTabIds: [], pinnedTabIds: [99] }] };
    return { before, after: structuredClone(before) };
}
function aliasSample() { const f = sample(); f.request = { tabId: 11, twinId: 12, alias: 'Only this exact tab' }; f.after.aliases[11] = { name: f.request.alias, originalDomain: 'fixture' }; f.after.snapshot.tabs.find(tab => tab.id === 11).title = f.request.alias; return f; }
function editSample({ closed = false, field = 'url' } = {}) {
    const f = sample(); f.request = { bookmarkId: closed ? 'closed' : 'pin', field, value: field === 'url' ? 'http://fixture/edited' : 'Renamed pin', spaceId: 'work' };
    f.after.bookmarks.find(node => node.id === f.request.bookmarkId)[field] = f.request.value;
    f.after.snapshot.bookmarks.find(node => node.id === f.request.bookmarkId)[field] = f.request.value;
    if (!closed) { delete f.after.aliases[21]; if (field === 'url') { f.after.bindings[21].pinnedUrl = f.request.value; f.after.snapshot.tabs.find(tab => tab.id === 21).title = 'Native pin page'; } else f.after.snapshot.tabs.find(tab => tab.id === 21).title = f.request.value; }
    return f;
}
function duplicateSample() {
    const f = sample(); f.request = { sourceId: 11, windowId: 7, spaceId: 'work' };
    f.after.tabs.filter(tab => tab.windowId === 7 && tab.index > 0).forEach(tab => tab.index++);
    f.after.tabs.push({ ...f.before.tabs[0], id: 100, index: 1, active: true }); f.after.tabs.sort((a, b) => a.id - b.id);
    f.after.spaces[0].temporaryTabs.splice(1, 0, 100); f.after.snapshot.tabs.push({ ...f.before.snapshot.tabs[0], id: 100 }); f.after.snapshot.spaces[0].temporaryTabIds.splice(1, 0, 100);
    return f;
}
function removeSample() {
    const f = sample(); f.request = { bookmarkId: 'pin', tabId: 21, spaceId: 'work' };
    f.after.bookmarks = f.after.bookmarks.filter(node => node.id !== 'pin'); f.after.bookmarks.find(node => node.id === 'closed').index--;
    delete f.after.bindings[21]; delete f.after.aliases[21]; f.after.spaces[0].spaceBookmarks = []; f.after.spaces[0].temporaryTabs.push(21);
    f.after.snapshot.bookmarks = f.after.snapshot.bookmarks.filter(node => node.id !== 'pin'); return f;
}
const check = (validator, f) => validator(f.before, f.after, f.request);

for (const env of [{}, { CI: 'true' }, { GITHUB_ACTIONS: 'true' }, { CI: 'false', GITHUB_ACTIONS: 'true' }]) test(`real fixture rejects non-CI environment ${JSON.stringify(env)}`, () => assert.throws(() => assertTabMenuFixtureEnvironment(env, 1001)));
test('real fixture rejects root without weakening Chrome sandbox', () => assert.throws(() => assertTabMenuFixtureEnvironment({ CI: 'true', GITHUB_ACTIONS: 'true' }, 0)));
test('fixture import is browser-free and guarded ordinary CI is accepted', () => assertTabMenuFixtureEnvironment({ CI: 'true', GITHUB_ACTIONS: 'true' }, 1001));

test('source server route emits distinct response identities and a real user-input field', () => {
    const responses = []; const request = { url: '/tab-menu/0123456789abcdef0123456789abcdef/ordinary' };
    for (let i = 0; i < 2; i++) {
        let headers, body; const response = { writeHead(code, values) { assert.equal(code, 200); headers = values; }, end(value) { body = value; } };
        assert.equal(serveTabMenuFixture(request, response), true); assert.equal(headers['Cache-Control'], 'no-store'); assert.match(body, /id="page-state"/); assert.match(body, /default|Tab Menu ordinary/); responses.push(body.match(/data-document-id="([a-f0-9]{32})"/)[1]);
    }
    assert.notEqual(responses[0], responses[1]);
    assert.equal(serveTabMenuFixture({ url: '/unrelated' }, { writeHead() { assert.fail(); } }), false);
    assert.equal(serveTabMenuFixture({ url: '/tab-menu/not-a-nonce/ordinary' }, { writeHead() { assert.fail(); } }), false);
});

test('cancel comparison forbids mutation or loss of real page state', () => {
    const f = sample(); assertTabMenuCancelled(f.before, f.after);
    for (const field of ['tabs', 'bookmarks', 'spaces', 'bindings', 'aliases', 'favorites', 'activeSpaceId', 'pageStates']) {
        const after = structuredClone(f.after); after[field] = null; assert.throws(() => assertTabMenuCancelled(f.before, after), field);
    }
});

test('closed-tab stale baseline requires native, bridge, Space and metadata cleanup to settle', () => {
    const f = sample(), state = f.after;
    state.tabs = state.tabs.filter(tab => tab.id !== 12); state.snapshot.tabs = state.snapshot.tabs.filter(tab => tab.id !== 12); state.spaces[0].temporaryTabs = [11];
    assertTabMenuClosedTargetGone(state, 12);
    for (const mutate of [s => s.tabs.push(f.before.tabs[1]), s => s.snapshot.tabs.push(f.before.snapshot.tabs[1]), s => s.spaces[0].temporaryTabs.push(12), s => s.spaces[1].spaceBookmarks.push(12), s => s.aliases[12] = { name: 'stale' }, s => s.bindings[12] = { bookmarkId: 'stale' }]) {
        const changed = structuredClone(state); mutate(changed); assert.throws(() => assertTabMenuClosedTargetGone(changed, 12));
    }
});

test('alias proof requires exact ID and real bridge title while equal-URL twin stays separate', () => check(assertTabMenuAlias, aliasSample()));
for (const [name, mutate] of Object.entries({
    sourceUrl: f => f.after.tabs[0].url = 'http://changed', sourceTitle: f => f.after.tabs[0].title = 'Changed native title',
    browserIdentity: f => f.after.tabs[0].windowId = 8, sourceClosed: f => f.after.tabs.shift(), sourceReloaded: f => f.after.pageStates[11].documentId = 'new-document',
    lostInput: f => f.after.pageStates[11].value = 'untouched', sameUrlAliasCopied: f => f.after.aliases[12] = f.after.aliases[11],
    wrongAlias: f => f.after.aliases[11].name = 'Wrong', staleBridge: f => f.after.snapshot.tabs[0].title = 'Same page',
    twinBridgeChanged: f => f.after.snapshot.tabs[1].title = f.request.alias, favoritesChanged: f => f.after.favorites = [],
    unrelatedNameRemoved: f => delete f.after.aliases[99], bookmarkChanged: f => f.after.bookmarks[0].title = 'Unexpected'
})) test(`alias proof rejects ${name}`, () => { const f = aliasSample(); mutate(f); assert.throws(() => check(assertTabMenuAlias, f)); });

for (const closed of [false, true]) for (const field of ['title', 'url']) test(`${closed ? 'closed' : 'live'} ${field} edit proof preserves all unrelated identity and page state`, () => check(assertTabMenuSavedEdit, editSample({ closed, field })));
for (const [name, mutate] of Object.entries({
    newId: f => f.after.bookmarks.find(node => node.id === 'pin').id = 'replacement', movedFolder: f => f.after.bookmarks.find(node => node.id === 'pin').parentId = 'other-root',
    reordered: f => f.after.bookmarks.find(node => node.id === 'pin').index = 8, overwrittenTitle: f => f.after.bookmarks.find(node => node.id === 'pin').title = 'Lost name',
    equalUrlTwinChanged: f => f.after.bookmarks.find(node => node.id === 'closed').url = f.request.value,
    openPageNavigated: f => f.after.tabs.find(tab => tab.id === 21).url = f.request.value, pageReloaded: f => f.after.pageStates[21].documentId = 'new',
    stalePinnedTarget: f => f.after.bindings[21].pinnedUrl = 'http://fixture/pin', changedOtherBinding: f => f.after.bindings[99].bookmarkId = 'pin',
    obsoleteAlias: f => f.after.aliases[21] = { name: 'Old name' }, changedFavorite: f => f.after.favorites[0].url = f.request.value,
    staleSavedSnapshot: f => f.after.snapshot.bookmarks.find(node => node.id === 'pin').url = 'http://fixture/pin',
    snapshotTitleCorrupt: f => f.after.snapshot.bookmarks.find(node => node.id === 'pin').title = 'Wrong projected title',
    duplicateBridgeSavedRow: f => f.after.snapshot.bookmarks.push({ ...f.after.snapshot.bookmarks.find(node => node.id === 'pin') }),
    changedLiveBinding: f => f.after.snapshot.bookmarks.find(node => node.id === 'pin').tabId = 12, switchedSpace: f => f.after.activeSpaceId = 'other-space'
})) test(`saved-edit proof rejects ${name}`, () => { const f = editSample(); mutate(f); assert.throws(() => check(assertTabMenuSavedEdit, f)); });
test('saved title proof rejects stale projected live title at saved URL', () => { const f = editSample({ field: 'title' }); f.after.snapshot.tabs.find(tab => tab.id === 21).title = 'Old'; assert.throws(() => check(assertTabMenuSavedEdit, f)); });

test('mute proof allows only the requested live bit', () => { const f = sample(); f.after.tabs[0].muted = true; assertTabMenuMuted(f.before, f.after, { tabId: 11, muted: true }); f.after.tabs[1].muted = true; assert.throws(() => assertTabMenuMuted(f.before, f.after, { tabId: 11, muted: true })); });
test('mute proof rejects source navigation, alias changes and lost page state', () => {
    for (const mutate of [f => f.after.tabs[0].url = 'http://changed', f => f.after.aliases[11] = { name: 'Changed' }, f => f.after.pageStates[11].value = 'lost']) {
        const f = sample(); f.after.tabs[0].muted = true; mutate(f); assert.throws(() => assertTabMenuMuted(f.before, f.after, { tabId: 11, muted: true }));
    }
});

test('duplicate proof accepts one new ordinary identity in canonical source-adjacent Today order', () => assert.equal(check(assertTabMenuDuplicated, duplicateSample()), 100));
for (const [name, mutate] of Object.entries({
    duplicateTwice: f => f.after.tabs.push({ ...f.after.tabs.at(-1), id: 101 }), sourceClosed: f => f.after.tabs = f.after.tabs.filter(tab => tab.id !== 11),
    wrongTwinDuplicated: f => f.after.tabs.at(-1).index = f.before.tabs[1].index + 1,
    duplicateInactive: f => f.after.tabs.at(-1).active = false, otherSourceActivated: f => f.after.tabs[0].active = true,
    wrongWindow: f => f.after.tabs.at(-1).windowId = 8, nativePinned: f => f.after.tabs.at(-1).pinned = true, privateTab: f => f.after.tabs.at(-1).incognito = true,
    wrongPage: f => f.after.tabs.at(-1).url = 'http://wrong', sourceMoved: f => f.after.tabs[0].windowId = 8,
    existingNativeOrderChanged: f => { f.after.tabs[0].index = 2; f.after.tabs[1].index = 0; }, otherWindowActivated: f => f.after.tabs.find(tab => tab.id === 99).active = true,
    copiedAlias: f => f.after.aliases[100] = { name: 'Copy' }, copiedBinding: f => f.after.bindings[100] = { bookmarkId: 'pin' },
    wrongTodayOrder: f => f.after.spaces[0].temporaryTabs = [11, 12, 100], lostOtherSpace: f => f.after.spaces.pop(),
    pinMembership: f => f.after.spaces[0].spaceBookmarks.push(100), wrongBridgeOwner: f => f.after.snapshot.tabs.at(-1).spaceId = 'other-space',
    bridgeMissingToday: f => f.after.snapshot.spaces[0].temporaryTabIds = [11, 12], sourceReloaded: f => f.after.pageStates[11].documentId = 'new',
    sourceBookmarkDeleted: f => f.after.bookmarks.pop()
})) test(`duplicate proof rejects ${name}`, () => { const f = duplicateSample(); mutate(f); assert.throws(() => check(assertTabMenuDuplicated, f)); });

test('Remove Pin proof retains live page and exact sibling while detaching saved membership', () => check(assertTabMenuPinRemoved, removeSample()));
for (const [name, mutate] of Object.entries({
    closedLivePage: f => f.after.tabs = f.after.tabs.filter(tab => tab.id !== 21), sourceReloaded: f => f.after.pageStates[21].documentId = 'new',
    removedTwin: f => f.after.bookmarks = f.after.bookmarks.filter(node => node.id !== 'closed'), staleSiblingIndex: f => f.after.bookmarks.find(node => node.id === 'closed').index = 1,
    staleBinding: f => f.after.bindings[21] = f.before.bindings[21], erasedOtherBinding: f => delete f.after.bindings[99],
    staleAlias: f => f.after.aliases[21] = { name: 'Old' }, stillPinned: f => f.after.spaces[0].spaceBookmarks = [21],
    missingToday: f => f.after.spaces[0].temporaryTabs = [11, 12], favoriteRemoved: f => f.after.favorites = [],
    snapshotStillSaved: f => f.after.snapshot.bookmarks.push(f.before.snapshot.bookmarks.find(node => node.id === 'pin'))
})) test(`Remove Pin proof rejects ${name}`, () => { const f = removeSample(); mutate(f); assert.throws(() => check(assertTabMenuPinRemoved, f)); });

test('fixture uses real UI transport, required screenshots, existing cleanup, no product message bypass or launch', async () => {
    const source = (await readFile(new URL('../../scripts/paired-chrome-tab-menu.mjs', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
    assert.match(source, /assertTabMenuFixtureEnvironment\(\);/); assert.match(source, /finishBookmarkFixture\(/);
    assert.match(source, /screenshot\(sidebar\.page, label, true\)/); assert.match(source, /captureVisibleFailurePage/);
    assert.match(source, /element\.click\(\{ button: 'right' \}\)/); assert.match(source, /openFreshTabMenu\(\{ page: sidebar\.page, selector, menuSelector: '#tab-context-menu'/); assert.match(source, /openFreshTabMenu\(\{ page: sidebar\.page, selector, menuSelector,/); assert.match(source, /replaceInputText/); assert.match(source, /input\.press\('KeyV'\)/);
    assert.doesNotMatch(source, /navigator\.clipboard\.read|overridePermissions|--no-sandbox|\.launch\(|dispatchEvent\(|\.value\s*=(?!=)|type:\s*['"]tabMenuAction['"]/);
});

// This is the locked Puppeteer scroll failure from the hosted run: no mouse
// dispatch occurred. A fresh handle may be acquired for the same exact target.
function detachedMenuRowError() {
    const error = new Error('Node is detached from document');
    error.stack = 'Error: Node is detached from document\n' +
        '    at CdpElementHandle.assertConnectedElement (file:///fixture/node_modules/puppeteer-core/lib/puppeteer/api/ElementHandle.js:1314:23)\n' +
        '    at async CdpElementHandle.scrollIntoView (file:///fixture/node_modules/puppeteer-core/lib/puppeteer/cdp/ElementHandle.js:106:13)\n' +
        '    at async CdpElementHandle.<anonymous> (file:///fixture/node_modules/puppeteer-core/lib/puppeteer/api/ElementHandle.js:119:20)\n' +
        '    at async CdpElementHandle.scrollIntoViewIfNeeded (file:///fixture/node_modules/puppeteer-core/lib/puppeteer/api/ElementHandle.js:1326:13)\n' +
        '    at async CdpElementHandle.click (file:///fixture/node_modules/puppeteer-core/lib/puppeteer/api/ElementHandle.js:722:13)';
    return error;
}
function menuInputHarness({ failures = [], menuError, lookupError, recordError, selector = '.space.active .tab[data-tab-id="275"]', menuSelector = '#tab-context-menu' } = {}) {
    const calls = [], records = [];
    let acquired = 0, dispatched = 0, disposed = 0, postconditions = 0;
    const page = {
        async waitForSelector(actual, options) {
            calls.push({ selector: actual, ...options });
            if (actual === menuSelector) {
                postconditions++;
                assert.equal(dispatched, 1, 'Menu readiness is checked only after one successful genuine input.');
                if (menuError) throw menuError;
                return {};
            }
            assert.equal(actual, selector); assert.equal(options.visible, true);
            assert(options.timeout > 0 && options.timeout <= 20_000);
            if (lookupError) throw lookupError;
            const index = acquired++;
            return {
                async click(options) {
                    assert.deepEqual(options, { button: 'right' });
                    if (failures[index]) throw failures[index];
                    dispatched++;
                },
                async dispose() { disposed++; }
            };
        }
    };
    return { page, selector, menuSelector, calls, records,
        record: async observation => { records.push(observation); if (recordError) throw recordError; },
        counts: () => ({ acquired, dispatched, disposed, postconditions }) };
}
for (const [label, selector, menuSelector] of [
    ['ordinary row', '.space.active .tab[data-tab-id="275"]', '#tab-context-menu'],
    ['saved folder', '.space.active .folder[data-bookmark-id="102"] > .folder-header', '#folder-context-menu']
]) test(`context opening reacquires a detached ${label} before one exact right-click`, async () => {
    const h = menuInputHarness({ failures: [detachedMenuRowError()], selector, menuSelector });
    await openFreshTabMenu(h);
    assert.deepEqual(h.counts(), { acquired: 2, dispatched: 1, disposed: 2, postconditions: 1 });
    assert.deepEqual(h.calls.map(call => call.selector), [selector, selector, menuSelector]);
    assert.deepEqual(h.records.map(item => [item.attempt, item.status]), [[1, 'detached-before-input'], [2, 'clicked']]);
});
test('successful context opening uses exactly one real right-click and disposes its handle', async () => {
    const h = menuInputHarness(); await openFreshTabMenu(h);
    assert.deepEqual(h.counts(), { acquired: 1, dispatched: 1, disposed: 1, postconditions: 1 });
    assert.deepEqual(h.records, [{ attempt: 1, status: 'clicked' }]);
});
test('context opening stops after three pre-input detachments without dispatching input', async () => {
    const failures = Array.from({ length: 3 }, detachedMenuRowError), h = menuInputHarness({ failures });
    await assert.rejects(openFreshTabMenu(h), error => error === failures[2]);
    assert.deepEqual(h.counts(), { acquired: 3, dispatched: 0, disposed: 3, postconditions: 0 });
});
for (const [label, error] of [
    ['uncertain mouse dispatch', Object.assign(detachedMenuRowError(), { stack: detachedMenuRowError().stack + '\n    at async CdpMouse.click (file:///fixture/node_modules/puppeteer-core/lib/puppeteer/cdp/Input.js:300:17)' })],
    ['unrecognized detachment', new Error('Node is detached from document')],
    ['arbitrary transport failure', new Error('Protocol error: target closed')]
]) test(`context opening never retries ${label}`, async () => {
    const h = menuInputHarness({ failures: [error] });
    await assert.rejects(openFreshTabMenu(h), actual => actual === error);
    assert.deepEqual(h.counts(), { acquired: 1, dispatched: 0, disposed: 1, postconditions: 0 });
    assert.deepEqual(h.records, []);
});
test('a missing menu after successful input fails without replaying the right-click', async () => {
    const menuError = new Error('Waiting for visible context menu timed out'), h = menuInputHarness({ menuError });
    await assert.rejects(openFreshTabMenu(h), error => error === menuError);
    assert.deepEqual(h.counts(), { acquired: 1, dispatched: 1, disposed: 1, postconditions: 1 });
    assert.equal(h.records.length, 1);
});
test('failed input checkpoint persistence never repeats a completed context opening', async () => {
    const recordError = new Error('Checkpoint write failed'), h = menuInputHarness({ recordError });
    await assert.rejects(openFreshTabMenu(h), error => error === recordError);
    assert.deepEqual(h.counts(), { acquired: 1, dispatched: 1, disposed: 1, postconditions: 0 });
});
test('missing exact context target fails without a broader lookup or mouse input', async () => {
    const lookupError = new Error('Exact selector not found'), h = menuInputHarness({ lookupError });
    await assert.rejects(openFreshTabMenu(h), error => error === lookupError);
    assert.deepEqual(h.counts(), { acquired: 0, dispatched: 0, disposed: 0, postconditions: 0 });
    assert.equal(h.calls.length, 1);
});

test('passive duplicate observer preserves refusal and success-then-refresh history and tears down all listeners', async () => {
    const { installTabMenuDuplicateObservation, readTabMenuDuplicateObservation, stopTabMenuDuplicateObservation } = await import('../../scripts/paired-chrome-tab-menu.mjs');
    const status = { textContent: '' }, notice = { hidden: true }, listeners = new Map(), native = () => ({ listeners: new Set(), addListener(fn) { this.listeners.add(fn); }, removeListener(fn) { this.listeners.delete(fn); } });
    const created = native(), changed = native(); let observer;
    const context = { structuredClone, performance: { now: () => 1 }, chrome: { tabs: { onCreated: created }, storage: { onChanged: changed } },
        document: { getElementById: id => id === 'favoritesDropStatus' ? status : notice, addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: type => listeners.delete(type) },
        MutationObserver: class { constructor(fn) { this.callback = fn; observer = this; } observe() {} disconnect() { this.disconnected = true; } takeRecords() { return []; } } };
    const install = runInNewContext(`(${installTabMenuDuplicateObservation.toString()})`, context);
    const read = runInNewContext(`(${readTabMenuDuplicateObservation.toString()})`, context);
    const stop = runInNewContext(`(${stopTabMenuDuplicateObservation.toString()})`, context);
    install(); const old = observer; install(); assert(old.disconnected); assert.equal(created.listeners.size, 1); assert.equal(changed.listeners.size, 1);
    const mutations = [];
    for (const text of ['The duplicate was created, but its Space assignment could not be confirmed.', 'Tab duplicated in this Space.', 'The sidebar could not refresh. Reload it before trying again.']) {
        status.textContent = text; notice.hidden = false;
        mutations.push({ type: 'childList', target: status, addedNodes: [{ textContent: text }] });
    }
    observer.callback(mutations); // Multiple writes in one delivery must not collapse to the final toast.
    listeners.get('click')({ isTrusted: true, target: { closest: selector => selector === '#tab-context-menu [data-action="duplicate"]' ? {} : null } });
    created.listeners.forEach(fn => fn({ id: 77 })); changed.listeners.forEach(fn => fn({ spaces: { oldValue: [], newValue: [{ id: 's' }] } }, 'local'));
    const result = read(); assert.equal(result.events.filter(e => e.type === 'duplicate-click' && e.trusted).length, 1);
    assert.deepEqual(Array.from(result.events.filter(e => e.type === 'status-write'), e => e.text), ['The duplicate was created, but its Space assignment could not be confirmed.', 'Tab duplicated in this Space.', 'The sidebar could not refresh. Reload it before trying again.']);
    assert(result.events.some(e => e.type === 'tabs.onCreated')); assert(result.events.some(e => e.type === 'storage'));
    stop(); stop(); assert(observer.disconnected); assert.equal(created.listeners.size, 0); assert.equal(changed.listeners.size, 0); assert.equal(listeners.size, 0);
});

test('duplicate diagnostics retain original oracle error without normalizing order', async () => {
    const { observeTabMenuDuplicateAssertion } = await import('../../scripts/paired-chrome-tab-menu.mjs');
    const result = observeTabMenuDuplicateAssertion({}, {}, {});
    assert.equal(result.passed, false); assert(result.assertion.message); assert(result.assertion.stack);
    assert(Object.hasOwn(result.assertion, 'expected')); assert(Object.hasOwn(result.assertion, 'actual'));
});

test('duplicate baseline precedes single click and diagnostics/teardown precede fixture cleanup', async () => {
    const source = (await readFile(new URL('../../scripts/paired-chrome-tab-menu.mjs', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
    assert(source.indexOf("checkpoint('duplicate-before-input'") < source.indexOf("await item('duplicate')"));
    assert.equal((source.match(/await item\('duplicate'\)/g) || []).length, 1);
    assert.match(source, /duplicateDiagnostic.last = \{ state: structuredClone\(value\), result \}/);
    assert.match(source, /checkpoint\('duplicate-observed-before-cleanup'/);
    assert.match(source, /evaluate\(stopTabMenuDuplicateObservation\)/);
    assert.match(source, /\], primaryError, event => checkpoint\(event.phase, \{ errors: event.errors \}\)\)/);
});

test('duplicate observation failure and teardown failure preserve original error and prior checkpoints', async () => {
    const { finishBookmarkFixture } = await import('../../scripts/paired-chrome-bookmark-selection.mjs');
    const source = (await readFile(new URL('../../scripts/paired-chrome-tab-menu.mjs', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
    const start = source.indexOf('            await finishBookmarkFixture([', source.indexOf('const duplicateDiagnostic'));
    const end = source.indexOf('\n        }\n        await ui(sidebar.page', start);
    assert(start > 0 && end > start);
    for (const failure of ['read', 'stop']) {
        const original = new Error('original order mismatch'), records = [{ phase: 'duplicate-before-input', before: { exact: true } }], calls = [];
        const diagnostic = { error: { message: original.message }, last: { result: { passed: false, assertion: { expected: [1, 2], actual: [2, 1] } } } };
        await runInNewContext(`(async () => { ${source.slice(start, end)} })()`, {
            finishBookmarkFixture, duplicateError: original, duplicateDiagnostic: diagnostic,
            readTabMenuDuplicateObservation: function readObservation() {}, stopTabMenuDuplicateObservation: function stopObservation() {},
            sidebar: { page: { evaluate: async fn => { calls.push(fn.name); if ((failure === 'read' && fn.name === 'readObservation') || (failure === 'stop' && fn.name === 'stopObservation')) throw new Error(`${failure} failed`); return { events: [] }; } } },
            checkpoint: async (phase, detail) => { records.push({ phase, ...structuredClone(detail) }); }
        });
        assert.deepEqual(calls, ['readObservation', 'stopObservation']);
        assert.equal(original.message, 'original order mismatch'); assert.deepEqual(original.cleanupErrors, [`${failure} failed`]);
        assert.equal(records[0].before.exact, true);
        const retained = records.find(record => record.phase === 'duplicate-observed-before-cleanup');
        assert.equal(retained.error.message, original.message);
        assert.deepEqual(retained.last.result.assertion, { expected: [1, 2], actual: [2, 1] });
        if (failure === 'read') assert.equal(retained.observationError.message, 'read failed');
        assert.deepEqual(diagnostic.last.result.assertion, { expected: [1, 2], actual: [2, 1] });
        assert.equal(records.at(-1).phase, 'duplicate-observer-cleanup-failed');
    }
});


test('keyboard current-URL AX receipt retains strict scalar assertions without native handle functions', () => {
    const native = { role: 'menuitem', name: 'Use Current URL for Pin', elementHandle: async () => null };
    assert.throws(() => structuredClone(native), { name: 'DataCloneError' });
    assert.deepEqual(structuredClone(assertUseCurrentUrlMenuAccessibility(native)), { role: 'menuitem', name: 'Use Current URL for Pin', disabled: null });
    assert.deepEqual(assertUseCurrentUrlMenuAccessibility({ ...native, disabled: false }), { role: 'menuitem', name: 'Use Current URL for Pin', disabled: false });
    for (const wrong of [null, { ...native, role: 'button' }, { ...native, name: 'Edit Pinned URL' }, { ...native, disabled: true }]) {
        assert.throws(() => assertUseCurrentUrlMenuAccessibility(wrong));
    }
});

test('genuine clipboard reads distinguish saved, live and closed results before the live URL becomes the saved URL', async () => {
    const source = await readFile(new URL('../../scripts/paired-chrome-tab-menu.mjs', import.meta.url), 'utf8');
    const at = source.indexOf('const copyCases = ['), end = source.indexOf('const beforeUseCurrent = await read();', at);
    assert(at >= 0 && end > at);
    const scope = source.slice(at, end);
    let cursor = 0;
    for (const line of [
        "'copyLink', `${base}/ordinary`, 'ordinary-seed'",
        "'copySavedUrl', `${base}/edited`, 'live-saved'",
        "'copyLink', `${base}/away`, 'live-current'",
        "'copyLink', `${base}/edited`, 'closed-saved'",
        'assert.equal(findBookmark(beforeCopy, seeded.live.id).url, `${base}/edited`)',
        'assert.equal(findBookmark(beforeCopy, seeded.closed.id).url, `${base}/edited`)',
        'assert.equal(findTab(beforeCopy, pinTabId).url, `${base}/away`)',
        'assert.notEqual(clipboardProof.at(-1).expected, expected)',
        'await item(action)', "await input.press('KeyV')",
        'assert.equal(await input.evaluate(node => node.value), expected)',
        'assertTabMenuCancelled(beforeCopy, afterCopy)', "await checkpoint('clipboard'"
    ]) {
        const index = scope.indexOf(line, cursor);
        assert(index >= cursor, 'Missing or out-of-order proof: ' + line);
        cursor = index + line.length;
    }
    assert(!/clipboard\.read|overridePermissions|dispatchEvent\(/.test(scope));
});
