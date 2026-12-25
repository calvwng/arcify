import test from 'node:test';
import assert from 'node:assert/strict';
import { BookmarkUtils } from '../../bookmark-utils.js';
import { fixture } from './today-recovery-fixture.js';
import { attachPinPort } from '../fixtures/sidebar-pin-port.js';

const url = 'https://same.test/';
const binding = { bookmarkId: 'mark', pinnedUrl: url };

function sidebar() {
    const f = fixture(), { tabs, store, nodes, local } = f;
    const folder = { id: 'nested', parentId: 'source-root', title: 'Folder' };
    const mark = { id: 'mark', parentId: folder.id, title: 'Exact saved name', url };
    nodes.push(folder, mark);
    chrome.bookmarks.getChildren = async id => structuredClone(nodes.filter(node => node.parentId === id));
    const port = attachPinPort(store, { tabs });
    const created = [], notices = [];
    const live = { id: 200, windowId: 10, url, active: true, title: 'Page', index: 6, pinned: false, splitViewId: -1, groupId: -1 };
    chrome.tabs.get = async id => structuredClone(tabs.find(tab => tab.id === id));
    chrome.tabs.create = async options => {
        created.push(options);
        for (const tab of tabs) if (tab.windowId === options.windowId) tab.active = false;
        tabs.push(live);
        await f.hooks.created?.();
        return structuredClone(live);
    };
    const context = { currentWindow: { id: 10 }, spaces: structuredClone(store.spaces), reportPinError: msg => notices.push(msg) };
    const open = (options = {}) => BookmarkUtils.openBookmarkAsTab({ url, bookmarkId: mark.id, ...options },
        'source', null, context, true);
    const clean = () => {
        for (const api of [chrome.tabs, chrome.bookmarks, chrome.windows, chrome.storage])
            for (const [name, event] of Object.entries(api)) if (name.startsWith('on')) assert.equal(event.size, 0, name);
    };
    return { ...f, mark, folder, port, created, notices, live, open, clean, context,
        pinned: () => local.spaces.find(s => s.id === 'source').spaceBookmarks.includes(live.id) };
}

test('an exact nested pin can coexist with a different equal-URL pin and a live copy in another window', async () => {
    const f = sidebar();
    f.local.pinnedTabStatesById[9] = binding;
    const original = structuredClone(f.nodes);
    const opened = await f.open();
    assert.equal(opened.id, f.live.id);
    assert.deepEqual(f.created, [{ url, windowId: 10, active: true }]);
    assert.deepEqual(f.local.pinnedTabStatesById[200], binding);
    assert.equal(f.local.pinnedTabStatesById[6].bookmarkId, 'pin');
    assert.deepEqual(f.local.pinnedTabStatesById[9], binding);
    assert.equal(f.local.tabNameOverridesById[200].name, f.mark.title);
    assert(f.pinned());
    assert.deepEqual(f.nodes, original);
    f.clean();
});

test('a regular tab hosting the packaged sidebar must still be in the requested window', async () => {
    const f = sidebar();
    f.tabs[0].url = f.port.sender.url;
    f.port.sender.tab = structuredClone(f.tabs[0]);
    await f.open();
    assert(f.pinned()); f.clean();
});

for (const [label, change] of Object.entries({
    'other extension': f => { f.port.sender.id = 'other'; },
    'different origin': f => { f.port.sender.origin = 'https://other.test'; },
    'other page': f => { f.port.sender.url = chrome.runtime.getURL('options.html'); },
    'subframe': f => { f.port.sender.frameId = 2; },
    'inactive document': f => { f.port.sender.documentLifecycle = 'cached'; },
    'moved sidebar': f => { f.port.sender.tab = { windowId: 20, id: 9 }; },
    'navigated sidebar': f => { f.port.sender.tab = { windowId: 10, id: 1 }; },
    'stale Space': f => { f.store.active[10] = 'target'; },
    'shared folder': f => { f.store.spaces[1].bookmarkFolderId = 'source-root'; },
    'cycle': f => { f.folder.parentId = f.folder.id; },
    'moved pin': f => { f.mark.parentId = 'target-root'; },
    'changed URL': f => { f.mark.url = 'https://changed.test/'; },
    'prepared saved move': f => { f.local.spaceSavedMoveJournal = { phase: 'prepared' }; },
    'private window': f => { f.hooks.windowAttrs = { incognito: true }; },
    'popup': f => { f.hooks.windowAttrs = { type: 'popup' }; },
    'lost window focus': f => { f.hooks.windowAttrs = { focused: false }; },
    'live binding': f => { f.local.pinnedTabStatesById[1] = binding; },
    'ambiguous bindings': f => { f.local.pinnedTabStatesById[1] = f.local.pinnedTabStatesById[2] = binding; },
    'new activation': f => { f.hooks.window = () => chrome.tabs.onActivated.emit({ windowId: 10, tabId: 2 }); },
    'renamed root': f => { f.hooks.window = () => chrome.bookmarks.onChanged.emit('arcify', { title: 'Old' }); },
    'folder moved away and back': f => {
        f.hooks.window = () => { chrome.bookmarks.onMoved.emit('nested'); chrome.bookmarks.onMoved.emit('nested'); };
    },
    'incoming tab': f => { f.hooks.window = () => chrome.tabs.onAttached.emit(9, { newWindowId: 10 }); },
    'lost panel': f => { f.hooks.window = () => f.port.close(); },
    'newly opened exact copy during the final read': () => {
        const read = chrome.storage.local.get;
        chrome.storage.local.get = async key => {
            const result = await read(key);
            if (key === 'pinnedTabStatesById') {
                chrome.tabs.onCreated.emit({ id: 89, windowId: 10 });
                chrome.storage.onChanged.emit({ pinnedTabStatesById: { newValue: { 89: binding } } }, 'local');
            }
            return result;
        };
    },
    'new binding during final read': () => {
        const read = chrome.storage.local.get;
        chrome.storage.local.get = async key => {
            const result = await read(key);
            if (key === 'pinnedTabStatesById')
                chrome.storage.onChanged.emit({ pinnedTabStatesById: { newValue: { 2: binding } } }, 'local');
            return result;
        };
    }
})) test('sidebar pin refuses ' + label + ' before creating a tab', async () => {
    const f = sidebar();
    change(f);
    const original = structuredClone(f.local);
    await assert.rejects(f.open());
    await f.store.chain;
    assert.deepEqual(f.created, []);
    assert.deepEqual(f.local, original);
    f.clean();
});

test('a newer Space request queued behind an open vetoes it before native creation', async () => {
    const f = sidebar();
    const attempt = assert.rejects(f.open(), /changed/);
    const activation = f.store.dispatch({ action: 'activate', windowId: 10, spaceId: 'target' });
    await Promise.all([attempt, activation]);
    assert.equal(f.store.active[10], 'target');
    assert.deepEqual(f.created, []);
    f.clean();
});

test('a disconnected panel cannot strand a created tab or cause a repeat', async () => {
    const f = sidebar();
    f.hooks.created = () => f.port.close();
    await assert.rejects(f.open(), /connection/);
    await f.store.chain;
    assert.equal(f.created.length, 1);
    assert(f.pinned());
    assert.deepEqual(f.local.pinnedTabStatesById[200], binding);
    f.clean();
});

test('a failed alias write preserves exact pin assignment and reports the incomplete name', async () => {
    const f = sidebar();
    f.hooks.beforeSet = (_area, data) => { if (data.tabNameOverridesById) throw Error('name unavailable'); };
    await f.open();
    assert(f.pinned());
    assert.deepEqual(f.local.pinnedTabStatesById[200], binding);
    assert.equal(f.created.length, 1);
    assert.match(f.notices[0], /custom tab name/);
    f.clean();
});

for (const [label, change] of Object.entries({
    'pin binding write failed': f => {
        f.hooks.beforeSet = (_area, data) => { if (data.pinnedTabStatesById) throw Error('binding unavailable'); };
    },
    'tab joined native Split View': f => { f.hooks.created = () => { f.live.splitViewId = 3; }; },
    'tab became a native pin': f => { f.hooks.created = () => { f.live.pinned = true; }; },
    'tab became a Favorite': f => { f.hooks.created = () => f.globals.add(f.live.id); },
    'binding changed during alias write': f => {
        f.hooks.beforeSet = (_area, data) => {
            if (data.tabNameOverridesById) f.local.pinnedTabStatesById[200] = { ...binding, bookmarkId: 'other' };
        };
    },
    'tab moved during assign': f => { f.hooks.query = () => { f.live.windowId = 20; }; },
    'ancestor moved during assign': f => { f.hooks.query = () => chrome.bookmarks.onMoved.emit(f.folder.id); },
    'assignment failed': f => {
        f.hooks.beforeSet = (_area, data) => { if (data.spaces) throw Error('assignment unavailable'); };
    }
})) test('an open is never repeated or closed when ' + label, async () => {
    const f = sidebar();
    change(f);
    await assert.rejects(f.open(), /tab opened/);
    assert.equal(f.created.length, 1);
    assert(f.tabs.includes(f.live));
    assert(!f.pinned());
    assert(!f.context.spaces[0].spaceBookmarks.includes(200));
    assert(f.nodes.includes(f.mark));
    f.clean();
});

for (const [label, change] of Object.entries({
    'moved tab': f => { f.live.windowId = 20; chrome.tabs.onDetached.emit(200, { oldWindowId: 10 }); },
    'moved bookmark': f => chrome.bookmarks.onMoved.emit(f.mark.id),
    'native pin': f => { f.live.pinned = true; chrome.tabs.onUpdated.emit(200, { pinned: true }); },
    'changed binding': f => chrome.storage.onChanged.emit({ pinnedTabStatesById: {
        oldValue: { 200: binding }, newValue: { 200: { ...binding, bookmarkId: 'other' } } } }, 'local')
})) test('final readback reports an unconfirmed open after a ' + label, async () => {
    const f = sidebar();
    const read = chrome.storage.local.get;
    let changed = false;
    chrome.storage.local.get = async key => {
        const result = await read(key);
        if (!changed && key === 'pinnedTabStatesById' && f.pinned()) {
            changed = true;
            change(f);
        }
        return result;
    };
    await assert.rejects(f.open(), /tab opened/);
    assert(changed);
    assert.equal(f.created.length, 1);
    assert(f.tabs.includes(f.live));
    assert(!f.context.spaces[0].spaceBookmarks.includes(200));
    f.clean();
});

test('two overlapping requests can only open one copy of the same saved pin', async () => {
    const f = sidebar();
    const [first, second] = await Promise.allSettled([f.open(), f.open()]);
    assert.equal(first.status, 'fulfilled');
    assert.equal(second.status, 'rejected');
    assert.equal(f.created.length, 1);
    assert(f.pinned());
    assert.deepEqual(f.local.pinnedTabStatesById[200], binding);
    f.clean();
});

for (const change of ['replacement hold', 'pending while queued', 'pending after window read', 'stale rival', 'moved rival'])
test('a queued sidebar pin preserves an uncertain original document during ' + change, async () => {
    const f = sidebar();
    const rival = f.tabs.find(tab => tab.id === 6);
    rival.url = 'https://elsewhere.test/';
    delete f.local.pinnedTabStatesById[6];
    const route = { windowId:10, spaceId:'source', bookmarkId:'mark' };
    const original = structuredClone(f.nodes);
    if (change === 'replacement hold') f.store.unconfirmedPinReplacements = new Map([[64, route]]);
    if (change === 'pending while queued') {
        const run = f.store.run.bind(f.store);
        f.store.run = op => run(() => { rival.pendingUrl = url; return op(); });
    }
    if (change === 'pending after window read') {
        const read = chrome.storage.local.get;
        chrome.storage.local.get = async key => {
            const result = await read(key);
            if (key === 'pinnedTabStatesById') {
                rival.pendingUrl = url;
                chrome.tabs.onUpdated.emit(rival.id, { pendingUrl:url }, structuredClone(rival));
            }
            return result;
        };
    }
    if (change === 'stale rival') {
        rival.pendingUrl = url;
        f.local.pinnedTabStatesById[6] = { bookmarkId:'stale', pinnedUrl:url };
    }
    if (change === 'moved rival') {
        rival.pendingUrl = url;
        f.local.pinnedTabStatesById[6] = { bookmarkId:'pin', pinnedUrl:url };
        const get = chrome.bookmarks.getChildren;
        chrome.bookmarks.getChildren = async id => {
            const result = await get(id);
            if (id === 'source-root') chrome.bookmarks.onMoved.emit('pin', { parentId:'target-root' });
            return result;
        };
    }
    await assert.rejects(f.open(), /changed|replaced|open saved tab/);
    assert.deepEqual(f.created, []);
    assert(f.tabs.includes(rival));
    assert.deepEqual(f.nodes, original);
    f.clean();
});

test('unrelated saved pages do not require a full subtree read or a second pin lock', async () => {
    const f = sidebar();
    const old = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable:true, value:{ locks:{
        request(name, action) {
            assert(!name.startsWith('arcify-open-pin:'));
            return action();
        }
    } } });
    try {
        f.tabs.find(tab => tab.id === 6).url = 'https://unrelated.test/';
        delete f.local.pinnedTabStatesById[6];
        chrome.bookmarks.getChildren = () => assert.fail('No competing URL, no full tree read');
        assert.equal((await f.open()).id, f.live.id);
        assert.equal(f.created.length, 1);
        f.clean();
    } finally {
        if (old) Object.defineProperty(globalThis, 'navigator', old);
        else delete globalThis.navigator;
    }
});
