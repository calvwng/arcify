import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { BookmarkUtils } from '../../bookmark-utils.js';
import { SpaceStore, ownerOf } from '../../space-store.js';
import { createSpotlightBridge, getBridgeSnapshot, runBridgeAction, registerSpotlightBridge } from '../../spotlight-bridge.js';
import { BRIDGE_TYPE, BRIDGE_VERSION, PEER_KEY, PAIRING_GENERATION_KEY } from '../../spotlight-bridge-protocol.js';
import { pngIcon } from '../fixtures/favorite-icons.js';
import { registerLittleArcHeader, HEADER_TYPE } from '../../little-arc-header.js';

// These are API-level mocks, not claims of verification in a running browser.
const PEER = 'a'.repeat(32);
const SELF = 'b'.repeat(32);
const SENDER = { id: PEER, url: `chrome-extension://${PEER}/background.js`, origin: `chrome-extension://${PEER}` };
const JOURNAL_KEY = 'spotlightBridgeRequests';
const DUPLICATE_URL = 'https://same.test/';
const clone = value => structuredClone(value);
let local, session, sync, tabs, groups, windows, nodes, mutations, storageWrites, nextTabId, journalHook, archiveCreateLifecycle;
const event = () => ({
    listeners: [],
    addListener(listener) { this.listeners.push(listener); },
    removeListener(listener) { this.listeners = this.listeners.filter(value => value !== listener); },
    emit(...args) { for (const listener of [...this.listeners]) listener(...clone(args)); }
});
function area(data, name) {
    return {
        async get(keys) {
            const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || data);
            return Object.fromEntries(names.map(key => [key, clone(data[key] ?? (typeof keys === 'object' && !Array.isArray(keys) ? keys?.[key] : undefined))]));
        },
        async set(values) {
            Object.assign(data, clone(values));
            storageWrites.push([name, clone(values)]);
            if (name === 'session' && values[JOURNAL_KEY] && journalHook) await journalHook(values[JOURNAL_KEY]);
        }
    };
}
const space = (id, temporaryTabs, spaceBookmarks = []) => ({
    id, spaceUuid: id, name: id.toUpperCase(), color: id === 'b' ? 'red' : 'blue',
    bookmarkFolderId: `folder-${id}`, temporaryTabs, spaceBookmarks
});
const request = (command, payload = {}, requestId = `request-${command}`) => ({
    type: BRIDGE_TYPE, version: BRIDGE_VERSION, requestId, command, windowId: 1, ...payload
});
const writes = type => mutations.filter(entry => entry[0] === type);
const getTab = id => {
    const tab = tabs.find(tab => tab.id === id);
    if (!tab) throw new Error(`No tab with id ${id}`);
    return tab;
};
const helperPayload = () => ({ url: 'https://new.test/', supportedFeatures: ['helperSourceV1'],
    helperSource: { tabId: 1, url: `chrome-extension://${PEER}/newtab.html`, nativeUrl: `chrome-extension://${PEER}/newtab.html`, token: '00000000-0000-0000-0000-000000000001' } });
function reorder(windowId, ids, index) {
    const ordered = tabs.filter(tab => tab.windowId === windowId).sort((a, b) => a.index - b.index);
    const moving = ids.map(getTab);
    const remaining = ordered.filter(tab => !ids.includes(tab.id));
    remaining.splice(index < 0 ? remaining.length : index, 0, ...moving);
    remaining.forEach((tab, index) => { tab.index = index; });
}
async function makeStore({ install = false } = {}) {
    const store = new SpaceStore();
    if (install) store.install();
    await store.dispatch({ action: 'get' });
    mutations.length = 0;
    storageWrites.length = 0;
    return store;
}
async function settle(store) { await store.run(() => {}); }
function assertError(response, code) {
    assert.equal(response.ok, false, JSON.stringify(response));
    assert.equal(response.error.code, code);
    assert.equal(response.type, BRIDGE_TYPE);
    assert.equal(response.version, BRIDGE_VERSION);
    assert.equal(response.role, 'arcify');
    assert.equal('snapshot' in response, false);
}
beforeEach(() => {
    local = {
        spaceModelVersion: 2, [PEER_KEY]: PEER,
        spaces: [space('a', [3, 1, 11], [4]), space('b', [2, 12]), space('empty', [])],
        pinnedTabStatesById: { 4: { bookmarkId: 'twin-1', pinnedUrl: DUPLICATE_URL } }
    };
    session = { spaceSession: true, activeSpaces: { 1: 'a', 2: 'b' } };
    sync = {}; groups = []; mutations = []; storageWrites = []; nextTabId = 100; journalHook = null; archiveCreateLifecycle = false;
    windows = [{ id: 1, type: 'normal' }, { id: 2, type: 'normal' }, { id: 3, type: 'popup' }];
    tabs = [
        { id: 1, windowId: 1, index: 0, title: 'First', url: DUPLICATE_URL, active: true, groupId: 987 },
        { id: 2, windowId: 1, index: 1, title: 'Second', url: DUPLICATE_URL, groupId: 654 },
        { id: 3, windowId: 1, index: 2, title: 'Third', url: 'https://third.test/', groupId: 987 },
        { id: 4, windowId: 1, index: 3, title: 'Navigated favorite', url: 'https://navigated.test/', groupId: 987 },
        { id: 5, windowId: 1, index: 4, title: 'Native pin', url: 'https://native-pin.test/', pinned: true, groupId: -1 },
        { id: 11, windowId: 2, index: 0, title: 'Other window A', url: DUPLICATE_URL, active: true, groupId: -1 },
        { id: 12, windowId: 2, index: 1, title: 'Other window B', url: 'https://other.test/', groupId: -1 }
    ];
    nodes = [
        { id: 'root', title: 'Arcify' },
        ...['b', 'empty', 'a'].map(id => ({ id: `folder-${id}`, parentId: 'root', title: id.toUpperCase() })),
        { id: 'nested', parentId: 'folder-a', title: 'Nested' },
        { id: 'twin-1', parentId: 'nested', title: 'First favorite', url: DUPLICATE_URL },
        { id: 'twin-2', parentId: 'nested', title: 'Second favorite', url: DUPLICATE_URL },
        { id: 'b-favorite', parentId: 'folder-b', title: 'Other space favorite', url: DUPLICATE_URL }
    ];
    globalThis.chrome = {
        runtime: { id: SELF, getURL: path => `chrome-extension://${SELF}/${path}`, onMessage: event(), onMessageExternal: event() },
        storage: { local: area(local, 'local'), session: area(session, 'session'), sync: area(sync, 'sync'), onChanged: event() },
        windows: {
            async getAll() { return clone(windows); },
            onRemoved: event(),
            async get(id) { const window = windows.find(window => window.id === id); if (!window) throw new Error('No such window'); return clone(window); },
            async update(id, update) { mutations.push(['window.update', id, clone(update)]); return Object.assign(windows.find(window => window.id === id), update); }
        },
        tabs: {
            onCreated: event(), onUpdated: event(), onRemoved: event(), onReplaced: event(), onActivated: event(), onMoved: event(), onAttached: event(), onDetached: event(),
            async query(query) { return clone(tabs.filter(tab => Object.entries(query).every(([key, value]) => tab[key] === value))); },
            async get(id) { return clone(getTab(id)); },
            async create(options) {
                mutations.push(['tab.create', clone(options)]);
                const tab = { id: nextTabId++, index: tabs.filter(tab => tab.windowId === options.windowId).length, groupId: -1, title: '', ...clone(options) };
                if (archiveCreateLifecycle) Object.assign(tab, { url: '', pendingUrl: options.url, status: 'loading', pinned: false, incognito: false, splitViewId: -1 });
                tabs.push(tab);
                chrome.tabs.onCreated.emit(tab);
                const created = clone(tab);
                if (archiveCreateLifecycle) {
                    // Observe the initial load even when it settles before tabs.create resolves.
                    tab.url = options.url; delete tab.pendingUrl;
                    chrome.tabs.onUpdated.emit(tab.id, { status: 'loading', url: tab.url }, tab);
                    tab.title = 'Restored archive';
                    chrome.tabs.onUpdated.emit(tab.id, { title: tab.title }, tab);
                    tab.status = 'complete';
                    chrome.tabs.onUpdated.emit(tab.id, { status: 'complete' }, tab);
                }
                return created;
            },
            async update(id, update) {
                mutations.push(['tab.update', id, clone(update)]);
                const tab = getTab(id);
                Object.assign(tab, update);
                if (update.active) {
                    for (const other of tabs) if (other.windowId === tab.windowId && other.id !== id) other.active = false;
                    chrome.tabs.onActivated.emit({ tabId: id, windowId: tab.windowId });
                }
                chrome.tabs.onUpdated.emit(id, update, tab);
                return clone(tab);
            },
            async group(options) {
                mutations.push(['tab.group', clone(options)]);
                const id = options.groupId ?? 1000 + groups.length;
                if (!groups.some(group => group.id === id)) groups.push({ id, windowId: options.createProperties.windowId });
                options.tabIds.forEach(tabId => { getTab(tabId).groupId = id; });
                return id;
            },
            async move(ids, options) {
                mutations.push(['tab.move', clone(ids), clone(options)]);
                ids = Array.isArray(ids) ? ids : [ids];
                reorder(getTab(ids[0]).windowId, ids, options.index);
            }
        },
        tabGroups: {
            onRemoved: event(), onUpdated: event(),
            async query(query) { return clone(groups.filter(group => Object.entries(query).every(([key, value]) => group[key] === value))); },
            async update(id, update) { mutations.push(['group.update', id, clone(update)]); Object.assign(groups.find(group => group.id === id), update); },
            async move(id, options) {
                mutations.push(['group.move', id, clone(options)]);
                const group = groups.find(group => group.id === id);
                const ids = tabs.filter(tab => tab.groupId === id).sort((a, b) => a.index - b.index).map(tab => tab.id);
                reorder(group.windowId, ids, options.index);
            }
        },
        bookmarks: {
            onChanged: event(), onMoved: event(), onRemoved: event(), onCreated: event(),
            async search(query) { return clone(nodes.filter(node => node.title === query.title)); },
            async get(id) { return clone(nodes.filter(node => node.id === String(id))); },
            async getChildren(id) { return clone(nodes.filter(node => node.parentId === id)); },
            async create(options) { mutations.push(['bookmark.create', clone(options)]); const node = { id: `created-${nodes.length}`, ...options }; nodes.push(node); return clone(node); }
        }
    };
});

test('snapshot preserves durable space order, empty spaces, and per-window tab identity', async () => {
    const store = await makeStore();
    const snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(snapshot.windowId, 1);
    assert.equal(snapshot.activeSpaceId, 'a');
    assert.equal(typeof snapshot.capturedAt, 'number');
    assert.deepEqual(snapshot.spaces.map(space => space.id), ['a', 'b', 'empty']);
    assert.deepEqual(snapshot.spaces.map(space => space.tabIds), [[4, 3, 1], [2], []]);
    assert.deepEqual(snapshot.spaces[0].pinnedTabIds, [4]);
    assert.deepEqual(snapshot.spaces[0].temporaryTabIds, [3, 1]);
    assert.deepEqual(snapshot.tabs.map(tab => tab.id), [1, 2, 3, 4, 5]);
    assert.equal(snapshot.tabs.find(tab => tab.id === 5).spaceId, null);
    assert.equal(snapshot.tabs.find(tab => tab.id === 5).pinned, true);
    assert(snapshot.tabs.every(tab => tab.windowId === 1 && !('groupId' in tab)));
    assert(snapshot.spaces.every(space => !('groupId' in space)));
    assert.deepEqual(mutations, []);
    const other = await getBridgeSnapshot(store, 2);
    assert.deepEqual(other.spaces.map(space => space.tabIds), [[11], [12], []]);
    assert.equal(other.activeSpaceId, 'b');
});

test('snapshot matches nested bookmarks by exact identity even after a pin navigates away', async () => {
    const snapshot = await getBridgeSnapshot(await makeStore(), 1);
    assert.deepEqual(snapshot.bookmarks.map(bookmark => [bookmark.id, bookmark.spaceId, bookmark.tabId]), [
        ['twin-1', 'a', 4], ['twin-2', 'a', null], ['b-favorite', 'b', null]
    ]);
    assert(snapshot.bookmarks.every(bookmark => bookmark.url === DUPLICATE_URL));
    const other = await getBridgeSnapshot(await makeStore(), 2);
    assert(other.bookmarks.every(bookmark => bookmark.tabId === null));
});

test('snapshot projects ordinary aliases by exact tab ID and preserves the strict tab shape', async () => {
    local.tabNameOverridesById = {
        1: { name: 'First alias', originalDomain: 'same.test' },
        2: { name: 'Second alias', originalDomain: 'same.test' },
        11: { name: 'Other window alias', originalDomain: 'same.test' }
    };
    const store = await makeStore();
    let snapshot = await getBridgeSnapshot(store, 1);
    assert.deepEqual(snapshot.tabs.slice(0, 2).map(tab => tab.title), ['First alias', 'Second alias']);
    assert.deepEqual(Object.keys(snapshot.tabs[0]).sort(), ['active', 'id', 'pinned', 'spaceId', 'title', 'url', 'windowId']);
    assert.equal((await getBridgeSnapshot(store, 2)).tabs.find(tab => tab.id === 11).title, 'Other window alias');
    getTab(1).title = 'New page title'; getTab(1).url = 'https://different.test/page';
    snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(snapshot.tabs.find(tab => tab.id === 1).title, 'First alias');
    delete local.tabNameOverridesById[1];
    snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(snapshot.tabs.find(tab => tab.id === 1).title, 'New page title');
    assert.equal(snapshot.tabs.find(tab => tab.id === 2).title, 'Second alias');
    assert.deepEqual(mutations, []);
});

test('snapshot uses the exact saved bookmark title at its URL and the page title after navigation', async () => {
    local.spaces[0].spaceBookmarks.push(1);
    local.spaces[0].temporaryTabs = local.spaces[0].temporaryTabs.filter(id => id !== 1);
    local.pinnedTabStatesById[1] = { bookmarkId: 'twin-2', pinnedUrl: DUPLICATE_URL };
    local.tabNameOverridesById = {
        1: { name: 'Stale alias for second pin' }, 2: { name: 'Ordinary same-URL alias' }, 4: { name: 'Stale alias for first pin' }
    };
    getTab(4).url = DUPLICATE_URL;
    const store = await makeStore();
    let snapshot = await getBridgeSnapshot(store, 1);
    const title = id => snapshot.tabs.find(tab => tab.id === id).title;
    assert.equal(title(1), 'Second favorite'); assert.equal(title(4), 'First favorite');
    assert.equal(title(2), 'Ordinary same-URL alias');
    getTab(4).url = `${DUPLICATE_URL}?view=expanded#section`;
    snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(title(4), 'First favorite');
    nodes.find(node => node.id === 'twin-1').title = 'Renamed saved bookmark';
    snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(title(4), 'Renamed saved bookmark');
    getTab(4).url = 'https://same.test/another-page'; getTab(4).title = 'Navigated page title';
    snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(title(4), 'Navigated page title');
    assert.equal(title(1), 'Second favorite');
    getTab(4).url = DUPLICATE_URL; delete local.tabNameOverridesById[4];
    snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(title(4), 'Renamed saved bookmark');
    assert.deepEqual(mutations, []);
});

test('snapshot discovers newly synced bookmark spaces and preserves existing order and IDs', async () => {
    const store = await makeStore();
    local.spaceRegistry = { 'folder-later': { spaceUuid: 'durable-later', color: 'purple' } };
    nodes.push({ id: 'folder-later', parentId: 'root', title: 'Later' });
    nodes.find(node => node.id === 'folder-a').title = 'Renamed A';
    const first = await getBridgeSnapshot(store, 1);
    const second = await getBridgeSnapshot(store, 1);
    assert.deepEqual(first.spaces.map(space => space.id), ['a', 'b', 'empty', 'durable-later']);
    assert.equal(first.spaces[0].name, 'Renamed A');
    assert.equal(first.spaces[3].color, 'purple');
    assert.deepEqual(second.spaces, first.spaces);
    assert.deepEqual(mutations, []);
});

test('snapshot falls back from stale active IDs to the active tab owner', async () => {
    const store = await makeStore();
    store.active[1] = 'deleted';
    tabs.forEach(tab => { if (tab.windowId === 1) tab.active = tab.id === 2; });
    assert.equal((await getBridgeSnapshot(store, 1)).activeSpaceId, 'b');
});

for (const enabled of [false, true]) test(`bridge actions retain space identity with group sync ${enabled ? 'on' : 'off'}`, async () => {
    sync.syncTabGroups = enabled;
    const store = await makeStore();
    const handle = createSpotlightBridge(store);
    const before = clone(store.spaces);
    const result = await handle(request('openTab', { spaceId: 'b', url: 'https://new.test/' }), SENDER);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.snapshot.spaces.map(space => space.id), before.map(space => space.id));
    assert.equal(ownerOf(store.spaces, result.tabId).id, 'b');
    assert.equal(store.active[1], 'b');
    assert.equal(store.active[2], 'b');
    assert.equal(writes('tab.create').length, 1);
    assert.deepEqual(writes('tab.create')[0][1], { windowId: 1, url: 'https://new.test/', active: false });
    if (enabled) {
        const group = groups.find(group => group.id === getTab(result.tabId).groupId);
        assert.equal(group.windowId, 1);
        assert.equal(group.title, 'B');
        assert.equal(groups.find(group => group.id === getTab(12).groupId).windowId, 2);
    } else assert.equal(mutations.some(([type]) => ['tab.group', 'tab.move', 'group.update', 'group.move'].includes(type)), false);
});

test('hello and snapshot return the authoritative model without action journal or tab writes', async () => {
    const handle = createSpotlightBridge(await makeStore());
    for (const command of ['hello', 'snapshot']) {
        const result = await handle(request(command), SENDER);
        assert.equal(result.ok, true);
        assert.equal(result.extensionId, SELF);
        assert.equal(result.requestId, `request-${command}`);
        assert.equal(result.snapshot.windowId, 1);
    }
    assert.equal(session[JOURNAL_KEY], undefined);
    assert.deepEqual(mutations, []);
});

test('hello advertises sidebar capability only when its API is available', async () => {
    const handle = createSpotlightBridge(await makeStore());
    assert.deepEqual((await handle(request('hello'), SENDER)).capabilities, []);
    chrome.sidePanel = { open() {} };
    assert.deepEqual((await handle(request('hello'), SENDER)).capabilities, ['openSidebar']);
    assert.equal('capabilities' in await handle(request('snapshot'), SENDER), false);
});

test('activating an empty space changes only the requested window without creating a tab', async () => {
    const store = await makeStore();
    const result = await createSpotlightBridge(store)(request('activateSpace', { spaceId: 'empty' }), SENDER);
    assert.equal(result.ok, true);
    assert.equal(result.snapshot.activeSpaceId, 'empty');
    assert.equal(store.active[2], 'b');
    assert.deepEqual(result.snapshot.spaces.find(space => space.id === 'empty').tabIds, []);
    assert.equal('tabId' in result, false);
    assert.deepEqual(mutations, []);
});

test('activating a space never focuses its last tab in a different window', async () => {
    const store = await makeStore();
    store.spaces[0].lastTab = 11;
    const result = await createSpotlightBridge(store)(request('activateSpace', { spaceId: 'a' }), SENDER);
    assert.equal(result.ok, true);
    assert.equal(result.tabId, 1);
    assert.deepEqual(writes('window.update'), [['window.update', 1, { focused: true }]]);
    assert.equal(getTab(11).active, true);
});

test('activateTab selects the exact duplicate-URL tab and its owning space', async () => {
    const store = await makeStore();
    const result = await createSpotlightBridge(store)(request('activateTab', { tabId: 2 }), SENDER);
    assert.equal(result.ok, true);
    assert.equal(result.tabId, 2);
    assert.equal(result.snapshot.activeSpaceId, 'b');
    assert.equal(getTab(2).active, true);
    assert.equal(getTab(1).active, false);
    assert.deepEqual(writes('tab.update'), [['tab.update', 2, { active: true }]]);
});

test('navigateTab changes only the selected tab URL and preserves ownership and bookmark binding', async () => {
    const store = await makeStore();
    const before = clone(store.spaces);
    const bindings = clone(local.pinnedTabStatesById);
    const result = await createSpotlightBridge(store)(request('navigateTab', { tabId: 4, url: 'https://destination.test/' }), SENDER);
    assert.equal(result.ok, true);
    assert.equal(getTab(4).url, 'https://destination.test/');
    assert.equal(getTab(1).url, DUPLICATE_URL);
    assert.equal(getTab(1).active, true);
    assert.deepEqual(store.spaces, before);
    assert.deepEqual(local.pinnedTabStatesById, bindings);
    assert.deepEqual(writes('window.update'), []);
    assert.deepEqual(writes('tab.update'), [['tab.update', 4, { url: 'https://destination.test/' }]]);
});

test('openTab defaults to the selected space and does not reuse an existing URL twin', async () => {
    const store = await makeStore();
    store.active[1] = 'b';
    const result = await createSpotlightBridge(store)(request('openTab', { url: DUPLICATE_URL }), SENDER);
    assert.equal(result.ok, true);
    assert.equal(result.tabId, 100);
    assert.equal(ownerOf(store.spaces, 100).id, 'b');
    assert.equal(tabs.filter(tab => tab.url === DUPLICATE_URL).length, 4);
    assert.equal(local.pinnedTabStatesById[100], undefined);
});

for (const command of ['openTab', 'navigateTab']) for (const suffix of ['', '/appearance']) test(command + ' canonicalizes a permitted raw Helium address before the native API: ' + suffix, async () => {
    const store = await makeStore();
    const canonical = 'chrome://settings' + suffix;
    const result = await createSpotlightBridge(store)(request(command, {
        url: 'helium://settings' + suffix, ...(command === 'navigateTab' ? { tabId: 1 } : {})
    }), SENDER);
    assert.equal(result.ok, true);
    if (command === 'openTab') assert.equal(writes('tab.create')[0][1].url, canonical);
    else assert.deepEqual(writes('tab.update'), [['tab.update', 1, { url: canonical }]]);
});

for (const command of ['openTab', 'navigateTab']) test(command + ' rejects malformed and command-like internal addresses before native mutation', async () => {
    const handle = createSpotlightBridge(await makeStore());
    for (const url of ['helium://quit', 'helium://settings/%2e%2e/quit', 'helium://settings:80/',
        'helium://user@settings/', 'chrome://settings/../quit', 'chrome://settings?command=reset',
        'javascript:alert(1)', 'data:text/html,test', 'chrome-extension://' + SELF + '/options.html']) {
        const response = await handle(request(command, { url, ...(command === 'navigateTab' ? { tabId: 1 } : {}) }), SENDER);
        assertError(response, 'INVALID_REQUEST');
    }
    assert.deepEqual(mutations, []);
});

test('native dispatch leaves ordinary URL spelling and encoded components unchanged', async () => {
    const url = 'https://example.test/path?x=a%2fb#mark';
    const handle = createSpotlightBridge(await makeStore());
    assert.equal((await handle(request('openTab', { url }), SENDER)).ok, true);
    assert.equal(writes('tab.create')[0][1].url, url);
    assert.equal((await handle(request('navigateTab', { tabId: 1, url }), SENDER)).ok, true);
    assert.equal(writes('tab.update').find(entry => entry[1] === 1)[2].url, url);
});

for (const url of ['helium://settings/appearance', 'helium://bookmarks/?id=123']) test('closed saved alias path fails before mutation: ' + url, async () => {
    nodes.find(node => node.id === 'twin-2').url = url;
    const store = await makeStore();
    const savedNodes = clone(nodes), savedBindings = clone(local.pinnedTabStatesById), savedSpaces = clone(store.spaces);
    const response = await createSpotlightBridge(store)(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-2' }), SENDER);
    assertError(response, 'UNSUPPORTED_URL');
    assert.match(response.error.message, /chrome:\/\/ address.*Spotlight/);
    assert.deepEqual(mutations, []);
    assert.deepEqual(nodes, savedNodes);
    assert.deepEqual(local.pinnedTabStatesById, savedBindings);
    assert.deepEqual(store.spaces, savedSpaces);
});

test('a live saved Helium path still activates its exact bound tab without navigating', async () => {
    nodes.find(node => node.id === 'twin-1').url = 'helium://settings/appearance';
    local.pinnedTabStatesById[4].pinnedUrl = 'helium://settings/appearance';
    const savedBindings = clone(local.pinnedTabStatesById);
    const response = await createSpotlightBridge(await makeStore())(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-1' }), SENDER);
    assert.equal(response.ok, true);
    assert.equal(response.tabId, 4);
    assert.equal(getTab(4).url, 'https://navigated.test/');
    assert.deepEqual(writes('tab.create'), []);
    assert.deepEqual(writes('tab.update'), [['tab.update', 4, { active: true }]]);
    assert.deepEqual(local.pinnedTabStatesById, savedBindings);
});

test('a root-only saved Helium alias keeps its saved identity and native opening', async () => {
    nodes.find(node => node.id === 'twin-2').url = 'helium://settings';
    const savedNodes = clone(nodes);
    const response = await createSpotlightBridge(await makeStore())(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-2' }), SENDER);
    assert.equal(response.ok, true);
    assert.equal(writes('tab.create')[0][1].url, 'helium://settings');
    assert.deepEqual(local.pinnedTabStatesById[response.tabId], { bookmarkId: 'twin-2', pinnedUrl: 'helium://settings' });
    assert.deepEqual(nodes, savedNodes);
});

test('openBookmark focuses its exact existing pin without opening a duplicate or resetting navigation', async () => {
    const store = await makeStore();
    const result = await createSpotlightBridge(store)(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-1' }), SENDER);
    assert.equal(result.ok, true);
    assert.equal(result.tabId, 4);
    assert.equal(getTab(4).url, 'https://navigated.test/');
    assert.equal(getTab(4).active, true);
    assert.deepEqual(writes('tab.create'), []);
});

test('openBookmark opens and binds the closed duplicate identity without stealing a URL twin', async () => {
    const store = await makeStore({ install: true });
    const handle = createSpotlightBridge(store);
    const result = await handle(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-2' }), SENDER);
    await settle(store);
    assert.equal(result.ok, true);
    assert.equal(result.tabId, 100);
    assert.deepEqual(local.pinnedTabStatesById[100], { bookmarkId: 'twin-2', pinnedUrl: DUPLICATE_URL });
    assert.equal(local.pinnedTabStatesById[4].bookmarkId, 'twin-1');
    assert.deepEqual(store.spaces[0].spaceBookmarks, [4, 100]);
    const repeated = await handle(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-2' }, 'another-request'), SENDER);
    await settle(store);
    assert.equal(repeated.tabId, 100);
    assert.equal(writes('tab.create').length, 1);
});

test('opening a renamed saved pin initializes exact title and binding before publishing membership', async () => {
    const store = await makeStore({ install: true });
    nodes.find(node => node.id === 'twin-2').title = 'Renamed saved twin';
    local.tabNameOverridesById = { 4: { name: 'Keep the other twin', originalDomain: 'same.test' } };
    const applyAction = store.applyAction.bind(store);
    let checkedBeforeAssign = false;
    store.applyAction = async action => {
        if (action.action === 'assign') {
            assert.deepEqual(local.tabNameOverridesById[action.tabId], { name: 'Renamed saved twin', originalDomain: 'same.test' });
            assert.deepEqual(local.pinnedTabStatesById[action.tabId], { bookmarkId: 'twin-2', pinnedUrl: DUPLICATE_URL });
            checkedBeforeAssign = true;
        }
        return applyAction(action);
    };
    const handle = createSpotlightBridge(store);
    const result = await handle(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-2' }), SENDER);
    await settle(store);
    assert.equal(result.ok, true);
    assert.equal(checkedBeforeAssign, true);
    assert.deepEqual(local.tabNameOverridesById[4], { name: 'Keep the other twin', originalDomain: 'same.test' });
    assert.equal(local.tabNameOverridesById[result.tabId].name, 'Renamed saved twin');
    assert.equal(result.snapshot.bookmarks.find(bookmark => bookmark.id === 'twin-2').tabId, result.tabId);
    assert.equal(nodes.find(node => node.id === 'twin-1').title, 'First favorite');
    // Reusing the pin does not reset its navigation or overwrite its own override.
    getTab(result.tabId).url = 'https://navigated-away.test/';
    const reused = await handle(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-2' }, 'reopen-renamed'), SENDER);
    assert.equal(reused.tabId, result.tabId);
    assert.equal(getTab(result.tabId).url, 'https://navigated-away.test/');
    assert.equal(local.tabNameOverridesById[result.tabId].name, 'Renamed saved twin');
    assert.equal(writes('tab.create').length, 1);
});

test('a bookmark opened in another window gets a new local binding', async () => {
    const store = await makeStore();
    const result = await createSpotlightBridge(store)(request('openBookmark', { windowId: 2, spaceId: 'a', bookmarkId: 'twin-1' }), SENDER);
    assert.equal(result.ok, true);
    assert.equal(result.tabId, 100);
    assert.equal(getTab(100).windowId, 2);
    assert.equal(local.pinnedTabStatesById[100].bookmarkId, 'twin-1');
    assert.equal(local.pinnedTabStatesById[4].bookmarkId, 'twin-1');
    assert.deepEqual(writes('window.update'), [['window.update', 2, { focused: true }]]);
});

test('bookmark IDs from another space, missing IDs, and folders cannot open tabs', async () => {
    const handle = createSpotlightBridge(await makeStore());
    for (const bookmarkId of ['b-favorite', 'missing', 'nested']) {
        assertError(await handle(request('openBookmark', { spaceId: 'a', bookmarkId }, bookmarkId), SENDER), 'STALE_BOOKMARK');
    }
    assert.deepEqual(mutations, []);
});

test('unpaired senders, webpages and forged origins cannot read the model or mutate it', async () => {
    const store = await makeStore();
    const handle = createSpotlightBridge(store);
    for (const sender of [undefined, {}, { id: SELF }, { ...SENDER, url: 'https://evil.test/' }, { ...SENDER, origin: 'https://evil.test' }]) {
        assertError(await handle(request('snapshot'), sender), 'UNAUTHORIZED');
    }
    delete local[PEER_KEY];
    assertError(await handle(request('openTab', { url: DUPLICATE_URL }), SENDER), 'UNAUTHORIZED');
    assert.deepEqual(mutations, []);
    assert.deepEqual(storageWrites, []);
});

test('version mismatch and malformed requests are rejected before reads or action journaling', async () => {
    const handle = createSpotlightBridge(await makeStore());
    assertError(await handle(request('snapshot', { version: 2 }), SENDER), 'VERSION_MISMATCH');
    for (const message of [null, [], {}, request('noSuchCommand'), request('snapshot', { extra: true }), request('snapshot', { windowId: -1 }), request('openTab', { url: 'javascript:alert(1)' }), request('activateTab', { tabId: '2' })]) {
        assertError(await handle(message, SENDER), 'INVALID_REQUEST');
    }
    assert.deepEqual(mutations, []);
    assert.deepEqual(storageWrites, []);
});

test('invalid windows and out-of-window tab IDs fail without focus or navigation', async () => {
    const handle = createSpotlightBridge(await makeStore());
    assertError(await handle(request('snapshot', { windowId: 3 }), SENDER), 'INVALID_WINDOW');
    assertError(await handle(request('snapshot', { windowId: 999 }), SENDER), 'FAILED');
    for (const command of ['activateTab', 'navigateTab']) {
        const payload = { tabId: 11, ...(command === 'navigateTab' ? { url: 'https://destination.test/' } : {}) };
        assertError(await handle(request(command, payload), SENDER), 'STALE_TAB');
    }
    assert.deepEqual(mutations, []);
});

test('missing spaces fail safely and do not create unassigned tabs', async () => {
    const handle = createSpotlightBridge(await makeStore());
    for (const command of ['activateSpace', 'openTab', 'openBookmark']) {
        const payload = { spaceId: 'gone', ...(command === 'openTab' ? { url: DUPLICATE_URL } : {}), ...(command === 'openBookmark' ? { bookmarkId: 'twin-1' } : {}) };
        assertError(await handle(request(command, payload), SENDER), 'STALE_SPACE');
    }
    assert.deepEqual(mutations, []);
});

test('tab focus and navigation recheck window ownership after their snapshot', async () => {
    const store = await makeStore();
    const snapshot = await getBridgeSnapshot(store, 1);
    getTab(2).windowId = 2;
    for (const command of ['activateTab', 'navigateTab']) {
        await assert.rejects(runBridgeAction(store, request(command, { tabId: 2, url: 'https://destination.test/' }), snapshot), { code: 'STALE_TAB' });
    }
    assert.deepEqual(mutations, []);
});

test('successful duplicate requests replay after a worker restart without duplicate tabs', async () => {
    let store = await makeStore();
    const message = request('openTab', { spaceId: 'b', url: 'https://new.test/' }, 'replay');
    const first = await createSpotlightBridge(store)(message, SENDER);
    assert.equal(first.ok, true);
    assert.equal(session[JOURNAL_KEY].length, 1);
    assert.equal('snapshot' in session[JOURNAL_KEY][0].response, false);
    assert.equal('url' in session[JOURNAL_KEY][0].response, false);
    getTab(first.tabId).title = 'Fresh title after the first response';
    store = await makeStore();
    const second = await createSpotlightBridge(store)(message, SENDER);
    assert.equal(second.ok, true);
    assert.equal(second.tabId, first.tabId);
    assert.equal(second.snapshot.tabs.find(tab => tab.id === first.tabId).title, 'Fresh title after the first response');
    assert.deepEqual(writes('tab.create'), []);
    assert.equal(tabs.filter(tab => tab.url === 'https://new.test/').length, 1);
});

test('concurrent duplicate requests serialize and create only one tab', async () => {
    const handle = createSpotlightBridge(await makeStore());
    const message = request('openTab', { url: 'https://new.test/' }, 'simultaneous');
    const [a, b] = await Promise.all([handle(message, SENDER), handle(message, SENDER)]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(a.tabId, b.tabId);
    assert.equal(writes('tab.create').length, 1);
});

test('reused action IDs with different payloads are rejected without a second mutation', async () => {
    const handle = createSpotlightBridge(await makeStore());
    assert.equal((await handle(request('openTab', { url: 'https://first.test/' }, 'same-id'), SENDER)).ok, true);
    assertError(await handle(request('openTab', { url: 'https://second.test/' }, 'same-id'), SENDER), 'INVALID_REQUEST');
    assert.equal(writes('tab.create').length, 1);
});

test('pending journal entries after a worker restart report uncertainty without replaying', async () => {
    const message = request('openTab', { spaceId: 'b', url: 'https://uncertain.test/' }, 'pending');
    session[JOURNAL_KEY] = [{ key: `${PEER}:pending`, fingerprint: JSON.stringify(message) }];
    const handle = createSpotlightBridge(await makeStore());
    assertError(await handle(message, SENDER), 'UNCERTAIN_RESULT');
    assert.deepEqual(mutations, []);
});

test('a failure after tab creation leaves a pending journal entry and retry never duplicates it', async () => {
    const store = await makeStore();
    const create = chrome.tabs.create;
    chrome.tabs.create = async options => { await create(options); throw new Error('Interrupted after creation'); };
    const message = request('openTab', { url: 'https://uncertain.test/' }, 'interrupted');
    const first = await createSpotlightBridge(store)(message, SENDER);
    assertError(first, 'FAILED');
    assert.equal(writes('tab.create').length, 1);
    chrome.tabs.create = create;
    const restarted = await makeStore();
    assertError(await createSpotlightBridge(restarted)(message, SENDER), 'UNCERTAIN_RESULT');
    assert.deepEqual(writes('tab.create'), []);
    assert.equal(tabs.filter(tab => tab.url === 'https://uncertain.test/').length, 1);
});

test('the request journal is bounded and retains only a compact response', async () => {
    session[JOURNAL_KEY] = Array.from({ length: 110 }, (_, index) => ({ key: `old:${index}`, fingerprint: `old-${index}` }));
    const result = await createSpotlightBridge(await makeStore())(request('openTab', { url: DUPLICATE_URL }), SENDER);
    assert.equal(result.ok, true);
    assert.equal(session[JOURNAL_KEY].length, 100);
    assert.equal(session[JOURNAL_KEY][0].key, 'old:11');
    assert.deepEqual(Object.keys(session[JOURNAL_KEY].at(-1).response).sort(), ['ok', 'requestId', 'role', 'tabId', 'type', 'version']);
});

test('queued actions recheck pairing before execution', async () => {
    const store = await makeStore();
    journalHook = async () => { delete local[PEER_KEY]; };
    assertError(await createSpotlightBridge(store)(request('openTab', { url: DUPLICATE_URL }), SENDER), 'UNAUTHORIZED');
    assert.deepEqual(mutations, []);
});

test('queued actions re-read tabs after native removal instead of acting on an old snapshot', async () => {
    const store = await makeStore({ install: true });
    journalHook = async () => {
        journalHook = null;
        tabs = tabs.filter(tab => tab.id !== 2);
        chrome.tabs.onRemoved.emit(2, { windowId: 1, isWindowClosing: false });
        await settle(store);
    };
    assertError(await createSpotlightBridge(store)(request('activateTab', { tabId: 2 }), SENDER), 'STALE_TAB');
    assert.deepEqual(mutations, []);
});

test('native creation and activation events cannot override explicit bridge assignment', async () => {
    const store = await makeStore({ install: true });
    const create = chrome.tabs.create;
    chrome.tabs.create = options => create({ ...options, openerTabId: 1 });
    const result = await createSpotlightBridge(store)(request('openTab', { spaceId: 'b', url: 'https://child.test/' }), SENDER);
    await settle(store);
    assert.equal(result.ok, true);
    assert.equal(ownerOf(store.spaces, result.tabId).id, 'b');
    assert.equal(store.active[1], 'b');
    assert.equal(store.spaces.find(space => space.id === 'b').lastTab, result.tabId);
    assert.equal(store.spaces.find(space => space.id === 'a').temporaryTabs.includes(result.tabId), false);
});

test('stale sidebar patches preserve bridge-created tabs and their exact bookmark bindings', async () => {
    const store = await makeStore({ install: true });
    const before = clone(store.spaces);
    const after = clone(before);
    after[0].temporaryTabs = after[0].temporaryTabs.filter(id => id !== 1);
    after[1].temporaryTabs.push(1);
    after[1].color = 'green';
    const result = await createSpotlightBridge(store)(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-2' }), SENDER);
    await store.dispatch({ action: 'patch', before, after });
    await settle(store);
    assert.equal(ownerOf(store.spaces, result.tabId).id, 'a');
    assert.equal(local.pinnedTabStatesById[result.tabId].bookmarkId, 'twin-2');
    assert.equal(ownerOf(store.spaces, 1).id, 'b');
    assert.equal(store.spaces.find(space => space.id === 'b').color, 'green');
    assert.equal(store.spaces.find(space => space.id === 'a').spaceBookmarks.includes(result.tabId), true);
});

test('native pinning and tab replacement are reflected after their event queues settle', async () => {
    const store = await makeStore({ install: true });
    await chrome.tabs.update(2, { pinned: true });
    await settle(store);
    getTab(4).id = 40;
    chrome.tabs.onReplaced.emit(40, 4);
    await settle(store);
    const snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(snapshot.tabs.find(tab => tab.id === 2).spaceId, null);
    assert.equal(snapshot.tabs.find(tab => tab.id === 40).spaceId, 'a');
    assert.deepEqual(snapshot.spaces[0].pinnedTabIds, [40]);
});

test('registered external listeners retain the response channel and enforce pairing', async () => {
    const store = await makeStore();
    registerSpotlightBridge(store);
    assert.equal(chrome.runtime.onMessageExternal.listeners.length, 1);
    const listener = chrome.runtime.onMessageExternal.listeners[0];
    let keepAlive;
    const response = await new Promise(resolve => { keepAlive = listener(request('snapshot'), SENDER, resolve); });
    assert.equal(keepAlive, true);
    assert.equal(response.ok, true);
    const blocked = await new Promise(resolve => listener(request('snapshot'), { id: SELF }, resolve));
    assertError(blocked, 'UNAUTHORIZED');
});

test('production external bridge and header listeners answer only their own namespace', async () => {
    const store = await makeStore();
    store.run = work => work();
    store.transientWindows = { listUnlocked: async () => [] };
    registerLittleArcHeader(store);
    registerSpotlightBridge(store);
    const responses = [];
    const message = { type: HEADER_TYPE, action: 'inspect', source: { tabId: 2, windowId: 1, url: 'https://same.test/' } };
    const returns = chrome.runtime.onMessageExternal.listeners.map(listener => listener(message, SENDER, response => responses.push(response)));
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(returns, [true, undefined]);
    assert.deepEqual(responses, [{ success: true, context: null }]);
    const before = responses.length;
    for (const listener of chrome.runtime.onMessageExternal.listeners) assert.equal(listener({ type: 'unrelated-extension-feature' }, SENDER, response => responses.push(response)), undefined);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(responses.length, before);
});

test('dedicated sidebar messages bypass the queued workspace handler', async () => {
    const store = await makeStore(); registerSpotlightBridge(store);
    let calls = 0;
    chrome.sidePanel = { open: options => { calls++; assert.deepEqual(options, { tabId: 1 }); return Promise.resolve(); } };
    chrome.storage.local.get = (key, callback) => callback({ [PEER_KEY]: PEER });
    const listener = chrome.runtime.onMessageExternal.listeners[0];
    const response = await new Promise(resolve => listener({ type: 'arcify-sidebar', version: 1, requestId: 'side-1' },
        { id: PEER, frameId: 0, url: `chrome-extension://${PEER}/newtab.html`, origin: `chrome-extension://${PEER}`,
            tab: { id: 1, windowId: 1, active: true, url: 'chrome://newtab/' } }, resolve));
    assert.equal(response.ok, true); assert.equal(response.type, 'arcify-sidebar'); assert.equal(calls, 1);
    assert.equal(session[JOURNAL_KEY], undefined); assert.deepEqual(mutations, []);
});

test('internal launch rejects unknown sender and invalid window before contacting Spotlight', async () => {
    registerSpotlightBridge(await makeStore());
    const listener = chrome.runtime.onMessage.listeners[0];
    chrome.runtime.sendMessage = () => assert.fail('Invalid internal launch must not contact its peer');
    for (const [windowId, sender] of [[1, { id: PEER }], [-1, { id: SELF }]]) {
        const response = await new Promise(resolve => listener({ type: 'spotlightBridgeLaunch', windowId }, sender, resolve));
        assert.equal(response.ok, false);
        assert.equal(response.error.code, 'INVALID_REQUEST');
    }
    assert.equal(listener({ type: 'unrelated' }, { id: SELF }, () => assert.fail('Unrelated message')), undefined);
});


test('overlapping native pin and replacement events retain the replaced tab owner', async () => {
    const store = await makeStore({ install: true });
    await chrome.tabs.update(2, { pinned: true });
    getTab(4).id = 40;
    chrome.tabs.onReplaced.emit(40, 4);
    await settle(store);
    assert.equal((await getBridgeSnapshot(store, 1)).tabs.find(tab => tab.id === 40).spaceId, 'a');
});

test('bookmark URLs must pass the same safe-scheme checks as explicit navigation', async () => {
    nodes.push({ id: 'bookmarklet', parentId: 'folder-a', title: 'Bookmarklet', url: 'javascript:alert(1)' });
    const result = await createSpotlightBridge(await makeStore())(request('openBookmark', { spaceId: 'a', bookmarkId: 'bookmarklet' }), SENDER);
    assertError(result, 'UNSUPPORTED_URL');
    assert.deepEqual(mutations, []);
});

test('a bookmark removed while an action waits cannot fall back to a duplicate URL', async () => {
    const store = await makeStore();
    journalHook = async () => { journalHook = null; nodes = nodes.filter(node => node.id !== 'twin-2'); };
    assertError(await createSpotlightBridge(store)(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-2' }), SENDER), 'STALE_BOOKMARK');
    assert.deepEqual(mutations, []);
    assert.equal(local.pinnedTabStatesById[4].bookmarkId, 'twin-1');
});

test('a space removed by a sidebar write while an action waits cannot receive a new tab', async () => {
    const store = await makeStore();
    journalHook = async () => {
        journalHook = null;
        const before = clone(store.spaces);
        nodes = nodes.filter(node => node.id !== 'folder-b');
        await store.dispatch({ action: 'patch', before, after: before.filter(space => space.id !== 'b') });
    };
    assertError(await createSpotlightBridge(store)(request('openTab', { spaceId: 'b', url: 'https://new.test/' }), SENDER), 'STALE_SPACE');
    assert.deepEqual(writes('tab.create'), []);
});

test('internal launch handshakes before requesting a new-tab Spotlight launch', async () => {
    registerSpotlightBridge(await makeStore());
    const sent = [];
    chrome.runtime.sendMessage = (peer, message, callback) => {
        sent.push({ peer, message });
        callback({ type: BRIDGE_TYPE, version: BRIDGE_VERSION, requestId: message.requestId, role: 'spotlight', ok: true, extensionId: peer });
    };
    const listener = chrome.runtime.onMessage.listeners[0];
    const result = await new Promise(resolve => listener({ type: 'spotlightBridgeLaunch', windowId: 2 }, { id: SELF }, resolve));
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(sent.map(({ peer, message }) => [peer, message.command, message.windowId]), [[PEER, 'hello', 2], [PEER, 'launch', 2]]);
    assert.equal(sent[1].message.mode, 'new-tab');
    assert.notEqual(sent[0].message.requestId, sent[1].message.requestId);
});

test('internal launch does not open Spotlight when its handshake fails', async () => {
    registerSpotlightBridge(await makeStore());
    const sent = [];
    chrome.runtime.sendMessage = (peer, message, callback) => {
        sent.push(message);
        callback({ type: BRIDGE_TYPE, version: BRIDGE_VERSION + 1, requestId: message.requestId, role: 'spotlight', ok: true });
    };
    const result = await new Promise(resolve => chrome.runtime.onMessage.listeners[0]({ type: 'spotlightBridgeLaunch', windowId: 1 }, { id: SELF }, resolve));
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'VERSION_MISMATCH');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].command, 'hello');
});

test('a deleted unrelated bookmark folder warns without blocking snapshots or live-tab actions', async () => {
    const store = await makeStore();
    nodes = nodes.filter(node => node.id !== 'folder-empty');
    const handle = createSpotlightBridge(store);
    for (const message of [request('hello'), request('snapshot'), request('activateTab', { tabId: 2 }), request('activateSpace', { spaceId: 'empty' }), request('openTab', { spaceId: 'a', url: 'https://new.test/' })]) {
        const response = await handle(message, SENDER);
        assert.equal(response.ok, true, JSON.stringify(response));
        assert.deepEqual(response.snapshot.spaces.map(space => space.id), ['a', 'b', 'empty']);
        assert.deepEqual(response.snapshot.warnings.map(warning => [warning.code, warning.spaceId]), [['BOOKMARKS_UNAVAILABLE', 'empty']]);
        assert.equal(typeof response.snapshot.warnings[0].message, 'string');
        assert.equal(response.snapshot.bookmarks.length, 3);
    }
    assert.equal(writes('tab.create').length, 1);
    assert.deepEqual(writes('bookmark.create'), []);
    assert.equal(store.spaces.find(space => space.id === 'empty').bookmarkFolderId, 'folder-empty');
});

test('a space folder moved out of Arcify omits its bookmarks but preserves tab ownership', async () => {
    const store = await makeStore();
    nodes.find(node => node.id === 'folder-a').parentId = 'outside-root';
    const handle = createSpotlightBridge(store);
    const snapshot = (await handle(request('snapshot'), SENDER)).snapshot;
    assert.deepEqual(snapshot.warnings.map(warning => [warning.code, warning.spaceId]), [['BOOKMARKS_UNAVAILABLE', 'a']]);
    assert.deepEqual(snapshot.bookmarks.map(bookmark => bookmark.id), ['b-favorite']);
    assert.deepEqual(snapshot.spaces[0].tabIds, [4, 3, 1]);
    assert.equal(snapshot.tabs.find(tab => tab.id === 4).spaceId, 'a');
    assert.equal((await handle(request('activateSpace', { spaceId: 'a' }), SENDER)).ok, true);
    const before = mutations.length;
    const rejected = await handle(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-1' }), SENDER);
    assert.equal(rejected.ok, false);
    assert.deepEqual(mutations.slice(before), []);
    assert.deepEqual(writes('bookmark.create'), []);
});

test('an unreadable bookmark subtree produces no partial favorites and does not block unrelated spaces', async () => {
    const store = await makeStore();
    nodes.unshift({ id: 'readable-a-favorite', parentId: 'folder-a', title: 'Would be partial', url: 'https://partial.test/' });
    const getChildren = chrome.bookmarks.getChildren;
    chrome.bookmarks.getChildren = async id => {
        if (id === 'nested') throw new Error('Bookmark permission unavailable');
        return getChildren(id);
    };
    const handle = createSpotlightBridge(store);
    const response = await handle(request('snapshot'), SENDER);
    assert.equal(response.ok, true);
    assert.deepEqual(response.snapshot.warnings.map(warning => [warning.code, warning.spaceId]), [['BOOKMARKS_UNAVAILABLE', 'a']]);
    assert.deepEqual(response.snapshot.bookmarks.map(bookmark => bookmark.id), ['b-favorite']);
    assert.equal((await handle(request('navigateTab', { tabId: 1, url: 'https://destination.test/' }), SENDER)).ok, true);
    assert.equal((await handle(request('openBookmark', { spaceId: 'b', bookmarkId: 'b-favorite' }), SENDER)).ok, true);
    const rejected = await handle(request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-2' }, 'unreadable-pin'), SENDER);
    assert.equal(rejected.ok, false);
    assert.equal(writes('tab.create').length, 1);
    assert.deepEqual(writes('bookmark.create'), []);
});


test('internal launch rejects a handshake with a different declared extension identity', async () => {
    registerSpotlightBridge(await makeStore());
    const sent = [];
    chrome.runtime.sendMessage = (peer, message, callback) => {
        sent.push(message);
        callback({ type: BRIDGE_TYPE, version: BRIDGE_VERSION, requestId: message.requestId,
            role: 'spotlight', ok: true, extensionId: SELF });
    };
    const result = await new Promise(resolve => chrome.runtime.onMessage.listeners[0](
        { type: 'spotlightBridgeLaunch', windowId: 1 }, { id: SELF }, resolve));
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'INVALID_RESPONSE');
    assert.equal(sent.length, 1);
});

test('startup launcher is excluded from bridge tab classification even if native-pinned or pending', async () => {
    const launcher = chrome.runtime.getURL('startup-launcher.html');
    tabs.push({ id: 80, windowId: 1, url: launcher, title: 'Open Arcify sidebar', pinned: true },
        { id: 81, windowId: 1, url: 'about:blank', pendingUrl: launcher, title: 'Loading' });
    const store = await makeStore();
    const snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(snapshot.tabs.some(tab => [80, 81].includes(tab.id)), false);
    assert.equal(snapshot.spaces.some(space => space.tabIds.some(id => [80, 81].includes(id))), false);
    assert.equal(snapshot.tabs.some(tab => tab.id === 5 && tab.pinned), true, 'Regular native pins stay available');
});

test('persistent Favorites hello, snapshot and open use the same SpaceStore queue and exact source-independent binding', async () => {
    const { FavoriteStore } = await import('../../favorite-store.js');
    const store = await makeStore({ install: true });
    const favorites = new FavoriteStore(store); favorites.install();
    const added = await favorites.dispatch({ type: 'favoriteStore', action: 'addBookmark', windowId: 1,
        spaceId: 'a', bookmarkFolderId: 'folder-a', bookmarkId: 'twin-2', parentId: 'nested' });
    const favoriteId = added.favorites[0].id;
    const handle = createSpotlightBridge(store);
    const hello = await handle(request('hello'), SENDER);
    assert(hello.capabilities.includes('persistentFavorites'));
    assert.deepEqual(hello.snapshot.favorites, added.favorites);
    assert.equal(hello.snapshot.tabs.find(tab => tab.id === added.tab.id).spaceId, null);
    getTab(added.tab.id).url = 'https://navigated-favorite.test/';
    nodes = nodes.filter(node => node.id !== 'twin-2');
    const response = await handle(request('openFavorite', { favoriteId }), SENDER);
    assert.equal(response.ok, true, JSON.stringify(response)); assert.equal(response.tabId, added.tab.id);
    assert.equal(response.snapshot.favorites[0].url, DUPLICATE_URL);
    assert.equal(getTab(added.tab.id).url, 'https://navigated-favorite.test/');
    assert.equal(writes('tab.create').length, 1);
});

test('local retained icon never widens the strict v1 Favorites snapshot consumed by existing Spotlight peers', async () => {
    const { FavoriteStore } = await import('../../favorite-store.js');
    const record = { id: 'retained', title: 'Saved', url: DUPLICATE_URL, sourceBookmarkId: null };
    local.persistentFavorites = [record];
    local.favoriteIconCache = { version: 1, entries: [{ favoriteId: record.id, url: record.url, faviconDataUrl: pngIcon() }] };
    const store = await makeStore(); new FavoriteStore(store);
    const snapshot = await getBridgeSnapshot(store, 1);
    assert.deepEqual(snapshot.favorites, [{ ...record, tabId: null }]);
    assert.equal(local.favoriteIconCache.entries[0].faviconDataUrl, pngIcon());
    assert.deepEqual(local.persistentFavorites, [record]);
});

for (const [label, ordinary, pinned, change, expectedTabId, adopting = false] of [
    ['pinned unchanged', false, true, () => {}, 5],
    ['pinned closes', false, true, () => { tabs = tabs.filter(tab => tab.id !== 5); }, null],
    ['pinned moves windows', false, true, () => { getTab(5).windowId = 2; }, null],
    ['pinned unpins', false, true, () => { getTab(5).pinned = false; }, null],
    ['pinned unpins with retained adoption receipt', false, true, () => { getTab(5).pinned = false; }, null, true],
    ['pinned navigates', false, true, () => { getTab(5).url = 'https://navigated.test/'; }, 5],
    ['ordinary stays unpinned', true, false, () => {}, 5],
    ['ordinary repins', true, false, () => { getTab(5).pinned = true; }, 5],
    ['ordinary unpins', true, true, () => { getTab(5).pinned = false; }, 5],
    ['ordinary closes', true, false, () => { tabs = tabs.filter(tab => tab.id !== 5); }, null],
    ['ordinary moves windows', true, false, () => { getTab(5).windowId = 2; }, null]
]) test(`snapshot exports the final native Favorite sample when ${label} between reads`, async () => {
    const { FavoriteStore } = await import('../../favorite-store.js');
    const saved = { id: 'exact-favorite', title: 'Saved identity', url: DUPLICATE_URL, sourceBookmarkId: 'twin-2' };
    local.persistentFavorites = [saved];
    session.favoriteSession = { version: 1, bindings: [{ favoriteId: saved.id, windowId: 1, tabId: 5,
        ...(ordinary ? { mode: 'ordinary' } : {}) }], attempts: adopting
        ? [{ favoriteId: saved.id, windowId: 1, tabId: 5, url: saved.url, kind: 'adopt' }] : [] };
    Object.assign(getTab(5), { pinned, url: DUPLICATE_URL });
    tabs.push({ ...clone(getTab(5)), id: 6, pinned: true, title: 'Equal-URL unrelated native pin' });
    const store = new SpaceStore(), favorites = new FavoriteStore(store, { captureIcon: async () => null });
    await store.run(() => {});
    const before = { items: clone(favorites.items), state: clone(favorites.state), saved: clone(local.persistentFavorites),
        session: clone(session.favoriteSession), bookmarks: clone(nodes) };
    const read = favorites.read.bind(favorites);
    let readCount = 0;
    favorites.read = async windowId => {
        const result = await read(windowId);
        assert.equal(result.favorites[0].tabId, 5, 'The first native sample has the exact live binding');
        readCount++;
        change(); // Native change is external to the serialized worker queue.
        return result;
    };
    mutations.length = 0;
    const snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(readCount, 1, 'No read or mutation retries');
    assert.deepEqual(snapshot.favorites, [{ ...saved, tabId: expectedTabId }]);
    const bound = snapshot.tabs.find(tab => tab.id === expectedTabId);
    if (expectedTabId !== null) {
        assert.equal(bound.windowId, 1);
        assert.equal(bound.spaceId, null);
        assert.equal(bound.pinned, Boolean(getTab(5).pinned));
    }
    assert(snapshot.tabs.some(tab => tab.id === 6), 'Unrelated equal-URL pin remains independent');
    assert.deepEqual({ items: favorites.items, state: favorites.state, saved: local.persistentFavorites,
        session: session.favoriteSession, bookmarks: nodes }, before, 'Projection cannot rewrite durable links or session ownership');
    assert.deepEqual(mutations, [], 'Snapshot must not mutate native tabs, windows or bookmarks');
});

test('closed persistent Favorite opens once through paired journal, rejects stale IDs/fields/peer/window, and survives worker recreation', async () => {
    const { FavoriteStore } = await import('../../favorite-store.js');
    const store = await makeStore({ install: true }); const favorites = new FavoriteStore(store); favorites.install();
    const added = await favorites.dispatch({ type: 'favoriteStore', action: 'addTab', windowId: 1, tabId: 5 });
    const favoriteId = added.favorites[0].id;
    tabs = tabs.filter(tab => tab.id !== 5); chrome.tabs.onRemoved.emit(5, { isWindowClosing: false }); await settle(store);
    const handle = createSpotlightBridge(store);
    assert.equal((await handle(request('snapshot'), SENDER)).snapshot.favorites[0].tabId, null);
    const open = request('openFavorite', { favoriteId }, 'open-saved');
    const first = await handle(open, SENDER), replay = await createSpotlightBridge(store)(open, SENDER);
    assert.equal(first.ok, true, JSON.stringify(first)); assert.equal(replay.tabId, first.tabId);
    assert.equal(first.snapshot.favorites[0].tabId, first.tabId); assert.equal(writes('tab.create').length, 1);
    assertError(await handle(request('openFavorite', { favoriteId: 'removed' }, 'stale-saved'), SENDER), 'STALE_FAVORITE');
    assertError(await handle(request('openFavorite', { favoriteId, url: 'https://injected.test/' }, 'bad-saved'), SENDER), 'INVALID_REQUEST');
    assertError(await handle(request('openFavorite', { favoriteId }, 'wrong-peer'), { id: SELF }), 'UNAUTHORIZED');
    assertError(await handle(request('openFavorite', { favoriteId, windowId: 3 }, 'popup-saved'), SENDER), 'INVALID_WINDOW');
    assert.equal(writes('tab.create').length, 1);
});


test('existing bookmark activation honors the late guard before Space activation or tab focus', async () => {
    const store = await makeStore(); store.active[1] = 'b';
    const snapshot = await getBridgeSnapshot(store, 1); mutations.length = 0;
    let checks = 0;
    await assert.rejects(runBridgeAction(store, request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-1' }), snapshot,
        { beforeMutation: async () => { checks++; throw Object.assign(new Error('Pairing changed'), { code: 'UNAUTHORIZED' }); } }), { code: 'UNAUTHORIZED' });
    assert.equal(checks, 1); assert.equal(store.active[1], 'b'); assert.deepEqual(mutations, []);
});

test('pairing revocation during tab activation suppresses the later window focus', async () => {
    const store = await makeStore();
    local[PAIRING_GENERATION_KEY] = crypto.randomUUID();
    const update = chrome.tabs.update;
    chrome.tabs.update = async (id, changes) => {
        const tab = await update(id, changes);
        // A disconnect/reconnect can retain the same peer ID but revokes the request.
        if (changes.active) local[PAIRING_GENERATION_KEY] = crypto.randomUUID();
        return tab;
    };
    assertError(await createSpotlightBridge(store)(request('activateTab', { tabId: 5 }), SENDER), 'UNAUTHORIZED');
    assert.deepEqual(writes('tab.update'), [['tab.update', 5, { active: true }]]);
    assert.deepEqual(writes('window.update'), []);
});

test('registered New Tab row uses the real SpaceStore queue and owns one default-provider fallback in an empty Space', async () => {
    const store = await makeStore({ install: true }); store.active[1] = 'empty';
    delete local[PEER_KEY]; windows.find(window => window.id === 1).focused = true;
    const create = chrome.tabs.create;
    chrome.tabs.create = options => create({ ...options, url: `chrome-extension://${PEER}/newtab.html`, openerTabId: 1 });
    registerSpotlightBridge(store);
    const request = { type: 'spotlightBridgeLaunch', windowId: 1, spaceId: 'empty', fallbackToNewTab: true };
    const sender = { id: SELF, url: chrome.runtime.getURL('sidebar.html'), origin: `chrome-extension://${SELF}`, frameId: 0 };
    const result = await new Promise(resolve => chrome.runtime.onMessage.listeners[0](request, sender, resolve));
    await settle(store);
    assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.outcome, 'new-tab');
    assert.equal(ownerOf(store.spaces, result.tabId)?.id, 'empty'); assert.equal(store.active[1], 'empty');
    assert.equal(writes('tab.create').length, 1); assert.equal(getTab(result.tabId).windowId, 1); assert.equal(getTab(result.tabId).active, true);
    assert.equal(writes('tab.update').filter(call => call[1] !== result.tabId).length, 0);
});

for (const inverted of [false, true]) for (const top of [false, true]) test(`bridge-created Today tab requests standalone visible placement inverted=${inverted} top=${top}`, async () => {
    local.todayOrderRepresentation = { version: 1, inverted };
    sync.todayNewTabsAtTop = top;
    const store = await makeStore({ install: true });
    const pins = structuredClone(store.spaces.map(space => space.spaceBookmarks)), bookmarks = clone(nodes);
    const before = store.spaces.find(space => space.id === 'a').temporaryTabs.filter(id => getTab(id).windowId === 1);
    const response = await createSpotlightBridge(store)(request('openTab', { spaceId: 'a', url: DUPLICATE_URL }), SENDER);
    assert.equal(response.ok, true, JSON.stringify(response)); await settle(store);
    const ids = store.spaces.find(space => space.id === 'a').temporaryTabs.filter(id => getTab(id).windowId === 1);
    const visible = inverted ? [...ids].reverse() : ids;
    assert.equal(visible[top ? 0 : visible.length - 1], response.tabId);
    assert.deepEqual(ids.filter(id => id !== response.tabId), before);
    assert.deepEqual(store.spaces.map(space => space.spaceBookmarks), pins); assert.deepEqual(nodes, bookmarks);
    assert.equal(writes('tab.create').length, 1);
});

test('custom Space tints keep the exact v1 snapshot shape and named native group color', async () => {
    local.spaces[0].customTint = '#ff0044'; local.spaces[1].customTint = '#000000';
    const store = await makeStore(), snapshot = await getBridgeSnapshot(store, 1);
    assert.equal(snapshot.spaces[0].color, 'blue'); assert.equal(snapshot.spaces[1].color, 'red');
    for (const item of snapshot.spaces) {
        assert.equal(Object.hasOwn(item, 'customTint'), false);
        assert.deepEqual(Object.keys(item).sort(), ['bookmarkFolderId', 'color', 'id', 'name', 'pinnedTabIds', 'tabIds', 'temporaryTabIds'].sort());
    }
    store.spaces[0].color = 'var(--untrusted)';
    assert.equal((await getBridgeSnapshot(store, 1)).spaces[0].color, 'grey');
});

test('optional archive capabilities stay out of legacy hello and exact actions require negotiation', async () => {
    const store = await makeStore(), bridge = createSpotlightBridge(store);
    const legacy = await bridge(request('hello'), SENDER); assert(!legacy.capabilities.includes('archiveActionsV1'));
    const hello = await bridge(request('hello', { supportedFeatures: ['globalFavoritesV1', 'archiveActionsV1'] }), SENDER); assert(hello.capabilities.includes('archiveActionsV1'));
    assertError(await bridge(request('archiveContext', { tabId: 1 }), SENDER), 'UNSUPPORTED_FEATURE');
});
test('real bridge restores one exact same-URL archive in original Space and source window, with one durable create', async () => {
    archiveCreateLifecycle = true;
    const store = await makeStore(), bridge = createSpotlightBridge(store);
    local.archivedTabs = [{ entryId: 'archived-first', name: 'First archived twin', url: DUPLICATE_URL, spaceId: 'b', archivedAt: 1, legacy: 'retain' },
        { entryId: 'archived-second', name: 'Second archived twin', url: DUPLICATE_URL, spaceId: 'a', archivedAt: 2, legacy: 'retain-too' }];
    const beforeNodes = clone(nodes), beforeBindings = clone(local.pinnedTabStatesById), beforeOtherWindow = session.activeSpaces[2];
    const features = ['globalFavoritesV1', 'archiveActionsV1'];
    const prepared = await bridge(request('archiveContext', { tabId: 1, supportedFeatures: features }), SENDER);
    assert.equal(prepared.ok, true, JSON.stringify(prepared)); assert.equal(prepared.archiveActions.entries.length, 2);
    const { context, viewId } = prepared.archiveActions;
    const restore = request('reopenArchivedTab', { context, viewId, entryId: 'archived-first', supportedFeatures: features });
    const response = await bridge(restore, SENDER); assert.equal(response.ok, true, JSON.stringify(response));
    assert.equal(response.archiveResult.entryId, 'archived-first'); assert.equal(response.archiveResult.spaceId, 'b'); assert.equal(response.archiveResult.consumed, true);
    assert.equal(response.snapshot.tabs.find(tab => tab.id === response.archiveResult.tabId).spaceId, 'b');
    assert.equal(writes('tab.create').length, 1); assert.equal(writes('tab.create')[0][1].windowId, 1);
    assert.equal(local.archivedTabs.length, 1); assert.equal(local.archivedTabs[0].entryId, 'archived-second');
    assert.deepEqual(nodes, beforeNodes); assert.deepEqual(local.pinnedTabStatesById, beforeBindings); assert.equal(session.activeSpaces[2], beforeOtherWindow);
    assert.equal(local.archiveReopenClaims.entries['archived-first'].phase, 'consumed');
    const replay = await bridge(restore, SENDER); assert.equal(replay.ok, true); assert.equal(writes('tab.create').length, 1);
    assertError(await bridge({ ...restore, requestId: 'new-request' }, SENDER), 'STALE_ARCHIVE');
});
test('changed private archive record refuses exact bridge action, including unknown legacy field changes', async () => {
    const store = await makeStore(), bridge = createSpotlightBridge(store);
    local.archivedTabs = [{ entryId: 'archived', name: 'Archived', url: DUPLICATE_URL, spaceId: 'b', archivedAt: 1, legacy: 'old' }];
    const features = ['globalFavoritesV1', 'archiveActionsV1'];
    const prepared = await bridge(request('archiveContext', { tabId: 1, supportedFeatures: features }), SENDER);
    local.archivedTabs[0].legacy = 'changed';
    assertError(await bridge(request('reopenArchivedTab', { context: prepared.archiveActions.context, viewId: prepared.archiveActions.viewId, entryId: 'archived', supportedFeatures: features }), SENDER), 'STALE_ARCHIVE');
    assert.equal(writes('tab.create').length, 0); assert.equal(local.archivedTabs[0].legacy, 'changed');
});

for (const phase of ['assignment', 'selection']) test(`Archive ${phase} persist refusal reloads durable state before a later native-event persist`, async () => {
    archiveCreateLifecycle = true;
    const store = await makeStore(), bridge = createSpotlightBridge(store);
    local.archivedTabs = [{ entryId: 'archive-refusal', name: 'Archived', url: DUPLICATE_URL, spaceId: 'b', archivedAt: 1 }];
    const features = ['globalFavoritesV1', 'archiveActionsV1'];
    const prepared = await bridge(request('archiveContext', { tabId: 1, supportedFeatures: features }), SENDER);
    const persist = store.persist.bind(store); let rejected = false;
    store.persist = async options => {
        const selectedPhase = options?.beforeWrite && (phase === 'assignment' ? options.skipGroupSync === true : !options.skipGroupSync);
        if (!rejected && selectedPhase) { rejected = true; local[PEER_KEY] = 'c'.repeat(32); }
        return persist(options);
    };
    const result = await bridge(request('reopenArchivedTab', { context: prepared.archiveActions.context, viewId: prepared.archiveActions.viewId,
        entryId: 'archive-refusal', supportedFeatures: features }), SENDER);
    assert.equal(result.ok, false); assert.equal(rejected, true); assert.equal(store.initialized, false);
    assert.equal(session.activeSpaces[1], 'a'); assert.equal(writes('tab.create').length, 1);
    const created = tabs.find(tab => tab.id === 100);
    await store.run(() => store.persist());
    assert.equal(store.initialized, true); assert.equal(session.activeSpaces[1], 'a');
    const owners = store.spaces.filter(space => space.temporaryTabs.includes(created.id));
    assert.deepEqual(owners.map(space => space.id), phase === 'assignment' ? [] : ['b']);
    assert.equal(local.archivedTabs.length, phase === 'assignment' ? 1 : 0);
    assert.equal(local.archiveReopenClaims.entries['archive-refusal'].phase, phase === 'assignment' ? 'created' : 'consumed');
    assert.equal(writes('tab.create').length, 1);
});


test('shared Today is opt-in and leaves legacy local snapshot membership unchanged',async()=>{
 const store=await makeStore();const bridge=createSpotlightBridge(store);
 const legacy=await bridge(request('hello'),SENDER);assert.equal(legacy.ok,true);assert.equal(legacy.snapshot.sharedToday,undefined);
 const shared=await bridge(request('hello',{supportedFeatures:['sharedTodayV1']},'shared-hello'),SENDER);
 assert.equal(shared.ok,true,JSON.stringify(shared));assert(shared.capabilities.includes('sharedTodayV1'));
 assert.deepEqual(shared.snapshot.sharedToday.map(r=>r.id),[3,1,11,2,12]);
 assert.deepEqual(shared.snapshot.tabs.map(t=>t.id),legacy.snapshot.tabs.map(t=>t.id));
 assert.deepEqual(shared.snapshot.spaces,legacy.snapshot.spaces);assert.equal(mutations.length,0);
});
test('shared Today external command retains pairing and exact folder/window identity checks',async()=>{
 const store=await makeStore();const bridge=createSpotlightBridge(store);
 const base={tabId:11,ownerWindowId:2,spaceId:'a',bookmarkFolderId:'folder-a',supportedFeatures:['sharedTodayV1']};
 const bad=await bridge(request('openSharedToday',{...base,bookmarkFolderId:'other'},'bad-shared'),SENDER);assertError(bad,'STALE_SHARED_TODAY');assert.equal(mutations.length,0);
 const unmarked={...base};delete unmarked.supportedFeatures;assertError(await bridge(request('openSharedToday',unmarked,'unmarked'),SENDER),'INVALID_REQUEST');
 const original=chrome.windows.update;chrome.windows.update=async(id,update)=>{const result=await original(id,update);Object.assign(windows.find(w=>w.id===id),update);return {...result,...update};};
 const response=await bridge(request('openSharedToday',base,'open-shared'),SENDER);assert.equal(response.ok,true,JSON.stringify(response));assert.equal(response.tabId,11);assert.equal(store.active[1],'a');assert.equal(store.active[2],'a');assert.equal(getTab(11).windowId,2);assert.equal(writes('tab.create').length,0);assert.equal(writes('tab.move').length,0);assert.equal(writes('tab.update').length,1);
 const replay=await bridge(request('openSharedToday',base,'open-shared'),SENDER);assert.equal(writes('tab.update').length,1);assert.equal(replay.ok,true);
});

test('helper capability is negotiated and ordinary helper opening retains selected Space semantics', async () => {
    const store = await makeStore(), handle = createSpotlightBridge(store), payload = helperPayload();
    getTab(1).url = payload.helperSource.url;
    chrome.runtime.sendMessage = (peer, message, reply) => {
        assert.equal(peer, PEER); assert.equal(message.type, 'arcify-helper-source');
        assert.equal(message.tabId, 1); assert.equal(message.windowId, 1); reply({ live: true });
    };
    const hello = await handle(request('hello', { supportedFeatures: ['helperSourceV1'] }), SENDER);
    assert(hello.capabilities.includes('helperSourceV1'));
    const response = await handle(request('openTab', payload), SENDER);
    assert.equal(response.ok, true, JSON.stringify(response)); assert.equal(writes('tab.create').length, 1);
    assert.equal(ownerOf(store.spaces, response.tabId).id, 'a');
});

for (const kind of ['move', 'move-back', 'same-url-navigation']) test(`helper ${kind} in provider queue rejects before tab creation`, async () => {
    const store = await makeStore(), payload = helperPayload(); getTab(1).url = payload.helperSource.url;
    chrome.runtime.sendMessage = (peer, message, reply) => reply({ live: true });
    journalHook = async () => {
        if (kind === 'same-url-navigation') chrome.tabs.onUpdated.emit(1, { status: 'loading' });
        else { getTab(1).windowId = 2; chrome.tabs.onDetached.emit(1, { oldWindowId: 1 }); if (kind === 'move-back') getTab(1).windowId = 1; }
    };
    const response = await createSpotlightBridge(store)(request('openTab', payload), SENDER);
    assertError(response, 'STALE_HELPER_SOURCE'); assert.equal(writes('tab.create').length, 0);
});

test('helper event fence rejects ABA during provider native read after successful peer attestation', async () => {
    const store = await makeStore(), payload = helperPayload(); getTab(1).url = payload.helperSource.url;
    let attested = false; const get = chrome.tabs.get;
    chrome.runtime.sendMessage = (peer, message, reply) => { attested = true; reply({ live: true }); };
    chrome.tabs.get = async id => {
        const value = await get(id);
        if (attested && id === 1) { chrome.tabs.onDetached.emit(1, { oldWindowId: 1 }); attested = false; }
        return value;
    };
    assertError(await createSpotlightBridge(store)(request('openTab', payload), SENDER), 'STALE_HELPER_SOURCE');
    assert.equal(writes('tab.create').length, 0);
});

test('provider rechecks pairing after helper attestation before mutation', async () => {
    const store = await makeStore(), payload = helperPayload(); getTab(1).url = payload.helperSource.url;
    chrome.runtime.sendMessage = (peer, message, reply) => { delete local[PEER_KEY]; reply({ live: true }); };
    assertError(await createSpotlightBridge(store)(request('openTab', payload), SENDER), 'UNAUTHORIZED');
    assert.equal(writes('tab.create').length, 0);
});

test('helper source rejects absent negotiation, foreign helper URL and refused grant', async () => {
    const store = await makeStore(), handle = createSpotlightBridge(store), payload = helperPayload(); getTab(1).url = payload.helperSource.url;
    const { supportedFeatures, ...unnegotiated } = payload;
    assertError(await handle(request('openTab', unnegotiated, 'unnegotiated'), SENDER), 'INVALID_REQUEST');
    assertError(await handle(request('openTab', { ...payload, helperSource: { ...payload.helperSource, url: `chrome-extension://${SELF}/newtab.html`, nativeUrl: `chrome-extension://${SELF}/newtab.html` } }, 'foreign'), SENDER), 'STALE_HELPER_SOURCE');
    chrome.runtime.sendMessage = (peer, message, reply) => reply({ live: false });
    assertError(await handle(request('openTab', payload, 'refused'), SENDER), 'STALE_HELPER_SOURCE');
    assert.equal(writes('tab.create').length, 0);
});

for (const nativeUrl of ['chrome://newtab', 'chrome://newtab/']) test(`provider accepts own helper document attested over exact native alias ${nativeUrl}`, async () => {
    const store = await makeStore(), payload = helperPayload();
    payload.helperSource.nativeUrl = nativeUrl; getTab(1).url = nativeUrl;
    chrome.runtime.sendMessage = (peer, message, reply) => {
        assert.equal(peer, PEER); assert.equal(message.url, `chrome-extension://${PEER}/newtab.html`);
        assert.equal(message.nativeUrl, nativeUrl); assert.equal(message.tabId, 1); reply({ live: true });
    };
    const response = await createSpotlightBridge(store)(request('openTab', payload), SENDER);
    assert.equal(response.ok, true, JSON.stringify(response)); assert.equal(writes('tab.create').length, 1);
});

for (const changed of ['chrome://newtab', `chrome-extension://${PEER}/newtab.html`, 'https://other.test/']) test(`provider rejects captured native alias changed to ${changed} during attestation without an event`, async () => {
    const store = await makeStore(), payload = helperPayload();
    payload.helperSource.nativeUrl = 'chrome://newtab/'; getTab(1).url = payload.helperSource.nativeUrl;
    chrome.runtime.sendMessage = (peer, message, reply) => { getTab(1).url = changed; reply({ live: true }); };
    assertError(await createSpotlightBridge(store)(request('openTab', payload), SENDER), 'STALE_HELPER_SOURCE');
    assert.equal(writes('tab.create').length, 0);
});

test('provider never accepts an aliased helper owned by a different extension document', async () => {
    const store = await makeStore(), payload = helperPayload();
    payload.helperSource.nativeUrl = 'chrome://newtab/'; payload.helperSource.url = `chrome-extension://${SELF}/newtab.html`; getTab(1).url = 'chrome://newtab/';
    let challenged = false; chrome.runtime.sendMessage = () => { challenged = true; };
    assertError(await createSpotlightBridge(store)(request('openTab', payload), SENDER), 'STALE_HELPER_SOURCE');
    assert.equal(challenged, false); assert.equal(writes('tab.create').length, 0);
});

test('Spotlight uses the native title of an unidentified saved pin but keeps a same-URL Today alias', async () => {
    local.spaces[0].spaceBookmarks.push(1);
    local.spaces[0].temporaryTabs = local.spaces[0].temporaryTabs.filter(id => id !== 1);
    local.tabNameOverridesById = {1:{name:'Stale guessed pin name'},2:{name:'My Today alias'}};
    const snapshot=await getBridgeSnapshot(await makeStore(),1);
    assert.equal(snapshot.tabs.find(t=>t.id===1).title,'First');
    assert.equal(snapshot.tabs.find(t=>t.id===2).title,'My Today alias');
    assert.equal(local.tabNameOverridesById[1].name,'Stale guessed pin name');
    assert.equal(snapshot.bookmarks.find(m=>m.id==='twin-2').tabId,null);
    assert.deepEqual(mutations,[]);
});

for (const mode of ['same URL', 'pending URL', 'multiple exact copies', 'stale Today binding']) {
    test('Spotlight openBookmark preserves existing documents and refuses ' + mode, async () => {
        if (mode !== 'stale Today binding') {
            local.spaces[0].temporaryTabs = [1, 11];
            local.spaces[0].spaceBookmarks.push(3);
        }
        if (mode === 'same URL') getTab(3).url = DUPLICATE_URL;
        if (mode === 'pending URL') getTab(3).pendingUrl = DUPLICATE_URL;
        const bookmarkId = mode === 'multiple exact copies' ? 'twin-1' : 'twin-2';
        if (mode === 'multiple exact copies' || mode === 'stale Today binding') {
            local.pinnedTabStatesById[3] = { bookmarkId, pinnedUrl: DUPLICATE_URL };
        }
        const store = await makeStore();
        const before = clone({ tabs, nodes, bindings: local.pinnedTabStatesById });
        const response = await createSpotlightBridge(store)(request('openBookmark', { spaceId: 'a', bookmarkId }), SENDER);
        assertError(response, 'STALE_BOOKMARK');
        assert.deepEqual(mutations, []);
        assert.deepEqual({ tabs, nodes, bindings: local.pinnedTabStatesById }, before);
    });
}

test('Spotlight openBookmark rechecks canonical ownership and a fresh strip before creating from stale results', async () => {
    const store = await makeStore();
    const snapshot = await getBridgeSnapshot(store, 1);
    const current = store.spaces.find(space => space.id === 'a');
    current.temporaryTabs = [1, 11]; current.spaceBookmarks.push(3);
    local.pinnedTabStatesById[3] = { bookmarkId: 'twin-2', pinnedUrl: DUPLICATE_URL };
    const result = await runBridgeAction(store, request('openBookmark', { spaceId: 'a', bookmarkId: 'twin-2' }), snapshot);
    assert.equal(result.tabId, 3);
    assert.deepEqual(writes('tab.create'), []);
    assert.deepEqual(writes('tab.update'), [['tab.update', 3, { active: true }]]);
    assert.equal(getTab(3).url, 'https://third.test/');
});

for (const id of ['twin-1', 'twin-2']) test('Spotlight pin changed during the final pairing guard cannot activate or create ' + id, async () => {
    const store = await makeStore();
    const snapshot = await getBridgeSnapshot(store, 1);
    mutations.length = 0;
    await assert.rejects(runBridgeAction(store, request('openBookmark', { spaceId: 'a', bookmarkId: id }), snapshot, {
        beforeMutation: async () => {
            const previous = clone(local.pinnedTabStatesById);
            local.pinnedTabStatesById[4].bookmarkId = 'twin-2';
            chrome.storage.onChanged.emit({ pinnedTabStatesById: { oldValue: previous, newValue: local.pinnedTabStatesById } }, 'local');
        }
    }), /changed/);
    assert.deepEqual(mutations, []);
});

test('Spotlight refuses a competing pending page with a newly stale bookmark ID', async () => {
    const store = await makeStore();
    const snapshot = await getBridgeSnapshot(store, 1);
    const current = store.spaces.find(space => space.id === 'a');
    current.temporaryTabs = [1, 11]; current.spaceBookmarks.push(3);
    getTab(3).pendingUrl = DUPLICATE_URL;
    local.pinnedTabStatesById[3] = { bookmarkId: 'removed', pinnedUrl: 'https://old.invalid/' };
    await assert.rejects(runBridgeAction(store, request('openBookmark', { spaceId:'a', bookmarkId:'twin-2' }), snapshot),
        error => error.code === 'STALE_BOOKMARK');
    assert.deepEqual(mutations, []);
    assert.equal(local.pinnedTabStatesById[3].bookmarkId, 'removed');
});

for (const [phase, changes] of [
    ['space', ['rebind', 'owner', 'detach', 'new activation', 'unrelated binding', 'unrelated Space', 'foreign activation']],
    ['tab', ['rebind', 'owner', 'detach', 'new activation', 'active Space', 'bookmark', 'native pin', 'replacement']],
    ['window', ['rebind', 'owner', 'detach', 'new activation', 'active Space', 'bookmark', 'unrelated binding', 'foreign activation']]
]) for (const change of changes) {
    test('live Spotlight pin at ' + phase + ' boundary checks ' + change, async () => {
        const store = await makeStore();
        store.active[1] = 'b';
        const snapshot = await getBridgeSnapshot(store, 1);
        const before = clone(nodes), command = request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' });
        const tabEvents = ['onActivated','onRemoved','onDetached','onReplaced','onUpdated'].map(name => chrome.tabs[name]);
        const events = [...tabEvents, chrome.storage.onChanged, chrome.bookmarks.onRemoved];
        const counts = events.map(e => e.listeners.length);
        let checks = 0;
        const mutate = () => {
            if (change === 'rebind' || change === 'unrelated binding') {
                const oldValue = clone(local.pinnedTabStatesById);
                local.pinnedTabStatesById[change === 'rebind' ? 4 : 12] = { bookmarkId:'twin-2', pinnedUrl:DUPLICATE_URL };
                chrome.storage.onChanged.emit({ pinnedTabStatesById:{ oldValue, newValue:local.pinnedTabStatesById } }, 'local');
            }
            if (change === 'unrelated Space') {
                const oldValue = clone(store.spaces);
                store.spaces[1].temporaryTabs.reverse();
                chrome.storage.onChanged.emit({ spaces:{ oldValue, newValue:store.spaces } }, 'local');
            }
            if (change === 'owner') { store.spaces[0].spaceBookmarks = []; store.spaces[1].spaceBookmarks.push(4); }
            if (change === 'active Space') store.active[1] = 'b';
            if (change === 'bookmark') chrome.bookmarks.onRemoved.emit('nested', { parentId:'folder-a' });
            if (change === 'detach') { getTab(4).windowId = 2; chrome.tabs.onDetached.emit(4, { oldWindowId:1 }); }
            if (change === 'replacement') chrome.tabs.onReplaced.emit(40, 4);
            if (change === 'native pin') { getTab(4).pinned = true; chrome.tabs.onUpdated.emit(4, { pinned:true }, getTab(4)); }
            if (change === 'new activation') chrome.tabs.onActivated.emit({ windowId:1, tabId:2 });
            if (change === 'foreign activation') chrome.tabs.onActivated.emit({ windowId:2, tabId:12 });
        };
        const operation = runBridgeAction(store, command, snapshot, { beforeMutation:async () => {
            if (['space','tab','window'][checks++] === phase) mutate();
        } });
        const unchanged = change.startsWith('unrelated') || change === 'foreign activation';
        if (unchanged) assert.equal((await operation).tabId, 4);
        else await assert.rejects(operation, /changed|stale|moved/i);
        if (phase === 'space' && !unchanged) assert.equal(store.active[1], 'b');
        assert.deepEqual(writes('tab.update'), unchanged || phase === 'window' ? [['tab.update',4,{ active:true }]] : []);
        assert.deepEqual(writes('window.update'), unchanged ? [['window.update',1,{ focused:true }]] : []);
        assert.deepEqual(writes('tab.create'), []);
        assert.deepEqual(nodes, before);
        assert.deepEqual(events.map(e => e.listeners.length), counts);
    });
}

for (const during of ['normal switch', 'binding after switch', 'detached after update', 'inactive after update']) {
    test('real Spotlight bridge rechecks a live pin after ' + during, async () => {
        const store = await makeStore();
        store.active[1] = session.activeSpaces[1] = 'b';
        const save = chrome.storage.session.set, update = chrome.tabs.update;
        chrome.storage.session.set = async values => {
            const oldValue = clone(session.activeSpaces);
            await save(values);
            if (values.activeSpaces && oldValue[1] !== values.activeSpaces[1]) {
                chrome.storage.onChanged.emit({ activeSpaces:{ oldValue, newValue:values.activeSpaces } }, 'session');
                if (during === 'binding after switch') local.pinnedTabStatesById[4].bookmarkId = 'twin-2';
            }
        };
        chrome.tabs.update = async (id, changes) => {
            const result = await update(id, changes);
            if (during === 'detached after update') getTab(4).windowId = 2;
            if (during === 'inactive after update') getTab(4).active = false;
            return result;
        };
        const result = await createSpotlightBridge(store)(request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }), SENDER);
        assert.equal(result.ok, during === 'normal switch');
        assert.equal(writes('tab.update').length, during === 'binding after switch' ? 0 : 1);
        assert.equal(writes('window.update').length, during === 'normal switch' ? 1 : 0);
        assert.deepEqual(writes('tab.create'), []);
        assert.equal(getTab(4).url, 'https://navigated.test/');
    });
}

for (const fault of ['layout', 'Favorite recovery', 'lost session', 'lost window', 'focus elsewhere',
    'session candidate', 'new window key', 'foreign candidate', 'foreign window lost', 'unchanged session']) {
    test('live Spotlight pin respects late ' + fault, async () => {
        const store = await makeStore();
        const snapshot = await getBridgeSnapshot(store, 1);
        chrome.windows.onFocusChanged = event();
        let checks = 0;
        const operation = runBridgeAction(store, request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }), snapshot, {
            beforeMutation:async () => {
                if (++checks !== 3) return;
                if (fault === 'layout') store.layoutProvisional = new Set([4]);
                if (fault === 'Favorite recovery') store.favoriteStore = { ownsTab:()=>false, recovery:{ protects:tab => tab.id === 4 } };
                if (fault === 'focus elsewhere') chrome.windows.onFocusChanged.emit(2);
                if (fault === 'lost window' || fault === 'foreign window lost') chrome.windows.onRemoved.emit(fault === 'lost window' ? 1 : 2);
                if (fault === 'lost session') chrome.storage.onChanged.emit({ spaceSession:{ oldValue:true, newValue:false } }, 'session');
                if (fault === 'new window key') chrome.storage.onChanged.emit({ spaceWindowKeys:{
                    oldValue:session.spaceWindowKeys, newValue:[[1,'replacement']] } }, 'session');
                if (fault.includes('candidate')) chrome.storage.onChanged.emit({ spaceRecoveryCandidates:{
                    oldValue:[], newValue:[fault === 'session candidate' ? 4 : 12] } }, 'session');
                if (fault === 'unchanged session') chrome.storage.onChanged.emit({
                    activeSpaces:{ oldValue:{ 1:'a', 2:'b' }, newValue:{ 1:'a', 2:'a' } },
                    spaceWindowKeys:{ oldValue:session.spaceWindowKeys, newValue:session.spaceWindowKeys }
                }, 'session');
            }
        });
        const allow = fault.startsWith('foreign') || fault === 'unchanged session';
        if (allow) assert.equal((await operation).tabId, 4);
        else await assert.rejects(operation, /changed|stale/i);
        assert.equal(writes('tab.update').length, 1);
        assert.equal(writes('window.update').length, Number(allow));
        assert.deepEqual(writes('tab.create'), []);
        assert.equal(chrome.windows.onFocusChanged.listeners.length, 0);
    });
}

for (const [windowId, spaceId] of [[1,'b'], [1,'a'], [2,'a']]) {
    test('Spotlight live pin honors queued switch to ' + spaceId + ' in window ' + windowId, async () => {
        const store = await makeStore(), update = chrome.tabs.update;
        let pending;
        chrome.tabs.update = async (id, changes) => {
            const tab = await update(id, changes);
            // The worker queue still belongs to the bridge. Selection intent
            // is newer even though session persistence cannot run yet.
            pending = store.dispatch({ action:'activate', windowId, spaceId });
            return tab;
        };
        const result = await createSpotlightBridge(store)(request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }), SENDER);
        await pending;
        const current = windowId !== 1 || spaceId === 'a';
        assert.equal(result.ok, current);
        assert.deepEqual(writes('tab.update'), [['tab.update',4,{ active:true }]]);
        assert.equal(writes('window.update').length, Number(current));
        assert.equal(store.active[windowId], spaceId);
        assert.deepEqual(writes('tab.create'), []);
    });
}

test('a switch queued during bridge snapshot preempts live bookmark focus', async () => {
    const store = await makeStore(), query = store.queryTabs.bind(store);
    let claimed = false, pending;
    journalHook = () => { claimed = true; };
    store.queryTabs = async params => {
        if (claimed && !pending && params?.windowId === 1)
            pending = store.dispatch({ action:'activate', windowId:1, spaceId:'b' });
        return query(params);
    };
    const result = await createSpotlightBridge(store)(request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }), SENDER);
    assert.ok(pending);
    await pending;
    assert.equal(result.ok, false);
    assert.deepEqual(writes('tab.update'), []);
    assert.deepEqual(writes('window.update'), []);
    assert.equal(store.active[1], 'b');
});

for (const mode of ['local activation','foreign activation','focus loss','queued Space']) {
    test('Spotlight live pin observes ' + mode + ' before its first native query returns', async () => {
        const store = await makeStore(), snapshot = await getBridgeSnapshot(store, 1);
        const query = store.queryTabs.bind(store);
        chrome.windows.onFocusChanged = event();
        let pending, fired = false;
        store.queryTabs = async params => {
            const result = await query(params);
            if (!fired && params?.windowId === 1) {
                fired = true;
                if (mode === 'queued Space') pending = store.dispatch({ action:'activate', windowId:1, spaceId:'b' });
                if (mode === 'focus loss') chrome.windows.onFocusChanged.emit(2);
                if (mode === 'local activation') chrome.tabs.onActivated.emit({ windowId:1, tabId:3 });
                if (mode === 'foreign activation') chrome.tabs.onActivated.emit({ windowId:2, tabId:12 });
            }
            return result;
        };
        const outcome = await store.run(() => runBridgeAction(store,
            request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }), snapshot)).catch(() => null);
        await pending;
        assert.equal(fired, true);
        const allow = mode === 'foreign activation';
        assert.equal(Boolean(outcome), allow);
        assert.equal(writes('tab.update').length, Number(allow));
        assert.equal(writes('window.update').length, Number(allow));
        assert.equal(chrome.windows.onFocusChanged.listeners.length, 0);
    });
}

for (const phase of ['snapshot', 'journal']) {
    test('Spotlight live pin rejects a later selection during the initial ' + phase, async () => {
        const store = await makeStore({ install:true });
        const query = store.queryTabs.bind(store);
        let fired = false;
        if (phase === 'snapshot') store.queryTabs = async params => {
            const sample = await query(params);
            if (!fired && params?.windowId === 1) {
                fired = true;
                chrome.tabs.onActivated.emit({ windowId:1, tabId:3 });
            }
            return sample;
        };
        if (phase === 'journal') {
            chrome.windows.onFocusChanged = event();
            journalHook = () => { fired = true; chrome.windows.onFocusChanged.emit(2); };
        }
        const result = await createSpotlightBridge(store)(request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }), SENDER);
        await store.chain;
        assert.equal(fired, true);
        assert.equal(result.ok, false);
        assert.deepEqual(writes('tab.update'), []);
        assert.deepEqual(writes('window.update'), []);
    });
}

for (const stage of ['first pairing','queued pairing','foreign selection','queued switch']) {
    test('Spotlight live pin observes newer intent during ' + stage, async () => {
        const store = await makeStore({install:true});
        const read = chrome.storage.local.get;
        let fired = false, calls = 0, pending;
        chrome.storage.local.get = async keys => {
            if (!fired && keys.includes(PEER_KEY) && ++calls === (stage === 'first pairing' ? 1 : 2)) {
                fired = true;
                if (stage === 'queued switch') pending = store.dispatch({ action:'activate', windowId:1, spaceId:'b' });
                else chrome.tabs.onActivated.emit(stage === 'foreign selection' ? {windowId:2, tabId:11} : {windowId:1, tabId:3});
            }
            return read(keys);
        };
        const result = await createSpotlightBridge(store)(request('openBookmark', {spaceId:'a', bookmarkId:'twin-1'}), SENDER);
        await pending;
        await store.chain;
        assert.equal(fired, true);
        const allow = stage === 'foreign selection';
        assert.equal(writes('window.update').length, Number(allow));
        assert.equal(writes('tab.update').length, Number(allow));
        assert.equal(result.ok, allow);
    });
}

test('a rejected Spotlight live pin request releases early observers without writing', async () => {
    const store = await makeStore();
    const count = chrome.tabs.onActivated.listeners.length;
    chrome.windows.onFocusChanged = event();
    delete local[PEER_KEY];
    const result = await createSpotlightBridge(store)(request('openBookmark', {spaceId:'a', bookmarkId:'twin-1'}), SENDER);
    assertError(result, 'UNAUTHORIZED');
    assert.equal(chrome.tabs.onActivated.listeners.length, count);
    assert.equal(chrome.windows.onFocusChanged.listeners.length, 0);
    assert.deepEqual(storageWrites, []);
    assert.deepEqual(mutations, []);
});

for (const timing of ['standalone', 'overlap']) test('native replacement retains the exact navigated pin during ' + timing, async () => {
    const store = await makeStore({ install:true }), bookmarkTree = clone(nodes), binding = clone(local.pinnedTabStatesById[4]);
    if (timing === 'overlap') await chrome.tabs.update(2, { pinned:true });
    mutations.length = 0;
    getTab(4).id = 40;
    chrome.tabs.onReplaced.emit(40, 4);
    await settle(store);
    const snapshot = await getBridgeSnapshot(store, 1);
    assert.deepEqual(mutations, []);
    assert.deepEqual(local.pinnedTabStatesById, { 40:binding });
    assert.equal(snapshot.bookmarks.find(b => b.id === 'twin-1').tabId, 40);
    assert.equal(snapshot.bookmarks.find(b => b.id === 'twin-2').tabId, null);
    assert.equal(snapshot.tabs.find(t => t.id === 40).spaceId, 'a');
    assert.deepEqual(local.spaceTabSnapshot.find(r => r.tabId === 40).pinnedState, binding);
    const result = await createSpotlightBridge(store)(request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }), SENDER);
    assert.equal(result.tabId, 40);
    assert.deepEqual(writes('tab.create'), []);
    assert.deepEqual(writes('tab.update'), [['tab.update',40,{ active:true }]]);
    assert.equal(getTab(40).url, 'https://navigated.test/');
    assert.deepEqual(nodes, bookmarkTree);
});

for (const [reason, change] of Object.entries({
    'binding changed': () => local.pinnedTabStatesById[4].bookmarkId = 'twin-2',
    'lost source binding': () => delete local.pinnedTabStatesById[4],
    'replacement already bound': () => local.pinnedTabStatesById[40] = { bookmarkId:'twin-2', pinnedUrl:DUPLICATE_URL },
    'other tab bound': () => local.pinnedTabStatesById[1] = clone(local.pinnedTabStatesById[4]),
    'deleted bookmark': () => nodes = nodes.filter(n => n.id !== 'twin-1'),
    'moved bookmark': () => nodes.find(n => n.id === 'twin-1').parentId = 'folder-b',
    'old ID still live': () => tabs.push({ ...getTab(40), id:4 }),
    'wrong window': () => getTab(40).windowId = 2,
    'pinned successor': () => getTab(40).pinned = true,
    'private successor': () => getTab(40).incognito = true,
    'replacement already owned': store => store.spaces[1].temporaryTabs.push(40),
    'provisional replacement': store => store.layoutProvisional = new Set([40]),
    'pending recovery': store => store.recoveryCandidates.add(40),
    'explicit removal': store => store.spaces[0].spaceBookmarks = [],
    'new window identity': store => store.windowKeys.set(1, 'other'),
    'split successor': () => getTab(40).splitViewId = 0,
    'malformed bookmark tree': () => nodes.find(n => n.id === 'folder-a').parentId = 'unknown',
    'updated bookmark URL': () => nodes.find(n => n.id === 'twin-1').url = 'https://changed.test/',
    'duplicate Space root': store => store.spaces.push({...clone(store.spaces[0]), id:'other', spaceBookmarks:[], temporaryTabs:[]}),
    'late native detachment': () => {
        const get = chrome.bookmarks.get;
        chrome.bookmarks.get = async id => {
            getTab(40).windowId = 2;
            chrome.tabs.onDetached.emit(40, {oldWindowId:1});
            return get(id);
        };
    }
})) test('replacement cannot transfer saved pin on ' + reason, async () => {
    const store = await makeStore({ install:true });
    // onDetached starts a debounced persistence pass outside the current
    // queue. Finish that real pass before the next test replaces chrome.
    const detached = reason === 'late native detachment' && new Promise(resolve => {
        const persist = store.persist.bind(store);
        store.persist = async options => {
            const result = await persist(options);
            if (options?.undoInvalidatedAtEvent) resolve();
            return result;
        };
    });
    await chrome.tabs.update(2, { pinned:true });
    mutations.length = 0;
    getTab(4).id = 40;
    chrome.tabs.onReplaced.emit(40, 4);
    change(store);
    const expected = clone(local.pinnedTabStatesById);
    await settle(store);
    assert.deepEqual(local.pinnedTabStatesById, expected);
    assert.deepEqual(mutations, []);
    if (detached) {
        await detached;
        await store.chain;
        assert.deepEqual(local.pinnedTabStatesById, expected);
        assert.deepEqual(mutations, []);
    }
});

for (const fault of ['late binding', 'late recovery', 'duplicate Arcify root', 'transfer refused']) {
    test('a saved pin replacement rejects ' + fault, async () => {
        const store = await makeStore({ install:true });
        const read = chrome.storage.local.get, write = chrome.storage.local.set;
        const expected = clone(local.pinnedTabStatesById);
        if (fault === 'duplicate Arcify root') nodes.push({ id:'root2', title:'Arcify' });
        if (fault === 'transfer refused') chrome.storage.local.set = async change => {
            if (change.pinnedTabStatesById) throw new Error('Refused binding transfer.');
            return write(change);
        };
        chrome.storage.local.get = async keys => {
            const data = await read(keys);
            if (Array.isArray(keys) && keys.includes('pinnedTabStatesById') && keys.includes('spaces')) {
                if (fault === 'late binding') {
                    expected[4].bookmarkId = 'twin-2';
                    local.pinnedTabStatesById = clone(expected);
                    chrome.storage.onChanged.emit({ pinnedTabStatesById:{ oldValue:data.pinnedTabStatesById, newValue:expected } }, 'local');
                }
                if (fault === 'late recovery') chrome.storage.onChanged.emit({ spaceRecoveryCandidates:{ newValue:[40] } }, 'session');
            }
            return data;
        };
        getTab(4).id = 40;
        chrome.tabs.onReplaced.emit(40, 4);
        await settle(store);
        assert.deepEqual(local.pinnedTabStatesById, expected);
        assert.deepEqual(mutations, []);
    });
}

for (const fault of ['wrong cached source', 'repeated window key']) {
    test('replacement rejects ' + fault, async () => {
        const store = await makeStore({ install:true });
        if (fault === 'wrong cached source') store.liveTabs.get(4).id = 404;
        else store.windowKeys.set(2, store.windowKeys.get(1));
        getTab(4).id = 40;
        chrome.tabs.onReplaced.emit(40,4);
        await settle(store);
        assert.equal(local.pinnedTabStatesById[40], undefined);
    });
}

for (const mode of ['during open', 'refused transfer', 'overlap and refused transfer']) {
    test('Spotlight prevents a second copy on replacement ' + mode, async () => {
        const store = await makeStore({ install:true });
        const replace = () => { getTab(4).id = 40; chrome.tabs.onReplaced.emit(40,4); };
        if (mode === 'during open') {
            const query = chrome.tabs.query;
            let count = 0;
            chrome.tabs.query = async params => {
                if (params.windowId === 1 && ++count === 2) replace();
                return query(params);
            };
        } else {
            const write = chrome.storage.local.set;
            chrome.storage.local.set = async data => {
                if (data.pinnedTabStatesById?.[40]) throw new Error('Rejected metadata write.');
                return write(data);
            };
            if (mode.startsWith('overlap')) await chrome.tabs.update(2, { pinned:true });
            replace();
            await settle(store);
        }
        const open = createSpotlightBridge(store);
        const response = await open(request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }), SENDER);
        await settle(store);
        assertError(response, 'STALE_BOOKMARK');
        assert.deepEqual(writes('tab.create'), []);
        assert.equal(getTab(40).url, 'https://navigated.test/');
        if (mode === 'during open') {
            const retry = await open(request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }, 'second-open'), SENDER);
            assert.equal(retry.tabId, 40);
        }
    });
}

import { Utils } from '../../utils.js';
for (const phase of ['old sample delayed', 'new sample while waiting', 'fresh post transfer', 'old sample before transfer']) {
    test('replacement with startup prune ' + phase, async () => {
        const store = await makeStore({ install:true });
        const scan = async () => (await chrome.tabs.query({})).map(tab => tab.id);
        const oldIds = await scan();
        if (phase === 'old sample before transfer') await Utils.prunePinnedTabStates(oldIds);
        let unlock;
        if (phase === 'new sample while waiting') {
            const waiting = new Promise(resolve => { unlock = resolve; });
            void store.run(() => waiting);
        }
        getTab(4).id = 40;
        chrome.tabs.onReplaced.emit(40, 4);
        if (unlock) {
            try { await Utils.prunePinnedTabStates(await scan()); }
            finally { unlock(); }
        }
        await settle(store);
        if (phase === 'old sample delayed') await Utils.prunePinnedTabStates(oldIds);
        if (phase === 'fresh post transfer') await Utils.prunePinnedTabStates(await scan());
        const open = createSpotlightBridge(store);
        const reply = await open(request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }), SENDER);
        assert.deepEqual(writes('tab.create'), []);
        if (!unlock) assert.equal(reply.tabId, 40);
        else {
            assertError(reply, 'STALE_BOOKMARK');
            assert.equal(local.pinnedTabStatesById[40], undefined);
            const other = await open(request('openBookmark', { spaceId:'a', bookmarkId:'twin-2' }, 'unrelated'), SENDER);
            assert.equal(other.ok, true);
            tabs = tabs.filter(t => t.id !== 40);
            chrome.tabs.onRemoved.emit(40, {windowId:1,isWindowClosing:false});
            await settle(store);
            const reopened = await open(request('openBookmark', { spaceId:'a', bookmarkId:'twin-1' }, 'after-close'), SENDER);
            assert.equal(reopened.ok, true);
            assert.equal(local.pinnedTabStatesById[reopened.tabId].bookmarkId, 'twin-1');
            assert.equal(writes('tab.create').length, 2);
        }
    });
}

async function reconcileReplacementPins() {
    await Utils.prunePinnedTabStates(tabs.map(tab => tab.id));
    return BookmarkUtils.matchTabsWithBookmarks(nodes.find(n => n.id === 'folder-a'), 'a',
        Utils.setTabNameOverride.bind(Utils), Utils.setPinnedTabState.bind(Utils), null,
        Utils.getPinnedUrlKey.bind(Utils), 1);
}

function restartPinWorker() {
    // Preserve native tabs and session storage. Discard the old worker's listeners and memory.
    for (const api of [chrome.tabs, chrome.storage, chrome.windows, chrome.bookmarks]) {
        for (const member of Object.values(api)) if (member?.listeners) member.listeners = [];
    }
    const store = new SpaceStore();
    store.install();
    return store;
}

for (const mode of ['pruned binding', 'changed bookmark', 'worker restart']) {
    test('a refused replacement cannot be rebound by the startup URL matcher after ' + mode, async () => {
        const store = await makeStore({ install:true });
        nodes.push({ id:'unrelated', parentId:'folder-a', title:'Another pin', url:getTab(4).url });
        if (mode !== 'pruned binding') nodes.find(n => n.id === 'twin-1').url = 'https://edited.test/';
        const tree = clone(nodes);
        let release;
        const waiting = new Promise(resolve => { release = resolve; });
        void store.run(() => waiting);
        getTab(4).id = 40;
        chrome.tabs.onReplaced.emit(40, 4);
        try {
            if (mode === 'pruned binding') await Utils.prunePinnedTabStates(tabs.map(tab => tab.id));
        } finally { release(); }
        await settle(store);
        if (mode === 'worker restart') await settle(restartPinWorker());
        assert.deepEqual(await reconcileReplacementPins(), [40]);
        assert.equal(local.pinnedTabStatesById[40], undefined);
        assert.equal(local.tabNameOverridesById?.[40], undefined);
        assert.deepEqual(nodes, tree);
        assert.deepEqual(mutations, []);
    });
}

for (const mode of ['chain', 'restart', 'chain waking worker', 'first replacement waking worker']) {
    test('an unconfirmed replacement veto survives ' + mode + ' until the final tab closes', async () => {
        let store = await makeStore({ install:true });
        if (mode === 'first replacement waking worker') store = restartPinWorker();
        if (mode === 'restart' || mode === 'chain waking worker') {
            nodes.find(n => n.id === 'twin-1').url = 'https://edited.test/';
        }
        getTab(4).id = 40;
        chrome.tabs.onReplaced.emit(40, 4);
        if (mode === 'restart' || mode === 'chain waking worker') {
            await settle(store);
            store = restartPinWorker();
        }
        const id = mode.startsWith('chain') ? 41 : 40;
        if (id === 41) {
            getTab(40).id = id;
            chrome.tabs.onReplaced.emit(id, 40);
        }
        await settle(store);
        const open = createSpotlightBridge(store);
        const payload = { spaceId:'a', bookmarkId:'twin-1' };
        assertError(await open(request('openBookmark', payload), SENDER), 'STALE_BOOKMARK');
        assert.deepEqual(mutations, []);
        assert.equal(local.pinnedTabStatesById[id], undefined);
        assert.equal(getTab(id).url, 'https://navigated.test/');
        assert.deepEqual(session.spaceUnconfirmedPinReplacements, [{tabId:id, windowId:1, spaceId:'a', bookmarkId:'twin-1'}]);
        assert.equal(local.spaceUnconfirmedPinReplacements, undefined);
        tabs = tabs.filter(tab => tab.id !== id);
        chrome.tabs.onRemoved.emit(id, { windowId:1, isWindowClosing:false });
        await settle(store);
        assert.deepEqual(session.spaceUnconfirmedPinReplacements, []);
        const next = createSpotlightBridge(restartPinWorker());
        const reply = await next(request('openBookmark', payload, 'after-final-close'), SENDER);
        assert.equal(reply.ok, true);
        assert.equal(local.pinnedTabStatesById[reply.tabId].bookmarkId, 'twin-1');
        assert.equal(writes('tab.create').length, 1);
    });
}

for (const phase of ['worker startup read', 'first transfer checkpoint']) {
    test('a replacement during the ' + phase + ' outlives a stale strip sample', async () => {
        let store = await makeStore({ install:true });
        if (phase === 'worker startup read') store = restartPinWorker();
        const query = chrome.tabs.query;
        let replacement;
        chrome.tabs.query = async params => {
            const sample = await query(params);
            if (!replacement && (phase === 'worker startup read' || local.pinnedTabStatesById[40])) {
                const id = phase === 'worker startup read' ? 4 : 40;
                getTab(id).id = replacement = 41;
                chrome.tabs.onReplaced.emit(41, id);
            }
            return sample;
        };
        if (phase === 'first transfer checkpoint') {
            getTab(4).id = 40;
            chrome.tabs.onReplaced.emit(40, 4);
        }
        await settle(store);
        await store.chain;
        assert.equal(replacement, 41);
        const open = createSpotlightBridge(restartPinWorker());
        assertError(await open(request('openBookmark', {spaceId:'a', bookmarkId:'twin-1'}), SENDER), 'STALE_BOOKMARK');
        assert.deepEqual(mutations, []);
    });
}

for (const reason of ['new session', 'gone', 'private', 'malformed ID']) {
    test('a ' + reason + ' successor cannot restore a replacement veto', async () => {
        const pin = { windowId:1, spaceId:'a', bookmarkId:'twin-2' };
        if (reason === 'new session') session.spaceSession = false;
        if (reason === 'private') getTab(3).incognito = true;
        const tabId = reason === 'gone' ? 99 : reason === 'malformed ID' ? '3' : 3;
        session.spaceUnconfirmedPinReplacements = [{ tabId, ...pin }];
        const store = await makeStore();
        assert.equal(store.unconfirmedPinReplacement(pin), false);
        assert.deepEqual(session.spaceUnconfirmedPinReplacements, []);
        assert.equal(local.pinnedTabStatesById[3], undefined);
        assert.deepEqual(mutations, []);
    });
}

for (const phase of ['during persist', 'after persist', 'source in recovery', 'successor in recovery']) {
    test('a warm worker retains a veto without transferring a pin when replacing ' + phase, async () => {
        const store = await makeStore({ install:true });
        nodes.push({ id:'unrelated', parentId:'folder-a', title:'Other pin', url:getTab(4).url });
        nodes.find(n => n.id === 'twin-1').url = 'https://edited.test/';
        const tree = clone(nodes);
        const replace = () => chrome.tabs.onReplaced.emit(40, 4);
        if (phase === 'source in recovery') store.recoveryCandidates.add(4);
        if (phase === 'successor in recovery') store.recoveryCandidates.add(40);
        getTab(4).id = 40;
        if (phase === 'during persist' || phase === 'after persist') {
            // The browser can expose the new ID to a regular refresh before
            // delivering onReplaced. Ownership of the old ID may be pruned.
            const read = chrome.storage.local.get;
            let observed = false;
            chrome.storage.local.get = async keys => {
                if (!observed && store.liveTabs.has(40) && Array.isArray(keys) && keys.includes('pinnedTabStatesById')) {
                    observed = true;
                    if (phase === 'during persist') replace();
                }
                return read(keys);
            };
            try { await store.run(() => store.persist()); }
            finally { chrome.storage.local.get = read; }
            assert.ok(observed);
        }
        if (phase !== 'during persist') replace();
        await settle(store);
        await reconcileReplacementPins();
        const payload = { spaceId:'a', bookmarkId:'twin-1' };
        assertError(await createSpotlightBridge(store)(request('openBookmark', payload), SENDER), 'STALE_BOOKMARK');
        assert.deepEqual(mutations, []);
        assert.deepEqual(nodes, tree);
        assert.equal(local.pinnedTabStatesById[40], undefined);
        assert.equal(local.tabNameOverridesById?.[40], undefined);
        assert.deepEqual(session.spaceUnconfirmedPinReplacements, [{ tabId:40, windowId:1, ...payload }]);
    });
}
