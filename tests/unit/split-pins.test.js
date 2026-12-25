import test from 'node:test';
import assert from 'node:assert/strict';
import { runSplitPinAction, validSplitPinState, SPLIT_PINS_KEY, SPLIT_PIN_SESSION_KEY } from '../../split-pins.js';
import { SAVED_SPLITS_KEY } from '../../saved-splits.js';
import { splitPinUrl } from '../../split-pin-identity.js';
import { Utils } from '../../utils.js';
function fixture() {
    const effects = [], hooks = {}, data = {}, listeners = [];
    const tabs = [1, 2].map((id, index) => ({ id, windowId: 10, url: `https://page.test/${id}`, title: `Page ${id}`, index, groupId: -1, pinned: false, splitViewId: 70, incognito: false }));
    const copy = x => structuredClone(x);
    const store = { spaces: [{ id: 's', bookmarkFolderId: 'root', temporaryTabs: [1, 2], spaceBookmarks: [] }], active: { 10: 's' },
        run: fn => fn(), isGlobalTab: id => hooks.global === id,
        insertCreatedToday(space, tab) { space.temporaryTabs.push(tab.id); }, rebaseSectionRanks() {},
        async persist(options = {}) { effects.push('persist'); await hooks.persist?.(); await options.beforeWrite?.(); effects.push('persistCommitted'); } };
    globalThis.chrome = {
        runtime: { id: 'test', getURL: p => `chrome-extension://test/${p}`, onMessage: { addListener: fn => listeners.push(fn) } },
        windows: { async get(id) { return { id, type: 'normal', incognito: false, ...hooks.window }; } },
        storage: { local: {
            async get(key) { effects.push(['read', key]); return { [key]: key === 'pinnedTabStatesById' ? hooks.bindings || {} : copy(data[key]) }; },
            async set(values) { effects.push('save'); Object.assign(data, copy(values)); await hooks.localSet?.(values); }
        } },
        tabs: {
            async query({ windowId } = {}) { await hooks.query?.(); return copy(tabs.filter(t => windowId === undefined || t.windowId === windowId)); },
            async get(id) { await hooks.get?.(id); return copy(tabs.find(t => t.id === id)); },
            async create(options) { effects.push(['create', options]); await hooks.create?.(); const tab = { ...copy(tabs[0]), id: Math.max(...tabs.map(t => t.id)) + 1, index: tabs.length, url: options.url, splitViewId: -1 }; tabs.push(tab); return copy(tab); },
            async update(id, update) { effects.push(['update', id, update]); await hooks.update?.(); Object.assign(tabs.find(t => t.id === id), update); },
            async createSplit(ids) { effects.push(['split', ids]); for (const id of ids) tabs.find(t => t.id === id).splitViewId = 80; return 80; },
            async unsplit() {}, async move() { throw new Error('Unexpected move'); }
        }
    };
    const nodes = [{ id: 'arc', title: 'Arcify', parentId: '0' }, { id: 'root', title: 'Personal', parentId: 'arc' }];
    let next = 100;
    chrome.bookmarks = {
        async get(id) { return nodes.filter(n => [].concat(id).includes(n.id)).map(copy); },
        async getChildren(id) { return nodes.filter(n => n.parentId === id).map(copy); },
        async search(q) { return nodes.filter(n => Object.entries(q).every(([k,v]) => n[k] === v)).map(copy); },
        async create(input) { effects.push(['bookmark', input]); const item = { id: String(next++), ...input }; const siblings = nodes.filter(n => n.parentId === input.parentId); const before = siblings[input.index]; nodes.splice(before ? nodes.indexOf(before) : nodes.length, 0, item); await hooks.bookmarkCreate?.(); return copy(item); }
    };
    const events = () => ({ callbacks: [], addListener(fn) { this.callbacks.push(fn); }, removeListener(fn) { this.callbacks = this.callbacks.filter(f => f !== fn); } });
    for (const key of ['onMoved', 'onRemoved', 'onChanged']) chrome.bookmarks[key] = events();
    for (const key of ['onCreated', 'onUpdated', 'onRemoved', 'onReplaced', 'onAttached', 'onDetached', 'onMoved', 'onActivated']) chrome.tabs[key] = events();
    chrome.windows.onRemoved = events();
    chrome.storage.onChanged = events();
    chrome.bookmarks.remove = async id => { await hooks.beforeRemove?.(); const at = nodes.findIndex(n => n.id === id); if (at < 0) throw new Error('Missing bookmark'); nodes.splice(at, 1); effects.push(['bookmarkRemove', id]); await hooks.afterRemove?.(); };
    const session = {};
    chrome.storage.session = { async get(key) { return { [key]: copy(session[key]) }; }, async set(value) { Object.assign(session, copy(value)); } };
    chrome.tabs.remove = async ids => { effects.push(['remove', ids]); for (const id of [].concat(ids)) { const i = tabs.findIndex(t => t.id === id); if (i >= 0) tabs.splice(i, 1); } };
    Utils._pinnedStateChain = Promise.resolve();
    const request = { type: 'savedSplitAction', action: 'save', windowId: 10, spaceId: 's', bookmarkFolderId: 'root', entries: tabs.map(t => ({ tabId: t.id, url: t.url, index: t.index, groupId: t.groupId, pinned: t.pinned, splitViewId: t.splitViewId })) };
    return { nodes, session, tabs, effects, hooks, data, store, request, listeners, run: extra => runSplitPinAction(store, { ...request, type: 'splitPinAction', action: 'pin', ...extra }) };
}

test('pin creates one normal bookmark; repeat activation focuses exact existing split without new pages', async () => {
    const f = fixture(); const result = await f.run();
    const bookmark = f.nodes.find(n => n.id === result.bookmarkId);
    assert.equal(bookmark.parentId, 'root'); assert.equal(bookmark.title, 'Page 1 + Page 2');
    assert.ok(validSplitPinState(f.data[SPLIT_PINS_KEY]));
    assert.equal(f.data[SAVED_SPLITS_KEY].length, 1);
    const opened = await f.run({ action: 'activate', bookmarkId: bookmark.id });
    assert.equal(opened.reused, true); assert.deepEqual(opened.tabIds, [1, 2]);
    assert.ok(!f.effects.some(e => e[0] === 'create'));
    const view = await f.run({ action: 'list' }); assert.deepEqual(view.pins[0].tabIds, [1, 2]);
});
test('close removes only witnessed pair; pin and recipe remain; reopen uses fresh IDs', async () => {
    const f = fixture(); const { bookmarkId } = await f.run();
    // Keep an unrelated tab so this fixture can synthesize new native tabs.
    f.tabs.push({ ...f.tabs[0], id: 20, splitViewId: -1 });
    await f.run({ action: 'close', bookmarkId });
    assert.deepEqual(f.tabs.map(t => t.id), [20]); assert.ok(f.nodes.some(n => n.id === bookmarkId));
    const result = await f.run({ action: 'activate', bookmarkId });
    assert.deepEqual(result.tabIds, [21, 22]); assert.equal(f.data[SAVED_SPLITS_KEY].length, 1);
});

test('a queued close cannot follow the same saved marker onto a freshly opened pair', async () => {
    const { SpaceStore } = await import('../../space-store.js');
    const f = fixture();
    const { bookmarkId } = await f.run();
    f.tabs.push({ ...f.tabs[0], id: 20, splitViewId: -1 });
    Object.assign(f.store, { chain: Promise.resolve(), initialized: false, initialize: async () => {},
        forgetTransientOwnership() {}, run: SpaceStore.prototype.run, watchWindowSpace: SpaceStore.prototype.watchWindowSpace });
    const close = { action: 'close', bookmarkId, entries: (await f.run({ action: 'list' })).pins[0].entries };
    const first = f.run(close);
    const reopen = f.run({ action: 'activate', bookmarkId });
    const stale = f.run(close);
    await first;
    assert.deepEqual((await reopen).tabIds, [21, 22]);
    await assert.rejects(stale, /changed/);
    assert.deepEqual(f.effects.filter(e => e[0] === 'remove'), [['remove', [1, 2]]]);
    assert.deepEqual(f.tabs.map(t => t.id), [20, 21, 22]);
    await assert.rejects(f.run(close), /changed/); // The stale row survives the first repaint.
    await f.run({ ...close, entries: (await f.run({ action: 'list' })).pins[0].entries });
    assert.deepEqual(f.tabs.map(t => t.id), [20]);
});

for (const changed of ['missing', 'reversed', 'split', 'URL', 'group', 'position', 'pending navigation']) {
    test('split close needs both rendered pane snapshots: ' + changed, async () => {
        const f = fixture();
        const { bookmarkId } = await f.run();
        const { entries } = (await f.run({ action: 'list' })).pins[0];
        if (changed === 'reversed') entries.reverse();
        if (changed === 'split') entries.forEach(e => e.splitViewId++);
        if (changed === 'URL') f.tabs[1].url = 'https://new-document.test/';
        if (changed === 'group') f.tabs.forEach(t => t.groupId++);
        if (changed === 'position') f.tabs.forEach(t => t.index++);
        if (changed === 'pending navigation') f.tabs[1].pendingUrl = 'https://new-document.test/';
        await assert.rejects(f.run({ action: 'close', bookmarkId, entries: changed === 'missing' ? undefined : entries }), /changed/);
        assert.deepEqual(f.tabs.map(t => t.id), [1, 2]);
        assert.equal(f.effects.some(e => e[0] === 'remove'), false);
    });
}

for (const change of ['removed marker', 'moved ancestor', 'binding', 'receipt', 'recipe', 'active Space', 'recovery',
    'lost Space ownership', 'Favorite recovery', 'duplicate owner', 'active Space in memory', 'competing witness', 'pin removal',
    'malformed pins', 'malformed Space', 'malformed receipt',
    'replaced pane', 'detached pane', 'split dissolved', 'navigation', 'third pane', 'unrelated changes']) {
    test('split close observes changes during the final native read: ' + change, async () => {
        const f = fixture();
        const { bookmarkId } = await f.run();
        const marker = f.nodes.find(n => n.id === bookmarkId);
        f.nodes.push({id:'folder', parentId:'root', title:'Folder'});
        marker.parentId = 'folder';
        const emit = (event, ...args) => event.callbacks.forEach(fn => fn(...args));
        let reads = 0;
        const query = chrome.tabs.query;
        chrome.tabs.query = async options => {
            const snapshot = await query(options);
            if (++reads !== 2) return snapshot;
            if (change === 'removed marker') {
                await chrome.bookmarks.remove(bookmarkId);
                emit(chrome.bookmarks.onRemoved, bookmarkId);
            }
            if (change === 'moved ancestor') {
                f.nodes.find(n => n.id === 'folder').parentId = 'outside';
                emit(chrome.bookmarks.onMoved, 'folder');
            }
            if (change === 'binding') {
                f.hooks.bindings = { 2: { bookmarkId: 'ordinary' } };
                emit(chrome.storage.onChanged, { pinnedTabStatesById: { newValue:f.hooks.bindings } }, 'local');
            }
            if (change === 'receipt') {
                const oldValue = f.session[SPLIT_PIN_SESSION_KEY];
                delete f.session[SPLIT_PIN_SESSION_KEY];
                emit(chrome.storage.onChanged, { [SPLIT_PIN_SESSION_KEY]: { oldValue } }, 'session');
            }
            if (change === 'recipe') {
                const oldValue = f.data[SAVED_SPLITS_KEY];
                delete f.data[SAVED_SPLITS_KEY];
                emit(chrome.storage.onChanged, { [SAVED_SPLITS_KEY]: { oldValue } }, 'local');
            }
            if (change === 'pin removal') emit(chrome.storage.onChanged,
                { [SPLIT_PINS_KEY]: { oldValue:f.data[SPLIT_PINS_KEY] } }, 'local');
            if (change === 'competing witness') emit(chrome.storage.onChanged, { [SPLIT_PIN_SESSION_KEY]: {
                oldValue:f.session[SPLIT_PIN_SESSION_KEY], newValue:{ ...f.session[SPLIT_PIN_SESSION_KEY], '10:other':{tabIds:[2,3]} }
            } }, 'session');
            if (change === 'active Space') emit(chrome.storage.onChanged, { activeSpaces: { oldValue:{10:'s'}, newValue:{10:'b'} } }, 'session');
            if (change === 'active Space in memory') f.store.active[10] = 'other';
            if (change === 'lost Space ownership') emit(chrome.storage.onChanged, { spaces:{ newValue:[] } }, 'local');
            if (change === 'malformed Space') emit(chrome.storage.onChanged, { spaces:{newValue:[...f.store.spaces,null]} }, 'local');
            if (change === 'malformed pins') emit(chrome.storage.onChanged,
                { [SPLIT_PINS_KEY]: {newValue:{...f.data[SPLIT_PINS_KEY],pins:{}}} }, 'local');
            if (change === 'malformed receipt') emit(chrome.storage.onChanged, { [SPLIT_PIN_SESSION_KEY]: {newValue:null} }, 'session');
            if (change === 'duplicate owner') emit(chrome.storage.onChanged,
                { spaces:{newValue:[...f.store.spaces, {id:'other', temporaryTabs:[2], spaceBookmarks:[]}] } }, 'local');
            if (change === 'Favorite recovery') emit(chrome.storage.onChanged,
                { favoriteRestartRecovery: { newValue:{protectedTabs:[{tabId:1,windowId:10}]} } }, 'session');
            if (change === 'recovery') emit(chrome.storage.onChanged, { spaceRecoveryCandidates: { newValue:[2] } }, 'session');
            if (change === 'replaced pane') emit(chrome.tabs.onReplaced, 55, 1);
            if (change === 'detached pane') emit(chrome.tabs.onDetached, 2);
            if (change === 'split dissolved') emit(chrome.tabs.onUpdated, 1, {splitViewId:-1});
            if (change === 'navigation') emit(chrome.tabs.onUpdated, 2, {url:'https://new-document.test/'});
            if (change === 'third pane') emit(chrome.tabs.onUpdated, 3, {splitViewId:70}, {windowId:10});
            if (change === 'unrelated changes') {
                emit(chrome.tabs.onUpdated, 1, {title:'Renamed'});
                emit(chrome.tabs.onRemoved, 99);
                emit(chrome.bookmarks.onChanged, 'other');
                emit(chrome.storage.onChanged, { pinnedTabStatesById: { newValue:{99:{bookmarkId:'other'}} } }, 'local');
                emit(chrome.storage.onChanged, { activeSpaces: {newValue:{11:'b'}} }, 'session');
                emit(chrome.storage.onChanged, { spaces: {newValue:[{...f.store.spaces[0],lastTab:1}]} }, 'local');
                emit(chrome.storage.onChanged, { favoriteSession:{newValue:{bindings:[{tabId:44,windowId:11}]}} }, 'session');
                const pins = f.data[SPLIT_PINS_KEY], recipes = f.data[SAVED_SPLITS_KEY], receipts = f.session[SPLIT_PIN_SESSION_KEY];
                emit(chrome.storage.onChanged, {
                    [SPLIT_PINS_KEY]:{oldValue:pins, newValue:{...pins, pins:[...pins.pins,{...pins.pins[0],bookmarkId:'else',recipeId:'else'}]}},
                    [SAVED_SPLITS_KEY]:{oldValue:recipes, newValue:[...recipes,{...recipes[0],id:'else'}]}
                }, 'local');
                emit(chrome.storage.onChanged, { [SPLIT_PIN_SESSION_KEY]:{oldValue:receipts, newValue:{
                    ...receipts, '11:else':{...receipts['10:' + bookmarkId], bookmarkId:'else',windowId:11,tabIds:[4,5]}
                }} }, 'session');
            }
            return snapshot;
        };
        const close = f.run({action:'close', bookmarkId});
        if (change === 'unrelated changes') await close;
        else await assert.rejects(close, /changed/);
        assert.equal(reads, 2);
        assert.deepEqual(f.effects.filter(e => e[0] === 'remove'), change === 'unrelated changes' ? [['remove',[1,2]]] : []);
        for (const api of [chrome.storage, chrome.tabs, chrome.windows, chrome.bookmarks]) {
            for (const event of Object.values(api)) if (event?.callbacks) assert.equal(event.callbacks.length, 0);
        }
    });
}
for (const change of ['partner-closed', 'split-changed', 'third-member', 'space-changed', 'pin-bound']) {
    test(`invalid ${change} witness is not presented or closed`, async () => {
        const f = fixture(); const { bookmarkId } = await f.run();
        if (change === 'partner-closed') f.tabs.pop();
        if (change === 'split-changed') f.tabs[1].splitViewId = 99;
        if (change === 'third-member') f.tabs.push({ ...f.tabs[0], id: 3 });
        if (change === 'space-changed') f.store.spaces[0].temporaryTabs = [1];
        if (change === 'pin-bound') f.hooks.bindings = { 1: { bookmarkId: 'different' } };
        assert.deepEqual((await f.run({ action: 'list' })).pins[0].tabIds, []);
        await assert.rejects(f.run({ action: 'close', bookmarkId }));
        assert.ok(!f.effects.some(e => e[0] === 'remove'));
    });
}
test('rename and nested-folder move use bookmark identity rather than stale recipe title', async () => {
    const f = fixture(); const { bookmarkId } = await f.run();
    f.nodes.push({ id: 'nested', title: 'Areas', parentId: 'root' });
    Object.assign(f.nodes.find(n => n.id === bookmarkId), { title: 'Planning', parentId: 'nested' });
    const { pins } = await f.run({ action: 'list' }); assert.equal(pins[0].name, 'Planning');
    assert.equal((await f.run({ action: 'activate', bookmarkId })).reused, true);
});
test('session restart projects a single active saved split in native order even with reversed selection and a Today URL twin', async () => {
    const f = fixture();
    f.tabs[1].active = true;
    const { bookmarkId } = await f.run({ entries: [...f.request.entries].reverse() });
    f.tabs.push({ ...f.tabs[0], id: 3, index: 2, splitViewId: -1 });
    f.store.spaces[0].temporaryTabs.push(3);
    const list = () => runSplitPinAction({ ...f.store }, { ...f.request, type: 'splitPinAction', action: 'list' });
    const before = structuredClone({ data: f.data, session: f.session, tabs: f.tabs, spaces: f.store.spaces });
    const view = await list();
    assert.deepEqual(view.pins[0].tabIds, [1, 2]);
    assert.deepEqual(view.linkedSplitIndicators, [{ bookmarkId, paneIds: [1, 2], live: true }]);
    assert.equal(view.activePaneId, 2);
    assert.deepEqual({ data: f.data, session: f.session, tabs: f.tabs, spaces: f.store.spaces }, before);
    f.tabs[0].active = true;
    assert.equal((await list()).activePaneId, null);
    delete f.session[SPLIT_PIN_SESSION_KEY]; // no receipt, even if every numeric ID repeats
    const cold = await list();
    assert.deepEqual(cold.pins[0].tabIds, []);
    assert.equal(cold.linkedSplitIndicators, undefined);
    assert.ok(!f.effects.some(e => ['update', 'remove', 'create', 'split'].includes(e[0])));
});

for (const mutation of ['swapped panes', 'gap', 'group', 'window', 'recipe', 'root', 'transient', 'provisional', 'layout provisional', 'protected Favorite', 'pending creation', 'layout creation', 'competing witness']) {
    test('saved split rejects stale session identity: ' + mutation, async () => {
        const f = fixture();
        const { bookmarkId } = await f.run();
        const route = { bookmarkId };
        if (mutation === 'swapped panes') [f.tabs[0].index, f.tabs[1].index] = [1, 0];
        if (mutation === 'gap') f.tabs[1].index = 4;
        if (mutation === 'group') f.tabs[1].groupId = 76;
        if (mutation === 'window') f.tabs[1].windowId = 12;
        if (mutation === 'recipe') f.data[SAVED_SPLITS_KEY][0].pages.reverse();
        if (mutation === 'root') {
            f.nodes.find(node => node.id === 'root').id = 'new-root';
            f.nodes.find(node => node.id === bookmarkId).parentId = 'new-root';
            route.bookmarkFolderId = f.store.spaces[0].bookmarkFolderId = 'new-root';
        }
        if (mutation === 'transient') f.store.isTransientTab = tab => tab.id === 2;
        if (mutation === 'provisional') f.store.recoveryCandidates = new Set([2]);
        if (mutation === 'layout provisional') f.store.layoutProvisional = new Set([2]);
        if (mutation === 'protected Favorite') f.store.favoriteStore = { recovery: { protects: t => t.id === 2 && t.windowId === 10 } };
        if (mutation === 'pending creation') f.store.pendingCreations = new Set([2]);
        if (mutation === 'layout creation') f.store.layoutObservedCreations = new Map([[2, { windowId: 10 }]]);
        if (mutation === 'competing witness') {
            const records = f.session[SPLIT_PIN_SESSION_KEY];
            records['10:other'] = { ...records['10:' + bookmarkId], bookmarkId: 'other' };
        }
        const before = structuredClone({ data: f.data, session: f.session, tabs: f.tabs, spaces: f.store.spaces });
        const result = await f.run({ ...route, action: 'list' });
        assert.deepEqual(result.pins[0].tabIds, []);
        assert.equal(result.linkedSplitIndicators, undefined);
        await assert.rejects(f.run({ ...route, action: 'close' }));
        assert.deepEqual({ data: f.data, session: f.session, tabs: f.tabs, spaces: f.store.spaces }, before);
    });
}

test('migration retains originals, does not navigate, and never resurrects an unpinned bookmark', async () => {
    const f = fixture();
    const recipe = { id: 'legacy', name: 'Legacy', pages: f.tabs.map(t => ({ title: t.title, url: t.url })) };
    f.data[SAVED_SPLITS_KEY] = [recipe];
    await f.run({ action: 'migrate' }); const bookmarkId = f.data[SPLIT_PINS_KEY].pins[0].bookmarkId;
    await f.run({ action: 'migrate' }); assert.equal(f.effects.filter(e => e[0] === 'bookmark').length, 1);
    f.nodes.splice(f.nodes.findIndex(n => n.id === bookmarkId), 1);
    await f.run({ action: 'migrate' }); assert.equal(f.effects.filter(e => e[0] === 'bookmark').length, 1);
    assert.deepEqual(f.data[SAVED_SPLITS_KEY], []); assert.deepEqual(f.data.savedSplitRecipesBeforePinsV1, [recipe]); assert.ok(!f.effects.some(e => ['create', 'update', 'remove'].includes(e[0])));
});
test('uncertain bookmark creation never adopts an unreceipted marker or retries', async () => {
    const f = fixture(); f.hooks.bookmarkCreate = () => { throw new Error('disconnected'); };
    await assert.rejects(f.run(), /not fully confirmed/);
    assert.equal(f.data[SPLIT_PINS_KEY].pins[0].phase, 'pending');
    delete f.hooks.bookmarkCreate;
    assert.match((await f.run({ action: 'migrate' })).errors[0].message, /unconfirmed/); assert.equal(f.effects.filter(e => e[0] === 'bookmark').length, 1);
    assert.equal(f.data[SPLIT_PINS_KEY].pins[0].phase, 'pending');
});
test('copied marker has no authoritative local pin identity', async () => {
    const f = fixture(); const { bookmarkId } = await f.run();
    f.nodes.push({ ...f.nodes.find(n => n.id === bookmarkId), id: 'copy' });
    await assert.rejects(f.run({ action: 'activate', bookmarkId: 'copy' }));
    assert.ok(!f.effects.some(e => e[0] === 'create'));
});
test('private window refuses storage reads and bookmark changes', async () => {
    const f = fixture(); f.hooks.window = { incognito: true };
    await assert.rejects(f.run()); assert.deepEqual(f.effects, []);
});
test('corrupt migration metadata fails closed without overwriting data', async () => {
    const f = fixture(); f.data[SPLIT_PINS_KEY] = { version: 9000 };
    await assert.rejects(f.run({ action: 'migrate' }), /invalid/); assert.deepEqual(f.data[SPLIT_PINS_KEY], { version: 9000 });
});

test('repeated pin of exact live pair reuses one record, not duplicate bookmarks', async () => {
    const f = fixture(); const first = await f.run(); const second = await f.run();
    assert.equal(second.bookmarkId, first.bookmarkId); assert.equal(second.reused, true);
    assert.equal(f.data[SAVED_SPLITS_KEY].length, 1); assert.equal(f.effects.filter(e => e[0] === 'bookmark').length, 1);
});
test('more than 100 intentional pin/unpin cycles reclaim quota without closing pages', async () => {
    const f = fixture();
    for (let i = 0; i < 105; i++) {
        const { bookmarkId } = await f.run();
        f.nodes.splice(f.nodes.findIndex(n => n.id === bookmarkId), 1);
    }
    const result = await f.run(); assert.ok(result.bookmarkId);
    assert.equal(f.data[SAVED_SPLITS_KEY].length, 1); assert.equal(f.data[SPLIT_PINS_KEY].pins.length, 1);
    assert.deepEqual(f.tabs.map(t => t.id), [1,2]);
});
test('pre-existing copied marker cannot be claimed during migration', async () => {
    const f = fixture(); f.data[SAVED_SPLITS_KEY] = [{ id: 'legacy', name: 'Legacy', pages: f.tabs.map(t => ({ title: t.title, url: t.url })) }];
    f.nodes.push({ id: 'copied', parentId: 'root', url: splitPinUrl('legacy') });
    const result = await f.run({ action: 'migrate' }); assert.match(result.errors[0].message, /no trusted creation receipt/);
    assert.ok(!f.data[SPLIT_PINS_KEY]); assert.equal(result.migrated, 0);
});
test('external cross-Space marker move reveals source pages and cannot claim them at destination', async () => {
    const f = fixture(); const { bookmarkId } = await f.run();
    f.nodes.push({ id: 'root-b', parentId: 'arc', title: 'Other' });
    f.store.spaces.push({ id: 'b', bookmarkFolderId: 'root-b', temporaryTabs: [], spaceBookmarks: [] });
    f.nodes.find(n => n.id === bookmarkId).parentId = 'root-b';
    assert.deepEqual((await f.run({ action: 'list' })).pins, []);
    f.store.active[10] = 'b';
    const request = { action: 'list', spaceId: 'b', bookmarkFolderId: 'root-b' };
    assert.deepEqual((await f.run(request)).pins[0].tabIds, []);
    const original = structuredClone(f.tabs);
    const result = await f.run({ ...request, action: 'activate', bookmarkId });
    assert.deepEqual(result.tabIds, [3,4]); assert.deepEqual(f.tabs.slice(0,2), original);
    assert.deepEqual(f.store.spaces[0].temporaryTabs, [1,2]);
});

test('known pre-write bookmark conflict removes only the failed new recipe and permits clean retry', async () => {
    const f = fixture(); const get = chrome.bookmarks.getChildren; let reads = 0;
    chrome.bookmarks.getChildren = async id => {
        if (id === 'root' && ++reads === 2) f.nodes.push({ id: 'external', parentId: 'root', title: 'External', url: 'https://other.test' });
        return get(id);
    };
    await assert.rejects(f.run(), /Bookmark order changed/);
    assert.deepEqual(f.data[SAVED_SPLITS_KEY], []); assert.deepEqual(f.data[SPLIT_PINS_KEY].pins, []);
    const result = await f.run(); assert.ok(result.bookmarkId); assert.equal(f.data[SAVED_SPLITS_KEY].length, 1);
});

async function interruptedFixture() {
    const f = fixture(); f.hooks.bookmarkCreate = () => { throw new Error('Reply lost after native create'); };
    await assert.rejects(f.run()); f.hooks.bookmarkCreate = null;
    assert.equal(f.data[SPLIT_PINS_KEY].pins[0].phase, 'pending');
    return f;
}
test('interrupted creation lists candidates but adopts none without explicit exact selection', async () => {
    const f = await interruptedFixture();
    const item = (await f.run({ action: 'recoveryList' })).items[0];
    assert.equal(item.candidates.length, 1); assert.equal(f.data[SPLIT_PINS_KEY].pins[0].phase, 'pending');
    const before = structuredClone(f.nodes); const tabs = structuredClone(f.tabs);
    await f.run({ action: 'recover', recipe: item.recipe, candidate: item.candidates[0] });
    assert.equal(f.data[SPLIT_PINS_KEY].pins[0].phase, 'committed');
    assert.deepEqual(f.nodes, before); assert.deepEqual(f.tabs, tabs); assert.deepEqual(f.session, {});
    assert.equal((await f.run({ action: 'recoveryList' })).items.length, 0);
});
for (const mutation of ['rename', 'move', 'url', 'recipe', 'space', 'witness', 'parent-name', 'space-name']) test(`recovery refuses changed ${mutation} without adopting or mutating pages`, async () => {
    const f = await interruptedFixture(); const item = (await f.run({ action: 'recoveryList' })).items[0];
    const node = f.nodes.find(n => n.id === item.candidates[0].bookmarkId);
    if (mutation === 'rename') node.title += '!';
    if (mutation === 'parent-name') f.nodes.find(n => n.id === node.parentId).title += '!';
    if (mutation === 'space-name') f.store.spaces[0].name = 'Renamed';
    if (mutation === 'move') node.parentId = 'elsewhere';
    if (mutation === 'url') node.url = 'https://unrelated.test';
    if (mutation === 'recipe') f.data[SAVED_SPLITS_KEY][0].name += '!';
    if (mutation === 'space') f.store.active[10] = 'different';
    if (mutation === 'witness') f.session[SPLIT_PIN_SESSION_KEY] = { old: { bookmarkId: node.id } };
    const tabs = structuredClone(f.tabs);
    await assert.rejects(f.run({ action: 'recover', recipe: item.recipe, candidate: item.candidates[0] }));
    assert.equal(f.data[SPLIT_PINS_KEY].pins[0].phase, 'pending'); assert.deepEqual(f.tabs, tabs);
});
test('multiple copied markers require exact chosen identity and leave extras untouched', async () => {
    const f = await interruptedFixture(); const node = f.nodes.find(n => n.url?.includes('saved-split.html'));
    f.nodes.push({ ...node, id: 'copy' });
    const item = (await f.run({ action: 'recoveryList' })).items[0]; assert.equal(item.candidates.length, 2);
    await f.run({ action: 'recover', recipe: item.recipe, candidate: item.candidates.find(c => c.bookmarkId === 'copy') });
    assert.equal(f.data[SPLIT_PINS_KEY].pins[0].bookmarkId, 'copy'); assert.ok(f.nodes.some(n => n.id === node.id));
});
test('zero-candidate defer retains recipe, permits other pins, survives migration and allows later explicit recovery', async () => {
    const f = await interruptedFixture(); const index = f.nodes.findIndex(n => n.url?.includes('saved-split.html'));
    const late = f.nodes.splice(index, 1)[0];
    const item = (await f.run({ action: 'recoveryList' })).items[0]; assert.deepEqual(item.candidates, []);
    const original = structuredClone(item.recipe);
    await f.run({ action: 'defer', recipe: item.recipe });
    assert.ok(validSplitPinState(f.data[SPLIT_PINS_KEY])); assert.equal(f.data[SPLIT_PINS_KEY].pins[0].phase, 'deferred');
    await f.run({ action: 'migrate' }); assert.equal(f.nodes.filter(n => n.url?.includes('saved-split.html')).length, 0);
    await f.run(); assert.equal(f.data[SAVED_SPLITS_KEY].length, 2); assert.deepEqual(f.data[SAVED_SPLITS_KEY][0], original);
    f.nodes.push(late);
    const again = (await f.run({ action: 'recoveryList' })).items[0];
    await f.run({ action: 'recover', recipe: again.recipe, candidate: again.candidates[0] });
    assert.equal(f.data[SPLIT_PINS_KEY].pins[0].bookmarkId, late.id);
});

test('lost recovery write response preserves committed receipt and backup; stale second dialog cannot retry it', async () => {
    const f = await interruptedFixture(); const item = (await f.run({ action: 'recoveryList' })).items[0];
    f.hooks.localSet = value => { if (value[SPLIT_PINS_KEY]?.pins[0].phase === 'committed') throw new Error('Response lost'); };
    await assert.rejects(f.run({ action: 'recover', recipe: item.recipe, candidate: item.candidates[0] }));
    assert.equal(f.data[SPLIT_PINS_KEY].pins[0].phase, 'committed');
    assert.equal(f.data.splitPinRecoveryBeforeV1.pins.pins[0].phase, 'pending');
    assert.deepEqual(f.data.splitPinRecoveryBeforeV1.recipes, [item.recipe]);
    f.hooks.localSet = null; const state = structuredClone(f.data);
    await assert.rejects(f.run({ action: 'recover', recipe: item.recipe, candidate: item.candidates[0] }));
    await assert.rejects(f.run({ action: 'defer', recipe: item.recipe }));
    assert.deepEqual(f.data, state);
});

const releaseRequest = (f, bookmarkId, beforeId = null) => ({ action: 'release', bookmarkId,
    bookmark: Object.fromEntries(['parentId','url','title'].map(k => [k, f.nodes.find(n => n.id === bookmarkId)[k]])),
    today: { expectedCanonicalIds: [...f.store.spaces[0].temporaryTabs], beforeId } });
test('drag pin creates one marker at exact nested insertion without changing either live page', async () => {
    const f = fixture(); f.nodes.push({ id: 'folder', parentId: 'root', title: 'Areas' }, { id: 'a', parentId: 'folder', title: 'A', url: 'https://a.test/' });
    const before = structuredClone(f.tabs);
    const result = await f.run({ destination: { parentId: 'folder', expectedCanonicalIds: ['a'], beforeId: 'a' } });
    assert.deepEqual((await chrome.bookmarks.getChildren('folder')).map(n => n.id), [result.bookmarkId, 'a']);
    assert.deepEqual(f.tabs, before); assert.deepEqual(f.store.spaces[0].temporaryTabs, [1,2]);
    assert.equal((await f.run({ action:'list' })).pins[0].entries.length, 2);
});
for (const staleCase of ['order', 'pair']) test(`drag pin rejects stale ${staleCase} before creation`, async () => {
    const f = fixture();
    const destination = { parentId:'root', expectedCanonicalIds: staleCase === 'order' ? ['missing'] : [], beforeId:null };
    if (staleCase === 'pair') f.tabs[1].splitViewId = 77;
    await assert.rejects(f.run({ destination }));
    assert.equal(f.effects.filter(e => e[0] === 'bookmark').length, 0); assert.equal(f.data[SAVED_SPLITS_KEY]?.length || 0, 0);
});
test('release unpins complete live pair and moves its Today block without native mutations', async () => {
    const f = fixture(); const { bookmarkId } = await f.run();
    f.tabs.push({ ...f.tabs[0], id:3, index:2, splitViewId:-1 }); f.store.spaces[0].temporaryTabs.push(3);
    const before = structuredClone(f.tabs);
    await f.run(releaseRequest(f, bookmarkId));
    assert.deepEqual(f.store.spaces[0].temporaryTabs, [3,1,2]); assert.deepEqual(f.tabs, before);
    assert(!f.nodes.some(n => n.id === bookmarkId)); assert.deepEqual(f.data[SAVED_SPLITS_KEY], []); assert.deepEqual(f.data[SPLIT_PINS_KEY].pins, []);
    assert.deepEqual(f.session[SPLIT_PIN_SESSION_KEY], {});
    assert.equal(f.effects.filter(e => Array.isArray(e) && ['remove','update','create','split'].includes(e[0])).length, 0);
});
for (const reason of ['other-window', 'closed', 'stale-order', 'bookmark-changed', 'interleaved']) test(`release rejects ${reason} without removing saved pin`, async () => {
    const f = fixture(); const { bookmarkId } = await f.run(); const req = releaseRequest(f, bookmarkId);
    if (reason === 'other-window') { f.tabs.push({ ...f.tabs[0], id:9, windowId:20 }); f.session[SPLIT_PIN_SESSION_KEY][`20:${bookmarkId}`] = { bookmarkId, windowId:20, tabIds:[9,10] }; }
    if (reason === 'closed') f.tabs.pop();
    if (reason === 'stale-order') req.today.expectedCanonicalIds = [2,1];
    if (reason === 'bookmark-changed') req.bookmark.title = 'stale';
    if (reason === 'interleaved') { f.tabs.push({ ...f.tabs[0], id:3, index:2, splitViewId:-1 }); f.store.spaces[0].temporaryTabs = [1,3,2]; req.today.expectedCanonicalIds = [1,3,2]; }
    await assert.rejects(f.run(req)); assert(f.nodes.some(n => n.id === bookmarkId));
});
test('release lost removal response preserves panes and never recreates marker', async () => {
    const f = fixture(); const { bookmarkId } = await f.run(); const req = releaseRequest(f, bookmarkId); const before = structuredClone(f.tabs);
    f.hooks.afterRemove = () => { throw new Error('lost response'); };
    await assert.rejects(f.run(req), /removal could not be confirmed/); assert.deepEqual(f.tabs, before);
    await assert.rejects(f.run(req)); assert.equal(f.effects.filter(e => e[0] === 'bookmark').length, 1);
});

test('pair change after drag creation intent prevents bookmark write and cleans only new recipe', async () => {
    const f = fixture(); f.hooks.localSet = values => { if (values[SPLIT_PINS_KEY]?.pins.some(p => p.phase === 'pending')) f.tabs[1].splitViewId = 77; };
    await assert.rejects(f.run({ destination: { parentId:'root', expectedCanonicalIds:[], beforeId:null } }));
    assert.equal(f.effects.filter(e => e[0] === 'bookmark').length, 0); assert.deepEqual(f.data[SAVED_SPLITS_KEY], []);
});
test('release pair changes during order persistence retains exact pin and never deletes pages', async () => {
    const f = fixture(); const { bookmarkId } = await f.run();
    f.tabs.push({ ...f.tabs[0], id:3, index:2, splitViewId:-1 }); f.store.spaces[0].temporaryTabs.push(3);
    f.hooks.persist = () => { f.tabs[1].splitViewId = 77; };
    await assert.rejects(f.run(releaseRequest(f, bookmarkId)), /placement could not be confirmed/);
    assert(f.nodes.some(n => n.id === bookmarkId)); assert.equal(f.tabs.length,3);
    assert.equal(f.effects.filter(e => e[0] === 'bookmarkRemove').length,0);
});
test('stale duplicate drag pin never creates a second recipe or claims a new destination', async () => {
    const f = fixture(); await f.run();
    await assert.rejects(f.run({ destination:{ parentId:'root', expectedCanonicalIds:[], beforeId:null } }), /already pinned/);
    assert.equal(f.data[SAVED_SPLITS_KEY].length,1); assert.equal(f.effects.filter(e => e[0] === 'bookmark').length,1);
});

test('list suppresses release for another-window surviving instance while retaining exact live entries', async () => {
    const f = fixture(); const { bookmarkId } = await f.run();
    let queries = 0; f.hooks.query = () => queries++;
    let result = await f.run({ action:'list' }); assert.equal(result.pins[0].releaseAllowed,true); assert.equal(queries,1);
    f.session[SPLIT_PIN_SESSION_KEY][`20:${bookmarkId}`] = { bookmarkId, windowId:20, tabIds:[9,10] };
    f.tabs.push({ ...f.tabs[0], id:9, windowId:20 }); queries=0;
    result = await f.run({ action:'list' }); assert.equal(result.pins[0].releaseAllowed,false); assert.equal(result.pins[0].entries.length,2); assert.equal(queries,2);
    f.tabs.pop(); queries=0; result = await f.run({ action:'list' }); assert.equal(result.pins[0].releaseAllowed,true); assert.equal(queries,2);
});

test('release rechecks a destination pair formed during persistence before committing or deleting', async () => {
    const f = fixture(); const { bookmarkId } = await f.run();
    f.tabs.push({ ...f.tabs[0], id:3, index:2, splitViewId:-1 }, { ...f.tabs[0], id:4, index:3, splitViewId:-1 });
    f.store.spaces[0].temporaryTabs = [1,2,3,4];
    f.hooks.persist = () => { for (const tab of f.tabs.filter(t => t.id >= 3)) tab.splitViewId = 90; };
    await assert.rejects(f.run(releaseRequest(f, bookmarkId,4)), /placement could not be confirmed/);
    assert(f.nodes.some(n => n.id === bookmarkId)); assert.equal(f.store.initialized,false);
    assert(!f.effects.includes('persistCommitted'));
    assert.equal(f.effects.filter(e => e[0] === 'bookmarkRemove').length,0);
    assert.deepEqual(f.tabs.map(t => t.id), [1,2,3,4]);
});
function pickedFixture() {
    const f = fixture();
    const b = { id:'b', parentId:'root', title:'First visible', url:'https://same.test/' };
    const a = { id:'a', parentId:'root', title:'Second visible', url:'https://same.test/' };
    f.nodes.push(b,a);
    const entries = [b,a].map(({id:bookmarkId,parentId,title,url})=>({bookmarkId,parentId,title,url}));
    const run = (picked = entries) => f.run({action:'saveFromBookmarks',entries:picked});
    return {...f, a, b, entries, run};
}
for (const stage of ['activate', 'close', 'menu', 'menu prepared', 'fresh', 'linked', 'focusExisting', 'openNew']) {
    for (const windowId of [10, 11]) test('queued Space switch from window ' + windowId + ' during split ' + stage, async () => {
        const { SpaceStore } = await import('../../space-store.js');
        const f = fixture();
        const { bookmarkId } = await f.run();
        const entries = ['a','b'].map(id => {
            const node = {id, parentId:'root', title:id, url:'https://saved.test/' + id};
            f.nodes.push(node);
            return {bookmarkId:id, parentId:node.parentId, title:id, url:node.url};
        });
        const activation = new Set();
        chrome.tabs.onActivated = { addListener: fn => activation.add(fn), removeListener: fn => activation.delete(fn) };
        for (const key of ['onUpdated','onRemoved','onReplaced','onAttached','onDetached','onMoved']) {
            chrome.tabs[key] = {addListener() {}, removeListener() {}};
        }
        const update = chrome.tabs.update;
        chrome.tabs.update = async (tabId, changes) => { await update(tabId, changes); return chrome.tabs.get(tabId); };
        f.tabs.forEach(t => t.status = 'complete');
        let request = {action:stage, bookmarkId};
        if (stage.startsWith('menu')) request = {action:'saveFromBookmarks', entries};
        if (stage === 'fresh') {
            f.tabs.splice(0,2,{...f.tabs[0], id:20, splitViewId:-1});
            f.store.spaces[0].temporaryTabs = [20];
            request.action = 'activate';
        }
        if (['linked','focusExisting','openNew'].includes(stage)) {
            delete f.session[SPLIT_PIN_SESSION_KEY];
            const review = await f.run({action:'activate', bookmarkId});
            if (stage === 'linked') {
                await f.run({action:'focusExisting', bookmarkId, candidateToken:review.candidates[0].candidateToken});
                request.action = 'activate';
            } else request.candidateToken = stage === 'openNew' ? review.openNewToken : review.candidates[0].candidateToken;
        }
        f.store.spaces.push({id:'other',bookmarkFolderId:'second',temporaryTabs:[],spaceBookmarks:[]});
        Object.assign(f.store, {chain:Promise.resolve(), initialized:false, initialize:async()=>{}, forgetTransientOwnership() {},
            run:SpaceStore.prototype.run, dispatch:SpaceStore.prototype.dispatch, watchWindowSpace:SpaceStore.prototype.watchWindowSpace,
            async applyAction(message) { this.active[message.windowId] = message.spaceId; }});
        let queued;
        const enqueue = () => { queued ||= f.store.dispatch({action:'activate', spaceId:'other', windowId}); };
        if (stage === 'menu prepared') f.hooks.localSet = enqueue;
        else if (stage === 'menu') {
            const search = chrome.bookmarks.search;
            chrome.bookmarks.search = query => { enqueue(); return search(query); };
        } else {
            let reads = 0;
            f.hooks.query = () => { if (++reads === (stage === 'fresh' ? 3 : 2)) enqueue(); };
        }
        const before = structuredClone([f.tabs,f.nodes,f.data,f.session]);
        f.effects.length = 0;
        const result = await f.run(request).then(() => true, () => false);
        assert(queued);
        await queued;
        assert.equal(f.store.active[windowId], 'other');
        assert.equal(activation.size, 0);
        assert.equal(result, windowId !== 10);
        const issued = f.effects.filter(([op]) => ['remove','update','create','bookmark','split'].includes(op)).map(([op]) => op);
        if (windowId === 10) {
            assert.deepEqual(issued, []);
            assert.deepEqual([f.tabs,f.nodes,f.data,f.session], before);
            if (stage === 'menu') assert(!f.effects.includes('save'));
        } else {
            assert.deepEqual(issued, stage.startsWith('menu') ? ['bookmark'] : stage === 'close' ? ['remove'] :
                ['fresh','openNew'].includes(stage) ? ['create','create','split','update','update'] : ['update']);
        }
    });
}

test('two saved pins yield one separate inline split, preserve visual order and originals, and replay exactly',async()=>{
    const f=pickedFixture(), originals=structuredClone([f.a,f.b]), before=structuredClone(f.tabs);
    const saved=await f.run(), again=await f.run([...f.entries].reverse());
    assert.equal(again.bookmarkId,saved.bookmarkId);
    assert.deepEqual([f.a,f.b],originals); assert.deepEqual(f.tabs,before);
    assert.equal(f.effects.filter(e=>e[0]==='bookmark').length,1);
    assert.deepEqual(f.data[SAVED_SPLITS_KEY][0].pages.map(p=>p.title),['First visible','Second visible']);
    assert.equal(f.data[SAVED_SPLITS_KEY][0].pages[0].url,f.data[SAVED_SPLITS_KEY][0].pages[1].url);
    const opened=await runSplitPinAction(f.store,{type:'splitPinAction',action:'activate',windowId:10,spaceId:'s',bookmarkFolderId:'root',bookmarkId:saved.bookmarkId});
    assert.equal(opened.tabIds.length,2);
    assert.deepEqual([f.a,f.b],originals);
});
for (const mode of ['duplicate','wrong URL','stale parent','lost response','private']) test('saved pair guards '+mode,async()=>{
    const f=pickedFixture();
    if(mode==='lost response'){
        f.hooks.bookmarkCreate=()=>{throw Error('Lost reply');};
        await assert.rejects(f.run());await assert.rejects(f.run());
        assert.equal(f.effects.filter(e=>e[0]==='bookmark').length,1);return;
    }
    if(mode==='duplicate')f.entries[1]={...f.entries[0]};
    if(mode==='wrong URL')f.entries[0].url='https://other.test/';
    if(mode==='stale parent')f.a.parentId='other';
    if(mode==='private')f.hooks.window={incognito:true};
    await assert.rejects(f.run());
    assert.equal(f.effects.filter(e=>e[0]==='bookmark'||e[0]==='save'||e[0]==='create').length,0);
});
test('source changed during atomic picked-split prepare never creates a marker or leaves a migratable recipe',async()=>{
    const f=pickedFixture();
    f.hooks.localSet=update=>{if(update[SAVED_SPLITS_KEY]?.length) f.a.url='https://changed.test/';};
    await assert.rejects(f.run());
    assert.equal(f.effects.filter(e=>e[0]==='bookmark').length,0);
    assert.deepEqual(f.data[SAVED_SPLITS_KEY],[]);
    assert.deepEqual(f.data[SPLIT_PINS_KEY].pins,[]);
});

test('a committed picked pin must still resolve to the exact pair of saved pages', async () => {
    const f = pickedFixture();
    await f.run();
    f.data[SAVED_SPLITS_KEY][0].pages[0].url = 'https://another-page.test/';
    const before = structuredClone({ data: f.data, nodes: f.nodes, tabs: f.tabs });
    await assert.rejects(f.run(), /changed/);
    assert.deepEqual({ data: f.data, nodes: f.nodes, tabs: f.tabs }, before);
});

for (const event of ['onChanged', 'onRemoved', 'onMoved']) {
    test('refuse source invalidation after its final read via ' + event, async () => {
        const f = pickedFixture(), original = chrome.bookmarks.getChildren;
        const initialTabs = structuredClone(f.tabs);
        let afterPrepare = false, reads = 0, fired = false;
        f.hooks.localSet = data => { if (data[SAVED_SPLITS_KEY]?.length) afterPrepare = true; };
        chrome.bookmarks.getChildren = async id => {
            const nodes = await original(id);
            // The writer verifies parent membership, then the two source reads
            // see a frozen snapshot. Invalidate the first source before returning.
            if (afterPrepare && id === 'root' && nodes.length === 2 && ++reads === 5) {
                fired = true;
                if (event === 'onChanged') f.b.url = 'https://changed.test/';
                if (event === 'onRemoved') f.nodes.splice(f.nodes.indexOf(f.b), 1);
                if (event === 'onMoved') f.b.parentId = 'another';
                for (const cb of chrome.bookmarks[event].callbacks) cb('b', {});
            }
            return nodes;
        };
        await assert.rejects(f.run(), /changed/);
        assert.equal(fired, true);
        assert.equal(f.effects.some(e => e[0] === 'bookmark'), false);
        assert.deepEqual(f.data[SAVED_SPLITS_KEY], []);
        assert.deepEqual(f.data[SPLIT_PINS_KEY].pins, []);
        assert.deepEqual(f.tabs, initialTabs);
        for (const name of ['onChanged', 'onMoved', 'onRemoved']) assert.equal(chrome.bookmarks[name].callbacks.length, 0);
    });
}

for (const boundary of ['session witness', 'cleanup metadata']) {
    test('release accepts dictionary-only key reordering at ' + boundary, async () => {
        const f = fixture();
        const { bookmarkId } = await f.run();
        const before = structuredClone(f.tabs);
        const swap = record => Object.fromEntries(Object.entries(record).reverse());
        if (boundary === 'session witness') {
            const sessionRead = chrome.storage.session.get;
            let seen = false;
            chrome.storage.session.get = async key => {
                const result = await sessionRead(key);
                if (key === SPLIT_PIN_SESSION_KEY) {
                    const id = '10:' + bookmarkId;
                    if (seen && result[key][id]) result[key][id] = swap(result[key][id]);
                    seen = true;
                }
                return result;
            };
        } else {
            f.hooks.afterRemove = () => {
                f.data[SPLIT_PINS_KEY].pins[0] = swap(f.data[SPLIT_PINS_KEY].pins[0]);
                f.data[SAVED_SPLITS_KEY][0] = swap(f.data[SAVED_SPLITS_KEY][0]);
            };
        }
        await f.run(releaseRequest(f, bookmarkId));
        assert.deepEqual(f.tabs, before);
        assert.deepEqual(f.data[SPLIT_PINS_KEY].pins, []);
        assert.deepEqual(f.data[SAVED_SPLITS_KEY], []);
        assert.deepEqual(f.session[SPLIT_PIN_SESSION_KEY], {});
    });
}
for (const boundary of ['session panes', 'session own key', 'pin ID', 'recipe order']) {
    test('release still rejects substantive changes at ' + boundary, async () => {
        const f = fixture();
        const { bookmarkId } = await f.run();
        const before = structuredClone(f.tabs);
        const witnessChange = boundary.startsWith('session');
        if (witnessChange) {
            const sessionRead = chrome.storage.session.get;
            let seen = false;
            chrome.storage.session.get = async key => {
                const result = await sessionRead(key);
                if (key === SPLIT_PIN_SESSION_KEY) {
                    const row = result[key]['10:' + bookmarkId];
                    if (seen && row) {
                        if (boundary === 'session panes') row.tabIds.reverse();
                        else row.unknown = false;
                    }
                    seen = true;
                }
                return result;
            };
        } else {
            f.hooks.afterRemove = () => {
                if (boundary === 'pin ID') f.data[SPLIT_PINS_KEY].pins[0].bookmarkId = 'another-pin';
                else f.data[SAVED_SPLITS_KEY][0].pages.reverse();
            };
        }
        await assert.rejects(f.run(releaseRequest(f, bookmarkId)), witnessChange ? /changed/ : /cleanup was not confirmed/);
        assert.deepEqual(f.tabs, before);
        assert.equal(f.nodes.some(node => node.id === bookmarkId), witnessChange);
        assert.equal(f.data[SPLIT_PINS_KEY].pins.length, 1);
        assert.equal(f.data[SAVED_SPLITS_KEY].length, 1);
    });
}
