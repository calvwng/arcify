import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './today-recovery-fixture.js';
import { runTabMenuAction, registerTabMenuMessages } from '../../tab-menu-actions.js';
import { Utils } from '../../utils.js';
import { initializeDurableLayout, sealDurableLayout, DURABLE_LAYOUT_KEY } from '../../durable-today-layout.js';

const currentUrl = 'https://away.test/live-form?keep=yes#editing';
const savedUrl = 'https://Saved.test:443/original%2Fpage?q=preserve%20me#section';
const copyId = 6;

function event() {
    const listeners = new Set();
    return {
        addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
        emit(...args) { for (const fn of [...listeners]) fn(...args); },
        size: () => listeners.size
    };
}

// Use the real store state/queue, with a nested saved bookmark, active unrelated
// Today tab, exact same-URL twin in the same window, and another copy of the
// selected saved pin in a different normal window. Only native APIs are mocked.
function setup({ legacy = false } = {}) {
    const f = fixture(), store = f.store;
    Utils._pinnedStateChain = Promise.resolve();
    const source = f.tabs.find(t => t.id === copyId), bookmark = f.nodes.find(n => n.id === 'pin');
    const nested = { id: 'nested', parentId: 'source-root', title: 'Nested' };
    const inner = { id: 'inner', parentId: 'nested', title: 'Inner' };
    const twin = { id: 'twin', parentId: 'inner', title: 'Same saved URL, different pin', url: savedUrl };
    bookmark.parentId = inner.id;
    f.nodes.push(nested, inner, twin);
    for (const tab of f.tabs) Object.assign(tab, { incognito: false, status: 'complete' });
    const twinTab = f.tabs.find(t => t.id === 3), otherWindowCopy = f.tabs.find(t => t.id === 9);
    for (const tab of [twinTab, otherWindowCopy]) {
        store.spaces[0].temporaryTabs = store.spaces[0].temporaryTabs.filter(id => id !== tab.id);
        store.spaces[0].spaceBookmarks.push(tab.id);
    }
    Object.assign(f.local, { spaces: structuredClone(store.spaces) });
    source.url = twinTab.url = otherWindowCopy.url = f.tabs.find(t => t.id === 1).url = currentUrl;
    f.local.pinnedTabStatesById = {
        [copyId]: { bookmarkId: bookmark.id, pinnedUrl: savedUrl },
        3: { bookmarkId: twin.id, pinnedUrl: savedUrl },
        9: { bookmarkId: bookmark.id, pinnedUrl: savedUrl }
    };
    bookmark.url = savedUrl;

    const events = [];
    for (const [space, names] of [
        [chrome.tabs, ['onCreated', 'onRemoved', 'onUpdated', 'onActivated', 'onReplaced', 'onMoved', 'onAttached', 'onDetached']],
        [chrome.bookmarks, ['onCreated', 'onMoved', 'onRemoved', 'onChanged', 'onChildrenReordered', 'onImportBegan', 'onImportEnded']],
        [chrome.windows, ['onRemoved', 'onCreated', 'onFocusChanged']],
        [chrome.storage, ['onChanged']]
    ]) for (const name of names) events.push(space[name] = event());

    const deny = name => () => { f.effects.push(['unexpected', name]); throw new Error('Copy must not perform ' + name); };
    for (const [space, names] of [
        [chrome.tabs, ['create', 'update', 'remove', 'move', 'duplicate', 'group', 'ungroup']],
        [chrome.bookmarks, ['create', 'update', 'remove', 'removeTree', 'move']],
        [chrome.windows, ['create', 'update', 'remove']],
        [chrome.tabGroups, ['update', 'move']],
        [chrome.storage.local, ['remove', 'clear']],
        [chrome.storage.session, ['remove', 'clear']],
        [chrome.storage.sync, ['remove', 'clear']]
    ]) for (const name of names) space[name] = deny(name);
    for (const name of ['persist', 'restoreDurableLayout', 'stageExplicitToday']) store[name] = deny(name);
    if (!legacy) for (const name of ['run', 'initialize', 'observeTab', 'forgetTransientOwnership']) store[name] = deny(name);

    // Hooks after the immutable native clone model a change between snapshot
    // and delivery. Event delivery is independent, just as in Chromium.
    const readTab = tabId => {
        const tab = f.tabs.find(t => t.id === tabId);
        if (!tab) throw new Error('The requested tab was closed');
        return structuredClone(tab);
    };
    chrome.tabs.get = async id => {
        await f.hooks.beforeTab?.(id);
        const snapshot = readTab(id);
        await f.hooks.afterTab?.(id);
        return snapshot;
    };
    const query = chrome.tabs.query;
    chrome.tabs.query = async filter => {
        const snapshot = await query(filter);
        await f.hooks.afterQuery?.(filter, snapshot);
        return snapshot;
    };
    const readLocal = chrome.storage.local.get;
    chrome.storage.local.get = async keys => {
        const snapshot = await readLocal(keys);
        await f.hooks.afterLocal?.(keys);
        return snapshot;
    };
    const bookmarksGet = chrome.bookmarks.get;
    chrome.bookmarks.get = async id => {
        const snapshot = await bookmarksGet(id);
        await f.hooks.afterBookmark?.(id);
        return snapshot;
    };
    chrome.bookmarks.getChildren = async id => {
        await f.hooks.beforeChildren?.(id);
        const snapshot = structuredClone(f.nodes.filter(n => n.parentId === id));
        await f.hooks.afterChildren?.(id);
        return snapshot;
    };
    const target = { windowId: 10, spaceId: 'source', bookmarkFolderId: 'source-root', tabId: copyId, bookmarkId: bookmark.id, parentId: inner.id };
    const request = { ...target, action: 'copySavedUrl', expected: { currentUrl, savedUrl } };
    const run = (changes = {}) => runTabMenuAction(store, { ...request, ...changes });
    const snapshot = () => structuredClone({
        tabs: f.tabs, bookmarks: f.nodes, groups: f.groups, local: f.local, session: f.session, sync: f.sync,
        spaces: store.spaces, active: store.active, pendingCreations: store.pendingCreations,
        restoreQueue: store.restoreQueue, savedWindows: store.savedWindows, recoveryCandidates: store.recoveryCandidates,
        snapshotByTab: store.snapshotByTab, layoutPending: store.layoutPending, durableLayout: store.durableLayout,
        explicitToday: store.explicitToday
    });
    const cleanup = () => {
        assert.deepEqual(f.effects, [], 'Read-only action must perform no storage/bookmark/native/membership writes');
        assert(events.every(e => e.size() === 0), 'Event observation must release all its listeners');
    };
    return { ...f, source, bookmark, nested, inner, twin, request, run, snapshot, cleanup };
}

async function rejectWithoutChanges(f, changes = {}) {
    const before = f.snapshot();
    await assert.rejects(f.run(changes));
    assert.deepEqual(f.snapshot(), before);
    f.cleanup();
}

test('copies the exact saved spelling, query and fragment from the clicked live pin; does not copy active page or write anything', async () => {
    const f = setup(), before = f.snapshot();
    assert.equal(f.source.active, false);
    assert.deepEqual(await f.run(), { url: savedUrl });
    assert.deepEqual(f.snapshot(), before);
    f.cleanup();
});

test('a genuine unresolved durable and legacy Today history does not block or get touched by a read-only copy', async () => {
    const f = setup(), old = {
        id: 'unresolved-old-window', signature: [{ index: 0, url: 'https://history.test/missing', pinned: false }],
        placements: [{ index: 0, spaceId: 'target', bookmarkFolderId: 'target-root', order: 0 }],
        binding: null, overrides: []
    };
    f.local[DURABLE_LAYOUT_KEY] = await sealDurableLayout(1, [old]);
    await initializeDurableLayout(f.store, f.local, f.tabs);
    assert(f.store.layoutPending.has(old.id));
    f.store.restoreQueue = [{ tabId: 701, tabIndex: 0, windowKey: 'old', spaceId: 'target',
        section: 'temporaryTabs', url: old.signature[0].url, order: 0 }];
    f.store.savedWindows = [{ key: 'old', tabs: [...old.signature] }];
    f.effects.length = 0;
    const before = f.snapshot();
    assert.deepEqual(await f.run(), { url: savedUrl });
    assert.deepEqual(f.snapshot(), before);
    f.cleanup();
});

for (const [name, change] of Object.entries({
    closed: f => { f.tabs.splice(f.tabs.indexOf(f.source), 1); },
    movedWindow: f => { f.source.windowId = 20; },
    wrongParent: f => { f.request.parentId = 'nested'; },
    movedPin: f => { f.bookmark.parentId = 'nested'; },
    movedAncestor: f => { f.nested.parentId = 'bar'; },
    movedSpace: f => {
        f.store.spaces[0].spaceBookmarks = f.store.spaces[0].spaceBookmarks.filter(id => id !== copyId);
        f.store.spaces[1].spaceBookmarks.push(copyId);
    },
    switchedSpace: f => { f.store.active[10] = 'target'; },
    duplicateMembership: f => { f.store.spaces[1].temporaryTabs.push(copyId); },
    ordinaryToday: f => { delete f.request.bookmarkId; delete f.request.parentId; f.request.tabId = 1; },
    closedSavedRow: f => { delete f.request.tabId; },
    absentBinding: f => { delete f.local.pinnedTabStatesById[copyId]; },
    twinBinding: f => { f.local.pinnedTabStatesById[copyId].bookmarkId = f.twin.id; },
    staleSavedBinding: f => { f.local.pinnedTabStatesById[copyId].pinnedUrl = 'https://changed.test/'; },
    bookmarkDeleted: f => { f.nodes.splice(f.nodes.indexOf(f.bookmark), 1); },
    globalFavorite: f => { f.globals.add(copyId); },
    nativePin: f => { f.source.pinned = true; },
    nativeSplit: f => { f.source.splitViewId = 87; },
    incognitoTab: f => { f.source.incognito = true; },
    incognitoWindow: f => { f.hooks.windowAttrs = { incognito: true }; },
    popupWindow: f => { f.hooks.windowAttrs = { type: 'popup' }; },
    transientTab: f => { f.store.isTransientTab = tab => (typeof tab === 'object' ? tab.id : tab) === copyId; },
    transientWindow: f => { f.store.isTransientWindow = id => id === 10; },
    loading: f => { f.source.status = 'loading'; },
    noStatus: f => { delete f.source.status; },
    pending: f => { f.source.pendingUrl = 'https://other.test/next'; },
    discarded: f => { f.source.discarded = true; },
    coldStore: f => { f.store.initialized = false; }
})) test(`saved URL is unavailable for ${name}`, async () => {
    const f = setup();
    change(f);
    await rejectWithoutChanges(f);
});

for (const expected of [undefined, null, [], {}, { currentUrl }, { savedUrl }, { currentUrl: savedUrl, savedUrl: currentUrl },
    { currentUrl, savedUrl, extra: true }, { currentUrl: currentUrl + '#changed', savedUrl }, { currentUrl, savedUrl: savedUrl.replace('#section', '#new') }])
    test(`requires an exact two-address snapshot ${JSON.stringify(expected)}`, async () => {
        await rejectWithoutChanges(setup(), { expected });
    });

test('query and fragment differences alone do not make a current pin away, including normalized scheme/host/port', async () => {
    const f = setup();
    f.source.url = 'https://saved.test/original%2Fpage?q=other#other';
    await rejectWithoutChanges(f, { expected: { currentUrl: f.source.url, savedUrl } });
});

for (const which of ['currentUrl', 'savedUrl']) for (const url of [
    'javascript:alert(1)', 'data:text/plain,example', 'file:///tmp/synthetic.txt', 'chrome://settings/',
    'chrome-extension://test/saved-split.html#synthetic', 'https://user:pass@example.test/', 'https:missing-slashes.test/',
    ' https://whitespace.test/', 'https://bad.test/a b', 'https://bad.test/line\nbreak', 'not a valid URL', 'https://large.test/' + 'x'.repeat(16384)
]) test(`refuses ineligible ${which} ${url.slice(0, 80)}`, async () => {
    const f = setup();
    if (which === 'currentUrl') f.source.url = url;
    else {
        f.bookmark.url = url;
        f.local.pinnedTabStatesById[copyId].pinnedUrl = url;
    }
    await rejectWithoutChanges(f, { expected: { currentUrl, savedUrl, [which]: url } });
});

const once = fn => {
    let called = false;
    return {
        run(...args) { if (!called) { called = true; fn(...args); } },
        assertCalled() { assert(called, 'The intended native read boundary must actually be reached'); }
    };
};

function duringSourceSnapshot(f, fn) {
    const hook = once(fn);
    f.hooks.afterTab = id => { if (id === copyId) hook.run(); };
    f.hooks.afterQuery = (_filter, tabs) => { if (tabs.some(t => t.id === copyId)) hook.run(); };
    return hook;
}

const emitBinding = (f, binding) => {
    const oldValue = structuredClone(f.local.pinnedTabStatesById);
    f.local.pinnedTabStatesById[copyId] = structuredClone(binding);
    chrome.storage.onChanged.emit({ pinnedTabStatesById: {
        oldValue, newValue: structuredClone(f.local.pinnedTabStatesById)
    } }, 'local');
};

for (const [label, mutate] of Object.entries({
    sourceClosed(f) {
        f.tabs.splice(f.tabs.indexOf(f.source), 1);
        chrome.tabs.onRemoved.emit(copyId, { windowId: 10, isWindowClosing: false });
    },
    sourceWindowTransferABA(f) {
        f.source.windowId = 20;
        chrome.tabs.onDetached.emit(copyId, { oldWindowId: 10, oldPosition: 5 });
        chrome.tabs.onAttached.emit(copyId, { newWindowId: 20, newPosition: 1 });
        f.source.windowId = 10;
        chrome.tabs.onDetached.emit(copyId, { oldWindowId: 20, oldPosition: 1 });
        chrome.tabs.onAttached.emit(copyId, { newWindowId: 10, newPosition: 5 });
    },
    sourceNavigationABA(f) {
        f.source.url = 'https://elsewhere.test/';
        chrome.tabs.onUpdated.emit(copyId, { url: f.source.url, status: 'loading' }, structuredClone(f.source));
        f.source.url = currentUrl;
        chrome.tabs.onUpdated.emit(copyId, { url: currentUrl, status: 'complete' }, structuredClone(f.source));
    },
    replacement(f) {
        f.source.id = 99;
        chrome.tabs.onReplaced.emit(99, copyId);
    },
    bindingABA(f) {
        const original = structuredClone(f.local.pinnedTabStatesById[copyId]);
        emitBinding(f, { bookmarkId: f.twin.id, pinnedUrl: savedUrl });
        emitBinding(f, original);
    },
    changedSavedUrl(f) {
        f.bookmark.url = 'https://saved.test/different?q=new#new';
        chrome.bookmarks.onChanged.emit(f.bookmark.id, { url: f.bookmark.url });
    },
    ancestorMoveABA(f) {
        f.nested.parentId = 'bar';
        chrome.bookmarks.onMoved.emit(f.nested.id, { oldParentId: 'source-root', parentId: 'bar' });
        f.nested.parentId = 'source-root';
        chrome.bookmarks.onMoved.emit(f.nested.id, { oldParentId: 'bar', parentId: 'source-root' });
    }
})) test(`late ${label} invalidates a previously captured source even if the final values look unchanged`, async () => {
    const f = setup();
    let after;
    const injected = duringSourceSnapshot(f, () => { mutate(f); after = f.snapshot(); });
    await assert.rejects(f.run());
    injected.assertCalled();
    assert.deepEqual(f.snapshot(), after);
    f.cleanup();
});

// First pass is not authoritative if the relevant native change notification
// is delayed. Trigger changes *after* that pass captured bookmark/binding state.
for (const [label, mutate] of Object.entries({
    delayedBinding: f => { f.local.pinnedTabStatesById[copyId].bookmarkId = f.twin.id; },
    delayedBookmark: f => { f.bookmark.url = 'https://saved.test/updated'; },
    delayedAncestor: f => { f.nested.parentId = 'bar'; },
    delayedTab: f => { f.source.windowId = 20; }
})) test(`fresh second read catches ${label} without depending on event delivery`, async () => {
    const f = setup();
    let after;
    const injected = duringSourceSnapshot(f, () => { mutate(f); after = f.snapshot(); });
    await assert.rejects(f.run());
    injected.assertCalled();
    assert.deepEqual(f.snapshot(), after);
    f.cleanup();
});

for (const [mode, mutate] of Object.entries({
    bookmarkEdit(f) {
        assert(chrome.bookmarks.onChanged.size() > 0);
        f.bookmark.url = 'https://saved.test/after-lock-callback';
        chrome.bookmarks.onChanged.emit(f.bookmark.id, { url: f.bookmark.url });
    },
    tabUnloaded(f) {
        assert(chrome.tabs.onUpdated.size() > 0);
        f.source.status = 'unloaded';
        chrome.tabs.onUpdated.emit(copyId, { status: 'unloaded' }, structuredClone(f.source));
    }
})) test(`late ${mode} while the cross-document read lock completes still invalidates the result`, async () => {
    const f = setup();
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    let after, delivered = false;
    // Native bookmark/tab updates do not take the cooperating tab-state lock.
    // Model the callback returning while the outer Navigator Locks Promise
    // is still pending, leaving an opportunity for the native event.
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: {
        async request(_name, callback) {
            const result = await callback();
            await new Promise(resolve => setImmediate(resolve));
            mutate(f);
            delivered = true;
            after = f.snapshot();
            return result;
        }
    } } });
    try {
        await assert.rejects(f.run());
        assert(delivered);
        assert.deepEqual(f.snapshot(), after);
        f.cleanup();
    } finally {
        if (original) Object.defineProperty(globalThis, 'navigator', original);
        else delete globalThis.navigator;
    }
});


for (const capability of ['onAttached', 'onReplaced', 'onUpdated'])
    test(`missing native ${capability} observation fails closed and unwinds earlier listeners`, async () => {
        const f = setup();
        delete chrome.tabs[capability];
        await rejectWithoutChanges(f);
    });

test('an unrelated active tab/title/favicon change does not invalidate the clicked exact ID', async () => {
    const f = setup();
    let after;
    const injected = duringSourceSnapshot(f, () => {
        const other = f.tabs.find(t => t.id === 1);
        other.title = 'Unrelated page changed';
        other.url = 'https://active.test/unrelated';
        chrome.tabs.onUpdated.emit(other.id, { url: other.url, title: other.title }, structuredClone(other));
        f.source.title = 'Clicked tab title changed';
        chrome.tabs.onUpdated.emit(copyId, { title: f.source.title, favIconUrl: 'https://away.test/favicon.ico' }, structuredClone(f.source));
        after = f.snapshot();
    });
    assert.deepEqual(await f.run(), { url: savedUrl });
    injected.assertCalled();
    assert.deepEqual(f.snapshot(), after);
    f.cleanup();
});

test('waits for previously queued store work and validates the new state rather than an old menu address', async () => {
    const f = setup();
    let release;
    f.store.chain = new Promise(resolve => { release = resolve; });
    let reads = 0;
    f.hooks.beforeTab = () => { reads++; };
    f.hooks.beforeChildren = () => { reads++; };
    const result = f.run(), rejected = assert.rejects(result);
    try {
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(reads, 0);
        f.bookmark.url = 'https://saved.test/new';
        f.local.pinnedTabStatesById[copyId].pinnedUrl = f.bookmark.url;
    } finally { release(); }
    await rejected;
    f.cleanup();
});

test('legacy Copy Link still copies the current live URL or the closed saved URL and makes no action writes', async () => {
    const f = setup({ legacy: true }), before = f.snapshot();
    assert.deepEqual(await f.run({ action: 'copyLink', expected: undefined }), { url: currentUrl });
    assert.deepEqual(await f.run({ action: 'copyLink', expected: undefined, tabId: undefined }), { url: savedUrl });
    assert.deepEqual(f.snapshot(), before);
    f.cleanup();
});


test('new action uses exact trusted sidebar sender and never serves other extension pages, subframes or private windows', async () => {
    const f = setup(), before = f.snapshot();
    registerTabMenuMessages(f.store);
    assert.equal(f.listeners.length, 1);
    const base = { id: 'test', url: 'chrome-extension://test/sidebar.html', origin: 'chrome-extension://test',
        frameId: 0, documentLifecycle: 'active' };
    const send = sender => new Promise(resolve => f.listeners[0]({ type: 'tabMenuAction', ...f.request }, sender, resolve));
    for (const sender of [
        { ...base, id: 'other' },
        { ...base, url: undefined },
        { ...base, url: 'chrome-extension://test/options.html' },
        { ...base, url: 'chrome-extension://test/sidebar.html?window=10' },
        { ...base, origin: 'https://unrelated.test' },
        { ...base, frameId: 1 },
        { ...base, documentLifecycle: 'prerender' },
        { ...base, tab: { windowId: 20 } },
        { ...base, tab: { windowId: 10, incognito: true } }
    ]) assert.deepEqual(await send(sender), { success: false, error: 'Invalid tab menu sender.' });
    assert.deepEqual(await send(base), { success: true, url: savedUrl });
    assert.deepEqual(await send({ ...base, tab: { windowId: 10, incognito: false } }), { success: true, url: savedUrl });
    assert.deepEqual(f.snapshot(), before);
    f.cleanup();
});
