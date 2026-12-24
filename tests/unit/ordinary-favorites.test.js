import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FavoriteStore, FAVORITES_KEY, FAVORITE_SESSION_KEY } from '../../favorite-store.js';
import { SpaceStore, ownerOf } from '../../space-store.js';
import { runTabMenuAction } from '../../tab-menu-actions.js';
import { getBridgeSnapshot } from '../../spotlight-bridge.js';
import { isProtectedFavorite } from '../../favorite-safety.js';
import { ATTACHMENT_PENDING_KEY } from '../../favorite-attachment.js';

// Real shared worker queue, both stores and group projector. Only browser APIs
// are mocked. These tests do not claim native keyboard or browser acceptance.
const clone = value => structuredClone(value);
const event = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); }, removeListener(fn) { this.listeners = this.listeners.filter(listener => listener !== fn); }, emit(...args) { for (const fn of this.listeners) fn(...clone(args)); } });
const saved = id => ({ id, title: id, url: 'https://same.test/', sourceBookmarkId: null });
const space = (id, tabs = []) => ({ id, name: id, color: 'blue', bookmarkFolderId: id, spaceBookmarks: [], temporaryTabs: tabs });
let local, session, sync, tabs, effects, hooks, nodes, groups, nextId;
const tab = id => { const result = tabs.find(tab => tab.id === id); if (!result) throw new Error('No tab'); return result; };
function area(data, name) {
    return { async get(keys) { await hooks[`${name}Get`]?.(keys); const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || data); return Object.fromEntries(names.map(key => [key, clone(data[key] ?? (typeof keys === 'object' && !Array.isArray(keys) ? keys[key] : undefined))])); },
        async set(value) { await hooks[`${name}Set`]?.(value); Object.assign(data, clone(value)); } };
}
function stores({ install = false, ownershipPersistence } = {}) {
    const spaces = new SpaceStore(), favorites = new FavoriteStore(spaces, { captureIcon: async () => null, ownershipPersistence });
    if (install) { spaces.install(); favorites.install(); }
    return { spaces, favorites, async idle() { for (let i = 0; i < 8; i++) await spaces.run(() => {}); } };
}
const req = (action, extra = {}) => ({ type: 'favoriteStore', action, windowId: 1, ...extra });
const assertGlobal = (s, id) => {
    assert.equal(s.spaces.isGlobalTab(id), true);
    assert.equal(ownerOf(s.spaces.spaces, id), undefined);
    assert(!local.spaces.some(space => [...space.spaceBookmarks, ...space.temporaryTabs].includes(id)));
    // Historical numeric IDs are not current Favorite ownership. Only the live prefix must exclude it.
    const liveCount = local.spaceTabSnapshot.length - s.spaces.restoreQueue.length;
    assert(!local.spaceTabSnapshot.slice(0, liveCount).some(record => record.tabId === id));
    assert(!s.spaces.snapshotByTab.has(id));

};

async function attachmentOffer(s, tabId = 1, favoriteId = 'f', windowId = 1) {
    const result = await s.favorites.dispatch(req('attachmentCandidates', { favoriteId, windowId }));
    const offer = result.candidates.find(candidate => candidate.tabId === tabId);
    assert(offer, 'expected eligible exact tab');
    return req('attachExisting', { favoriteId, windowId, tabId, token: offer.token });
}

for (const pinned of [false, true]) test(`explicit attachment preserves navigated page and actual pin state (${pinned})`, async () => {
    local[FAVORITES_KEY][0].url = 'https://www.youtube.com/';
    Object.assign(tab(1), { url: 'https://www.youtube.com/watch?v=current', pinned });
    sync.ordinaryFavoriteTabs = pinned; // opposite preference must not convert this page
    const s = stores({ install: true }), savedBefore = clone(local[FAVORITES_KEY]);
    const offer = await attachmentOffer(s);
    assert.equal(s.favorites.ownsTab(1), false);
    effects.length = 0;
    await s.favorites.dispatch(offer);
    assertGlobal(s, 1);
    assert.equal(tab(1).url, 'https://www.youtube.com/watch?v=current');
    assert.equal(tab(1).pinned, pinned);
    assert.deepEqual(local[FAVORITES_KEY], savedBefore);
    assert.equal(s.favorites.state.bindings[0].mode, pinned ? undefined : 'ordinary');
    assert(!effects.some(([kind]) => ['create', 'remove', 'update', 'focus'].includes(kind)));
    await assert.rejects(s.favorites.dispatch(offer), { code: 'STALE_ATTACHMENT' });
    assert.equal(s.favorites.state.bindings.length, 1);
});

test('attachment lists duplicate pages separately and only in the requested window; no implicit selection', async () => {
    local[FAVORITES_KEY].push(saved('duplicate'));
    tabs.push({ ...tab(2), id: 3, index: 2 }, { ...tab(2), id: 4, windowId: 2 });
    const s = stores();
    const result = await s.favorites.dispatch(req('attachmentCandidates', { favoriteId: 'f' }));
    assert.deepEqual(result.candidates.filter(c => c.suggested).map(c => c.tabId), [2, 3]);
    assert.equal(new Set(result.candidates.map(c => c.token)).size, result.candidates.length);
    assert(!result.candidates.some(c => c.tabId === 4));
    const offer = result.candidates.find(c => c.tabId === 3);
    await assert.rejects(s.favorites.dispatch(req('attachExisting', { favoriteId: 'duplicate', tabId: 3, token: offer.token })), { code: 'STALE_ATTACHMENT' });
    await s.favorites.dispatch(req('attachExisting', { favoriteId: 'f', tabId: 3, token: offer.token }));
    assert.equal(s.favorites.state.bindings[0].tabId, 3);
    assert.equal(s.favorites.ownsTab(2), false);
    assert.equal(s.favorites.ownsTab(4), false);
});

for (const change of ['url', 'pending', 'pin', 'window', 'closed', 'removed', 'reload', 'replacement', 'expired', 'space', 'favorite', 'bookmark', 'split']) {
    test(`attachment refuses stale ${change} without claiming the page`, async () => {
        const s = stores({ install: true }), offer = await attachmentOffer(s);
        if (change === 'url') tab(1).url = 'https://new.test/';
        if (change === 'pending') tab(1).pendingUrl = 'https://new.test/';
        if (change === 'pin') tab(1).pinned = true;
        if (change === 'window') tab(1).windowId = 2;
        if (change === 'closed') tabs = tabs.filter(t => t.id !== 1);
        if (change === 'removed') s.favorites.items = [];
        if (change === 'reload') { chrome.tabs.onUpdated.emit(1, { status: 'loading' }, tab(1)); chrome.tabs.onUpdated.emit(1, { status: 'complete' }, tab(1)); }
        if (change === 'replacement') chrome.tabs.onReplaced.emit(99, 1);
        if (change === 'expired') s.favorites.now = () => Date.now() + 180000;
        if (change === 'space') s.spaces.spaces.find(space => space.id === 'a').temporaryTabs = [];
        if (change === 'favorite') s.favorites.state.attempts.push({ favoriteId: 'f', windowId: 1, tabId: null, url: saved('f').url });
        if (change === 'bookmark') local.pinnedTabStatesById = { 1: { bookmarkId: 'bookmark' } };
        if (change === 'split') tab(1).splitViewId = 7;
        await assert.rejects(s.favorites.dispatch(offer));
        assert.equal(s.favorites.state.bindings.some(b => b.tabId === 1), false);
        assert(!effects.some(([kind]) => ['create', 'remove'].includes(kind)));
    });
}

test('attachment rechecks navigation during ownership persistence and rolls back before Today changes', async () => {
    const s = stores({ install: true }), offer = await attachmentOffer(s);
    const previous = clone(s.spaces.spaces);
    let changed = false;
    hooks.sessionSet = value => {
        if (!changed && value[FAVORITE_SESSION_KEY]?.bindings.some(b => b.tabId === 1)) {
            changed = true; tab(1).url = 'https://later.test/';
            chrome.tabs.onUpdated.emit(1, { url: tab(1).url }, tab(1));
        }
    };
    await assert.rejects(s.favorites.dispatch(offer), { code: 'STALE_ATTACHMENT' });
    assert.equal(s.favorites.ownsTab(1), false);
    assert.deepEqual(s.spaces.spaces, previous);
    assert.deepEqual(session[FAVORITE_SESSION_KEY].bindings, []);
});

test('attachment confirmation is invalid after worker restart; merely listing leaves Today unchanged', async () => {
    const s = stores(), offer = await attachmentOffer(s);
    const before = clone(local.spaces);
    const restarted = stores();
    await assert.rejects(restarted.favorites.dispatch(offer), { code: 'STALE_ATTACHMENT' });
    assert.deepEqual(local.spaces, before);
    assert.equal(restarted.favorites.ownsTab(1), false);
});

test('candidate preparation refuses a same-URL document reload during its asynchronous reads', async () => {
    const s = stores({ install: true });
    await s.favorites.dispatch(req('get'));
    hooks.localGet = key => { if (key === 'pinnedTabStatesById') chrome.tabs.onUpdated.emit(1, { status: 'loading' }, tab(1)); };
    await assert.rejects(s.favorites.dispatch(req('attachmentCandidates', { favoriteId: 'f' })), { code: 'STALE_ATTACHMENT' });
});

for (const source of ['session', 'witness']) test(`interrupted attachment is rejected before Space adoption from ${source} ownership`, async () => {
    const interrupted = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' }], attempts: [] };
    local[ATTACHMENT_PENDING_KEY] = { version: 1, favoriteId: 'f', windowId: 1, tabId: 1 };
    session[FAVORITE_SESSION_KEY] = clone(interrupted);
    let mirrored = clone(interrupted);
    const s = stores(source === 'witness' ? { ownershipPersistence: {
        async load() { return clone(mirrored); },
        async save({ state }) { mirrored = clone(state); session[FAVORITE_SESSION_KEY] = clone(state); }
    } } : {});
    await s.favorites.dispatch(req('get'));
    assert.equal(s.favorites.ownsTab(1), false);
    assert(ownerOf(s.spaces.spaces, 1));
    assert.deepEqual(session[FAVORITE_SESSION_KEY].bindings, []);
    if (source === 'witness') assert.deepEqual(mirrored.bindings, []);
    assert.equal(local[ATTACHMENT_PENDING_KEY], null);
});

test('failed rollback keeps the durable refusal marker until the next worker repairs ownership', async () => {
    const s = stores({ install: true }), offer = await attachmentOffer(s);
    hooks.sessionSet = value => {
        if (!value[FAVORITE_SESSION_KEY]) return;
        if (value[FAVORITE_SESSION_KEY].bindings.length) {
            // Simulate a storage write whose successful result is lost.
            session[FAVORITE_SESSION_KEY] = clone(value[FAVORITE_SESSION_KEY]);
        }
        throw new Error('storage acknowledgement lost');
    };
    await assert.rejects(s.favorites.dispatch(offer), /rollback could not be persisted/);
    assert(local[ATTACHMENT_PENDING_KEY]);
    assert.equal(session[FAVORITE_SESSION_KEY].bindings.length, 1);
    hooks.sessionSet = undefined;
    const restarted = stores();
    await restarted.favorites.dispatch(req('get'));
    assert.equal(restarted.favorites.ownsTab(1), false);
    assert.deepEqual(session[FAVORITE_SESSION_KEY].bindings, []);
    assert.equal(local[ATTACHMENT_PENDING_KEY], null);
});

test('attachment candidates exclude pending, private, split, Space bookmark and other Favorite owners', async () => {
    const s = stores();
    await s.favorites.dispatch(req('get'));
    tabs.push({ ...tab(1), id: 3, pendingUrl: 'https://next.test/' }, { ...tab(1), id: 4, incognito: true },
        { ...tab(1), id: 5, splitViewId: 1 }, { ...tab(1), id: 6, pinned: true });
    s.favorites.items.push(saved('other'));
    s.favorites.state.bindings.push({ favoriteId: 'other', windowId: 1, tabId: 2, mode: 'ordinary' });
    local.pinnedTabStatesById = { 6: { bookmarkId: 'bookmark' } };
    const result = await s.favorites.dispatch(req('attachmentCandidates', { favoriteId: 'f' }));
    assert.deepEqual(result.candidates.map(c => c.tabId), [1]);
});

test('the same saved Favorite can explicitly attach separate exact tabs in two windows', async () => {
    tabs.push({ ...tab(1), id: 3, windowId: 2 });
    const s = stores();
    await s.favorites.dispatch(await attachmentOffer(s));
    await s.favorites.dispatch(await attachmentOffer(s, 3, 'f', 2));
    assert.deepEqual(s.favorites.state.bindings.map(b => [b.windowId, b.tabId]), [[1, 1], [2, 3]]);
});

for (const boundary of ['initial-marker', 'rollback']) test(`same worker repairs uncertain ${boundary} before a newer attachment`, async () => {
    const s = stores(), offer = await attachmentOffer(s);
    if (boundary === 'initial-marker') hooks.localSet = value => {
        if (value[ATTACHMENT_PENDING_KEY]) {
            local[ATTACHMENT_PENDING_KEY] = clone(value[ATTACHMENT_PENDING_KEY]);
            throw new Error('marker acknowledgement lost');
        }
    };
    else hooks.sessionSet = value => {
        if (value[FAVORITE_SESSION_KEY]) {
            if (value[FAVORITE_SESSION_KEY].bindings.length) session[FAVORITE_SESSION_KEY] = clone(value[FAVORITE_SESSION_KEY]);
            throw new Error('ownership acknowledgement lost');
        }
    };
    await assert.rejects(s.favorites.dispatch(offer));
    assert.equal(s.favorites.initialized, false);
    hooks.localSet = undefined; hooks.sessionSet = undefined;
    const next = await attachmentOffer(s);
    assert.equal(local[ATTACHMENT_PENDING_KEY], null);
    await s.favorites.dispatch(next);
    const restarted = stores();
    await restarted.favorites.dispatch(req('get'));
    assert.equal(restarted.favorites.ownsTab(1), true);
});
beforeEach(() => {
    local = { spaceModelVersion: 2, spaces: [space('a', [1]), space('b', [2])], [FAVORITES_KEY]: [saved('f')] };
    session = { spaceSession: true, activeSpaces: { 1: 'a', 2: 'b' } }; sync = { ordinaryFavoriteTabs: true }; effects = []; hooks = {}; groups = []; nextId = 100;
    tabs = [{ id: 1, windowId: 1, title: 'One', url: 'https://one.test/', pinned: false, groupId: -1, index: 0 },
        { id: 2, windowId: 1, title: 'Twin', url: 'https://same.test/', pinned: false, groupId: -1, index: 1 }];
    nodes = [{ id: 'root', title: 'Arcify' }, { id: 'a', parentId: 'root', title: 'a' }, { id: 'b', parentId: 'root', title: 'b' },
        { id: 'bookmark', parentId: 'a', title: 'Saved', url: 'https://same.test/' }, { id: 'twin', parentId: 'a', title: 'Twin', url: 'https://same.test/' }];
    globalThis.chrome = {
        runtime: { id: 'a'.repeat(32), getURL: path => `chrome-extension://${'a'.repeat(32)}/${path}` },
        storage: { local: area(local, 'local'), session: area(session, 'session'), sync: area(sync, 'sync'), onChanged: event() },
        windows: { async get(id) { await hooks.window?.(id); return { id, type: id === 3 ? 'popup' : 'normal', incognito: id === 4 }; }, async update(id, update) { effects.push(['focus', id, update]); } },
        tabs: { onCreated: event(), onUpdated: event(), onRemoved: event(), onReplaced: event(), onActivated: event(), onMoved: event(), onAttached: event(), onDetached: event(),
            async query(query = {}) { await hooks.query?.(query); return clone(tabs.filter(tab => Object.entries(query).every(([key, value]) => tab[key] === value))); },
            async get(id) { await hooks.get?.(id); return clone(tab(id)); },
            async create(options) { effects.push(['create', clone(options)]); await hooks.create?.(); const created = { id: nextId++, title: 'New', groupId: -1, index: tabs.length, ...options }; tabs.push(created); chrome.tabs.onCreated.emit(created); await hooks.created?.(created); return clone(created); },
            async update(id, update) { await hooks.update?.(id, update); effects.push(['update', id, clone(update)]); Object.assign(tab(id), update); if (update.pinned) tab(id).groupId = -1; chrome.tabs.onUpdated.emit(id, update, tab(id)); if (update.active) chrome.tabs.onActivated.emit({ tabId: id, windowId: tab(id).windowId }); return clone(tab(id)); },
            async remove(ids) { for (const id of [].concat(ids)) { const removed = tab(id); effects.push(['remove', id]); tabs = tabs.filter(tab => tab.id !== id); chrome.tabs.onRemoved.emit(id, { windowId: removed.windowId, isWindowClosing: false }); } },
            async ungroup(ids) { await hooks.ungroup?.(ids); effects.push(['ungroup', clone(ids)]); for (const id of ids) tab(id).groupId = -1; },
            async group(args) { effects.push(['group', clone(args)]); const id = args.groupId ?? 1000 + groups.length; if (!groups.some(g => g.id === id)) groups.push({ id, windowId: args.createProperties?.windowId || 1 }); for (const tabId of args.tabIds) tab(tabId).groupId = id; return id; },
            async move(ids, options) { effects.push(['move', clone(ids), options]); }
        },
        tabGroups: { onRemoved: event(), onUpdated: event(), async query() { return clone(groups); }, async update(id, update) { Object.assign(groups.find(g => g.id === id), update); effects.push(['groupUpdate', id, update]); }, async move() {} },
        bookmarks: { onMoved: event(), onRemoved: event(), onChanged: event(), async search(query) { return clone(nodes.filter(node => node.title === query.title)); }, async get(id) { return clone(nodes.filter(node => node.id === id)); },
            async getChildren(id) { return clone(nodes.filter(node => node.parentId === id)); },
            async getSubTree(id) { const build = id => { const node = nodes.find(node => node.id === id); return node && { ...node, children: nodes.filter(child => child.parentId === id).map(child => build(child.id)) }; }; return [build(id)]; },
            async removeTree(id) { const remove = id => { for (const child of nodes.filter(node => node.parentId === id)) remove(child.id); nodes = nodes.filter(node => node.id !== id); }; remove(id); chrome.bookmarks.onRemoved.emit(id); },
            async create(input) { const node = { id: `node-${nodes.length}`, ...input }; nodes.push(node); return clone(node); }
        }
    };
});

test('ordinary open bootstraps pinned then commits ownership before unpin, with no Space adoption or same-URL recovery', async () => {
    const s = stores({ install: true });
    hooks.update = (id, update) => { if (update.pinned === false) { assert.equal(session[FAVORITE_SESSION_KEY].bindings[0].tabId, id); assertGlobal(s, id); } };
    const result = await s.favorites.dispatch(req('open', { favoriteId: 'f' })); await s.idle();
    assert.equal(result.tab.id, 100); assert.equal(result.tab.pinned, false); assertGlobal(s, 100);
    assert.deepEqual(effects.find(effect => effect[0] === 'create')[1], { windowId: 1, url: 'https://same.test/', pinned: true, active: false });
    assert.equal(ownerOf(s.spaces.spaces, 2).id, 'b');
    assert.deepEqual(Object.keys(local[FAVORITES_KEY][0]).sort(), ['id', 'sourceBookmarkId', 'title', 'url']);
});

test('initial ownership and known-ID receipts exclude tabs before real Space startup, restore and snapshots', async () => {
    local[FAVORITES_KEY].push(saved('pending'));
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' }], attempts: [{ favoriteId: 'pending', windowId: 1, tabId: 2, mode: 'ordinary', kind: 'adopt', url: 'https://same.test/' }] };
    local.spaceTabSnapshot = [1, 2].map(tabId => ({ tabId, spaceId: 'a', section: 'temporaryTabs', url: tab(tabId).url }));
    session.spaceRestoreQueue = clone(local.spaceTabSnapshot); session.spaceRecoveryCandidates = [1, 2]; session.restoredTabRanks = [[1, 0], [2, 1]];
    local.spaces[0].lastTab = 1;
    const s = stores(); await s.spaces.dispatch({ action: 'get' });
    assertGlobal(s, 1); assertGlobal(s, 2); assert.equal(s.spaces.spaces[0].lastTab, undefined);
    assert(!s.spaces.restoredRanks.size); assert(!s.spaces.recoveryCandidates.size);
    assert(local.spaceWindowSnapshot.every(window => window.tabs.length === 0));
});

test('ordinary ownership survives assign, stale patch, import, native pin toggles, activation and group projection', async () => {
    const s = stores({ install: true }); await s.favorites.dispatch(req('addTab', { tabId: 1 })); await s.idle();
    const favoriteId = local[FAVORITES_KEY].find(item => item.id !== 'f').id;
    await s.spaces.dispatch({ action: 'assign', spaceId: 'b', tabId: 1 });
    const before = clone(s.spaces.spaces), after = clone(before); after[1].temporaryTabs.push(1); after[1].lastTab = 1;
    await s.spaces.dispatch({ action: 'patch', before, after }); assertGlobal(s, 1); assert.notEqual(s.spaces.spaces[1].lastTab, 1);
    tab(1).groupId = 42; groups.push({ id: 42, windowId: 1, title: 'Native', color: 'blue' });
    await s.spaces.dispatch({ action: 'import', windowId: 1 }); assertGlobal(s, 1); assert.equal(tab(1).groupId, -1);
    for (const pinned of [true, false]) { await chrome.tabs.update(1, { pinned }); await s.idle(); assertGlobal(s, 1); }
    sync.syncTabGroups = true; await s.spaces.dispatch({ action: 'activate', spaceId: 'b', windowId: 1 });
    await s.favorites.dispatch(req('open', { favoriteId })); await s.idle(); assert.equal(s.spaces.active[1], 'b'); assertGlobal(s, 1); assert.equal(tab(1).groupId, -1);
});

test('prospective preference toggles do not change existing pin states, while closed reopen uses latest setting', async () => {
    sync.ordinaryFavoriteTabs = false; const s = stores({ install: true });
    await s.favorites.dispatch(req('open', { favoriteId: 'f' })); assert.equal(tab(100).pinned, true);
    sync.ordinaryFavoriteTabs = true; await s.favorites.dispatch(req('open', { favoriteId: 'f' })); assert.equal(tab(100).pinned, true);
    local[FAVORITES_KEY].push(saved('second')); await s.favorites.saveItems(clone(local[FAVORITES_KEY]));
    await s.favorites.dispatch(req('open', { favoriteId: 'second' })); assert.equal(tab(101).pinned, false);
    sync.ordinaryFavoriteTabs = false; await s.favorites.dispatch(req('open', { favoriteId: 'second' })); assert.equal(tab(101).pinned, false);
    await chrome.tabs.remove(101); await s.idle(); await s.favorites.dispatch(req('open', { favoriteId: 'second' })); assert.equal(tab(102).pinned, true);
});

test('ordinary native pin changes stay owned; legacy manual unpin releases exact page into a Space', async () => {
    sync.ordinaryFavoriteTabs = false; const s = stores({ install: true }); await s.favorites.dispatch(req('open', { favoriteId: 'f' }));
    await chrome.tabs.update(100, { pinned: false }); await s.idle();
    assert.equal(s.spaces.isGlobalTab(100), false); assert(ownerOf(s.spaces.spaces, 100));
    assert.equal((await s.favorites.dispatch(req('get'))).favorites[0].tabId, null);
});

test('group adoption detaches only the explicit global Favorite even with sync disabled', async () => {
    tab(1).groupId = tab(2).groupId = 42; groups = [{ id: 42, windowId: 1, title: 'Existing' }];
    const s = stores(); await s.favorites.dispatch(req('addTab', { tabId: 1 }));
    assert.equal(tab(1).pinned, false); assert.equal(tab(1).groupId, -1); assert.equal(tab(2).groupId, 42);
    assert(effects.some(effect => effect[0] === 'ungroup' && effect[1].length === 1 && effect[1][0] === 1)); assertGlobal(s, 1);
});

for (const stage of ['known-id', 'bind', 'ungroup', 'unpin']) test(`ordinary ${stage} failure preserves page and retries exact receipt without duplicate`, async () => {
    const s = stores(); let fail = true;
    if (stage === 'known-id' || stage === 'bind') hooks.sessionSet = value => {
        const state = value[FAVORITE_SESSION_KEY];
        if (fail && state && (stage === 'known-id' ? state.attempts.some(a => a.tabId === 100) && !state.bindings.length : state.bindings.some(b => b.tabId === 100))) throw new Error('storage unavailable');
    };
    if (stage === 'ungroup') { hooks.created = created => { created.groupId = 42; }; hooks.ungroup = () => { if (fail) throw new Error('group unavailable'); }; }
    if (stage === 'unpin') hooks.update = (id, update) => { if (fail && update.pinned === false) throw new Error('unpin unavailable'); };
    await assert.rejects(s.favorites.dispatch(req('open', { favoriteId: 'f' })));
    assert.equal(tab(100).pinned, true); assert.equal(effects.filter(e => e[0] === 'create').length, 1);
    fail = false; const result = await s.favorites.dispatch(req('open', { favoriteId: 'f' }));
    assert.equal(result.tab.id, 100); assert.equal(result.tab.pinned, false); assertGlobal(s, 100);
    assert.equal(effects.filter(e => e[0] === 'create').length, 1);
});

test('unknown create outcome stays pinned and never retries by URL, with frozen ordinary mode', async () => {
    const s = stores(); hooks.created = () => { throw new Error('response lost'); };
    await assert.rejects(s.favorites.dispatch(req('open', { favoriteId: 'f' })), { code: 'UNCERTAIN_RESULT' });
    sync.ordinaryFavoriteTabs = false; hooks.created = undefined;
    await assert.rejects(s.favorites.dispatch(req('open', { favoriteId: 'f' })), { code: 'UNCERTAIN_RESULT' });
    assert.equal(tab(100).pinned, true); assert.equal(effects.filter(e => e[0] === 'create').length, 1);
    assert.equal(session[FAVORITE_SESSION_KEY].attempts[0].mode, 'ordinary');
});

test('remove and explicit reverse release put already-unpinned pages back in Spaces without touching source links', async () => {
    const s = stores(); await s.favorites.dispatch(req('addTab', { tabId: 1 }));
    const adopted = local[FAVORITES_KEY].find(item => item.id !== 'f'), source = clone(nodes);
    await s.favorites.dispatch(req('releaseTab', { tabId: 1, favoriteId: s.favorites.state.bindings.find(entry => entry.tabId === 1).favoriteId }));
    assert(ownerOf(s.spaces.spaces, 1)); assert.equal(s.spaces.isGlobalTab(1), false); assert(local[FAVORITES_KEY].some(item => item.id === adopted.id));
    await s.favorites.dispatch(req('open', { favoriteId: 'f' })); await s.favorites.dispatch(req('remove', { favoriteId: 'f' }));
    assert(ownerOf(s.spaces.spaces, 100)); assert.equal(tab(100).pinned, false); assert.deepEqual(nodes, source);
});

test('remove also releases a known pending adoption whose bind never committed', async () => {
    const s = stores(); let fail = true;
    hooks.sessionSet = value => { if (fail && value[FAVORITE_SESSION_KEY]?.bindings.some(b => b.tabId === 1)) throw new Error('bind interrupted'); };
    await assert.rejects(s.favorites.dispatch(req('addTab', { tabId: 1 }))); fail = false;
    const favoriteId = local[FAVORITES_KEY].find(item => item.id !== 'f').id;
    await s.favorites.dispatch(req('remove', { favoriteId })); assert(ownerOf(s.spaces.spaces, 1)); assert.equal(tab(1).pinned, false);
});

test('clean and delete serialize with promotion and cannot close global Favorite in stale Space arrays', async () => {
    const s = stores(); await s.favorites.dispatch(req('addTab', { tabId: 1 }));
    s.spaces.spaces[0].temporaryTabs.push(1); // stale panel cannot grant ownership
    await s.spaces.dispatch({ action: 'clean', spaceId: 'a', windowId: 1 }); assert.equal(tab(1).pinned, false); assertGlobal(s, 1);
    s.spaces.spaces[0].temporaryTabs.push(1); await s.spaces.dispatch({ action: 'delete', spaceId: 'a' });
    assert.equal(tab(1).pinned, false); assertGlobal(s, 1); assert(!effects.some(e => e[0] === 'remove' && e[1] === 1));
    assert.equal(isProtectedFavorite(tab(1), new Set(), {}, new Set(), s.favorites), true);
});

test('close command validates exact binding under the queue and keeps saved link for ordinary page', async () => {
    const s = stores({ install: true }); await s.favorites.dispatch(req('open', { favoriteId: 'f' }));
    await assert.rejects(s.favorites.dispatch(req('closeTab', { favoriteId: 'f', tabId: 2 })), { code: 'STALE_TAB' });
    await s.favorites.dispatch(req('closeTab', { favoriteId: 'f', tabId: 100 })); await s.idle();
    assert.equal((await s.favorites.dispatch(req('get'))).favorites[0].tabId, null); assert.equal(local[FAVORITES_KEY][0].id, 'f');
});

test('window move collision preserves both ordinary pages and assigns incoming extra to Space; replacement transfers exact identity', async () => {
    const s = stores({ install: true }); await s.favorites.dispatch(req('open', { favoriteId: 'f' }));
    await s.favorites.dispatch(req('open', { favoriteId: 'f', windowId: 2 }));
    tab(100).windowId = 2; chrome.tabs.onAttached.emit(100, { newWindowId: 2 }); await s.idle();
    assert.equal((await s.favorites.dispatch(req('get', { windowId: 2 }))).favorites[0].tabId, 101);
    assert(ownerOf(s.spaces.spaces, 100)); assert.equal(tab(100).pinned, false); assert.equal(s.spaces.isGlobalTab(100), false);
    tab(101).id = 501; chrome.tabs.onReplaced.emit(501, 101); await s.idle();
    assert.equal((await s.favorites.dispatch(req('get', { windowId: 2 }))).favorites[0].tabId, 501); assertGlobal(s, 501);
});

test('transient window reads block reconciliation without releasing ordinary ownership', async () => {
    const s = stores(); await s.favorites.dispatch(req('open', { favoriteId: 'f' })); const before = clone(session[FAVORITE_SESSION_KEY]);
    hooks.window = () => { throw new Error('window unavailable'); };
    await assert.rejects(s.spaces.dispatch({ action: 'clean', spaceId: 'a', windowId: 1 }));
    assert.deepEqual(session[FAVORITE_SESSION_KEY], before); assert(!effects.some(e => e[0] === 'remove'));
});

test('adapter recovery runs before Space adoption; no witness or restart hints means saved-closed', async () => {
    const recovered = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' }], attempts: [] };
    let loaded = false;
    const s = stores({ ownershipPersistence: { async load() { assert.equal(local.spaces[0].temporaryTabs[0], 1); loaded = true; return recovered; }, async save({ state }) { session[FAVORITE_SESSION_KEY] = clone(state); } } });
    await s.spaces.dispatch({ action: 'get' }); assert(loaded); assertGlobal(s, 1);
    delete session[FAVORITE_SESSION_KEY]; delete session.spaceSession;
    delete local.favoriteRestartHints; // A prior build never captured restart inference evidence.
    const restarted = stores({ ownershipPersistence: { async load() { return { version: 1, bindings: [], attempts: [] }; }, async save({ state }) { session[FAVORITE_SESSION_KEY] = clone(state); } } });
    const result = await restarted.favorites.dispatch(req('get'));
    assert.equal(result.favorites[0].tabId, null); assert(ownerOf(restarted.spaces.spaces, 1)); assert.equal(tab(1).pinned, false);
});

test('ordinary bookmark batch retains distinct equal-URL identities and supports exact live source adoption', async () => {
    local.pinnedTabStatesById = { 1: { bookmarkId: 'bookmark', pinnedUrl: 'https://same.test/' } };
    local.spaces[0].spaceBookmarks = [1]; local.spaces[0].temporaryTabs = [];
    const s = stores(), result = await s.favorites.dispatch(req('addBookmarks', { spaceId: 'a', bookmarkFolderId: 'a', beforeId: null,
        bookmarks: [{ bookmarkId: 'bookmark', parentId: 'a', tabId: 1 }, { bookmarkId: 'twin', parentId: 'a' }] }));
    assert.equal(result.batch.complete, true); assert.deepEqual(result.batch.entries.map(entry => entry.tabId), [1, 100]);
    assertGlobal(s, 1); assertGlobal(s, 100); assert.equal(tab(1).pinned, false); assert.equal(tab(100).pinned, false);
    assert.equal(nodes.filter(node => ['bookmark', 'twin'].includes(node.id)).length, 2);
});

test('default pinned bookmark adoption uses real ownership reservation without rejecting its intentional Space removal', async () => {
    sync.ordinaryFavoriteTabs = false;
    local.pinnedTabStatesById = { 1: { bookmarkId: 'bookmark', pinnedUrl: 'https://same.test/' } };
    local.spaces[0].spaceBookmarks = [1]; local.spaces[0].temporaryTabs = [];
    const s = stores(), result = await s.favorites.dispatch(req('addBookmark', { spaceId: 'a', bookmarkFolderId: 'a', bookmarkId: 'bookmark', parentId: 'a', tabId: 1 }));
    assert.equal(result.tab.id, 1); assert.equal(result.tab.pinned, true); assertGlobal(s, 1);
});

test('recovered pending legacy adoption can finish after startup excluded its exact reserved Space membership', async () => {
    sync.ordinaryFavoriteTabs = false;
    local[FAVORITES_KEY] = [{ ...saved('f'), sourceBookmarkId: 'bookmark' }];
    local.pinnedTabStatesById = { 1: { bookmarkId: 'bookmark', pinnedUrl: 'https://same.test/' } };
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [], attempts: [{ favoriteId: 'f', tabId: 1, windowId: 1, kind: 'adopt', url: 'https://same.test/' }] };
    const s = stores(); await s.spaces.dispatch({ action: 'get' }); assertGlobal(s, 1);
    const result = await s.favorites.dispatch(req('addBookmark', { spaceId: 'a', bookmarkFolderId: 'a', bookmarkId: 'bookmark', parentId: 'a', tabId: 1 }));
    assert.equal(result.tab.id, 1); assert.equal(result.tab.pinned, true); assertGlobal(s, 1);
});

test('Space duplicate layout recovery uses the same global-excluded population as its saved window snapshot', async () => {
    tabs = [{ id: 1, windowId: 1, pinned: false, groupId: -1, index: 0, url: 'https://global.test/' },
        { id: 2, windowId: 1, pinned: false, groupId: -1, index: 1, url: 'https://same.test/' },
        { id: 3, windowId: 1, pinned: false, groupId: -1, index: 2, url: 'https://same.test/' }];
    local.spaces = [space('a', [1, 2]), space('b', [3])];
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [{ favoriteId: 'f', tabId: 1, windowId: 1, mode: 'ordinary' }], attempts: [] };
    const first = stores(); await first.spaces.dispatch({ action: 'get' });
    delete session.spaceSession; tabs.reverse();
    const next = stores(); await next.spaces.dispatch({ action: 'get' });
    assertGlobal(next, 1); assert.equal(ownerOf(next.spaces.spaces, 2).id, 'a'); assert.equal(ownerOf(next.spaces.spaces, 3).id, 'b');
    assert.equal(next.spaces.restoreQueue.length, 0);
});

for (const ordinaryFavoriteTabs of [false, true]) test(`source disappearance before authoritative reservation exclusion is rejected (${ordinaryFavoriteTabs ? 'ordinary' : 'native'})`, async () => {
    sync.ordinaryFavoriteTabs = ordinaryFavoriteTabs;
    local.pinnedTabStatesById = { 1: { bookmarkId: 'bookmark', pinnedUrl: 'https://same.test/' } };
    const s = stores(); await s.spaces.dispatch({ action: 'get' });
    hooks.localSet = value => { if (value[FAVORITES_KEY]?.some(item => item.sourceBookmarkId === 'bookmark')) s.spaces.spaces[0].temporaryTabs = []; };
    await assert.rejects(s.favorites.dispatch(req('addBookmark', { spaceId: 'a', bookmarkFolderId: 'a', bookmarkId: 'bookmark', parentId: 'a', tabId: 1 })), { code: 'STALE_BOOKMARK' });
    assert.equal(tab(1).pinned, false); assert(!effects.some(effect => effect[0] === 'update'));
});

for (const ordinaryFavoriteTabs of [false, true]) test(`release and later adoption cannot reuse old exclusion acknowledgment (${ordinaryFavoriteTabs ? 'ordinary' : 'native'})`, async () => {
    sync.ordinaryFavoriteTabs = ordinaryFavoriteTabs;
    local.pinnedTabStatesById = { 1: { bookmarkId: 'bookmark', pinnedUrl: 'https://same.test/' } };
    const s = stores(), input = req('addBookmark', { spaceId: 'a', bookmarkFolderId: 'a', bookmarkId: 'bookmark', parentId: 'a', tabId: 1 });
    await s.favorites.dispatch(input); await s.favorites.dispatch(req('releaseTab', { tabId: 1, favoriteId: s.favorites.state.bindings.find(entry => entry.tabId === 1).favoriteId }));
    const before = effects.length;
    hooks.sessionSet = value => { if (value[FAVORITE_SESSION_KEY]?.attempts.some(entry => entry.tabId === 1)) s.spaces.spaces[0].temporaryTabs = []; };
    await assert.rejects(s.favorites.dispatch(input), { code: 'STALE_BOOKMARK' });
    assert.equal(tab(1).pinned, false); assert.equal(effects.length, before);
});

test('reverse release rejects a stale Favorite identity even when the exact tab still exists', async () => {
    const s = stores(); await s.favorites.dispatch(req('addTab', { tabId: 1 }));
    await assert.rejects(s.favorites.dispatch(req('releaseTab', { favoriteId: 'f', tabId: 1 })), { code: 'STALE_TAB' });
    assertGlobal(s, 1); assert.equal(tab(1).pinned, false);
});

test('remove tracks the exact ordinary survivor when it moves windows during the durable release', async () => {
    const s = stores({ install: true }); await s.favorites.dispatch(req('open', { favoriteId: 'f' }));
    hooks.sessionSet = value => {
        if (value[FAVORITE_SESSION_KEY]?.bindings.length === 0 && tabs.some(tab => tab.id === 100)) {
            tab(100).windowId = 2; chrome.tabs.onAttached.emit(100, { newWindowId: 2 });
        }
    };
    await s.favorites.dispatch(req('remove', { favoriteId: 'f' })); await s.idle();
    assert.equal(tab(100).windowId, 2); assert.equal(tab(100).pinned, false); assert(ownerOf(s.spaces.spaces, 100));
    assert.equal(s.spaces.isGlobalTab(100), false); assert(!effects.some(effect => effect[0] === 'remove'));
});

test('remove never unpins a native instance that moved to a different window during release', async () => {
    sync.ordinaryFavoriteTabs = false; const s = stores({ install: true }); await s.favorites.dispatch(req('open', { favoriteId: 'f' }));
    hooks.sessionSet = value => { if (value[FAVORITE_SESSION_KEY]?.bindings.length === 0) tab(100).windowId = 2; };
    const result = await s.favorites.dispatch(req('remove', { favoriteId: 'f' })); await s.idle();
    assert.equal(tab(100).pinned, true); assert.match(result.warning, /moved browser pin/);
    assert(!effects.some(effect => effect[0] === 'update' && effect[2].pinned === false));
});

test('explicit adoption of a known created receipt reuses the existing Favorite instead of saving a competing link', async () => {
    const s = stores(); let fail = true;
    hooks.sessionSet = value => { if (fail && value[FAVORITE_SESSION_KEY]?.attempts.some(entry => entry.tabId === 100)) throw new Error('ID write interrupted'); };
    await assert.rejects(s.favorites.dispatch(req('open', { favoriteId: 'f' }))); fail = false;
    const result = await s.favorites.dispatch(req('addTab', { tabId: 100 }));
    assert.equal(result.tab.id, 100); assert.equal(result.tab.pinned, false);
    assert.deepEqual(local[FAVORITES_KEY].map(item => item.id), ['f']); assertGlobal(s, 100);
    assert.equal(effects.filter(effect => effect[0] === 'create').length, 1);
});

test('existing ordinary Favorite honors the final authorization guard before tab activation or window focus', async () => {
    const s = stores(); await s.favorites.dispatch(req('open', { favoriteId: 'f' }));
    const before = effects.length; let calls = 0;
    await assert.rejects(s.spaces.run(() => s.favorites.open('f', 1, { beforeMutation: async () => {
        calls++; throw Object.assign(new Error('Companion was unpaired'), { code: 'UNAUTHORIZED' });
    } })), { code: 'UNAUTHORIZED' });
    assert.equal(calls, 1); assert.equal(effects.length, before); assertGlobal(s, 100);
});

test('existing Favorite rechecks exact window after an asynchronous final authorization guard', async () => {
    const s = stores(); await s.favorites.dispatch(req('open', { favoriteId: 'f' })); const before = effects.length;
    await assert.rejects(s.spaces.run(() => s.favorites.open('f', 1, { beforeMutation: async () => { tab(100).windowId = 2; } })), { code: 'STALE_TAB' });
    assert.equal(effects.length, before); assert.equal(tab(100).windowId, 2);
});

test('existing Favorite blocks activation when authorization is revoked during the final exact tab lookup', async () => {
    const s = stores(); await s.favorites.dispatch(req('open', { favoriteId: 'f' }));
    const before = effects.length; let lookups = 0, revoked = false;
    hooks.get = () => { if (++lookups === 2) revoked = true; };
    await assert.rejects(s.spaces.run(() => s.favorites.open('f', 1, { beforeMutation: async () => {
        if (revoked) throw Object.assign(new Error('Companion was unpaired'), { code: 'UNAUTHORIZED' });
    } })), { code: 'UNAUTHORIZED' });
    assert.equal(lookups, 2); assert.equal(effects.length, before);
});

test('existing Favorite blocks separate window focus when authorization is revoked during tab activation', async () => {
    const s = stores(); await s.favorites.dispatch(req('open', { favoriteId: 'f' }));
    const before = effects.length; let revoked = false;
    hooks.update = (_id, update) => { if (update.active) revoked = true; };
    await assert.rejects(s.spaces.run(() => s.favorites.open('f', 1, { beforeMutation: async () => {
        if (revoked) throw Object.assign(new Error('Companion was unpaired'), { code: 'UNAUTHORIZED' });
    } })), { code: 'UNAUTHORIZED' });
    assert.deepEqual(effects.slice(before), [['update', 100, { active: true }]]);
});

for (const pending of [false, true]) for (const revokeAt of ['final lookup', 'tab activation']) {
    test(`${pending ? 'pending' : 'new'} Favorite retains committed ownership when authorization is revoked during ${revokeAt}`, async () => {
        const tabId = pending ? 1 : 100;
        if (pending) session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [], attempts: [
            { favoriteId: 'f', windowId: 1, tabId, mode: 'ordinary', kind: 'adopt', url: saved('f').url }
        ] };
        const s = stores(); let revoked = false;
        hooks.get = id => {
            const state = session[FAVORITE_SESSION_KEY];
            if (revokeAt === 'final lookup' && id === tabId && state?.bindings.some(entry => entry.tabId === tabId)
                && state.attempts.length === 0) revoked = true;
        };
        hooks.update = (_id, update) => { if (revokeAt === 'tab activation' && update.active) revoked = true; };
        await assert.rejects(s.spaces.run(() => s.favorites.open('f', 1, { beforeMutation: async () => {
            if (revoked) throw Object.assign(new Error('Companion was unpaired'), { code: 'UNAUTHORIZED' });
        } })), { code: 'UNAUTHORIZED' });
        assert.equal(revoked, true); assertGlobal(s, tabId);
        assert.equal(tab(tabId).pinned, false);
        assert.deepEqual(session[FAVORITE_SESSION_KEY].bindings, [{ favoriteId: 'f', windowId: 1, tabId, mode: 'ordinary' }]);
        assert.deepEqual(session[FAVORITE_SESSION_KEY].attempts, []);
        assert.equal(effects.filter(effect => effect[0] === 'create').length, pending ? 0 : 1);
        assert.deepEqual(effects.filter(effect => effect[0] === 'focus' || effect[0] === 'update' && effect[2].active),
            revokeAt === 'tab activation' ? [['update', tabId, { active: true }]] : []);
    });
}


test('Space metadata and exact Tab edits preserve real ordinary-Favorite ownership and saved identity', async () => {
    chrome.bookmarks.update = async (id, changes) => {
        const node = nodes.find(node => node.id === id); Object.assign(node, changes);
        effects.push(['bookmark-update', id, clone(changes)]); return clone(node);
    };
    const s = stores({ install: true }); await s.spaces.dispatch({ action: 'get' });
    await s.spaces.dispatch({ action: 'assign', spaceId: 'a', tabId: 2 });
    const target = tabId => ({ type: 'tabMenuAction', windowId: 1, spaceId: 'a', bookmarkFolderId: 'a', tabId });
    const stale = await runTabMenuAction(s.spaces, { ...target(1), action: 'describe' });
    await s.favorites.dispatch(req('addTab', { tabId: 1 }));
    const fromPin = await s.favorites.dispatch(req('addBookmark', { spaceId: 'a', bookmarkFolderId: 'a', bookmarkId: 'bookmark', parentId: 'a' }));
    await s.idle();
    const savedFavorites = clone(local[FAVORITES_KEY]), savedOwnership = clone(session[FAVORITE_SESSION_KEY]);
    const today = await runTabMenuAction(s.spaces, { ...target(2), action: 'describe' });
    await Promise.all([
        s.spaces.dispatch({ action: 'metadata', spaceId: 'a', changes: { name: 'Edited Space', color: 'cyan', icon: 'rocket' } }),
        runTabMenuAction(s.spaces, { ...target(2), action: 'rename', expected: today.expected, value: 'Today alias' })
    ]);
    await s.spaces.dispatch({ action: 'newFolder', spaceId: 'a', title: 'New saved folder' });
    const pin = { type: 'tabMenuAction', windowId: 1, spaceId: 'a', bookmarkFolderId: 'a', bookmarkId: 'bookmark', parentId: 'a' };
    for (const [action, value] of [['rename', 'Exact saved name'], ['editUrl', 'https://edited.test/']]) {
        const current = await runTabMenuAction(s.spaces, { ...pin, action: 'describe' });
        await runTabMenuAction(s.spaces, { ...pin, action, value, expected: current.expected });
    }
    for (const action of ['rename', 'copyLink', 'duplicate', 'mute']) {
        await assert.rejects(runTabMenuAction(s.spaces, { ...target(1), action, expected: stale.expected,
            value: action === 'mute' ? true : 'Must not edit Favorite' }), /changed/);
    }
    assertGlobal(s, 1); assertGlobal(s, fromPin.tab.id);
    assert.equal(tab(1).pinned, false); assert.equal(tab(fromPin.tab.id).pinned, false); assert.equal(tab(2).title, 'Twin');
    assert.deepEqual(local[FAVORITES_KEY], savedFavorites); assert.deepEqual(session[FAVORITE_SESSION_KEY], savedOwnership);
    assert.equal(local.spaceRegistry.a.spaceUuid, 'a'); assert.equal(local.spaceRegistry.a.icon, 'rocket');
    assert.equal(nodes.find(node => node.id === 'a').title, 'Edited Space');
    assert.equal(nodes.find(node => node.title === 'New saved folder').parentId, 'a');
    assert.deepEqual(nodes.find(node => node.id === 'bookmark'), { id: 'bookmark', parentId: 'a', title: 'Exact saved name', url: 'https://edited.test/' });
    assert.equal(nodes.find(node => node.id === 'twin').url, 'https://same.test/');
    assert.equal(local.tabNameOverridesById[2].name, 'Today alias');
    const snapshot = await getBridgeSnapshot(s.spaces, 1);
    assert.equal(snapshot.tabs.find(tab => tab.id === 1).spaceId, null);
    assert.equal(snapshot.tabs.find(tab => tab.id === 2).title, 'Today alias');
    assert.equal(snapshot.spaces.find(space => space.id === 'a').name, 'Edited Space');
    assert.equal(Object.hasOwn(snapshot.spaces.find(space => space.id === 'a'), 'icon'), false);
});

for (const ordinaryFavoriteTabs of [false, true]) test(`existing native split blocks Favorite adoption before saved-link/ownership writes (${ordinaryFavoriteTabs ? 'ordinary' : 'native'})`, async () => {
    sync.ordinaryFavoriteTabs = ordinaryFavoriteTabs;
    const s = stores(); await s.spaces.dispatch({ action: 'get' });
    tab(1).splitViewId = tab(2).splitViewId = 0;
    const beforeItems = clone(local[FAVORITES_KEY]), beforeSpaces = clone(s.spaces.spaces), beforeOwnership = clone(session[FAVORITE_SESSION_KEY]);
    await assert.rejects(s.favorites.dispatch(req('addTab', { tabId: 1 })), /End Split View before moving or pinning this tab\./);
    assert.deepEqual(local[FAVORITES_KEY], beforeItems); assert.deepEqual(s.spaces.spaces, beforeSpaces);
    assert.deepEqual(session[FAVORITE_SESSION_KEY], beforeOwnership); assert.deepEqual(effects, []);
    assert.equal(tab(1).splitViewId, 0); assert.equal(tab(2).splitViewId, 0);
});

test('Favorite adoption rechecks a newly created native split after reading the prospective mode', async () => {
    const s = stores(); await s.spaces.dispatch({ action: 'get' });
    hooks.syncGet = keys => { if (keys === 'ordinaryFavoriteTabs') tab(1).splitViewId = tab(2).splitViewId = 7; };
    await assert.rejects(s.favorites.dispatch(req('addTab', { tabId: 1 })), /End Split View/);
    assert.equal(local[FAVORITES_KEY].length, 1); assert.deepEqual(s.favorites.state.attempts, []);
    assert.deepEqual(effects, []); assert.equal(ownerOf(s.spaces.spaces, 1).id, 'a');
});

for (const stage of ['before-native-pin', 'before-bind', 'before-unpin']) test(`Favorite ${stage} boundary never mutates a late native split`, async () => {
    sync.ordinaryFavoriteTabs = stage !== 'before-native-pin';
    const s = stores(); await s.spaces.dispatch({ action: 'get' }); let injected = false;
    if (stage === 'before-native-pin') hooks.localSet = value => {
        if (value[FAVORITES_KEY]?.length === 2) { tab(1).splitViewId = tab(2).splitViewId = 0; injected = true; }
    };
    if (stage === 'before-bind') {
        let afterSaved = false, reads = 0;
        hooks.localSet = value => { if (value[FAVORITES_KEY]?.length === 2) afterSaved = true; };
        hooks.get = id => { if (afterSaved && id === 1 && ++reads === 3) { tab(1).splitViewId = tab(2).splitViewId = 0; injected = true; } };
    }
    if (stage === 'before-unpin') {
        hooks.created = created => { created.groupId = 42; groups.push({ id: 42, windowId: 1 }); };
        hooks.ungroup = ids => { tab(ids[0]).splitViewId = 0; tab(1).splitViewId = 0; injected = true; };
    }
    await assert.rejects(s.favorites.dispatch(stage === 'before-unpin' ? req('open', { favoriteId: 'f' }) : req('addTab', { tabId: 1 })), /End Split View/);
    assert(injected, `Test must reach the ${stage} race`);
    assert(!effects.some(effect => effect[0] === 'update'), 'No pin, unpin or focus mutation may follow the native split');
    assert(!effects.some(effect => effect[0] === 'remove' || effect[0] === 'move' || effect[0] === 'group'));
});

test('Favorite reverse drag rejects an existing native split without releasing ownership', async () => {
    const s = stores(); const result = await s.favorites.dispatch(req('addTab', { tabId: 1 }));
    const favoriteId = result.favorites.find(item => item.tabId === 1).id;
    tab(1).splitViewId = tab(2).splitViewId = 0; effects.length = 0;
    const before = clone(session[FAVORITE_SESSION_KEY]);
    await assert.rejects(s.favorites.dispatch(req('releaseTab', { favoriteId, tabId: 1 })), /End Split View/);
    assert.deepEqual(session[FAVORITE_SESSION_KEY], before); assert.deepEqual(effects, []); assertGlobal(s, 1);
});

test('split sentinel remains a normal Favorite source', async () => {
    tab(1).splitViewId = -1;
    const s = stores(); const result = await s.favorites.dispatch(req('addTab', { tabId: 1 }));
    assert.equal(result.tab.id, 1); assertGlobal(s, 1);
});

for (const boundary of ['adoption-receipt', 'saved-link', 'binding-receipt', 'space-persist', 'final-binding-receipt']) {
    test(`late native split during ${boundary} releases only new Favorite ownership and preserves canonical Space metadata`, async () => {
        local.spaces[0].temporaryTabs = [1, 2]; local.spaces[1].temporaryTabs = [];
        local.spaces[0].lastTab = 1;
        local.tabNameOverridesById = { 1: { name: 'Original title' } };
        local.pinnedTabStatesById = { 9: { bookmarkId: 'unrelated', pinnedUrl: 'https://unrelated.test/' } };
        session.restoredTabRanks = [[1, 0], [2, 1]];
        const s = stores(); await s.spaces.dispatch({ action: 'get' });
        const beforeSpaces = clone(s.spaces.spaces), beforeDurableSpaces = clone(local.spaces);
        const beforeSnapshots = clone(local.spaceTabSnapshot), beforeNames = clone(local.tabNameOverridesById);
        const beforeBindings = clone(local.pinnedTabStatesById), beforeRanks = clone([...s.spaces.restoredRanks]);
        let injected = false;
        const split = () => { if (!injected) { injected = true; tab(1).splitViewId = tab(2).splitViewId = 0; } };
        hooks.sessionSet = value => {
            const state = value[FAVORITE_SESSION_KEY];
            if (!state) return;
            if (boundary === 'adoption-receipt' && state.attempts.some(entry => entry.tabId === 1) && !state.bindings.length) split();
            if (boundary === 'binding-receipt' && state.bindings.some(entry => entry.tabId === 1) && state.attempts.length) split();
            if (boundary === 'final-binding-receipt' && state.bindings.some(entry => entry.tabId === 1) && !state.attempts.length) split();
        };
        hooks.localSet = value => {
            if (boundary === 'saved-link' && value[FAVORITES_KEY]?.length === 2) split();
            if (boundary === 'space-persist' && value.spaces?.some(space => space.id === 'a' && !space.temporaryTabs.includes(1))) split();
        };
        await assert.rejects(s.favorites.dispatch(req('addTab', { tabId: 1 })), error =>
            error.code === 'NATIVE_SPLIT_ACTIVE' && /saved Favorite link was kept/.test(error.message));
        assert(injected, `The ${boundary} race must run`);
        assert.equal(local[FAVORITES_KEY].length, 2, 'Keep the durable link without an adopted live page');
        assert.equal(s.spaces.isGlobalTab(1), false); assert.equal(ownerOf(s.spaces.spaces, 1)?.id, 'a');
        assert.deepEqual(s.favorites.state.bindings, []); assert.deepEqual(s.favorites.state.attempts, []);
        assert.deepEqual(session[FAVORITE_SESSION_KEY].bindings, []); assert.deepEqual(session[FAVORITE_SESSION_KEY].attempts, []);
        assert.deepEqual(s.spaces.spaces, beforeSpaces); assert.deepEqual(local.spaces, beforeDurableSpaces);
        assert.deepEqual(local.spaceTabSnapshot, beforeSnapshots); assert.deepEqual(new Map(s.spaces.restoredRanks), new Map(beforeRanks));
        assert.deepEqual(local.tabNameOverridesById, beforeNames); assert.deepEqual(local.pinnedTabStatesById, beforeBindings);
        assert.deepEqual(effects, [], 'No native tab mutations should be needed to unwind extension ownership');
        await s.favorites.dispatch(req('get'));
        assert.equal(s.spaces.isGlobalTab(1), false); assert.deepEqual(s.spaces.spaces, beforeSpaces);
        assert.deepEqual(local.spaces, beforeDurableSpaces, 'A later reconcile must not eject the refused adoption');
    });
}

test('late split cleanup retains unrelated Favorite ownership and the source pinned-bookmark identity', async () => {
    local.spaces[0].spaceBookmarks = [1]; local.spaces[0].temporaryTabs = [];
    local.pinnedTabStatesById = { 1: { bookmarkId: 'bookmark', pinnedUrl: tab(1).url } };
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 2, mode: 'ordinary' }], attempts: [] };
    const s = stores(); await s.spaces.dispatch({ action: 'get' });
    const beforeSpaces = clone(s.spaces.spaces), beforePinned = clone(local.pinnedTabStatesById);
    hooks.sessionSet = value => {
        if (value[FAVORITE_SESSION_KEY]?.bindings.some(entry => entry.tabId === 1)) tab(1).splitViewId = tab(2).splitViewId = 0;
    };
    await assert.rejects(s.favorites.dispatch(req('addTab', { tabId: 1 })), /End Split View/);
    assert.deepEqual(session[FAVORITE_SESSION_KEY].bindings, [{ favoriteId: 'f', windowId: 1, tabId: 2, mode: 'ordinary' }]);
    assert.deepEqual(session[FAVORITE_SESSION_KEY].attempts, []); assert.deepEqual(s.spaces.spaces, beforeSpaces);
    assert.deepEqual(local.pinnedTabStatesById, beforePinned); assert.equal(s.spaces.isGlobalTab(1), false); assert.equal(s.spaces.isGlobalTab(2), true);
});

test('failed late-split ownership cleanup is reported as unconfirmed and retried before later reconciliation', async () => {
    const s = stores(); await s.spaces.dispatch({ action: 'get' });
    const beforeSpaces = clone(s.spaces.spaces); let injected = false;
    hooks.sessionSet = value => {
        const state = value[FAVORITE_SESSION_KEY]; if (!state) return;
        if (!injected && state.bindings.some(entry => entry.tabId === 1)) {
            injected = true; tab(1).splitViewId = tab(2).splitViewId = 0;
        } else if (injected && !state.bindings.length && !state.attempts.length) throw new Error('Cleanup storage unavailable');
    };
    await assert.rejects(s.favorites.dispatch(req('addTab', { tabId: 1 })), error =>
        error.code === 'NATIVE_SPLIT_ACTIVE' && /ownership could not be confirmed/.test(error.message) && /saved Favorite link was kept/.test(error.message));
    assert.equal(s.favorites.persistenceDirty, true); assert.deepEqual(s.spaces.spaces, beforeSpaces); assert.deepEqual(effects, []);
    hooks.sessionSet = undefined;
    await s.favorites.dispatch(req('get'));
    assert.equal(s.favorites.persistenceDirty, false); assert.deepEqual(session[FAVORITE_SESSION_KEY].bindings, []);
    assert.deepEqual(session[FAVORITE_SESSION_KEY].attempts, []); assert.deepEqual(s.spaces.spaces, beforeSpaces);
    assert.equal(s.spaces.isGlobalTab(1), false);
});

for (const ownership of ['binding', 'attempt', 'both']) test(`release refused by a late native split restores exact ${ownership} ownership in its prior order`, async () => {
    local[FAVORITES_KEY].push(saved('before'), saved('after'));
    tabs.push({ id: 3, windowId: 1, url: 'https://before.test/', index: 2, pinned: false, groupId: -1 },
        { id: 4, windowId: 1, url: 'https://after.test/', index: 3, pinned: false, groupId: -1 });
    const binding = { favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' };
    const receipt = { ...binding, kind: 'adopt', url: tab(1).url };
    session[FAVORITE_SESSION_KEY] = { version: 1,
        bindings: [{ ...binding, favoriteId: 'before', tabId: 3 }, ...(ownership === 'attempt' ? [] : [binding]), { ...binding, favoriteId: 'after', tabId: 4 }],
        attempts: ownership === 'binding' ? [] : [receipt] };
    const s = stores(); await s.spaces.dispatch({ action: 'get' });
    const before = clone(session[FAVORITE_SESSION_KEY]), beforeSpaces = clone(s.spaces.spaces);
    const beforeDurableSpaces = clone(local.spaces), beforeItems = clone(local[FAVORITES_KEY]);
    const beforeExclusions = [...s.favorites.spaceExclusions]; let injected = false;
    hooks.sessionSet = value => {
        const state = value[FAVORITE_SESSION_KEY];
        if (state && ![...state.bindings, ...state.attempts].some(entry => entry.tabId === 1)) {
            injected = true; tab(1).splitViewId = tab(2).splitViewId = 0;
        }
    };
    await assert.rejects(s.favorites.dispatch(req('releaseTab', { favoriteId: 'f', tabId: 1 })), error => error.code === 'NATIVE_SPLIT_ACTIVE');
    assert(injected); assert.deepEqual(s.favorites.state, before); assert.deepEqual(session[FAVORITE_SESSION_KEY], before);
    assert.deepEqual([...s.favorites.spaceExclusions], beforeExclusions); assert.deepEqual(local[FAVORITES_KEY], beforeItems);
    assert.deepEqual(s.spaces.spaces, beforeSpaces); assert.deepEqual(local.spaces, beforeDurableSpaces);
    assert.equal(s.spaces.isGlobalTab(1), true); assert.equal(ownerOf(s.spaces.spaces, 1), undefined); assert.deepEqual(effects, []);
    await s.favorites.dispatch(req('get'));
    assert.deepEqual(session[FAVORITE_SESSION_KEY], before); assert.equal(s.spaces.isGlobalTab(1), true);
    assert.deepEqual(s.spaces.spaces, beforeSpaces); assert.deepEqual(local.spaces, beforeDurableSpaces);
});

test('late-split release restoration reports persistence uncertainty and retries before reconciliation', async () => {
    const s = stores(); const added = await s.favorites.dispatch(req('addTab', { tabId: 1 }));
    const favoriteId = added.favorites.find(item => item.tabId === 1).id;
    const before = clone(session[FAVORITE_SESSION_KEY]); effects.length = 0; let injected = false;
    hooks.sessionSet = value => {
        const state = value[FAVORITE_SESSION_KEY]; if (!state) return;
        if (!state.bindings.some(entry => entry.tabId === 1)) { injected = true; tab(1).splitViewId = tab(2).splitViewId = 0; }
        else if (injected) throw new Error('Restore unavailable');
    };
    await assert.rejects(s.favorites.dispatch(req('releaseTab', { favoriteId, tabId: 1 })), error =>
        error.code === 'NATIVE_SPLIT_ACTIVE' && /Restoring Favorite ownership could not be confirmed/.test(error.message));
    assert.deepEqual(s.favorites.state, before); assert.equal(s.favorites.persistenceDirty, true);
    assert.equal(s.spaces.isGlobalTab(1), true); assert.deepEqual(effects, []);
    hooks.sessionSet = undefined;
    await s.favorites.dispatch(req('get'));
    assert.equal(s.favorites.persistenceDirty, false); assert.deepEqual(session[FAVORITE_SESSION_KEY], before);
    assert.equal(s.spaces.isGlobalTab(1), true); assert.equal(ownerOf(s.spaces.spaces, 1), undefined);
});

test('late-split release rollback never overwrites a newer exact-tab Favorite owner', async () => {
    local[FAVORITES_KEY].push(saved('newer'));
    const s = stores(); const added = await s.favorites.dispatch(req('addTab', { tabId: 1 }));
    const favoriteId = added.favorites.find(item => item.tabId === 1).id; effects.length = 0;
    const newer = { favoriteId: 'newer', windowId: 1, tabId: 1, mode: 'ordinary' };
    hooks.sessionSet = value => {
        const state = value[FAVORITE_SESSION_KEY];
        if (state && !state.bindings.some(entry => entry.tabId === 1)) {
            tab(1).splitViewId = tab(2).splitViewId = 0;
            s.favorites.state.bindings.push(clone(newer));
        }
    };
    await assert.rejects(s.favorites.dispatch(req('releaseTab', { favoriteId, tabId: 1 })), /End Split View/);
    assert.deepEqual(s.favorites.state.bindings, [newer]); assert.deepEqual(s.favorites.state.attempts, []); assert.deepEqual(effects, []);
});

// Conservative full-restart inference is separate from proven session ownership.
async function restartFixture(change = () => {}, { install = false } = {}) {
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' }], attempts: [] };
    const before = stores(); before.favorites.recovery.wait = async () => {};
    await before.favorites.dispatch(req('get'));
    assert.equal(local.favoriteRestartHints.entries.length, 1);
    for (const key of Object.keys(session)) delete session[key];
    tabs.forEach(tab => { tab.id += 100; tab.windowId += 10; });
    await change(); effects.length = 0;
    const after = stores({ install }); after.favorites.recovery.wait = async () => {};
    const result = await after.favorites.dispatch(req('get', { windowId: 11 }));
    return { ...after, result, review(action, token = result.favorites[0].recovery?.token) {
        return after.favorites.dispatch(req(action, { windowId: 11, favoriteId: 'f', tabId: 101, token }));
    } };
}

test('restart recovers unique actual page without opening, pinning, focusing or changing saved link', async () => {
    const original = clone(local[FAVORITES_KEY]);
    const s = await restartFixture();
    assert.equal(s.result.favorites[0].tabId, 101); assert(s.result.favorites[0].recovery.token);
    assert.deepEqual(s.favorites.state.bindings, []); assert.deepEqual(s.favorites.state.attempts, []);
    assert.deepEqual(local[FAVORITES_KEY], original); assertGlobal(s, 101);
    assert.deepEqual(effects, []); assert.equal(tab(101).url, 'https://one.test/');
    const snapshot = await getBridgeSnapshot(s.spaces, 11);
    assert.equal(snapshot.favorites[0].tabId, null, 'V3 never represents an inferred association as exact');
    assert.deepEqual(Object.keys(snapshot.favorites[0]).sort(), ['id', 'sourceBookmarkId', 'tabId', 'title', 'url']);
    await s.favorites.dispatch(req('open', { windowId: 11, favoriteId: 'f' }));
    assert(!effects.some(([kind]) => ['create', 'remove'].includes(kind)));
    assert.equal(effects.find(([kind]) => kind === 'update')[1], 101);
});

for (const scenario of ['duplicate-page', 'duplicate-favorite', 'duplicate-hint', 'changed-title', 'changed-url', 'changed-pin', 'changed-window', 'partial-window', 'pending', 'loading', 'split', 'group', 'private', 'bookmark', 'expired', 'invalid']) {
    test(`restart ambiguity ${scenario} remains manual and does not claim a tab`, async () => {
        const s = await restartFixture(() => {
            if (scenario === 'duplicate-page') tabs.push({ ...tab(101), id: 103 });
            if (scenario === 'duplicate-favorite') local[FAVORITES_KEY].push(saved('twin-favorite'));
            if (scenario === 'duplicate-hint') local.favoriteRestartHints.entries.push(clone(local.favoriteRestartHints.entries[0]));
            if (scenario === 'changed-title') tab(101).title = 'Changed';
            if (scenario === 'changed-url') tab(101).url += '?changed';
            if (scenario === 'changed-pin') tab(101).pinned = true;
            if (scenario === 'changed-window') tab(102).windowId = 12;
            if (scenario === 'partial-window') tabs = tabs.filter(tab => tab.id !== 102);
            if (scenario === 'pending') tab(101).pendingUrl = 'https://pending.test/';
            if (scenario === 'loading') tab(101).status = 'loading';
            if (scenario === 'split') tab(101).splitViewId = 8;
            if (scenario === 'group') tab(101).groupId = 42;
            if (scenario === 'private') tab(101).incognito = true;
            if (scenario === 'bookmark') local.pinnedTabStatesById = { 101: { bookmarkId: 'bookmark' } };
            if (scenario === 'expired') local.favoriteRestartHints.capturedAt = 0;
            if (scenario === 'invalid') local.favoriteRestartHints.phase = 'invalid';
        });
        assert.equal(s.result.favorites[0].tabId, null); assert.equal(s.favorites.ownsTab(101), false);
        assert(!effects.some(([kind]) => ['create', 'remove'].includes(kind)));
        const reasons = {
            'duplicate-page': 'duplicateNativePage', 'duplicate-favorite': 'duplicateSavedFavorite',
            'duplicate-hint': 'duplicateHint', 'changed-title': 'titleChanged', 'changed-url': 'missingNativePage',
            'changed-pin': 'pinChanged', 'changed-window': 'windowCohortChanged', 'partial-window': 'windowCohortChanged',
            pending: 'pendingNavigation', loading: 'pageLoading', split: 'nativeSplit', group: 'nativeGroup',
            private: 'missingNativePage', bookmark: 'spaceBookmark', expired: 'hintJournalExpired', invalid: 'hintJournalInvalid'
        };
        assert.equal(local.favoriteRestartDiagnostic.startup.counts[reasons[scenario]], scenario === 'duplicate-hint' ? 2 : 1);
        assert.equal(local.favoriteRestartDiagnostic.beforeStartup.counts.hintsWritten, 1);
        assert(!JSON.stringify(local.favoriteRestartDiagnostic).includes('https://'));
    });
}

test('Undo releases only inferred ownership, keeps the page and survives worker/full restart', async () => {
    const s = await restartFixture(); const before = clone(tab(101));
    await s.review('undoRecovery');
    assert.equal(s.favorites.ownsTab(101), false); assert(ownerOf(s.spaces.spaces, 101));
    assert.deepEqual(tab(101), before); assert.equal(local[FAVORITES_KEY].length, 1);
    assert.deepEqual(local.favoriteRestartHints.entries, []);
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    assert.equal((await worker.favorites.dispatch(req('get', { windowId: 11 }))).favorites[0].tabId, null);
    for (const key of Object.keys(session)) delete session[key];
    const restarted = stores(); restarted.favorites.recovery.wait = async () => {};
    assert.equal((await restarted.favorites.dispatch(req('get', { windowId: 11 }))).favorites[0].tabId, null);
    assert(!effects.some(([kind]) => ['create', 'remove', 'update', 'focus'].includes(kind)));
});

test('confirmed recovery uses explicit attachment and only then permits close', async () => {
    const s = await restartFixture();
    await s.review('confirmRecovery');
    assert.equal(s.favorites.recovery.entries.length, 0);
    assert.deepEqual(s.favorites.state.bindings, [{ favoriteId: 'f', tabId: 101, windowId: 11, mode: 'ordinary' }]);
    assertGlobal(s, 101); assert.deepEqual(effects, []);
    await s.favorites.dispatch(req('closeTab', { favoriteId: 'f', tabId: 101, windowId: 11 }));
    assert(effects.some(([kind, id]) => kind === 'remove' && id === 101));
});

for (const action of ['closeTab', 'releaseTab', 'remove', 'addTab', 'attachExisting']) test(`inferred ${action} is blocked before native mutation`, async () => {
    const s = await restartFixture();
    const payload = { windowId: 11, ...(action !== 'addTab' ? { favoriteId: 'f' } : {}),
        ...(['closeTab', 'releaseTab', 'addTab', 'attachExisting'].includes(action) ? { tabId: 101 } : {}),
        ...(action === 'attachExisting' ? { token: 'not-an-offer' } : {}) };
    await assert.rejects(s.favorites.dispatch(req(action, payload)), { code: 'RECOVERY_REVIEW_REQUIRED' });
    assert.deepEqual(effects, []); assert(s.favorites.ownsTab(101)); assert.equal(local[FAVORITES_KEY].length, 1);
});

test('inferred page is protected from cleanup and group projection', async () => {
    const s = await restartFixture();
    tab(101).groupId = tab(102).groupId = 42; groups = [{ id: 42, windowId: 11, title: 'Restored' }];
    sync.syncTabGroups = true;
    assert(isProtectedFavorite(tab(101), new Set(), {}, new Set(), s.favorites));
    await s.spaces.persist();
    assert.equal(tab(101).groupId, 42);
    assert(!effects.some(([kind, ids]) => ['ungroup', 'remove'].includes(kind) && [].concat(ids).includes(101)));
});

test('inferred recovery survives worker restart without becoming exact ownership', async () => {
    const s = await restartFixture();
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    const result = await worker.favorites.dispatch(req('get', { windowId: 11 }));
    assert.equal(result.favorites[0].tabId, 101); assert(result.favorites[0].recovery);
    assert.deepEqual(worker.favorites.state.bindings, []);
    await assert.rejects(worker.favorites.dispatch(req('closeTab', { favoriteId: 'f', tabId: 101, windowId: 11 })), { code: 'RECOVERY_REVIEW_REQUIRED' });
    assert.deepEqual(effects, []);
});

test('observed navigation invalidates old review token while protecting the page', async () => {
    const s = await restartFixture(() => {}, { install: true });
    tab(101).url = 'https://one.test/new'; chrome.tabs.onUpdated.emit(101, { url: tab(101).url }, tab(101));
    await assert.rejects(s.review('confirmRecovery'), { code: 'STALE_RECOVERY' });
    assert(s.favorites.ownsTab(101)); assert.deepEqual(s.favorites.state.bindings, []);
    assert(!effects.some(([kind]) => ['create', 'remove', 'update'].includes(kind)));
});

test('Undo persistence rejection keeps the association guarded and never closes the page', async () => {
    const s = await restartFixture();
    hooks.localSet = value => { if (value.favoriteRestartHints?.entries?.length === 0) throw new Error('storage offline'); };
    await assert.rejects(s.review('undoRecovery'), /storage offline/);
    assert(s.favorites.ownsTab(101)); assert.deepEqual(effects, []);
});

test('malformed recovery session blocks initialization instead of rematching stale hints', async () => {
    await restartFixture(); session.favoriteRestartRecovery = { version: 1, entries: [{ tabId: 101 }] };
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    await assert.rejects(worker.favorites.dispatch(req('get', { windowId: 11 })), /recovery tracking could not be read/);
    assert.deepEqual(effects, []);
});

test('Undo restores prior Space and relative order rather than the active Space', async () => {
    const s = await restartFixture(() => {
        session.spaceSession = true; session.activeSpaces = { 11: 'a' };
        local.spaces = [space('a'), space('b', [102, 101])];
    });
    assert.equal(s.favorites.recovery.entries[0].source.spaceId, 'b');
    const expected = [...s.favorites.recovery.entries[0].source.ids];
    await s.review('undoRecovery');
    assert.deepEqual(s.spaces.spaces.find(space => space.id === 'b').temporaryTabs, expected);
    assert.equal(ownerOf(s.spaces.spaces, 101).id, 'b');
    assert.deepEqual(effects, []);
});

test('interrupted Undo replays the original Space placement before dropping its journal', async () => {
    const s = await restartFixture(() => {
        session.spaceSession = true; session.activeSpaces = { 11: 'a' };
        local.spaces = [space('a'), space('b', [102, 101])];
    });
    const expected = [...s.favorites.recovery.entries[0].source.ids];
    hooks.localSet = value => { if (value.spaces && session.favoriteRestartRecovery.entries.some(e => e.phase === 'undoing')) throw new Error('Space write failed'); };
    await assert.rejects(s.review('undoRecovery'), /Space write failed/);
    assert.equal(session.favoriteRestartRecovery.entries[0].phase, 'undoing');
    hooks.localSet = undefined;
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    const result = await worker.favorites.dispatch(req('get', { windowId: 11 }));
    assert.equal(result.favorites[0].tabId, null);
    assert.deepEqual(worker.spaces.spaces.find(space => space.id === 'b').temporaryTabs, expected);
    assert.deepEqual(session.favoriteRestartRecovery.entries, []);
    assert(!effects.some(([kind]) => ['remove', 'create'].includes(kind)));
});

test('recognized Space bookmark wins over restart inference even without pinned metadata', async () => {
    const s = await restartFixture(() => {
        session.spaceSession = true; session.activeSpaces = { 11: 'a' };
        local.spaces = [{ ...space('a'), spaceBookmarks: [101] }, space('b', [102])];
    });
    assert.equal(s.result.favorites[0].tabId, null);
    assert.equal(s.favorites.recovery.entries.length, 0);
    assert.equal(s.favorites.ownsTab(101), false);
});

test('Confirm rejects navigation during fresh candidate generation', async () => {
    const s = await restartFixture(() => {}, { install: true });
    const candidates = s.favorites.attachment.candidates.bind(s.favorites.attachment);
    s.favorites.attachment.candidates = async (...args) => {
        tab(101).url = 'https://changed.test/';
        chrome.tabs.onUpdated.emit(101, { url: tab(101).url }, tab(101));
        return candidates(...args);
    };
    await assert.rejects(s.review('confirmRecovery'), { code: 'STALE_RECOVERY' });
    assert.deepEqual(s.favorites.state.bindings, []); assert(s.favorites.ownsTab(101));
    assert(!effects.some(([kind]) => ['remove', 'create', 'update'].includes(kind)));
    // onUpdated enqueues a real Space persistence operation behind the
    // rejected review. Drain it before the next fixture replaces global chrome
    // and its storage mocks; the result assertions above are unchanged.
    await s.idle();
});

test('Undo preserves stable source Space and neighbor order after a second full restart', async () => {
    const s = await restartFixture(() => {
        session.spaceSession = true; session.activeSpaces = { 11: 'a' };
        local.spaces = [space('a'), space('b', [102, 101])];
    });
    const expected = s.favorites.recovery.entries[0].source.ids.map(id => id + 100);
    assert.equal(local.favoriteRestartHints.entries[0].placement.spaceId, 'b');
    for (const key of Object.keys(session)) delete session[key];
    tabs.forEach(tab => { tab.id += 100; tab.windowId += 10; });
    const next = stores(); next.favorites.recovery.wait = async () => {};
    const result = await next.favorites.dispatch(req('get', { windowId: 21 }));
    assert.equal(result.favorites[0].tabId, 201);
    await next.favorites.dispatch(req('undoRecovery', { windowId: 21, favoriteId: 'f', tabId: 201, token: result.favorites[0].recovery.token }));
    assert.deepEqual(next.spaces.spaces.find(space => space.id === 'b').temporaryTabs, expected);
    assert.equal(ownerOf(next.spaces.spaces, 201).id, 'b');
    assert(!effects.some(([kind]) => ['remove', 'create', 'update'].includes(kind)));
});

for (const phase of ['undoing', 'finished']) test(`Undo recovers after ${phase} session acknowledgement failure`, async () => {
    const s = await restartFixture(() => {
        session.spaceSession = true; session.activeSpaces = { 11: 'a' };
        local.spaces = [space('a'), space('b', [102, 101])];
    });
    const expected = [...s.favorites.recovery.entries[0].source.ids];
    hooks.sessionSet = value => {
        const entries = value.favoriteRestartRecovery?.entries;
        if (entries && (phase === 'undoing' ? entries.some(e => e.phase === 'undoing')
            : entries.length === 0 && session.favoriteRestartRecovery.entries.some(e => e.phase === 'undoing'))) throw new Error('Undo session write failed');
    };
    await assert.rejects(s.review('undoRecovery'), /Undo session write failed/);
    hooks.sessionSet = undefined;
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    const result = await worker.favorites.dispatch(req('get', { windowId: 11 }));
    if (phase === 'undoing') {
        assert(result.favorites[0].recovery, 'failed Undo remains explicitly guarded');
        await worker.favorites.dispatch(req('undoRecovery', { windowId: 11, favoriteId: 'f', tabId: 101, token: result.favorites[0].recovery.token }));
    } else assert.equal(result.favorites[0].tabId, null);
    assert.deepEqual(worker.spaces.spaces.find(space => space.id === 'b').temporaryTabs, expected);
    assert.deepEqual(session.favoriteRestartRecovery.entries, []);
    assert(!effects.some(([kind]) => ['remove', 'create'].includes(kind)));
});

test('mixed exact and inferred Favorites retain both hints through worker then full restart', async () => {
    local[FAVORITES_KEY][0].url = 'https://home-favorite.test/';
    const s = await restartFixture(() => {
        session.spaceSession = true; session.activeSpaces = { 11: 'a' };
        local.spaces = [space('a', [101]), space('b', [102])];
    });
    const added = await s.favorites.dispatch(req('addTab', { windowId: 11, tabId: 102 }));
    const other = added.favorites.find(f => f.id !== 'f').id;
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    await worker.favorites.dispatch(req('get', { windowId: 11 }));
    assert.deepEqual(new Set(local.favoriteRestartHints.entries.map(h => h.favoriteId)), new Set(['f', other]));
    for (const key of Object.keys(session)) delete session[key];
    tabs.forEach(tab => { tab.id += 100; tab.windowId += 10; });
    const next = stores(); next.favorites.recovery.wait = async () => {};
    const result = await next.favorites.dispatch(req('get', { windowId: 21 }));
    assert(result.favorites.every(f => f.tabId && f.recovery));
});

for (const delay of ['loading', 'title', 'pending']) test(`one ready Favorite does not cut off another restored candidate settling (${delay})`, async () => {
    local[FAVORITES_KEY].push({ id: 'g', title: 'Other', url: 'https://other-favorite.test/', sourceBookmarkId: null });
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [
        { favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' },
        { favoriteId: 'g', windowId: 1, tabId: 2, mode: 'ordinary' }
    ], attempts: [] };
    const before = stores();
    await before.favorites.dispatch(req('get'));
    assert.equal(local.favoriteRestartHints.entries.length, 2);
    const savedBefore = clone(local[FAVORITES_KEY]);
    for (const key of Object.keys(session)) delete session[key];
    tabs.forEach(tab => { tab.id += 100; tab.windowId += 10; });
    if (delay === 'loading') tab(101).status = 'loading';
    if (delay === 'title') tab(101).title = 'Loading page';
    if (delay === 'pending') tab(101).pendingUrl = tab(101).url;
    const after = stores(); let passes = 0;
    after.favorites.recovery.wait = async () => {
        if (++passes === 3) { tab(101).status = 'complete'; tab(101).title = 'One'; delete tab(101).pendingUrl; }
    };
    effects.length = 0;
    const result = await after.favorites.dispatch(req('get', { windowId: 11 }));
    assert(passes >= 3 && passes <= 8, 'every hinted candidate gets the bounded settling window');
    assert.deepEqual(result.favorites.map(item => item.tabId), [101, 102]);
    assert(result.favorites.every(item => item.recovery?.token));
    assert.deepEqual(after.favorites.state.bindings, []);
    assert.deepEqual(local[FAVORITES_KEY], savedBefore);
    assertGlobal(after, 101); assertGlobal(after, 102);
    assert.deepEqual(effects, []);
});


test('a completed creation refreshes exact Favorite cohort before the checkpoint cache expires', async () => {
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' }], attempts: [] };
    const s = stores({ install: true });
    await s.favorites.dispatch(req('get'));
    const previous = local.favoriteRestartHints.entries[0].window;
    tabs.push({ ...tab(2), id: 3, url: 'https://created.test/', title: 'Created', status: 'complete' });
    chrome.tabs.onCreated.emit(tab(3));
    await s.idle();
    assert.notEqual(local.favoriteRestartHints.entries[0].window, previous);
    for (const key of Object.keys(session)) delete session[key];
    tabs.forEach(tab => { tab.id += 100; tab.windowId += 10; });
    const next = stores(); next.favorites.recovery.wait = async () => {};
    effects.length = 0;
    const result = await next.favorites.dispatch(req('get', { windowId: 11 }));
    assert.equal(result.favorites[0].tabId, 101); assert(result.favorites[0].recovery);
    assert.deepEqual(next.favorites.state.bindings, []); assert.deepEqual(effects, []);
});

test('checkpoint cache includes the sampled native cohort without relying on events', async () => {
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' }], attempts: [] };
    const s = stores(); await s.favorites.dispatch(req('get'));
    const previous = local.favoriteRestartHints.entries[0].window;
    tabs.push({ ...tab(2), id: 3, url: 'https://created.test/', title: 'Created', status: 'complete' });
    await s.favorites.recovery.checkpoint(clone(tabs));
    assert.notEqual(local.favoriteRestartHints.entries[0].window, previous);
});

test('title-only update refreshes exact Favorite hint without another sidebar read', async () => {
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' }], attempts: [] };
    const s = stores({ install: true }); await s.favorites.dispatch(req('get'));
    tab(1).title = 'Calendar next week';
    chrome.tabs.onUpdated.emit(1, { title: tab(1).title }, tab(1));
    // Await the event's already-enqueued operation; do not enqueue a new read.
    await s.spaces.chain;
    assert.equal(local.favoriteRestartHints.entries[0].title, 'Calendar next week');
    for (const key of Object.keys(session)) delete session[key];
    tabs.forEach(tab => { tab.id += 100; tab.windowId += 10; });
    const next = stores(); next.favorites.recovery.wait = async () => {};
    effects.length = 0;
    const result = await next.favorites.dispatch(req('get', { windowId: 11 }));
    assert.equal(result.favorites[0].tabId, 101); assert(result.favorites[0].recovery);
    assert.deepEqual(next.favorites.state.bindings, []); assert.deepEqual(effects, []);
});


test('checkpoint rejects a changed cohort during asynchronous eligibility reads', async () => {
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' }], attempts: [] };
    const s = stores(); await s.favorites.dispatch(req('get'));
    const previous = clone(local.favoriteRestartHints);
    s.favorites.recovery.checkpointStamp = null;
    let changed = false;
    hooks.localGet = key => {
        if (key === 'pinnedTabStatesById' && !changed) {
            changed = true;
            tabs.push({ ...tab(2), id: 3, url: 'https://racing.test/', title: 'Racing', status: 'complete' });
        }
    };
    await s.favorites.recovery.checkpoint(clone(tabs));
    assert(changed); assert.deepEqual(local.favoriteRestartHints, previous);
    assert.equal(s.favorites.recovery.checkpointStamp, null, 'raced evidence is not cached');
    hooks.localGet = undefined;
    await s.favorites.recovery.checkpoint(clone(tabs));
    assert.notEqual(local.favoriteRestartHints.entries[0].window, previous.entries[0].window);
});


test('startup rejection diagnostic survives checkpointing and worker wake without retrying inference', async () => {
    const s = await restartFixture(() => { tab(101).status = 'loading'; });
    const report = clone(local.favoriteRestartDiagnostic.startup);
    assert.equal(report.counts.pageLoading, 1);
    assert.equal(report.counts.settleBudgetExhausted, 1);
    assert.equal(report.counts.settlePasses, 8);
    tab(101).status = 'complete';
    await s.favorites.dispatch(req('get', { windowId: 11 }));
    const resumed = stores(); resumed.favorites.recovery.wait = async () => { throw new Error('Must not infer again'); };
    const result = await resumed.favorites.dispatch(req('get', { windowId: 11 }));
    assert.equal(result.favorites[0].tabId, null);
    assert.deepEqual(local.favoriteRestartDiagnostic.startup, report);
    assert.deepEqual(effects, []);
});

test('diagnostic preserves a pre-restart checkpoint refusal after temporary loading erases its hint', async () => {
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' }], attempts: [] };
    const before = stores(); await before.favorites.dispatch(req('get'));
    tab(1).status = 'loading';
    await before.favorites.recovery.checkpoint(clone(tabs));
    assert.equal(local.favoriteRestartHints.entries.length, 0, 'existing replacement behavior, not a proposed retention policy');
    assert.equal(local.favoriteRestartDiagnostic.checkpoint.counts.pageLoading, 1);
    for (const key of Object.keys(session)) delete session[key];
    tabs.forEach(tab => { tab.id += 100; tab.windowId += 10; tab.status = 'complete'; });
    const after = stores(); after.favorites.recovery.wait = async () => {};
    const result = await after.favorites.dispatch(req('get', { windowId: 11 }));
    assert.equal(result.favorites[0].tabId, null);
    assert.equal(local.favoriteRestartDiagnostic.startup.counts.noHints, 1);
    assert.equal(local.favoriteRestartDiagnostic.beforeStartup.counts.pageLoading, 1);
    assert.equal(local.favoriteRestartDiagnostic.beforeStartup.counts.hintsWritten, 0);
});

test('diagnostic storage failure cannot veto recovery or change native tabs', async () => {
    const s = await restartFixture(() => {
        hooks.localSet = value => { if (value.favoriteRestartDiagnostic) throw new Error('Diagnostic write failed with private content'); };
    });
    assert.equal(s.result.favorites[0].tabId, 101);
    assert(s.result.favorites[0].recovery.token);
    assert.deepEqual(effects, []);
});


test('diagnostic no-hint startup survives later exact checkpoint and worker wake', async () => {
    const first = stores(); await first.favorites.dispatch(req('get'));
    const startup = clone(local.favoriteRestartDiagnostic.startup);
    assert.equal(startup.counts.noHints, 1);
    const offer = await attachmentOffer(first);
    await first.favorites.dispatch(offer);
    await first.favorites.recovery.checkpoint(clone(tabs));
    assert.equal(local.favoriteRestartDiagnostic.checkpoint.counts.hintsWritten, 1);
    const resumed = stores(); await resumed.favorites.dispatch(req('get'));
    assert.deepEqual(local.favoriteRestartDiagnostic.startup, startup);
    assert.equal(local.favoriteRestartDiagnostic.beforeStartup, undefined);
});

test('diagnostic reports activation persistence failure without suppressing it', async () => {
    await assert.rejects(restartFixture(() => {
        hooks.localSet = value => {
            if (value.favoriteRestartHints?.entries?.some(hint => hint.placement)) throw new Error('Activation write failed');
        };
    }), /Activation write failed/);
    assert.equal(local.favoriteRestartDiagnostic.startup.status, 'failed');
    assert.equal(local.favoriteRestartDiagnostic.startup.counts.operationFailed, 1);
    assert.equal(local.favoriteRestartDiagnostic.startup.counts.recovered, undefined);
});


test('unchanged refused checkpoints do not write diagnostics during read-only Archive observation', async () => {
    session[FAVORITE_SESSION_KEY] = { version: 1, bindings: [{ favoriteId: 'f', windowId: 1, tabId: 1, mode: 'ordinary' }], attempts: [] };
    tabs.push({ ...tab(1), id: 3 });
    const s = stores(); await s.favorites.dispatch(req('get'));
    assert.equal(local.favoriteRestartDiagnostic.checkpoint.counts.duplicateNativePage, 1);
    const before = clone(local), writes = [];
    const start = Date.now(); let tick = 0;
    s.favorites.now = () => start + ++tick * 1000;
    hooks.localSet = value => writes.push(clone(value));
    await s.favorites.recovery.checkpoint(clone(tabs));
    await s.favorites.recovery.checkpoint(clone(tabs));
    assert.deepEqual(writes, [], 'An unchanged rejection cannot generate timestamp-only local writes');
    assert.deepEqual(local, before);
});


// Quiet recovery observations never become exact ownership or discard Undo.
async function fullRestartAgain(windowId = 21) {
    for (const key of Object.keys(session)) delete session[key];
    tabs.forEach(tab => { tab.id += 100; tab.windowId += 10; });
    const next = stores(); next.favorites.recovery.wait = async () => {};
    return { ...next, result: await next.favorites.dispatch(req('get', { windowId })) };
}

test('quiet inference refreshes navigation, title and cohort through worker and repeated full restarts', async () => {
    const s = await restartFixture(() => {
        session.spaceSession = true; session.activeSpaces = { 11: 'a' };
        local.spaces = [space('a'), space('b', [102, 101])];
    });
    const expectedOrder = s.favorites.recovery.entries[0].source.ids.map(id => id + 200);
    const original = clone(local.favoriteRestartHints.entries[0].origin);
    const placement = clone(local.favoriteRestartHints.entries[0].placement);
    Object.assign(tab(101), { url: 'https://one.test/next', title: 'Next Calendar week', status: 'complete' });
    tabs.push({ ...tab(102), id: 103, index: 2, url: 'https://new-cohort.test/', title: 'Other' });
    await s.favorites.dispatch(req('get', { windowId: 11 }));
    const fresh = clone(local.favoriteRestartHints.entries[0]);
    assert.equal(local.favoriteRestartHints.version, 2);
    assert.equal(fresh.url, tab(101).url); assert.equal(fresh.title, tab(101).title);
    assert.equal(fresh.provenance, 'inferred'); assert.deepEqual(fresh.origin, original);
    assert.deepEqual(fresh.placement, placement); assert.notEqual(fresh.window, original.window);
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    await worker.favorites.dispatch(req('get', { windowId: 11 }));
    assert.deepEqual(local.favoriteRestartHints.entries[0], fresh, 'worker must not restore stale session evidence');
    const next = await fullRestartAgain();
    assert.equal(next.result.favorites[0].tabId, 201); assert(next.result.favorites[0].recovery);
    assert.deepEqual(next.favorites.state.bindings, []);
    const third = await fullRestartAgain(31);
    assert.equal(third.result.favorites[0].tabId, 301); assert(third.result.favorites[0].recovery);
    assert.deepEqual(local.favoriteRestartHints.entries[0].origin, original);
    assert.deepEqual(third.favorites.state.bindings, []);
    await third.favorites.dispatch(req('undoRecovery', { windowId: 31, favoriteId: 'f', tabId: 301, token: third.result.favorites[0].recovery.token }));
    assert.equal(ownerOf(third.spaces.spaces, 301).id, 'b');
    assert.deepEqual(third.spaces.spaces.find(s => s.id === 'b').temporaryTabs, expectedOrder);
    assert.deepEqual(local.favoriteRestartHints.entries, []); assert.deepEqual(effects, []);
});

for (const state of ['loading', 'pending', 'split', 'group', 'bookmark']) test('inferred observation refuses ' + state + ' without losing Undo or resurrecting stale hints on worker restart', async () => {
    const s = await restartFixture();
    if (state === 'loading') tab(101).status = 'loading';
    if (state === 'pending') tab(101).pendingUrl = 'https://pending.test/';
    if (state === 'split') tab(101).splitViewId = 8;
    if (state === 'group') tab(101).groupId = 8;
    if (state === 'bookmark') local.pinnedTabStatesById = { 101: { bookmarkId: 'bookmark' } };
    s.favorites.recovery.checkpointStamp = null;
    await s.favorites.recovery.checkpoint(clone(tabs));
    assert.deepEqual(local.favoriteRestartHints.entries, []);
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    const result = await worker.favorites.dispatch(req('get', { windowId: 11 }));
    assert(result.favorites[0].recovery); assert.deepEqual(local.favoriteRestartHints.entries, []);
    assert.deepEqual(worker.favorites.state.bindings, []); assert.deepEqual(effects, []);
});

for (const kind of ['page', 'favorite']) test('late competing ' + kind + ' revokes inference and preserves both native pages', async () => {
    const s = await restartFixture(); const original = clone(tab(101));
    if (kind === 'page') tabs.push({ ...tab(101), id: 103 });
    else s.favorites.items.push(saved('duplicate'));
    const result = await s.favorites.dispatch(req('get', { windowId: 11 }));
    assert.equal(result.favorites[0].tabId, null); assert(ownerOf(s.spaces.spaces, 101));
    assert.deepEqual(local.favoriteRestartHints.entries, []); assert.deepEqual(tab(101), original);
    assert.deepEqual(effects, []);
    if (kind === 'page') tabs = tabs.filter(t => t.id !== 103);
    else s.favorites.items.pop();
    assert.equal((await s.favorites.dispatch(req('get', { windowId: 11 }))).favorites[0].tabId, null, 'must not silently retry rejected inference');
});

for (const phase of ['eligibility', 'write']) test('inferred refresh rejects a navigation race during ' + phase, async () => {
    const s = await restartFixture(); const before = clone(local.favoriteRestartHints);
    tab(101).title = 'New title'; let raced = false;
    const race = () => { if (!raced) { raced = true; tab(101).url = 'https://raced.test/'; } };
    if (phase === 'eligibility') hooks.localGet = key => { if (key === 'pinnedTabStatesById') race(); };
    else hooks.localSet = value => { if (value.favoriteRestartHints?.phase === 'committed') race(); };
    await s.favorites.recovery.checkpoint(clone(tabs));
    assert(raced); assert.deepEqual(s.favorites.state.bindings, []);
    if (phase === 'eligibility') assert.deepEqual(local.favoriteRestartHints, before);
    else assert.equal(local.favoriteRestartHints.phase, 'invalid');
    assert.deepEqual(effects, []);
});

test('Undo negative intent survives failed session acknowledgement, worker refresh and full restart', async () => {
    const s = await restartFixture();
    hooks.sessionSet = value => { if (value.favoriteRestartRecovery?.entries.some(e => e.phase === 'undoing')) throw new Error('Undo ack failed'); };
    await assert.rejects(s.review('undoRecovery'), /Undo ack failed/);
    assert.deepEqual(local.favoriteRestartHints.suppressed, ['f']);
    hooks.sessionSet = undefined;
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    const result = await worker.favorites.dispatch(req('get', { windowId: 11 }));
    assert(result.favorites[0].recovery, 'unacknowledged Undo remains guarded and retryable');
    assert.deepEqual(local.favoriteRestartHints.entries, [], 'worker must not reverse durable negative intent');
    const next = await fullRestartAgain();
    assert.equal(next.result.favorites[0].tabId, null); assert.deepEqual(effects, []);
});

test('simultaneous reads and repeated Undo serialize without resurrecting inferred ownership', async () => {
    const s = await restartFixture();
    const outcomes = await Promise.allSettled([s.review('undoRecovery'), s.favorites.dispatch(req('get', { windowId: 11 })), s.review('undoRecovery')]);
    assert.equal(outcomes[0].status, 'fulfilled'); assert.equal(outcomes[2].reason.code, 'STALE_RECOVERY');
    assert.deepEqual(s.favorites.recovery.entries, []); assert.deepEqual(local.favoriteRestartHints.entries, []);
    assert.deepEqual(effects, []); assert(ownerOf(s.spaces.spaces, 101));
});

test('failed refreshed observation write preserves inferred provenance and retryable Undo', async () => {
    const s = await restartFixture(); const original = clone(s.favorites.recovery.entries[0]);
    tab(101).title = 'Changed title';
    hooks.localSet = value => { if (value.favoriteRestartHints) throw new Error('Observation storage offline'); };
    await assert.rejects(s.favorites.recovery.checkpoint(clone(tabs)), /Observation storage offline/);
    assert.deepEqual(s.favorites.recovery.entries[0], original); assert.deepEqual(s.favorites.state.bindings, []);
    hooks.localSet = undefined;
    await s.review('undoRecovery'); assert.deepEqual(s.favorites.recovery.entries, []); assert.deepEqual(effects, []);
});


test('late duplicate rollback retains automatic cleanup and group guards through worker restart', async () => {
    const s = await restartFixture();
    tab(101).groupId = tab(102).groupId = 42; groups = [{ id: 42, windowId: 11, title: 'Manual native group' }];
    tabs.push({ ...tab(101), id: 103 }); sync.syncTabGroups = true;
    await s.favorites.dispatch(req('get', { windowId: 11 }));
    assert.equal(s.favorites.ownsTab(101), false); assert(ownerOf(s.spaces.spaces, 101));
    assert(isProtectedFavorite(tab(101), new Set(), {}, new Set(), s.favorites));
    await s.spaces.persist();
    assert.equal(tab(101).groupId, 42);
    assert(!effects.some(([kind, ids]) => ['ungroup', 'remove', 'group'].includes(kind) && JSON.stringify(ids).includes('101')));
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    await worker.favorites.dispatch(req('get', { windowId: 11 }));
    assert.equal(worker.favorites.ownsTab(101), false);
    assert(worker.favorites.recovery.protects(tab(101)));
    await worker.spaces.closeOwnedTabs(ownerOf(worker.spaces.spaces, 101).id, { windowId: 11, temporaryOnly: true });
    assert(tabs.some(t => t.id === 101)); assert.equal(tab(101).groupId, 42);
});


test('automatic ArchiveStore rejects a revoked inferred tab after worker reload without archiving or closing it', async () => {
    const s = await restartFixture();
    tabs.push({ ...tab(101), id: 103 });
    await s.favorites.dispatch(req('get', { windowId: 11 }));
    const worker = stores(); worker.favorites.recovery.wait = async () => {};
    await worker.favorites.dispatch(req('get', { windowId: 11 }));
    const current = tab(101), owner = ownerOf(worker.spaces.spaces, current.id);
    assert(owner.temporaryTabs.includes(current.id));
    assert.equal(worker.favorites.ownsTab(current), false);
    assert(!current.active && !current.audible && !current.pinned && !current.incognito && !current.pendingUrl);
    assert(worker.favorites.recovery.protects(current));
    const before = clone({ tabs, favorites: local[FAVORITES_KEY], archivedTabs: local.archivedTabs, spaces: local.spaces });
    effects.length = 0;
    await assert.rejects(worker.spaces.run(() => worker.spaces.archiveStore.archiveUnlocked({
        tabId: current.id, windowId: current.windowId, spaceId: owner.id,
        bookmarkFolderId: owner.bookmarkFolderId, url: current.url
    }, { automatic: true, protectedUrlKeys: new Set() })), { code: 'STALE_ARCHIVE' });
    assert.deepEqual({ tabs, favorites: local[FAVORITES_KEY], archivedTabs: local.archivedTabs, spaces: local.spaces }, before);
    assert.deepEqual(effects, []);
});

test('malformed protectedTabs rejects worker initialization without changing native tabs or saved membership', async () => {
    await restartFixture();
    const recovery = clone(session.favoriteRestartRecovery);
    const before = clone({ tabs, favorites: local[FAVORITES_KEY], spaces: local.spaces });
    for (const malformed of [null, {}, [{ tabId: 101 }], [{ tabId: '101', windowId: 11 }],
        [{ tabId: 101, windowId: -1 }], Array.from({ length: 65 }, (_, i) => ({ tabId: 101 + i, windowId: 11 }))]) {
        session.favoriteRestartRecovery = { ...clone(recovery), protectedTabs: malformed };
        const expectedSession = clone(session.favoriteRestartRecovery);
        const worker = stores(); worker.favorites.recovery.wait = async () => { throw new Error('Malformed protection must not infer again'); };
        effects.length = 0;
        await assert.rejects(worker.favorites.dispatch(req('get', { windowId: 11 })), /Favorite recovery protection could not be read/);
        assert.equal(worker.favorites.initialized, false);
        assert.deepEqual({ tabs, favorites: local[FAVORITES_KEY], spaces: local.spaces }, before);
        assert.deepEqual(session.favoriteRestartRecovery, expectedSession);
        assert.deepEqual(effects, []);
    }
});

for(const reordered of [false,true])test('layout diagnostic uses actual quiet Favorite ownership across full restart '+reordered,async()=>{
    nodes.push({id:'c',parentId:'root',title:'c'});
    tabs.push({id:3,windowId:1,title:'Third',url:'https://third.test/',pinned:false,groupId:-1,index:2});
    local.spaces=[space('a'),space('b',[2]),space('c',[3])];sync.defaultSpaceName='a';
    const s=await restartFixture(()=>{if(reordered){tab(102).index=2;tab(103).index=1;}});
    const {createRecoveryObserver}=await import('../../recovery-observation.js');
    const {diagnoseDurableLayout}=await import('../../durable-layout-diagnostics.js');
    for(const t of tabs)t.incognito=false;
    chrome.windows.getAll=async()=>[{id:11,type:'normal',incognito:false}];chrome.bookmarks.onCreated=event();
    const before=clone({local,session,tabs,effects});
    const observer=createRecoveryObserver(s.spaces,chrome,{layoutDetails:true});
    const diagnostic=await diagnoseDurableLayout(await observer.capture());observer.dispose();
    assert.equal(diagnostic.status,'stable');assert.equal(diagnostic.counts.observedEligibleSlots,2);
    assert.equal(diagnostic.counts.excludedGlobalSlots,1);assert.equal(diagnostic.counts.reorderedNativeSlots,reordered?1:0);
    assert.equal(diagnostic.counts.pendingWindowLayouts,reordered?1:0);
    assert.deepEqual({local,session,tabs,effects},before);
    assert.equal(s.result.favorites[0].tabId,101);assert(s.result.favorites[0].recovery);
});

const jointCases=[
 ['separate-clear','separate','none','stable'],
 ['same-strip-clear','same','none','stable'],
 ['same-strip-fully-committed-then-different','same','full','stable','different'],
 ['same-strip-fully-committed-then-closed','same','full','stable','close'],
 ['separate-committed-twins','separate','full','stable'],
 ['same-strip-committed-twins','same','full','stable'],
 ['same-strip-nonadjacent-setup-gap','same','full','stable','setup-gap'],
 ['same-strip-actual-adjacent-setup','same','full','stable','setup-adjacent'],
 ['separate-unknown-rival-resolves-equal','separate','unknown','stable','equal'],
 ['separate-unknown-rival-resolves-different','separate','unknown','stable','different'],
 ['same-strip-unknown-rival-resolves-different','same','unknown','stable','different'],
 ['same-strip-unknown-rival-closes','same','unknown','stable','close'],
 ['separate-twins-favorite-undo','separate','full','undo'],
];
for(const [label,location,rival,behavior,end]of jointCases)test('Joint cold startup: '+label,async()=>{
 const TWIN='https://example.test/qa/duplicate', FAV='https://planner.test/week/32', OTHER='https://other.test/distinct', SETUP='chrome://setup/';
 const row=(id,windowId,index,url,title='Page')=>({id,windowId,index,...(url!==null?{url}:{}),title,pinned:false,incognito:false,status:url===null?'loading':'complete',groupId:-1});
 const same=location==='same',targetWindow=11,favoriteWindow=same?11:33,pw=same?1:2;
 const favorite=row(101,favoriteWindow,same?2:0,FAV,'Synthetic favorite Week 32');
 local[FAVORITES_KEY]=[{id:'f',title:'Synthetic Favorite',url:'https://planner.test/',sourceBookmarkId:null}];
 tabs=[row(2,1,0,TWIN,'Today raw slot A'),row(3,1,1,TWIN,'Today raw slot B'),
       row(1,pw,same?2:0,FAV,'Synthetic favorite Week 32')];
 local.spaces=[{...space('a',[2]),name:'Blue',spaceUuid:'a'},{...space('b',[3,1]),name:'Home',spaceUuid:'b'}];
 session.activeSpaces={1:'b', ...(same?{}:{[pw]:'b'})};
 const epoch={epoch:'qa-prior-browser',generation:'qa-extension'};
 const ownershipPersistence={async load({session:s}){return s||{version:1,bindings:[],attempts:[]};},
     async save({state}){session[FAVORITE_SESSION_KEY]=clone(state);},async browserIdentity(){return epoch;}};
 const warm=stores({ownershipPersistence});warm.favorites.recovery.wait=async()=>{};
 await warm.favorites.dispatch(await attachmentOffer(warm,1,'f',pw));
 const {Utils}=await import('../../utils.js');
 await Utils.setTabNameOverride(2,TWIN,'Today A kept');await Utils.setTabNameOverride(3,TWIN,'Today B kept');
 await warm.spaces.run(()=>warm.spaces.persist());
 assert.equal(local.favoriteRestartHints.entries.length,1);assert.equal(local.favoriteRestartHints.entries[0].url,FAV);
 const roles=clone(local.spaceTabSnapshot.filter(r=>r.url===TWIN));
 assert.deepEqual(roles.map(r=>[r.tabId,r.tabIndex,r.spaceId,r.nameOverride.name]),[[2,0,'a','Today A kept'],[3,1,'b','Today B kept']]);
 assert.deepEqual(local.spaceWindowSnapshot.find(w=>w.key===roles[0].windowKey).tabs.map(t=>[t.index,t.url]),[[0,TWIN],[1,TWIN]]);
 const actualContext=local.spaceDurableTodayLayout?.cohorts.find(c=>c.signature.some(t=>t.url===TWIN));
 assert(actualContext);assert.deepEqual(actualContext.placements,[]);assert.deepEqual(actualContext.overrides,[]);
 assert.equal(local.spaceExplicitTodayCheckpoint,null);
 for(const k of Object.keys(session))delete session[k];
 const d=[row(102,11,0,TWIN,'Today raw slot A'),row(103,11,1,TWIN,'Today raw slot B')];
 const competing=rival!=='none'?[row(202,22,0,TWIN,'Rival raw slot X'),row(203,22,1,rival==='full'?TWIN:null,'Rival raw slot Y')]:[];
 tabs=[...d,favorite,...competing];
 if(end==='setup-gap')tabs.push(row(190,11,3,SETUP,'Browser Setup'));
 if(end==='setup-adjacent'){favorite.index=3;tabs.push(row(190,11,2,SETUP,'Browser Setup'));}
 const cold=stores({install:true});cold.favorites.recovery.wait=async()=>{};
 effects.length=0;
 const track=cold.spaces.track.bind(cold.spaces),metadataWrites=[],frames=[],decisions=[];
 cold.spaces.track=(t,opts)=>{
     if(t.id===102&&!cold.spaces.initialized){
        const rs=opts?.restoreView;
        if(rs?.tabs){frames.push({revision:rs.revision,current:cold.spaces.nativeRestoreRevision||0,
          rows:rs.tabs.map(p=>[p.id,p.windowId,p.index,p.url||null])});}
     }
     const before=[...cold.spaces.restoreWindowKeys||[]];const active=cold.favorites.recovery.active;
     const result=track(t,opts),after=[...cold.spaces.restoreWindowKeys||[]];
     if(JSON.stringify(before)!==JSON.stringify(after))decisions.push({target:t.id,active,before:before.map(([id])=>id),after:after.map(([id])=>id),explicitView:!!opts?.restoreView});
     return result;
 };
 hooks.localSet=v=>{
   if(v.tabNameOverridesById&&Object.keys(v.tabNameOverridesById).length)metadataWrites.push(clone(v.tabNameOverridesById));
 };
 const result=await cold.favorites.dispatch(req('get',{windowId:favoriteWindow}));
 await cold.idle();
 assert(frames.length>0);
 const first=frames[0];assert.equal(first.revision,first.current);
 assert(first.rows.some(r=>r[0]===101&&r[3]===FAV));
 assert(first.rows.some(r=>r[0]===102&&r[3]===TWIN));
 for(const t of competing)assert(first.rows.some(r=>r[0]===t.id&&r[1]===22&&r[2]===t.index&&r[3]===(t.url||null)));
 assert.equal(result.favorites.find(f=>f.id==='f').tabId,101);
 assertGlobal(cold,101);
 const expectedNames=Object.fromEntries(roles.map((r,i)=>[102+i,r.nameOverride]));
 const roleState=()=>({old:cold.spaces.restoreQueue.filter(r=>r.url===TWIN).map(r=>r.tabId), names:clone(local.tabNameOverridesById||{}),
    owned:d.map(t=>ownerOf(cold.spaces.spaces,t.id)?.id), reservations:[...cold.spaces.restoreWindowKeys].filter(([,key])=>key===roles[0].windowKey).map(([id])=>id)});
 const before=roleState();
 if(process.env.JOINT_EVIDENCE)console.log('JOINT '+label+' '+JSON.stringify({favAccepted:true,before,coherent:first.revision===first.current,decisions,first:frames[0],snapshotBeforeRelease:local.spaceTabSnapshot.filter(r=>r.url===TWIN).map(r=>[r.tabId,r.spaceId,r.tabIndex,r.nameOverride?.name])}));
 const pending=()=>{
    const value=roleState();assert.deepEqual(value.old,[2,3]);assert.deepEqual(value.names,{});
    assert(!metadataWrites.some(set=>[102,103,202,203].some(id=>set[id])),'no transient guessed metadata write');
    assert.deepEqual(value.reservations,[]);assert(value.owned[0]&&value.owned[0]===value.owned[1],'duplicate fallback remains provisional in one ordinary Space');
    assert.deepEqual(local.spaceTabSnapshot.filter(r=>r.url===TWIN).map(r=>r.tabId).sort((a,b)=>a-b),[2,3]);
 };
 const restored=()=>{
    const value=roleState();assert.deepEqual(value.old,[]);assert.deepEqual(value.names,expectedNames);
    assert.deepEqual(value.owned,['a','b']);assert.deepEqual(value.reservations,[11]);
 };
 if(rival==='none')restored();
 else if(rival!=='none')pending();
 if(behavior==='undo'){
    const {recovery}=result.favorites[0];assert(recovery);
    await cold.favorites.dispatch(req('undoRecovery',{windowId:favoriteWindow,favoriteId:'f',tabId:101,token:recovery.token}));
    assert(!cold.favorites.ownsTab(101));assert(ownerOf(cold.spaces.spaces,101));pending();
 }
 if(end==='equal'){
    competing[1].url=TWIN;competing[1].status='complete';
    chrome.tabs.onUpdated.emit(203,{url:TWIN,status:'complete'},competing[1]);await cold.idle();pending();
 }else if(['different','close','setup-gap','setup-adjacent'].includes(end)){
    if(end==='close'){tabs=tabs.filter(t=>t.windowId!==22);
        for(const t of competing)chrome.tabs.onRemoved.emit(t.id,{windowId:22,isWindowClosing:true});
    }else{
        competing[1].url=OTHER;competing[1].status='complete';
        chrome.tabs.onUpdated.emit(203,{url:OTHER,status:'complete'},competing[1]);
    }
    await cold.idle();
    if(process.env.JOINT_EVIDENCE)console.log('JOINT_RELEASE '+label+' '+JSON.stringify(roleState()));
    assertGlobal(cold,101);
    if(end==='setup-gap')pending();else restored();
 }
 assert.deepEqual(effects,[],'startup and rollback never perform native mutations');
});
