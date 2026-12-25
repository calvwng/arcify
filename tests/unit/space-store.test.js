import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { SpaceStore, applySpacePatch, ownerOf } from '../../space-store.js';
import { syncSpaceGroups } from '../../tab-group-sync.js';
import { Utils } from '../../utils.js';
import { registerArchiveMessages } from '../../archive-store.js';
import { runSplitPinAction, SPLIT_PIN_SESSION_KEY } from '../../split-pins.js';

let local, session, sync, tabs, mutations, groups;
const area = data => ({
    async get(keys) {
        const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || data);
        return Object.fromEntries(names.map(k => [k, structuredClone(data[k] ?? keys?.[k])]));
    },
    async set(values) { Object.assign(data, structuredClone(values)); }
});
const space = (id, ids = []) => ({ id, spaceUuid: id, name: id, color: 'blue', bookmarkFolderId: id, spaceBookmarks: [], temporaryTabs: ids });
const event = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); }, removeListener(fn) { this.listeners = this.listeners.filter(listener => listener !== fn); }, emit(...args) { this.listeners.forEach(fn => fn(...args)); } });
beforeEach(() => {
    local = { spaceModelVersion: 2, spaces: [space('a', [1]), space('b', [2])] };
    session = { spaceSession: true }; sync = {}; mutations = []; groups = [];
    tabs = [{ id: 1, windowId: 1, url: 'https://one.test/', groupId: -1 }, { id: 2, windowId: 1, url: 'https://two.test/', groupId: -1 }];
    globalThis.chrome = {
        runtime: { getURL: path => `chrome-extension://arcify/${path}` },
        windows: { get: async id => ({id,type:'normal',incognito:false}) },
        storage: { local: area(local), session: area(session), sync: area(sync), onChanged: event() },
        tabs: { onCreated: event(), onUpdated: event(), onRemoved: event(), onReplaced: event(), onActivated: event(), onMoved: event(), query: async query => structuredClone(tabs.filter(t => query.groupId === undefined || query.groupId === t.groupId)),
            group: async args => { mutations.push(['group', args]); const id = args.groupId ?? 100 + groups.length; if (!groups.some(g => g.id === id)) groups.push({ id, windowId: 1 }); tabs.filter(t => args.tabIds.includes(t.id)).forEach(t => t.groupId = id); return id; },
            move: async (...args) => mutations.push(['move', ...args]) },
        tabGroups: { move: async (...args) => mutations.push(['groupMove', ...args]), onRemoved: event(), onUpdated: event(), query: async () => groups, update: async (id, attrs) => { mutations.push(['update', id, attrs]); Object.assign(groups.find(g => g.id === id), attrs); } },
        bookmarks: { onMoved: event(), onRemoved: event(), onChanged: event(), search: async () => [{ id: 'root' }], get: async id => [{id,parentId:'root',title:id}], getChildren: async () => [], create: async ({ title }) => ({ id: title, title }) }
    };
});
test('independent default ignores group identity and order and retains empty spaces', async () => {
    tabs[0].groupId = 99; tabs.reverse();
    const store = new SpaceStore();
    await store.dispatch({ action: 'get' });
    assert.equal(ownerOf(store.spaces, 1).id, 'a');
    tabs = tabs.filter(t => t.id !== 1);
    await store.dispatch({ action: 'activate', spaceId: 'a', windowId: 1 });
    assert.deepEqual(local.spaces[0].temporaryTabs, []);
    assert.equal(local.spaces[0].id, 'a');
    assert.deepEqual(mutations, []);
});
test('stale panel patch preserves concurrent tabs, moves and metadata', () => {
    const before = [space('a', [1]), space('b', [2])];
    const current = structuredClone(before); current[0].temporaryTabs.push(3); current[1].color = 'red';
    const after = structuredClone(before); after[0].temporaryTabs = []; after[1].temporaryTabs.push(1);
    const result = applySpacePatch(current, before, after);
    assert.deepEqual(result[0].temporaryTabs, [3]);
    assert.deepEqual(result[1].temporaryTabs, [2, 1]);
    assert.equal(result[1].color, 'red');
});
test('restart remaps URLs to new IDs and retains stored order', async () => {
    session.spaceSession = false;
    local.spaceTabSnapshot = [
        { spaceId: 'a', section: 'temporaryTabs', order: 0, url: 'https://two.test/' },
        { spaceId: 'a', section: 'temporaryTabs', order: 1, url: 'https://one.test/' }
    ];
    tabs = [{ id: 9, windowId: 1, url: 'https://one.test/' }, { id: 8, windowId: 1, url: 'https://two.test/' }, { id: 2, windowId: 1, url: 'https://unrelated.test/' }];
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    assert.deepEqual(store.spaces[0].temporaryTabs, [8, 9, 2]);
    assert.deepEqual(store.spaces[1].temporaryTabs, []);
});
test('worker restart preserves session membership and opener determines new tab space', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    const child = { id: 3, windowId: 1, openerTabId: 2, url: 'https://child.test/' }; tabs.push(child);
    await store.run(async () => { store.track(child, { nativeTabs: tabs, created: true }); await store.persist(); });
    const next = new SpaceStore(); await next.dispatch({ action: 'get' });
    assert.deepEqual(next.spaces[1].temporaryTabs, [3, 2]);
});
test('queued creation resolves a moved native ID and peers in its current window', async () => {
    const store=new SpaceStore();await store.run(()=>{});store.install();store.active[1]='a';store.active[2]='b';
    const child={id:3,windowId:1,url:'https://new.test/',openerTabId:1,groupId:-1};tabs.push(child);
    const tracked=[],track=store.track.bind(store);store.track=(tab,options)=>{tracked.push({tab:structuredClone(tab),peers:options?.nativeTabs?.map(v=>v.windowId)});return track(tab,options);};
    chrome.tabs.onCreated.emit(structuredClone(child));child.windowId=2;await store.run(()=>{});
    assert.equal(ownerOf(store.spaces,3)?.id,'b');assert.equal(tracked.find(v=>v.tab.id===3)?.tab.windowId,2);
    assert(tracked.find(v=>v.tab.id===3).peers.every(id=>id===2));
});
test('queued creation never adopts a closed captured tab', async () => {
    const store=new SpaceStore();await store.run(()=>{});store.install();const child={id:3,windowId:1,url:'https://closed.test/',groupId:-1};tabs.push(child);
    const tracked=[],track=store.track.bind(store);store.track=(tab,options)=>{tracked.push(tab.id);return track(tab,options);};
    chrome.tabs.onCreated.emit(structuredClone(child));tabs=tabs.filter(t=>t.id!==3);chrome.tabs.onRemoved.emit(3,{windowId:1,isWindowClosing:false});await store.run(()=>{});
    assert.equal(tracked.includes(3),false);assert.equal(store.pendingCreations.has(3),false);assert.equal(ownerOf(store.spaces,3),undefined);
});
for(const kind of ['create','update'])test(`queued ${kind} query failure does not track a stale event snapshot`,async()=>{
    const store=new SpaceStore();await store.run(()=>{});store.install();const query=store.queryTabs.bind(store);let failures=2;
    store.queryTabs=async(...args)=>{if(failures-->0)throw Error('native read unavailable');return query(...args);};
    const tracked=[],track=store.track.bind(store);store.track=(tab,options)=>{tracked.push(tab.id);return track(tab,options);};
    if(kind==='create'){const child={id:3,windowId:1,url:'https://new.test/',groupId:-1};tabs.push(child);chrome.tabs.onCreated.emit(structuredClone(child));}
    else chrome.tabs.onUpdated.emit(1,{pinned:true},{...tabs[0],pinned:true});
    await store.run(()=>{});assert.equal(tracked.length,0);assert.equal(ownerOf(store.spaces,1)?.id,'a');
    if(kind==='create'){
        assert.equal(store.pendingCreations.has(3),true);assert.equal(ownerOf(store.spaces,3),undefined);
        tabs.find(t=>t.id===3).openerTabId=2;
        chrome.tabs.onUpdated.emit(3,{url:'https://new.test/'},structuredClone(tabs.find(t=>t.id===3)));await store.run(()=>{});
        assert.deepEqual(local.spaces.find(s=>s.id==='b').temporaryTabs,[3,2]);assert.equal(store.pendingCreations.has(3),false);
    }
});

test('one-shot creation query failure retries only the read and preserves opener placement',async()=>{
    const store=new SpaceStore();await store.run(()=>{});store.install();const query=store.queryTabs.bind(store);let failures=1;
    store.queryTabs=async(...args)=>{if(failures-->0)throw Error('one-shot native read failure');return query(...args);};
    const child={id:3,windowId:1,url:'https://new.test/',openerTabId:2,groupId:-1};tabs.push(child);
    chrome.tabs.onCreated.emit(structuredClone(child));await store.run(()=>{});
    assert.deepEqual(local.spaces.find(s=>s.id==='b').temporaryTabs,[3,2]);assert.equal(store.pendingCreations.has(3),false);assert.deepEqual(mutations,[]);
});
test('queued update reads current protection state and cannot replay a stale pinned snapshot',async()=>{
    const store=new SpaceStore();await store.run(()=>{});store.install();chrome.tabs.onUpdated.emit(1,{pinned:true},{...tabs[0],pinned:true});await store.run(()=>{});
    assert.equal(ownerOf(store.spaces,1)?.id,'a');assert.equal(local.spaces.find(s=>s.id==='a').temporaryTabs.includes(1),true);
});

test('non-creation unpin update retains current Space adoption rather than historical opener',async()=>{
    const store=new SpaceStore();await store.run(()=>{});store.install();store.active[1]='a';
    const released={id:3,windowId:1,url:'https://released.test/',openerTabId:2,pinned:false,groupId:-1};tabs.push(released);
    chrome.tabs.onUpdated.emit(3,{pinned:false},structuredClone(released));await store.run(()=>{});
    assert.deepEqual(local.spaces.find(s=>s.id==='a').temporaryTabs,[1,3]);assert.deepEqual(local.spaces.find(s=>s.id==='b').temporaryTabs,[2]);
});
test('queued update does not track a removed native ID',async()=>{
    const store=new SpaceStore();await store.run(()=>{});store.install();const stale=structuredClone(tabs[0]),tracked=[],track=store.track.bind(store);
    store.track=(tab,options)=>{tracked.push(tab.id);return track(tab,options);};chrome.tabs.onUpdated.emit(1,{url:'https://old.test/'},stale);tabs=tabs.filter(t=>t.id!==1);await store.run(()=>{});
    assert.equal(tracked.includes(1),false);assert.equal(ownerOf(store.spaces,1),undefined);
});

test('explicit assignment beats creation fallback', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    await store.dispatch({ action: 'assign', tabId: 1, spaceId: 'b', pinned: true });
    assert.deepEqual(local.spaces[0].temporaryTabs, []);
    assert.deepEqual(local.spaces[1].spaceBookmarks, [1]);
});
test('sync is opt-in and disabling it performs no mutations', async () => {
    await syncSpaceGroups(local.spaces); assert.deepEqual(mutations, []);
    sync.syncTabGroups = true; await syncSpaceGroups(local.spaces);
    assert.equal(mutations.filter(m => m[0] === 'group').length, 2);
    assert.deepEqual(local.spaces.map(s => s.id), ['a', 'b']);
    mutations.length = 0; sync.syncTabGroups = false;
    await syncSpaceGroups(local.spaces); assert.deepEqual(mutations, []);
});
test('sync creates each group in its tabs original window', async () => {
    tabs[1].windowId = 2;
    sync.syncTabGroups = true;
    await syncSpaceGroups(local.spaces);
    assert.deepEqual(mutations.filter(m => m[0] === 'group').map(m => m[1]), [
        { tabIds: [1], createProperties: { windowId: 1 } },
        { tabIds: [2], createProperties: { windowId: 2 } }
    ]);
});
test('legacy membership and archived IDs migrate once without group writes', async () => {
    delete local.spaceModelVersion;
    local.spaces = [space(42, [1])]; local.spaces[0].name = 'Work';
    local.archivedTabs = [{ url: 'https://archive.test', spaceId: 42 }];
    tabs[0].groupId = 42;
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    assert.equal(typeof local.spaces[0].id, 'string');
    assert.equal(local.archivedTabs[0].spaceId, local.spaces[0].id);
    assert.equal(ownerOf(local.spaces, 1).id, local.spaces[0].id);
    assert.deepEqual(mutations, []);
});
test('optional import copies groups without changing them', async () => {
    groups = [{ id: 42, title: 'Imported', color: 'green', windowId: 1 }]; tabs[1].groupId = 42;
    const store = new SpaceStore(); await store.dispatch({ action: 'import', windowId: 1 });
    assert.equal(ownerOf(local.spaces, 2).name, 'Imported');
    assert.equal(local.tabGroupImportDismissed, true);
    assert.deepEqual(mutations, []);
});
test('late restored URL is assigned after an initially blank tab resolves', async () => {
    session.spaceSession = false;
    local.spaceTabSnapshot = [{ spaceId: 'b', section: 'temporaryTabs', order: 0, url: 'https://late.test/' }];
    tabs = [{ id: 10, windowId: 1 }];
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    tabs[0].url = 'https://late.test/';
    await store.run(async () => { store.track(tabs[0]); await store.persist(); });
    assert.equal(ownerOf(local.spaces, 10).id, 'b');
});
test('native pinning removes a space binding even when the sidebar is closed', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    tabs[0].pinned = true;
    await store.run(async () => { store.track(tabs[0]); await store.persist(); });
    assert.equal(ownerOf(local.spaces, 1), undefined);
    tabs[0].pinned = false;
    await store.run(async () => { store.track(tabs[0]); await store.persist(); });
    assert.equal(ownerOf(local.spaces, 1).id, 'a');
});
test('background event handlers track tab replacement and preserve window-close restore records', async () => {
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    tabs[0].id = 11;
    chrome.tabs.onReplaced.emit(11, 1); await store.run(() => {});
    assert.equal(ownerOf(local.spaces, 11).id, 'a');
    tabs = tabs.filter(t => t.id !== 11);
    chrome.tabs.onRemoved.emit(11, { isWindowClosing: true }); await store.run(() => {});
    assert.equal(local.spaces[0].temporaryTabs.length, 0);
    assert.equal(local.spaceTabSnapshot.find(t => t.url === 'https://one.test/').spaceId, 'a');
});
test('extension pages are removed when a blank helper tab finishes navigating', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    tabs[0].url = 'chrome-extension://arcify/options.html';
    await store.run(async () => { store.track(tabs[0]); await store.persist(); });
    assert.equal(ownerOf(local.spaces, 1), undefined);
});
test('startup launcher and pending launcher never enter spaces, snapshots or native groups', async () => {
    sync.syncTabGroups = true;
    tabs[0].url = 'chrome-extension://arcify/startup-launcher.html';
    tabs[1].pendingUrl = 'chrome-extension://arcify/startup-launcher.html?restored=1';
    tabs[1].url = 'about:blank';
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    assert.equal(ownerOf(local.spaces, 1), undefined);
    assert.equal(ownerOf(local.spaces, 2), undefined);
    assert.deepEqual(local.spaceTabSnapshot, []);
    await syncSpaceGroups(local.spaces);
    assert.deepEqual(mutations, []);
    tabs[1].pendingUrl = undefined;
    tabs[1].url = 'https://browsing.test/';
    await store.run(async () => { store.track(tabs[1]); await store.persist(); });
    assert.equal(ownerOf(local.spaces, 2)?.id, 'a', 'Normal navigation out of the launcher becomes a regular browsing tab');
});
test('migration recovers legacy groups whose IDs changed before the upgrade', async () => {
    delete local.spaceModelVersion;
    local.spaces = [space(42, [1])]; local.spaces[0].name = 'Work';
    local.spaces.push({ ...space(88, []), name: 'Home' });
    groups = [{ id: 77, title: 'Work', color: 'blue', windowId: 1 }, { id: 42, title: 'Unrelated', color: 'red', windowId: 1 }];
    tabs[0].groupId = 77;
    tabs[1].groupId = 42;
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    assert.equal(ownerOf(local.spaces, 1).name, 'Work');
    assert.equal(ownerOf(local.spaces, 2).name, 'Home');
    assert.deepEqual(mutations, []);
});
test('restart restores bookmark bindings even after navigation away from the pinned URL', async () => {
    session.spaceSession = false;
    local.pinnedTabStatesById = { 1: { bookmarkId: 'old-wrong' } };
    local.spaceTabSnapshot = [{ spaceId: 'b', section: 'spaceBookmarks', order: 0,
        url: 'https://navigated.test/', pinnedState: { bookmarkId: 'favorite', pinnedUrl: 'https://original.test/' } }];
    tabs = [{ id: 12, windowId: 1, url: 'https://navigated.test/' }];
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    assert.deepEqual(local.spaces[1].spaceBookmarks, [12]);
    assert.equal(local.pinnedTabStatesById[12].bookmarkId, 'favorite');
    assert.equal(local.pinnedTabStatesById[1], undefined);
});
test('ordinary new-tab pages use the selected space even with an incidental opener', async () => {
    const store = new SpaceStore();
    await store.dispatch({ action: 'activate', spaceId: 'b', windowId: 1 });
    const tab = { id: 3, windowId: 1, openerTabId: 1, url: 'chrome://newtab/' };
    tabs.push(tab);
    await store.run(async () => { store.track(tab); await store.persist(); });
    assert.equal(ownerOf(local.spaces, 3).id, 'b');
});
test('manual archive records the stored owner without a sidebar global', async () => {
    const removed = [];
    chrome.tabs.get = async id => ({ ...tabs.find(t => t.id === id), title: 'Archived example' });
    chrome.tabs.remove = async id => removed.push(id);
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    chrome.windows = { get: async id => ({ id, type: 'normal' }) };
    chrome.bookmarks.get = async id => [{ id, parentId: 'root' }];
    const listeners = []; chrome.runtime.id = 'arcify'; chrome.runtime.onMessage = { addListener(fn) { listeners.push(fn); } };
    registerArchiveMessages(store);
    chrome.runtime.sendMessage = message => message.type === 'spaceStore' ? Promise.resolve({ success: true, spaces: local.spaces })
        : new Promise(resolve => listeners[0](message, { id: 'arcify' }, resolve));
    await Utils.archiveTab(2);
    assert.equal(local.archivedTabs[0].spaceId, 'b');
    assert.equal(local.archivedTabs[0].url, 'https://two.test/');
    assert.deepEqual(removed, [2]);
});
test('explicit tab focus raises the window returned by Chrome', async () => {
    const actions = [];
    chrome.tabs.update = async (id, update) => { actions.push(['tab', id, update]); return { id, windowId: 22 }; };
    chrome.windows = { update: async (id, update) => actions.push(['window', id, update]) };
    await Utils.focusTab(2);
    assert.deepEqual(actions, [['tab', 2, { active: true }], ['window', 22, { focused: true }]]);
});
test('version-2 startup discovers Arcify bookmark spaces with group sync off', async () => {
    local.spaces = [];
    local.spaceRegistry = { project: { spaceUuid: 'saved-project', color: 'purple', bookmarkFolderId: 'project' } };
    const tree = { root: [{ id: 'project', title: 'Project' }, { id: 'loose', title: 'Not a space', url: 'https://loose.test/' }], project: [{ id: 'saved-link', title: 'Saved', url: 'https://saved.test/' }, { id: 'nested', title: 'Reading' }], nested: [] };
    chrome.bookmarks.getChildren = async id => structuredClone(tree[id] || []);
    const store = new SpaceStore();
    await store.dispatch({ action: 'get' });
    assert.equal(store.spaces.length, 1);
    assert.equal(store.spaces[0].id, 'saved-project');
    assert.equal(store.spaces[0].bookmarkFolderId, 'project');
    assert.equal(store.spaces[0].color, 'purple');
    await store.dispatch({ action: 'get' });
    assert.equal(store.spaces.length, 1);
    assert.deepEqual(mutations, []);
    assert.equal(tree.project[0].id, 'saved-link');
});
test('sidebar reads discover later bookmark folders and follow folder renames by ID', async () => {
    let folders = [{ id: 'a', title: 'Renamed' }, { id: 'b', title: 'b' }];
    chrome.bookmarks.getChildren = async id => id === 'root' ? structuredClone(folders) : [];
    const store = new SpaceStore();
    await store.dispatch({ action: 'get' });
    assert.equal(store.spaces.find(s => s.id === 'a').name, 'Renamed');
    folders.push({ id: 'later', title: 'Synced later' });
    await store.dispatch({ action: 'get' });
    assert.equal(store.spaces.length, 3);
    assert.equal(store.spaces[2].bookmarkFolderId, 'later');
    assert.deepEqual(mutations, []);
});

test('restart restores duplicate URLs in different windows with new IDs and reversed enumeration', async () => {
    tabs = [
        { id: 1, windowId: 1, index: 0, url: 'https://same.test/' },
        { id: 3, windowId: 1, index: 1, url: 'https://anchor-a.test/' },
        { id: 2, windowId: 2, index: 0, url: 'https://same.test/' },
        { id: 4, windowId: 2, index: 1, url: 'https://anchor-b.test/' }
    ];
    local.spaces = [space('a', [1, 3]), space('b', [4])];
    local.spaces[1].spaceBookmarks = [2];
    local.tabNameOverridesById = { 1: 'A duplicate', 2: 'B duplicate' };
    local.pinnedTabStatesById = { 2: { bookmarkId: 'b-favorite', pinnedUrl: 'https://same.test/' } };
    await new SpaceStore().dispatch({ action: 'get' });
    assert.notEqual(local.spaceTabSnapshot[0].windowKey, local.spaceTabSnapshot[2].windowKey);
    session = {}; chrome.storage.session = area(session);
    // Query order, window IDs, and tab IDs all change; tab-strip positions do not.
    tabs = [
        { id: 20, windowId: 22, index: 0, url: 'https://same.test/' },
        { id: 40, windowId: 22, index: 1, url: 'https://anchor-b.test/' },
        { id: 30, windowId: 11, index: 1, url: 'https://anchor-a.test/' },
        { id: 10, windowId: 11, index: 0, url: 'https://same.test/' }
    ];
    await new SpaceStore().dispatch({ action: 'get' });
    assert.equal(ownerOf(local.spaces, 10).id, 'a');
    assert.equal(ownerOf(local.spaces, 20).id, 'b');
    assert.deepEqual(local.spaces[1].spaceBookmarks, [20]);
    assert.equal(local.tabNameOverridesById[10], 'A duplicate');
    assert.equal(local.tabNameOverridesById[20], 'B duplicate');
    assert.equal(local.pinnedTabStatesById[20].bookmarkId, 'b-favorite');
});

test('same-window duplicate URLs recover by position rather than query order', async () => {
    tabs = [{ id: 1, windowId: 1, index: 0, url: 'https://same.test/' },
        { id: 2, windowId: 1, index: 1, url: 'https://same.test/' }];
    local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    await new SpaceStore().dispatch({ action: 'get' });
    session = {}; chrome.storage.session = area(session);
    tabs = [{ id: 20, windowId: 11, index: 1, url: 'https://same.test/' },
        { id: 10, windowId: 11, index: 0, url: 'https://same.test/' }];
    await new SpaceStore().dispatch({ action: 'get' });
    assert.equal(ownerOf(local.spaces, 10).id, 'a');
    assert.equal(ownerOf(local.spaces, 20).id, 'b');
    assert.deepEqual(local.tabNameOverridesById, { 10: 'First', 20: 'Second' });
});

// Snapshot capture excludes our startup pages, but retains absolute native strip positions.
for (const [kind, helper, moved, recover] of [
    ['our launcher', { url: 'chrome-extension://arcify/startup-launcher.html?restored=1' }, false, true],
    ['pending navigation to our prompt', { url: 'about:blank', pendingUrl: 'chrome-extension://arcify/startup-prompt.html' }, false, true],
    ['another extension’s lookalike', { url: 'chrome-extension://unrelated/startup-launcher.html' }, false, false],
    ['an extra ordinary tab', { url: 'https://example.test/new' }, false, false],
    ['our launcher with shifted native positions', { url: 'chrome-extension://arcify/startup-launcher.html' }, true, false],
]) test(`same-window duplicate recovery with ${kind} respects the captured cohort`, async () => {
    const duplicate = 'https://example.test/same';
    tabs = [1, 2].map((id, index) => ({ id, windowId: 1, index, url: duplicate }));
    local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    await new SpaceStore().dispatch({ action: 'get' });
    session = {}; chrome.storage.session = area(session);
    tabs = [
        { id: 20, windowId: 11, index: moved ? 2 : 1, url: duplicate },
        { id: 90, windowId: 11, index: moved ? 0 : 2, ...helper },
        { id: 10, windowId: 11, index: moved ? 1 : 0, url: duplicate },
    ];
    const store = new SpaceStore();
    await store.dispatch({ action: 'get' });
    assert.deepEqual(local.tabNameOverridesById, recover ? { 10: 'First', 20: 'Second' } : {});
    assert.equal(store.restoreQueue.filter(record => record.url === duplicate).length, recover ? 0 : 2);
    if (recover) {
        assert.equal(ownerOf(local.spaces, 10)?.id, 'a');
        assert.equal(ownerOf(local.spaces, 20)?.id, 'b');
        assert.equal(ownerOf(local.spaces, 90), undefined);
    }
});

test('a startup helper alone cannot distinguish two equal live windows on restore', async () => {
    const duplicate = 'https://example.test/same';
    tabs = [1, 2].map((id, index) => ({ id, windowId: 1, index, url: duplicate }));
    local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    await new SpaceStore().dispatch({ action: 'get' });
    session = {}; chrome.storage.session = area(session);
    tabs = [
        { id: 10, windowId: 11, index: 0, url: duplicate },
        { id: 20, windowId: 11, index: 1, url: duplicate },
        { id: 90, windowId: 11, index: 2, url: chrome.runtime.getURL('startup-launcher.html') },
        { id: 30, windowId: 22, index: 0, url: duplicate },
        { id: 40, windowId: 22, index: 1, url: duplicate },
    ];
    const store = new SpaceStore();
    await store.dispatch({ action: 'get' });
    assert.deepEqual(local.tabNameOverridesById, {});
    assert.equal(store.restoreWindowKeys.size, 0);
    assert.equal(store.restoreQueue.filter(record => record.url === duplicate).length, 2);
});

test('identical windows retain ambiguous recovery metadata without assigning it arbitrarily', async () => {
    tabs = [{ id: 1, windowId: 1, index: 0, url: 'https://same.test/' },
        { id: 2, windowId: 2, index: 0, url: 'https://same.test/' }];
    local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    await new SpaceStore().dispatch({ action: 'get' });
    const saved = structuredClone(local.spaceTabSnapshot);
    session = {}; chrome.storage.session = area(session);
    tabs = [{ id: 20, windowId: 22, index: 0, url: 'https://same.test/' },
        { id: 10, windowId: 11, index: 0, url: 'https://same.test/' }];
    await new SpaceStore().dispatch({ action: 'get' });
    assert.deepEqual(local.tabNameOverridesById, {});
    assert.deepEqual(local.spaceTabSnapshot, saved);
    // A worker suspension/restart must not turn provisional assignments into certainty.
    await new SpaceStore().dispatch({ action: 'get' });
    assert.deepEqual(local.tabNameOverridesById, {});
    assert.deepEqual(local.spaceTabSnapshot, saved);
});

test('legacy ambiguous duplicate URLs do not consume the first restore record', async () => {
    session.spaceSession = false;
    local.spaceTabSnapshot = ['a', 'b'].map(spaceId => ({ spaceId, section: 'temporaryTabs',
        order: 0, url: 'https://same.test/', nameOverride: spaceId }));
    tabs = [{ id: 10, windowId: 1, index: 0, url: 'https://same.test/' },
        { id: 20, windowId: 2, index: 0, url: 'https://same.test/' }];
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    assert.equal(store.restoreQueue.length, 2);
    assert.deepEqual(local.tabNameOverridesById, {});
});

test('late window anchors recover duplicate metadata after a worker restart', async () => {
    tabs = [{ id: 1, windowId: 1, index: 0, url: 'https://same.test/' },
        { id: 3, windowId: 1, index: 1, url: 'https://anchor-a.test/' },
        { id: 2, windowId: 2, index: 0, url: 'https://same.test/' },
        { id: 4, windowId: 2, index: 1, url: 'https://anchor-b.test/' }];
    local.spaces = [space('a', [1, 3]), space('b', [2, 4])];
    local.tabNameOverridesById = { 1: 'A', 2: 'B' };
    await new SpaceStore().dispatch({ action: 'get' });
    session = {}; chrome.storage.session = area(session);
    tabs = [{ id: 20, windowId: 22, index: 0, url: 'https://same.test/' },
        { id: 10, windowId: 11, index: 0, url: 'https://same.test/' },
        { id: 30, windowId: 11, index: 1 }, { id: 40, windowId: 22, index: 1 }];
    await new SpaceStore().dispatch({ action: 'get' });
    assert.deepEqual(local.tabNameOverridesById, {});
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    tabs[2].url = 'https://anchor-a.test/'; tabs[3].url = 'https://anchor-b.test/';
    await store.run(async () => { store.track(tabs[2]); store.track(tabs[3]); await store.persist(); });
    assert.equal(ownerOf(local.spaces, 10).id, 'a');
    assert.equal(ownerOf(local.spaces, 20).id, 'b');
    assert.deepEqual(local.tabNameOverridesById, { 10: 'A', 20: 'B' });
    assert.equal(store.restoreQueue.length, 0);
});

test('closing and reopening a window retains duplicate URL positions and metadata', async () => {
    tabs = [{ id: 1, windowId: 1, index: 0, url: 'https://same.test/' },
        { id: 2, windowId: 1, index: 1, url: 'https://same.test/' }];
    local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    tabs = tabs.filter(t => t.id !== 1);
    chrome.tabs.onRemoved.emit(1, { isWindowClosing: true }); await store.run(() => {});
    tabs = [];
    chrome.tabs.onRemoved.emit(2, { isWindowClosing: true }); await store.run(() => {});
    assert.equal(local.spaceWindowSnapshot[0].tabs.length, 2);
    tabs = [{ id: 20, windowId: 11, index: 1, url: 'https://same.test/' },
        { id: 10, windowId: 11, index: 0, url: 'https://same.test/' }];
    await new SpaceStore().dispatch({ action: 'get' });
    assert.equal(ownerOf(local.spaces, 10).id, 'a');
    assert.equal(ownerOf(local.spaces, 20).id, 'b');
    assert.equal(local.tabNameOverridesById[10], 'First');
    assert.equal(local.tabNameOverridesById[20], 'Second');
});

test('recovery mappings do not reserve a closed window forever on repeated reopen', async () => {
    tabs = [{ id: 1, windowId: 1, index: 0, url: 'https://same.test/' },
        { id: 2, windowId: 1, index: 1, url: 'https://same.test/' }];
    local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    for (const [first, second, windowId] of [[10, 20, 11], [100, 200, 22]]) {
        const closedIds = tabs.map(t => t.id);
        tabs = [];
        for (const id of closedIds) chrome.tabs.onRemoved.emit(id, { isWindowClosing: true });
        await store.run(() => {});
        tabs = [{ id: second, windowId, index: 1, url: 'https://same.test/' },
            { id: first, windowId, index: 0, url: 'https://same.test/' }];
        for (const tab of tabs) chrome.tabs.onCreated.emit(tab);
        await store.run(() => {});
        assert.equal(ownerOf(local.spaces, first).id, 'a');
        assert.equal(ownerOf(local.spaces, second).id, 'b');
        assert.equal(local.tabNameOverridesById[first], 'First');
        assert.equal(local.tabNameOverridesById[second], 'Second');
        assert.equal(store.restoreQueue.length, 0);
    }
});

test('native tab moves refresh duplicate restoration positions without changing space order', async () => {
    tabs = [{ id: 1, windowId: 1, index: 0, url: 'https://same.test/' },
        { id: 2, windowId: 1, index: 1, url: 'https://same.test/' }];
    local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    tabs[0].index = 1; tabs[1].index = 0;
    chrome.tabs.onMoved.emit(1, { windowId: 1, fromIndex: 0, toIndex: 1 });
    await new Promise(resolve => setTimeout(resolve, 250));
    await store.run(() => {});
    assert.equal(local.spaceTabSnapshot.find(t => t.tabId === 1).tabIndex, 1);
    assert.equal(ownerOf(local.spaces, 1).id, 'a');
    session = {}; chrome.storage.session = area(session);
    tabs = [{ id: 20, windowId: 11, index: 0, url: 'https://same.test/' },
        { id: 10, windowId: 11, index: 1, url: 'https://same.test/' }];
    await new SpaceStore().dispatch({ action: 'get' });
    assert.equal(ownerOf(local.spaces, 10).id, 'a');
    assert.equal(ownerOf(local.spaces, 20).id, 'b');
    assert.deepEqual(local.tabNameOverridesById, { 10: 'First', 20: 'Second' });
});

test('native-group imports, explicit assignment and stale patches cannot persist launcher membership', async () => {
    tabs[0].url = chrome.runtime.getURL('startup-launcher.html');
    tabs[0].groupId = 99;
    groups.push({ id: 99, windowId: 1, title: 'Imported', color: 'blue' });
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    await store.dispatch({ action: 'import', windowId: 1 });
    assert.equal(ownerOf(local.spaces, 1), undefined);
    await store.dispatch({ action: 'assign', tabId: 1, spaceId: 'a', pinned: true });
    assert.equal(ownerOf(local.spaces, 1), undefined);
    const before = structuredClone(store.spaces);
    const after = structuredClone(before);
    after[0].temporaryTabs.push(1);
    await store.dispatch({ action: 'patch', before, after });
    assert.equal(ownerOf(local.spaces, 1), undefined);
    assert.equal(local.spaceTabSnapshot.some(tab => tab.tabId === 1), false);
    assert.equal(JSON.stringify(local.spaceWindowSnapshot).includes('startup-launcher.html'), false);
});

const order = list => list.map(space => space.id);
test('first imported folder discovery preserves Chrome order and existing order is never silently reseeded', async () => {
    let folders = ['Personal', 'GenAI', 'Finance'].map(title => ({ id: title, title }));
    chrome.bookmarks.getChildren = async id => id === 'root' ? structuredClone(folders) : [];
    local.spaces = []; tabs = [];
    const seeded = await new SpaceStore().dispatch({ action: 'get' });
    assert.deepEqual(seeded.map(space => space.name), ['Personal', 'GenAI', 'Finance']);
    const byName = new Map(seeded.map(space => [space.name, space]));
    local.spaces = ['GenAI', 'Finance'].map(name => byName.get(name));
    const discovered = await new SpaceStore().dispatch({ action: 'get' });
    assert.deepEqual(discovered.map(space => space.name), ['GenAI', 'Finance', 'Personal']);
    assert.equal(discovered[2].id, byName.get('Personal').id);
});

test('explicit ID-relative reorder persists across worker and browser reload, folder sync and renames', async () => {
    let folders = [{ id: 'a', title: 'Personal' }, { id: 'b', title: 'GenAI' }, { id: 'c', title: 'Finance' }];
    chrome.bookmarks.getChildren = async id => id === 'root' ? structuredClone(folders) : [];
    local.spaces.push(space('c'));
    session.activeSpaces = { 1: 'a', 2: 'b' };
    const store = new SpaceStore();
    const original = await store.dispatch({ action: 'get' });
    await store.dispatch({ action: 'reorder', spaceId: 'c', anchorSpaceId: 'a', position: 'before' });
    assert.deepEqual(order(local.spaces), ['c', 'a', 'b']);
    assert.deepEqual(session.activeSpaces, { 1: 'a', 2: 'b' });
    for (const saved of local.spaces) assert.deepEqual(saved, original.find(space => space.id === saved.id));
    assert.deepEqual(order(await new SpaceStore().dispatch({ action: 'get' })), ['c', 'a', 'b']);
    // Changed bookmark order/rename is not a second ordering database.
    folders.reverse(); folders.find(folder => folder.id === 'a').title = 'Renamed';
    folders.unshift({ id: 'new', title: 'New' });
    const synced = await store.dispatch({ action: 'get' });
    assert.deepEqual(order(synced).slice(0, 3), ['c', 'a', 'b']);
    assert.equal(synced.at(-1).bookmarkFolderId, 'new');
    assert.equal(synced.find(space => space.id === 'a').name, 'Renamed');
    const expected = order(synced);
    session = {}; chrome.storage.session = area(session);
    assert.deepEqual(order(await new SpaceStore().dispatch({ action: 'get' })), expected);
    assert.deepEqual(mutations, []);
});

test('multiwindow relative moves apply to latest order and retain concurrent membership and new spaces', async () => {
    local.spaces.push(space('c'));
    const store = new SpaceStore(); const before = await store.dispatch({ action: 'get' });
    await store.dispatch({ action: 'reorder', spaceId: 'c', anchorSpaceId: 'a', position: 'before' });
    const added = structuredClone(before); added.push(space('d')); added[0].temporaryTabs.push(3);
    tabs.push({ id: 3, windowId: 2, url: 'https://three.test/' });
    await store.dispatch({ action: 'patch', before, after: added });
    assert.deepEqual(order(local.spaces), ['c', 'a', 'b', 'd']);
    await store.dispatch({ action: 'reorder', spaceId: 'a', anchorSpaceId: 'b', position: 'after' });
    assert.deepEqual(order(local.spaces), ['c', 'b', 'a', 'd']);
    assert.deepEqual(local.spaces.find(space => space.id === 'a').temporaryTabs, [1, 3]);
    const removed = before.filter(space => space.id !== 'b');
    await store.dispatch({ action: 'patch', before, after: removed });
    assert.deepEqual(order(local.spaces), ['c', 'a', 'd']);
});

test('stale unrelated edits and deletion cannot restore a previous space order or resurrect deleted spaces', () => {
    const before = ['a', 'b', 'c'].map(id => space(id));
    const current = [before[2], before[0], before[1], space('new')];
    const renamed = structuredClone(before); renamed[0].name = 'Rename';
    assert.deepEqual(order(applySpacePatch(current, before, renamed)), ['c', 'a', 'b', 'new']);
    assert.deepEqual(order(applySpacePatch(current, before, renamed.filter(space => space.id !== 'b'))), ['c', 'a', 'new']);
    const newAfter = [...before, space('added')];
    assert.deepEqual(order(applySpacePatch(current.filter(space => space.id !== 'b'), before, newAfter)), ['c', 'a', 'new', 'added']);
    // Generic full-array patches cannot undo order either; only reorder owns it.
    assert.deepEqual(order(applySpacePatch([before[0], space('new'), before[1], before[2]], before, [before[2], before[0], before[1]])), ['a', 'new', 'b', 'c']);
});

test('invalid or stale relative moves reject without writes; source self-drop leaves state intact', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    const baseline = structuredClone(local);
    for (const payload of [
        { spaceId: 'a', anchorSpaceId: 'missing', position: 'before' },
        { spaceId: 'missing', anchorSpaceId: 'a', position: 'after' },
        { spaceId: 'a', anchorSpaceId: 'b', position: 'invalid' }
    ]) {
        await assert.rejects(store.dispatch({ action: 'reorder', ...payload }));
        assert.deepEqual(local, baseline);
    }
    await store.dispatch({ action: 'reorder', spaceId: 'a', anchorSpaceId: 'a', position: 'before' });
    assert.deepEqual(local.spaces, baseline.spaces);
});

test('queued Space basics preserve stable identity, order, ownership and active selection through metadata edits', async () => {
    const folders = [ { id: 'a', title: 'Same name', parentId: 'root' }, { id: 'b', title: 'Same name', parentId: 'root' } ];
    chrome.bookmarks.getChildren = async id => id === 'root' ? structuredClone(folders) : [];
    chrome.bookmarks.get = async id => structuredClone(folders.filter(folder => folder.id === id));
    chrome.bookmarks.update = async (id, attrs) => { mutations.push(['bookmark-update', id, attrs]); Object.assign(folders.find(folder => folder.id === id), attrs); };
    session.activeSpaces = { 1: 'a', 2: 'a' };
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    const stale = structuredClone(store.spaces);
    await store.dispatch({ action: 'metadata', spaceId: 'b', changes: { name: ' Renamed ', color: 'cyan', icon: 'rocket' } });
    assert.equal(local.spaces[1].id, 'b'); assert.equal(local.spaces[1].name, 'Renamed');
    assert.equal(local.spaces[1].color, 'cyan'); assert.equal(local.spaces[1].icon, 'rocket');
    assert.deepEqual(local.spaces.map(space => space.id), ['a', 'b']);
    assert.deepEqual(session.activeSpaces, { 1: 'a', 2: 'a' });
    assert.deepEqual(local.spaces.map(space => space.temporaryTabs), [[1], [2]]);
    assert.equal(local.spaceRegistry.b.spaceUuid, 'b'); assert.equal(local.spaceRegistry.b.icon, 'rocket');
    assert.deepEqual(mutations, [['bookmark-update', 'b', { title: 'Renamed' }]]);
    const after = structuredClone(stale); after[0].color = 'green';
    await store.dispatch({ action: 'patch', before: stale, after });
    assert.equal(local.spaces[1].icon, 'rocket'); assert.equal(local.spaces[1].name, 'Renamed');
    const restarted = new SpaceStore(); await restarted.dispatch({ action: 'get' });
    assert.equal(restarted.spaces[1].icon, 'rocket');
    local.spaces = []; session.spaceSession = false; tabs = [];
    const recovered = new SpaceStore(); await recovered.dispatch({ action: 'get' });
    assert.equal(recovered.spaces[1].id, 'b'); assert.equal(recovered.spaces[1].icon, 'rocket'); assert.equal(recovered.spaces[1].color, 'cyan');
    await recovered.dispatch({ action: 'metadata', spaceId: 'b', changes: { icon: null } });
    local.spaces = []; session.spaceSession = false;
    const reset = new SpaceStore(); await reset.dispatch({ action: 'get' });
    assert.equal(reset.spaces[1].icon, undefined); assert.equal(local.spaceRegistry.b.icon, null);
});

test('Space metadata rejects unsupported IDs, values and vanished backing folders before writing', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    chrome.bookmarks.get = async id => [{ id, title: id, parentId: 'root' }];
    chrome.bookmarks.update = async (...args) => mutations.push(args);
    for (const changes of [{ icon: '<img src=x>' }, { color: 'orange' }, { name: ' ' }, { name: 'a'.repeat(257) }, { bookmarkFolderId: 'other' }]) {
        await assert.rejects(store.dispatch({ action: 'metadata', spaceId: 'b', changes }));
    }
    await assert.rejects(store.dispatch({ action: 'metadata', spaceId: 'deleted', changes: { icon: 'star' } }), /no longer exists/);
    chrome.bookmarks.get = async () => [];
    await assert.rejects(store.dispatch({ action: 'metadata', spaceId: 'b', changes: { icon: 'star' } }), /unavailable/);
    assert.deepEqual(mutations, []); assert.equal(local.spaces[1].icon, undefined);
});

test('New Folder uses the exact inactive Space root through existing folder policy with sync both on and off', async () => {
    chrome.bookmarks.get = async id => [{ id, title: 'Same name', parentId: 'root' }];
    chrome.bookmarks.create = async data => { mutations.push(data); return { ...data, id: 'new-folder' }; };
    session.activeSpaces = { 1: 'a' };
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    for (const syncTabGroups of [false, true]) {
        sync.syncTabGroups = syncTabGroups;
        await store.dispatch({ action: 'newFolder', spaceId: 'b', title: ' Reading ' });
    }
    assert.deepEqual(mutations.filter(item => item.parentId), [{ parentId: 'b', title: 'Reading' }, { parentId: 'b', title: 'Reading' }]);
    assert.deepEqual(session.activeSpaces, { 1: 'a' });
    await assert.rejects(store.dispatch({ action: 'newFolder', spaceId: 'removed', title: 'Reading' }), /no longer exists/);
    await assert.rejects(store.dispatch({ action: 'newFolder', spaceId: 'b', title: ' ' }), /folder name/);
});

test('Space deletion removes only its backing subtree and closes owned tabs in every window while global Favorites survive', async () => {
    tabs.push({ id: 3, windowId: 2, url: 'https://other-window.test/' }, { id: 4, windowId: 2, url: 'https://favorite.test/' });
    local.spaces[1].temporaryTabs.push(3, 4);
    local.persistentFavorites = [{ id: 'favorite', url: 'https://favorite.test/' }];
    const removed = [], trees = [];
    chrome.tabs.get = async id => structuredClone(tabs.find(tab => tab.id === id));
    chrome.tabs.remove = async id => { removed.push(id); tabs = tabs.filter(tab => tab.id !== id); };
    chrome.bookmarks.removeTree = async id => trees.push(id);
    chrome.bookmarks.get = async id => [{ id, parentId: 'root' }];
    const store = new SpaceStore();
    store.favoriteStore = { async initialize() {}, async reconcile() {}, noteSpaceExclusion() {}, ownsTab: tab => (typeof tab === 'number' ? tab : tab?.id) === 4 };
    await store.dispatch({ action: 'delete', spaceId: 'b' });
    assert.deepEqual(removed.sort(), [2, 3]); assert.deepEqual(trees, ['b']);
    assert.deepEqual(tabs.map(tab => tab.id), [1, 4]);
    assert.deepEqual(local.persistentFavorites, [{ id: 'favorite', url: 'https://favorite.test/' }]);
});

for (const boundary of ['initial', 'tab-read', 'native-read', 'after-close']) for (const change of ['moved', 'missing']) {
    test(`Space deletion rejects ${change} backing folder at ${boundary}`, async () => {
        const store = new SpaceStore(); await store.dispatch({ action: 'get' });
        const removed = [], trees = [];
        let reads = 0, invalid = boundary === 'initial';
        chrome.bookmarks.get = async id => {
            if (boundary === 'tab-read' && ++reads === 2) invalid = true;
            return invalid ? change === 'missing' ? [] : [{ id, parentId: 'outside' }] : [{ id, parentId: 'root' }];
        };
        chrome.tabs.get = async id => { if (boundary === 'native-read') { invalid = true; chrome.bookmarks.onMoved.emit('b'); } return structuredClone(tabs.find(tab => tab.id === id)); };
        chrome.tabs.remove = async id => { removed.push(id); invalid = true; };
        chrome.bookmarks.removeTree = async id => trees.push(id);
        await assert.rejects(store.dispatch({ action: 'delete', spaceId: 'b' }), /unavailable|no longer inside|context changed/);
        assert.deepEqual(trees, []);
        assert.deepEqual(removed, boundary === 'after-close' ? [2] : []);
        assert(store.spaces.some(space => space.id === 'b'));
    });
}

for (const change of ['pinned', 'moved']) test(`Space deletion reads native ${change} state after final bookmark validation`, async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    const removed = []; let reads = 0;
    chrome.bookmarks.get = async id => {
        if (++reads === 2) {
            if (change === 'pinned') tabs[1].pinned = true;
            else tabs[1].windowId = 2;
        }
        return [{ id, parentId: 'root' }];
    };
    chrome.tabs.get = async id => structuredClone(tabs.find(tab => tab.id === id));
    chrome.tabs.remove = async id => removed.push(id);
    chrome.bookmarks.removeTree = async () => {};
    await store.dispatch({ action: 'delete', spaceId: 'b' });
    assert.deepEqual(removed, []);
    for (const event of [chrome.bookmarks.onMoved, chrome.bookmarks.onRemoved, chrome.bookmarks.onChanged]) assert.equal(event.listeners.length, 0);
});

test('registry icon recovery never copies metadata from a different UUID and metadata writes reject that mismatch', async () => {
    local.spaceRegistry = { b: { spaceUuid: 'different-space', bookmarkFolderId: 'b', icon: 'heart', color: 'pink' } };
    chrome.bookmarks.getChildren = async id => id === 'root' ? [{ id: 'a', title: 'a' }, { id: 'b', title: 'b' }] : [];
    chrome.bookmarks.get = async id => [{ id, title: id, parentId: 'root' }];
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    assert.equal(store.spaces[1].icon, undefined); assert.equal(store.spaces[1].color, 'blue');
    await assert.rejects(store.dispatch({ action: 'metadata', spaceId: 'b', changes: { icon: 'rocket' } }), /identity has changed/);
    assert.equal(local.spaceRegistry.b.icon, 'heart'); assert.equal(local.spaces[1].icon, undefined);
});

test('successful New Folder does not run unrelated persistence that could turn a committed create into a retry', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    chrome.bookmarks.get = async id => [{ id, title: id, parentId: 'root' }];
    const created = [];
    chrome.bookmarks.create = async data => { created.push(data); return { ...data, id: 'new' }; };
    store.persist = async () => { throw new Error('Unrelated Space storage unavailable'); };
    const result = await store.dispatch({ action: 'newFolder', spaceId: 'b', title: 'Created once' });
    assert.deepEqual(created, [{ parentId: 'b', title: 'Created once' }]);
    assert.deepEqual(result.map(space => space.id), ['a', 'b']);
});

test('Space rename and folder creation retain the existing backing-root boundary after a folder is moved outside Arcify', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    chrome.bookmarks.get = async id => [{ id, title: id, parentId: 'outside' }];
    chrome.bookmarks.update = async (...args) => mutations.push(args);
    chrome.bookmarks.create = async (...args) => mutations.push(args);
    await assert.rejects(store.dispatch({ action: 'metadata', spaceId: 'b', changes: { name: 'Must not rename' } }), /no longer inside the Arcify/);
    await assert.rejects(store.dispatch({ action: 'newFolder', spaceId: 'b', title: 'Must not create' }), /no longer inside the Arcify/);
    assert.deepEqual(mutations, []);
});

test('explicit split preparation can persist canonical state without triggering native group projection', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    sync.syncTabGroups = true;
    store.spaces[0].name = 'Canonical update';
    await store.persist({ skipGroupSync: true });
    assert.equal(local.spaces[0].name, 'Canonical update'); assert.deepEqual(mutations, []);
    await store.persist(); assert(mutations.some(([kind]) => kind === 'group'));
});

test('native split updates resume deferred projection through the existing debounced event path', async () => {
    tabs[0].splitViewId = tabs[1].splitViewId = 0;
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    sync.syncTabGroups = true;
    await store.persist(); assert.deepEqual(mutations, []);
    tabs[0].splitViewId = tabs[1].splitViewId = -1;
    chrome.tabs.onUpdated.emit(1, { splitViewId: -1 }, tabs[0]);
    await new Promise(resolve => setTimeout(resolve, 230)); await store.run(() => {});
    assert(mutations.some(([kind]) => kind === 'group')); assert.deepEqual(session.spaceGroupSplitDeferrals, []);
});

for (const openerTabId of [1, 2]) test(`browser child from split pane ${openerTabId} inserts after exact current pair`, async () => {
    local.spaces = [space('a', [1, 2, 4])];
    tabs.push({ id: 4, windowId: 1, url: 'https://tail.test/', index: 2, groupId: -1 });
    tabs[0].index = 0; tabs[1].index = 1;
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    // Intentionally stale cache: the event must consult current native metadata.
    store.liveTabs = new Map(tabs.map(tab => [tab.id, structuredClone(tab)]));
    tabs[0].splitViewId = tabs[1].splitViewId = 77;
    const child = { id: 3, windowId: 1, openerTabId, url: 'https://child.test/', index: 3, groupId: -1 };
    tabs.push(child); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    assert.deepEqual(store.spaces[0].temporaryTabs, [3, 1, 2, 4]);
    assert.equal(tabs[0].splitViewId, 77); assert.equal(tabs[1].splitViewId, 77); assert.deepEqual(mutations, []);
});

for (const uncertain of ['missing-peer', 'native-gap', 'group-mismatch']) test(`uncertain split opener ${uncertain} appends without native repair`, async () => {
    local.spaces = [space('a', [1, 2, 4])];
    tabs.push({ id: 4, windowId: 1, url: 'https://tail.test/', index: 2, groupId: -1 });
    tabs[0].index = 0; tabs[1].index = 1;
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    tabs[0].splitViewId = tabs[1].splitViewId = 77;
    if (uncertain === 'missing-peer') tabs[1].splitViewId = -1;
    if (uncertain === 'native-gap') tabs[1].index = 3;
    if (uncertain === 'group-mismatch') tabs[1].groupId = 5;
    const child = { id: 3, windowId: 1, openerTabId: 1, url: 'https://child.test/', index: 4, groupId: -1 };
    tabs.push(child); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    assert.deepEqual(store.spaces[0].temporaryTabs, [1, 2, 4, 3]); assert.deepEqual(mutations, []);
});

test('ordinary native opener child inserts directly below its visible source', async () => {
    local.spaces = [space('a', [1, 2])];
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    const child = { id: 3, windowId: 1, openerTabId: 1, url: 'https://child.test/', groupId: -1 };
    tabs.push(child); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    assert.deepEqual(store.spaces[0].temporaryTabs, [3, 1, 2]); assert.deepEqual(mutations, []);
});

const visibleToday = (store, id = 'a') => {
    const ids = [...store.spaces.find(space => space.id === id).temporaryTabs];
    return store.todayOrderInverted ? ids.reverse() : ids;
};
for (const observed of [false, true]) for (const inverted of [false, true]) for (const top of [false, true]) test(`new Today insertion is prospective and visible-order aware observed=${observed} inverted=${inverted} top=${top}`, async () => {
    sync.invertTabOrder = inverted; sync.todayNewTabsAtTop = top;
    local.spaces = [space('a', [1, 2])];
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    assert.deepEqual(store.spaces[0].temporaryTabs, [1, 2]);
    const oldVisible = visibleToday(store);
    // The legacy Pinned-only option no longer changes Today representation.
    sync.invertTabOrder = !inverted;
    const standalone = { id: 3, windowId: 1, url: 'https://new.test/' };
    if(observed) store.layoutObservedCreations.set(3,{windowId:1,worker:store.currentLayoutWorker,token:'observed-3'});
    tabs.push(standalone); chrome.tabs.onCreated.emit(standalone); await store.run(() => {});
    assert.deepEqual(visibleToday(store), top ? [3, ...oldVisible] : [...oldVisible, 3]);
    const child = { id: 4, windowId: 1, openerTabId: 1, url: 'https://child.test/' };
    if(observed) store.layoutObservedCreations.set(4,{windowId:1,worker:store.currentLayoutWorker,token:'observed-4'});
    tabs.push(child); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    const visible = visibleToday(store); assert.equal(visible[visible.indexOf(1) + 1], 4);
    const before = [...store.spaces[0].temporaryTabs];
    chrome.tabs.onUpdated.emit(4, { url: 'https://navigated.test/' }, { ...child, url: 'https://navigated.test/' });
    await store.run(() => {}); assert.deepEqual(store.spaces[0].temporaryTabs, before);
    const reload = new SpaceStore(); await reload.initialize();
    assert.deepEqual(visibleToday(reload), visible);
});

for (const reason of ['other-window', 'saved-pin', 'native-pin', 'global', 'provisional', 'recovering', 'missing', 'ambiguous', 'incognito', 'blank-child']) test(`untrusted ${reason} opener uses standalone Today in the selected Space`, async () => {
    sync.invertTabOrder = false;
    session.activeSpaces = { 1: 'b' };
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    if (reason === 'other-window') tabs[0].windowId = 2;
    if (reason === 'saved-pin') { store.spaces[0].temporaryTabs = []; store.spaces[0].spaceBookmarks = [1]; }
    if (reason === 'native-pin') tabs[0].pinned = true;
    if (reason === 'global') store.isGlobalTab = value => (typeof value === 'object' ? value.id : value) === 1;
    if (reason === 'provisional') store.provisional.add(1);
    if (reason === 'recovering') store.recoveryCandidates.add(1);
    if (reason === 'missing') tabs.shift();
    if (reason === 'ambiguous') store.spaces[1].temporaryTabs.push(1);
    if (reason === 'incognito') tabs[0].incognito = true;
    const tab = { id: 3, windowId: 1, openerTabId: 1, url: reason === 'blank-child' ? 'about:blank' : 'https://one.test/' };
    tabs.push(tab); chrome.tabs.onCreated.emit(tab); await store.run(() => {});
    assert.equal(ownerOf(store.spaces, 3).id, 'b');
    assert.equal(visibleToday(store, 'b')[0], 3);
});

test('fresh same-window Today opener carries exact Space despite a different selected Space', async () => {
    sync.invertTabOrder = false; session.activeSpaces = { 1: 'b' };
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    const child = { id: 3, windowId: 1, openerTabId: 1, url: 'https://two.test/' };
    tabs.push(child); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    assert.deepEqual(store.spaces[0].temporaryTabs, [1, 3]); assert.deepEqual(store.spaces[1].temporaryTabs, [2]);
});

for (const inverted of [false, true]) test(`cold onCreated retains creation intent exactly once inverted=${inverted}`, async () => {
    sync.invertTabOrder = inverted; local.spaces = [space('a', [1, 2])];
    const child = { id: 3, windowId: 1, openerTabId: 1, url: 'https://child.test/' };
    tabs.unshift(child);
    const store = new SpaceStore(); store.install(); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    const visible = visibleToday(store); assert.equal(visible[visible.indexOf(1) + 1], 3);
    assert.equal(visible.filter(id => id === 3).length, 1);
    assert.equal(store.pendingCreations.size, 0);
});

test('cold onCreated never overrides a real restore record', async () => {
    sync.invertTabOrder = false; session.spaceSession = false;
    local.spaceTabSnapshot = [
        { spaceId: 'a', section: 'temporaryTabs', order: 0, url: 'https://one.test/' },
        { spaceId: 'a', section: 'temporaryTabs', order: 1, url: 'https://two.test/' }
    ];
    const store = new SpaceStore(); store.install(); chrome.tabs.onCreated.emit(tabs[1]); await store.run(() => {});
    assert.deepEqual(store.spaces[0].temporaryTabs, [1, 2]);
});

test('new placement never applies to ordinary adoption or re-tracking existing tabs', async () => {
    sync.invertTabOrder = false; local.spaces = [space('a', [1, 2])];
    const store = new SpaceStore(); await store.initialize();
    const adopted = { id: 3, windowId: 1, openerTabId: 1, url: 'https://adopted.test/' };
    tabs.push(adopted); store.track(adopted); await store.persist();
    assert.deepEqual(store.spaces[0].temporaryTabs, [1, 2, 3]);
    store.track({ ...tabs[1], openerTabId: 1 }, { nativeTabs: tabs, created: true });
    assert.deepEqual(store.spaces[0].temporaryTabs, [1, 2, 3]);
});

for (const inverted of [false, true]) test(`explicit new assignment is standalone while generic assignment retains existing behavior inverted=${inverted}`, async () => {
    sync.invertTabOrder = inverted; local.spaces = [space('a', [1, 2]), space('b')];
    const store = new SpaceStore(); await store.initialize();
    const tab = { id: 3, windowId: 1, openerTabId: 1, url: 'https://same.test/' }; tabs.push(tab);
    await store.dispatch({ action: 'assign', tabId: 3, spaceId: 'a', newTodayTab: true });
    assert.equal(visibleToday(store)[0], 3);
    await store.dispatch({ action: 'assign', tabId: 1, spaceId: 'b' });
    assert.deepEqual(store.spaces[1].temporaryTabs, [1]);
});

for (const inverted of [false, true]) for (const edit of ['new', 'manual']) test(`late restoration cannot undo ${edit} ordering across worker reload inverted=${inverted}`, async () => {
    sync.invertTabOrder = inverted; local.spaces = [space('a', [1, 2])];
    session.restoredTabRanks = [[1, 0], [2, 2]];
    session.spaceRestoreQueue = [{ spaceId: 'a', section: 'temporaryTabs', order: 1, url: 'https://late-order.test/' }];
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    if (edit === 'new') {
        const fresh = { id: 3, windowId: 1, url: 'https://fresh-order.test/' };
        tabs.push(fresh); chrome.tabs.onCreated.emit(fresh); await store.run(() => {});
    } else {
        const before = structuredClone(store.spaces), after = structuredClone(before);
        after[0].temporaryTabs.reverse(); await store.dispatch({ action: 'patch', before, after });
    }
    const intended = [...store.spaces[0].temporaryTabs];
    const reload = new SpaceStore(); await reload.initialize();
    const late = { id: 4, windowId: 1, url: 'https://late-order.test/' }; tabs.push(late);
    reload.track(late); await reload.persist();
    assert.deepEqual(reload.spaces[0].temporaryTabs.filter(id => id !== 4), intended);
    if (edit === 'new') assert.equal(visibleToday(reload)[0], 3);
    const again = new SpaceStore(); await again.initialize(); assert.deepEqual(again.spaces[0].temporaryTabs, reload.spaces[0].temporaryTabs);
});

test('an exact saved binding already written during pinning cannot supply Today opener scope or adjacency', async () => {
    sync.invertTabOrder = false; session.activeSpaces = { 1: 'b' };
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    local.pinnedTabStatesById = { 1: { bookmarkId: 'saved-in-flight', pinnedUrl: tabs[0].url } };
    const child = { id: 3, windowId: 1, openerTabId: 1, url: 'https://child.test/' };
    tabs.push(child); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    assert.deepEqual(store.spaces[1].temporaryTabs, [3, 2]);
});

for (const drift of ['setting', 'window', 'binding']) test(`cold creation rechecks ${drift} after initialization I/O`, async () => {
    sync.invertTabOrder = false; session.activeSpaces = { 1: 'b' };
    const child = { id: 3, windowId: 1, ...(drift !== 'setting' ? { openerTabId: 1 } : {}), url: 'https://cold.test/' };
    tabs.push(child);
    const store = new SpaceStore();
    store.discoverBookmarkSpaces = async () => {
        if (drift === 'setting') sync.todayNewTabsAtTop = false;
        if (drift === 'window') tabs[0].windowId = 2;
        if (drift === 'binding') local.pinnedTabStatesById = { 1: { bookmarkId: 'new-pin' } };
    };
    store.install(); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    assert.deepEqual(store.spaces[1].temporaryTabs, drift === 'setting' ? [2, 3] : [3, 2]);
});

for (const inverted of [false, true]) for (const top of [false, true]) test(`uncertain native split stays intact with standalone setting inverted=${inverted} top=${top}`, async () => {
    sync.invertTabOrder = inverted; sync.todayNewTabsAtTop = top; local.spaces = [space('a', [1, 2])];
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    tabs[0].splitViewId = tabs[1].splitViewId = 77; tabs[0].index = 0; tabs[1].index = 3;
    const child = { id: 3, windowId: 1, openerTabId: 1, url: 'https://child.test/', index: 4 };
    tabs.push(child); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    const visible = visibleToday(store);
    assert.equal(visible[top ? 0 : visible.length - 1], 3);
    assert.deepEqual(store.spaces[0].temporaryTabs.filter(id => id !== 3), [1, 2]);
    assert.deepEqual(mutations, []);
});

for (const inverted of [false, true]) test(`late other-window restore retains exact pending window scope and authored order inverted=${inverted}`, async () => {
    sync.invertTabOrder = inverted; tabs[0].index = 0; tabs[1].windowId = 2; tabs[1].index = 0;
    local.spaces = [space('a', [1, 2])];
    session.restoredTabRanks = [[1, 0], [2, 2]];
    session.spaceRestoreWindowKeys = [[2, 'second-window']];
    local.spaceWindowSnapshot = [{ key: 'second-window', tabs: [
        { index: 0, url: tabs[1].url }, { index: 1, url: 'https://late-window.test/' }
    ] }];
    session.spaceRestoreQueue = [{ tabId: 40, spaceId: 'a', section: 'temporaryTabs', order: 1,
        url: 'https://late-window.test/', windowKey: 'second-window', tabIndex: 1 }];
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    const fresh = { id: 3, windowId: 1, url: 'https://fresh-window.test/' };
    tabs.push(fresh); chrome.tabs.onCreated.emit(fresh); await store.run(() => {});
    const intended = [...store.spaces[0].temporaryTabs];
    const reload = new SpaceStore(); await reload.initialize();
    const late = { id: 4, windowId: 2, index: 1, url: 'https://late-window.test/' }; tabs.push(late);
    reload.track(late); await reload.persist();
    assert.deepEqual(reload.spaces[0].temporaryTabs.filter(id => id !== 4), intended);
    assert.equal(reload.restoreQueue.length, 0);
});

for (const inverted of [false, true]) for (const top of [false, true]) test(`cold pending creations follow event arrival rather than native enumeration inverted=${inverted} top=${top}`, async () => {
    sync.invertTabOrder = inverted; sync.todayNewTabsAtTop = top; local.spaces = [space('a', [1])];
    const first = { id: 3, windowId: 1, index: 1, url: 'https://created-first.test/' };
    const second = { id: 4, windowId: 1, index: 0, url: 'https://created-second.test/' };
    tabs = [second, first, tabs[0]];
    const store = new SpaceStore(); store.install();
    chrome.tabs.onCreated.emit(first); chrome.tabs.onCreated.emit(second); await store.run(() => {});
    assert.deepEqual(visibleToday(store), top ? [4, 3, 1] : [1, 3, 4]);
    assert.equal(store.pendingCreations.size, 0);
});

for (const lifecycle of ['removed', 'replaced']) test(`pending creation cleanup survives failed initialization when tab is ${lifecycle}`, async () => {
    const store = new SpaceStore(), error = new Error('Initialization unavailable');
    const logged = [], originalError = console.error;
    console.error = value => logged.push(value);
    try {
        store.initialize = async () => { throw error; };
        store.install();
        chrome.tabs.onCreated.emit({ id: 30, windowId: 1, url: 'https://pending.test/' });
        chrome.tabs.onCreated.emit({ id: 31, windowId: 1, url: 'https://unrelated.test/' });
        assert.deepEqual([...store.pendingCreations], [30, 31]);
        if (lifecycle === 'removed') chrome.tabs.onRemoved.emit(30, {});
        else chrome.tabs.onReplaced.emit(40, 30);
        assert.deepEqual([...store.pendingCreations], [31], 'exact cleanup happens before queued initialization');
        await store.chain;
        assert.deepEqual([...store.pendingCreations], [31]);
        assert.equal(store.pendingCreations.has(40), false, 'replacement does not acquire inferred creation intent');
        assert(logged.length > 0); assert(logged.every(value => value === error));
    } finally { console.error = originalError; }
});

for (const scenario of [
    { current: [4, 1, 2, 3], expected: [4, 3, 1, 2] },
    { current: [1, 2, 3, 4], expected: [3, 1, 2, 4] },
    { current: [8, 1, 9, 2, 10, 3, 11], expected: [8, 3, 9, 1, 10, 2, 11] },
    { current: [4, 1, 3], expected: [4, 3, 1] }
]) test(`stale Today pure reorder preserves uncaptured slots and current survivors ${scenario.current}`, () => {
    const before = [space('a', [1, 2, 3])], after = [space('a', [3, 1, 2])];
    const current = [space('a', scenario.current), space('b', scenario.current.includes(2) ? [] : [2])];
    const result = applySpacePatch(current, before, after);
    assert.deepEqual(result[0].temporaryTabs, scenario.expected);
    assert.deepEqual(result[1], current[1]); assert.deepEqual(current[0].temporaryTabs, scenario.current);
});

test('Today-only pure reorder branch leaves saved-pin and membership-changing merge behavior intact', () => {
    const before = [space('a', [1, 2, 3])], current = [space('a', [4, 1, 2, 3])];
    before[0].spaceBookmarks = [5, 6]; current[0].spaceBookmarks = [7, 5, 6];
    const after = structuredClone(before); after[0].temporaryTabs = [3, 1, 8]; after[0].spaceBookmarks = [6, 5];
    const result = applySpacePatch(current, before, after);
    assert.deepEqual(result[0].temporaryTabs, [3, 1, 8, 4]);
    assert.deepEqual(result[0].spaceBookmarks, [6, 5, 7]);
});

for (const inverted of [false, true]) test(`stale drag retains newly created top through rank rebase and late restore inverted=${inverted}`, async () => {
    sync.invertTabOrder = inverted; local.spaces = [space('a', [1, 2])];
    session.restoredTabRanks = [[1, 0], [2, 2]];
    session.spaceRestoreQueue = [{ spaceId: 'a', section: 'temporaryTabs', order: 1, url: 'https://pending-drag.test/' }];
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    const before = structuredClone(store.spaces), after = structuredClone(before); after[0].temporaryTabs.reverse();
    const fresh = { id: 3, windowId: 1, url: 'https://fresh-drag.test/' };
    tabs.push(fresh); chrome.tabs.onCreated.emit(fresh); await store.run(() => {});
    await store.dispatch({ action: 'patch', before, after });
    assert.deepEqual(store.spaces[0].temporaryTabs, inverted ? [2, 1, 3] : [3, 2, 1]);
    const intended = [...store.spaces[0].temporaryTabs], reload = new SpaceStore(); await reload.initialize();
    const late = { id: 4, windowId: 1, url: 'https://pending-drag.test/' }; tabs.push(late);
    reload.track(late); await reload.persist();
    assert.deepEqual(reload.spaces[0].temporaryTabs.filter(id => id !== 4), intended);
    assert.equal(visibleToday(reload)[0], 3);
});

for (const inverted of [false, true]) for (const top of [false, true]) for (const written of [false, true]) test(`cold creation retries retain exact placement inverted=${inverted} top=${top} uncertainWrite=${written}`, async () => {
    sync.invertTabOrder = inverted; sync.todayNewTabsAtTop = top; local.spaces = [space('a', [1])];
    tabs = [tabs[0], { id: 3, windowId: 1, url: 'https://cold-write.test/' }];
    const set = chrome.storage.local.set;
    let failed = false;
    chrome.storage.local.set = async values => {
        if (values.spaces && !failed) {
            failed = true;
            if (written) await set(values);
            throw new Error('One rejected initialization write');
        }
        return set(values);
    };
    const originalError = console.error; console.error = () => {};
    try {
        const store = new SpaceStore(); store.install(); chrome.tabs.onCreated.emit(tabs[1]);
        await store.chain; await store.dispatch({ action: 'get' });
        assert.deepEqual(visibleToday(store), top ? [3, 1] : [1, 3]);
        assert.equal(store.pendingCreations.size, 0);
        assert.equal(local.spaces[0].temporaryTabs.filter(id => id === 3).length, 1);
    } finally { console.error = originalError; }
});

for (const lifecycle of ['removed', 'replaced']) test(`cold write rejection cannot restore ${lifecycle} creation intent`, async () => {
    sync.invertTabOrder = false; local.spaces = [space('a', [1])];
    tabs = [tabs[0], { id: 3, windowId: 1, url: 'https://retired-intent.test/' }];
    const set = chrome.storage.local.set;
    let failed = false, store;
    chrome.storage.local.set = async values => {
        if (values.spaces && !failed) {
            failed = true;
            assert(store.pendingCreations.has(3), 'intent remains pending until the first write succeeds');
            tabs.splice(tabs.findIndex(tab => tab.id === 3), 1);
            if (lifecycle === 'removed') chrome.tabs.onRemoved.emit(3, {});
            else {
                tabs.push({ id: 4, windowId: 1, url: 'https://replacement.test/' });
                chrome.tabs.onReplaced.emit(4, 3);
            }
            assert.equal(store.pendingCreations.has(3), false);
            throw new Error('Rejected after lifecycle event');
        }
        return set(values);
    };
    const originalError = console.error; console.error = () => {};
    try {
        store = new SpaceStore(); store.install(); chrome.tabs.onCreated.emit(tabs[1]);
        await store.chain; await store.dispatch({ action: 'get' });
        assert.deepEqual(local.spaces[0].temporaryTabs, lifecycle === 'removed' ? [1] : [1, 4]);
        assert.equal(store.pendingCreations.size, 0);
    } finally { console.error = originalError; }
});

test('custom emoji metadata survives worker restart, stale patches, registry-only recovery and explicit clear', async () => {
    const folders = ['a', 'b'].map(id => ({ id, title: id, parentId: 'root' }));
    chrome.bookmarks.getChildren = async id => id === 'root' ? structuredClone(folders) : [];
    chrome.bookmarks.get = async id => structuredClone(folders.filter(folder => folder.id === id));
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    const before = structuredClone(store.spaces);
    for (const icon of ['👩🏽‍💻', '🇭🇰', '🏳️‍🌈', '👨🏿‍❤️‍💋‍👨🏻', '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}']) {
        await store.dispatch({ action: 'metadata', spaceId: 'b', changes: { icon } });
        assert.equal(local.spaces[1].icon, icon); assert.equal(local.spaceRegistry.b.icon, icon);
        assert.equal(local.spaceRegistry.b.spaceUuid, 'b');
    }
    const expected = store.spaces[1].icon;
    const after = structuredClone(before); after[0].color = 'green';
    await store.dispatch({ action: 'patch', before, after });
    assert.equal(local.spaces[1].icon, expected);
    const restarted = new SpaceStore(); await restarted.dispatch({ action: 'get' });
    assert.equal(restarted.spaces[1].icon, expected);
    local.spaces = []; session.spaceSession = false; tabs = [];
    const recovered = new SpaceStore(); await recovered.dispatch({ action: 'get' });
    assert.equal(recovered.spaces[1].icon, expected);
    await recovered.dispatch({ action: 'metadata', spaceId: 'b', changes: { icon: null } });
    assert.equal(local.spaces[1].icon, null); assert.equal(local.spaceRegistry.b.icon, null);
    local.spaces = []; session.spaceSession = false;
    const cleared = new SpaceStore(); await cleared.dispatch({ action: 'get' });
    assert.equal(cleared.spaces[1].icon, undefined); assert.equal(local.spaceRegistry.b.icon, null);
    assert.deepEqual(mutations, []);
});

test('metadata rejects malformed emoji before any write and cannot import emoji from the wrong UUID', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    chrome.bookmarks.get = async id => [{ id, title: id, parentId: 'root' }];
    const original = structuredClone(local);
    for (const icon of ['🧠⭐', '🇺', '👩‍', '🧠\n', 'text', '👩🏽‍💻<script>']) {
        await assert.rejects(store.dispatch({ action: 'metadata', spaceId: 'b', changes: { icon } }), /complete emoji/);
        assert.deepEqual(local, original);
    }
    local.spaceRegistry = { b: { spaceUuid: 'different', bookmarkFolderId: 'b', icon: '👩🏽‍💻' } };
    chrome.bookmarks.getChildren = async id => id === 'root' ? [{ id: 'a', title: 'a' }, { id: 'b', title: 'b' }] : [];
    const next = new SpaceStore(); await next.dispatch({ action: 'get' });
    assert.equal(next.spaces[1].icon, undefined);
    await assert.rejects(next.dispatch({ action: 'metadata', spaceId: 'b', changes: { icon: '🇭🇰' } }), /identity has changed/);
    assert.equal(local.spaceRegistry.b.icon, '👩🏽‍💻');
});

test('custom Space tint is UUID metadata across rename, stale patch, worker restart, folder discovery and clear', async () => {
    const folders = ['a', 'b'].map(id => ({ id, title: id, parentId: 'root' }));
    chrome.bookmarks.getChildren = async id => id === 'root' ? structuredClone(folders) : [];
    chrome.bookmarks.get = async id => structuredClone(folders.filter(folder => folder.id === id));
    chrome.bookmarks.update = async (id, changes) => Object.assign(folders.find(folder => folder.id === id), changes);
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    const before = structuredClone(store.spaces);
    await store.dispatch({ action: 'metadata', spaceId: 'b', changes: { customTint: '#Ff0088', icon: '👩🏽‍💻' } });
    assert.equal(local.spaces[1].customTint, '#ff0088'); assert.equal(local.spaces[1].color, 'blue');
    assert.equal(local.spaceRegistry.b.customTint, '#ff0088'); assert.equal(local.spaceRegistry.b.spaceUuid, 'b');
    await store.dispatch({ action: 'metadata', spaceId: 'b', changes: { name: 'Research' } });
    const after = structuredClone(before); after[0].color = 'green';
    await store.dispatch({ action: 'patch', before, after });
    assert.equal(local.spaces[1].customTint, '#ff0088'); assert.equal(local.spaces[1].name, 'Research');
    const restarted = new SpaceStore(); await restarted.dispatch({ action: 'get' });
    assert.equal(restarted.spaces[1].customTint, '#ff0088');
    // An older reader drops the unknown tint field; recover only this UUID's registry record.
    delete local.spaces[1].customTint;
    const olderReader = new SpaceStore(); await olderReader.dispatch({ action: 'get' });
    assert.equal(olderReader.spaces[1].customTint, '#ff0088');
    folders[1].title = 'Synced bookmark rename';
    await olderReader.run(async () => { await olderReader.discoverBookmarkSpaces(); await olderReader.persist(); });
    assert.equal(local.spaces[1].name, 'Synced bookmark rename'); assert.equal(local.spaces[1].customTint, '#ff0088');
    local.spaces = []; session.spaceSession = false; tabs = [];
    const recovered = new SpaceStore(); await recovered.dispatch({ action: 'get' });
    assert.equal(recovered.spaces[1].customTint, '#ff0088'); assert.equal(recovered.spaces[1].icon, '👩🏽‍💻');
    await recovered.dispatch({ action: 'metadata', spaceId: 'b', changes: { customTint: null } });
    assert.equal(local.spaces[1].customTint, null); assert.equal(local.spaceRegistry.b.customTint, null);
    local.spaces = []; session.spaceSession = false;
    const cleared = new SpaceStore(); await cleared.dispatch({ action: 'get' });
    assert.equal(cleared.spaces[1].customTint, undefined); assert.equal(cleared.spaces[1].color, 'blue');
    assert.deepEqual(mutations, []);
});

test('invalid custom tints reject before writes and wrong registry UUID never donates tint', async () => {
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    chrome.bookmarks.get = async id => [{ id, title: id, parentId: 'root' }];
    const original = structuredClone(local);
    for (const customTint of ['#fff', 'red', 'url(https://bad.test)', 'var(--blue)', '#ff0000; color:white', '#123456\n', 123456, {}, []]) {
        await assert.rejects(store.dispatch({ action: 'metadata', spaceId: 'b', changes: { customTint } }), /six-digit hex/);
        assert.deepEqual(local, original);
    }
    local.spaceRegistry = { b: { spaceUuid: 'wrong', bookmarkFolderId: 'b', color: 'pink', customTint: '#000000' } };
    chrome.bookmarks.getChildren = async id => id === 'root' ? [{ id: 'a', title: 'a' }, { id: 'b', title: 'b' }] : [];
    const next = new SpaceStore(); await next.dispatch({ action: 'get' });
    assert.equal(next.spaces[1].customTint, undefined); assert.equal(next.spaces[1].color, 'blue');
    await assert.rejects(next.dispatch({ action: 'metadata', spaceId: 'b', changes: { customTint: '#ffffff' } }), /identity has changed/);
    assert.equal(local.spaceRegistry.b.customTint, '#000000');
});

test('custom tint cannot widen native group colors or leak CSS from malformed imported metadata', async () => {
    local.spaces[0].customTint = '#ffffff'; local.spaces[1].customTint = 'url(https://bad.test)';
    local.spaces[1].color = '#123456'; sync.syncTabGroups = true;
    const store = new SpaceStore(); await store.dispatch({ action: 'get' });
    assert.equal(store.spaces[0].color, 'blue'); assert.equal(store.spaces[0].customTint, '#ffffff');
    assert.equal(store.spaces[1].color, 'grey'); assert.equal(store.spaces[1].customTint, null);
    const colors = mutations.filter(entry => entry[0] === 'update').map(entry => entry[2].color);
    assert.deepEqual(colors, ['blue', 'grey']);
    const before = structuredClone(store.spaces), after = structuredClone(before);
    after[0].customTint = 'url(https://bad.test)'; after[0].color = '#ff00ff';
    await store.dispatch({ action: 'patch', before, after });
    assert.equal(store.spaces[0].customTint, '#ffffff'); assert.equal(store.spaces[0].color, 'blue');
});

test('new legacy patch Spaces cannot bypass color validation through the initial clone', () => {
    const next = { ...space('new'), color: 'url(https://bad.test)', customTint: 'var(--bad)' };
    const result = applySpacePatch([], [], [next]);
    assert.equal(result[0].color, 'grey'); assert.equal(result[0].customTint, null);
    const valid = applySpacePatch([], [], [{ ...next, color: 'pink', customTint: '#FfAa00' }]);
    assert.equal(valid[0].color, 'pink'); assert.equal(valid[0].customTint, '#ffaa00');
});

for (const key of ['archivedTabs', 'archiveReopenClaims']) test(`malformed ${key} refuses archive operations without blocking unrelated Space initialization`, async () => {
    local[key] = { malformed: true };
    const store = new SpaceStore();
    await store.dispatch({ action: 'get' });
    assert.equal(store.spaces.length, 2); assert.deepEqual(local[key], { malformed: true });
    await assert.rejects(store.run(() => key === 'archivedTabs' ? store.archiveStore.listUnlocked() : store.archiveStore.claimsUnlocked()));
});

test('legacy archive Space-ID write failure cannot commit model v2 and retry preserves mapping', async () => {
    delete local.spaceModelVersion;
    local.spaces = [space(42, [1])]; local.spaces[0].name = 'Work';
    local.archivedTabs = [{ url: 'https://archive.test', spaceId: 42, archivedAt: 12, extra: 'keep' }];
    tabs[0].groupId = 42;
    const set = chrome.storage.local.set; let refuse = true;
    chrome.storage.local.set = async values => {
        if (refuse && values.archivedTabs?.some(entry => entry.spaceId !== 42)) throw new Error('Archive mapping write failed');
        return set(values);
    };
    const store = new SpaceStore();
    await assert.rejects(store.dispatch({ action: 'get' }), /Archive mapping write failed/);
    assert.equal(local.spaceModelVersion, undefined); assert.equal(local.spaces[0].id, 42); assert.equal(local.archivedTabs[0].spaceId, 42);
    const entryId = local.archivedTabs[0].entryId;
    refuse = false; await store.dispatch({ action: 'get' });
    assert.equal(local.spaceModelVersion, 2); assert.equal(local.archivedTabs[0].spaceId, local.spaces[0].id);
    assert.equal(local.archivedTabs[0].entryId, entryId); assert.equal(local.archivedTabs[0].extra, 'keep'); assert.equal(local.archivedTabs[0].archivedAt, 12);
});

// Recovery identity and live child placement have separate evidence requirements.
async function recoveringParentFixture() {
    sync.todayNewTabsAtTop = true;
    local.spaces = [space('a', [1, 2, 4]), space('b')];
    tabs.push({ id: 4, windowId: 1, url: 'https://tail.test/', index: 2, groupId: -1 });
    tabs[0].index = 0; tabs[1].index = 1;
    session.activeSpaces = { 1: 'a' };
    session.spaceRecoveryCandidates = [1];
    session.spaceRestoreQueue = ['historical-a', 'historical-b'].map((windowKey, order) => ({
        tabId: 90 + order, spaceId: 'a', section: 'temporaryTabs', order,
        url: tabs[0].url, windowKey, tabIndex: order
    }));
    const store = new SpaceStore(); store.install(); await store.run(() => {});
    assert(store.recoveryCandidates.has(1));
    return store;
}

for (const inverted of [false, true]) test(`recovery parent places pendingUrl child locally without adopting history inverted=${inverted}`, async () => {
    sync.invertTabOrder = inverted;
    const store = await recoveringParentFixture();
    const pendingIds = store.restoreQueue.map(record => record.tabId);
    const historical = store.restoreQueue.map(({ order, ...identity }) => identity);
    const child = { id: 3, windowId: 1, openerTabId: 1, pendingUrl: 'https://child.test/', groupId: -1 };
    tabs.push(child); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    const visible = visibleToday(store);
    assert.equal(visible[visible.indexOf(1) + 1], 3);
    assert.equal(ownerOf(store.spaces, 3).id, 'a');
    assert(store.recoveryCandidates.has(1)); assert(!store.recoveryCandidates.has(3));
    assert.deepEqual(store.restoreQueue.map(record => record.tabId), pendingIds);
    assert.deepEqual(store.restoreQueue.map(({ order, ...identity }) => identity), historical);
    assert(session.spaceRecoveryCandidates.includes(1));
    assert.equal(store.restoreWindowKeys.size, 0);
    assert.equal(local.pinnedTabStatesById, undefined);
    // Manual order wins over every later navigation, and a worker reload.
    const before = structuredClone(store.spaces), after = structuredClone(before);
    after[0].temporaryTabs = [3, 4, 2, 1];
    await store.dispatch({ action: 'patch', before, after });
    const intended = [...store.spaces[0].temporaryTabs];
    for (let n = 0; n < 2; n++) {
        child.url = `https://child.test/navigation-${n}`; delete child.pendingUrl;
        chrome.tabs.onUpdated.emit(3, { url: child.url }, structuredClone(child)); await store.run(() => {});
        assert.deepEqual(store.spaces[0].temporaryTabs, intended);
    }
    const reload = new SpaceStore(); await reload.initialize();
    assert.deepEqual(reload.spaces[0].temporaryTabs, intended);
    assert(reload.recoveryCandidates.has(1));
    assert.equal(reload.restoreQueue.length, 2); assert.deepEqual(mutations, []);
});

test('provisional parent can position locally without clearing its flag or selecting a Space', async () => {
    const store = await recoveringParentFixture(); store.provisional.add(1);
    const child = { id: 3, windowId: 1, openerTabId: 1, pendingUrl: 'https://child.test/' }; tabs.push(child);
    assert.equal(store.exactTodayOpener(child, tabs), null);
    const pending = structuredClone(store.restoreQueue);
    store.track(child, { nativeTabs: tabs, created: true });
    assert.equal(visibleToday(store)[visibleToday(store).indexOf(1) + 1], 3);
    assert(store.provisional.has(1)); assert(store.recoveryCandidates.has(1));
    assert.deepEqual(store.restoreQueue.map(({order,...r})=>r), pending.map(({order,...r})=>r));
});

for (const reason of ['other-space', 'other-window', 'ambiguous-owner', 'closed-parent', 'no-opener', 'saved-binding', 'native-pin', 'favorite', 'transient', 'incognito', 'blank', 'newtab']) test(`recovery placement refuses ${reason}`, async () => {
    const store = await recoveringParentFixture();
    if (reason === 'other-space') store.active[1] = 'b';
    if (reason === 'other-window') tabs[0].windowId = 2;
    if (reason === 'ambiguous-owner') store.spaces[1].temporaryTabs.push(1);
    if (reason === 'closed-parent') tabs = tabs.filter(t => t.id !== 1);
    if (reason === 'saved-binding') local.pinnedTabStatesById = { 1: { bookmarkId: 'pin' } };
    if (reason === 'native-pin') tabs[0].pinned = true;
    if (reason === 'favorite') {
        store.favoriteStore = { initialize: async () => {}, reconcile: async () => {}, noteSpaceExclusion() {} };
        store.isGlobalTab = value => (typeof value === 'object' ? value.id : value) === 1;
    }
    if (reason === 'transient') store.isTransientTab = value => (typeof value === 'object' ? value.id : value) === 1;
    if (reason === 'incognito') tabs[0].incognito = true;
    const child = { id: 3, windowId: 1, ...(reason === 'no-opener' ? {} : { openerTabId: 1 }),
        pendingUrl: reason === 'blank' ? 'about:blank' : reason === 'newtab' ? 'chrome://newtab/' : 'https://child.test/', groupId: -1 };
    tabs.push(child); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    const destination = reason === 'other-space' ? 'b' : 'a';
    assert.equal(ownerOf(store.spaces, 3).id, destination);
    assert.equal(visibleToday(store, destination)[0], 3);
    assert(local.spaces.find(s => s.id === destination).temporaryTabs.includes(3));
});

test('recovery placement reads current parent window instead of stale creation/cache evidence', async () => {
    const store = await recoveringParentFixture();
    store.liveTabs = new Map(tabs.map(tab => [tab.id, structuredClone(tab)]));
    const child = { id: 3, windowId: 1, openerTabId: 1, pendingUrl: 'https://child.test/' }; tabs.push(child);
    chrome.tabs.onCreated.emit(structuredClone(child)); tabs[0].windowId = 2;
    await store.run(() => {});
    assert.equal(visibleToday(store)[0], 3);
});

test('a restored child retains its saved section and Space ahead of recovery-parent adjacency', async () => {
    const store = await recoveringParentFixture();
    store.restoreQueue.push({ spaceId: 'b', section: 'spaceBookmarks', order: 0, url: 'https://restored-child.test/' });
    const child = { id: 3, windowId: 1, openerTabId: 1, pendingUrl: 'https://restored-child.test/' }; tabs.push(child);
    chrome.tabs.onCreated.emit(child); await store.run(() => {});
    // A tentative target must not consume the historical row, even in the
    // older no-window-key format. The normal native commit restores it.
    assert.deepEqual(store.spaces[1].spaceBookmarks, []); assert(store.recoveryCandidates.has(3));
    assert(store.restoreQueue.some(r => r.url === child.pendingUrl));
    child.url = child.pendingUrl; delete child.pendingUrl;
    chrome.tabs.onUpdated.emit(3, { url: child.url }, structuredClone(child)); await store.run(() => {});
    assert.deepEqual(store.spaces[1].spaceBookmarks, [3]);
    assert(!store.spaces[0].temporaryTabs.includes(3)); assert(store.recoveryCandidates.has(1));
});

for (const inverted of [false, true]) for (const shape of ['intact', 'native-gap', 'owner-mismatch', 'missing-peer']) test(`recovery-parent split boundary ${shape} inverted=${inverted}`, async () => {
    sync.invertTabOrder = inverted;
    const store = await recoveringParentFixture();
    tabs[0].splitViewId = tabs[1].splitViewId = 77;
    if (shape === 'native-gap') tabs[1].index = 4;
    if (shape === 'owner-mismatch') { store.spaces[0].temporaryTabs = [1, 4]; store.spaces[1].temporaryTabs = [2]; }
    if (shape === 'missing-peer') tabs[1].splitViewId = -1;
    const child = { id: 3, windowId: 1, openerTabId: 1, pendingUrl: 'https://child.test/', index: 5, groupId: -1 };
    tabs.push(child); chrome.tabs.onCreated.emit(child); await store.run(() => {});
    const before = shape === 'owner-mismatch' ? [1, 4] : [1, 2, 4];
    const expected = shape === 'intact' ? (inverted ? [3, 1, 2, 4] : [1, 2, 3, 4]) : inverted ? [...before, 3] : [3, ...before];
    assert.deepEqual(store.spaces[0].temporaryTabs, expected);
    assert.equal(tabs[0].splitViewId, 77); assert.deepEqual(mutations, []);
});

test('recovery-parent siblings retain existing newest-nearest-parent policy', async () => {
    const store = await recoveringParentFixture();
    for (const id of [3, 5]) {
        const child = { id, windowId: 1, openerTabId: 1, pendingUrl: `https://child.test/${id}` }; tabs.push(child);
        chrome.tabs.onCreated.emit(child); await store.run(() => {});
    }
    const visible = visibleToday(store), parent = visible.indexOf(1);
    assert.deepEqual(visible.slice(parent + 1, parent + 3), [5, 3]); assert(store.recoveryCandidates.has(1));
});

// Model two truly indistinguishable normal windows, not duplicate URL as proof.
// Their tabs have separate native IDs; only the order of native observations changes.
for (const arrival of ['before-read', 'created-during-io', 'visible-without-event', 'navigated-during-io',
    'created-across-native-read', 'after-first-match']) test(`cold legacy restore sees the full live cohort: ${arrival}`, async () => {
    const duplicate = 'https://example.test/same';
    const twin = (windowId, ids) => ids.map((id, index) => ({ id, index, windowId, url: duplicate }));
    const helper = (id, windowId) => ({ id, windowId, index: 2, url: chrome.runtime.getURL('startup-launcher.html') });
    tabs = [...twin(1, [1, 2]), helper(3, 1)];
    local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    await new SpaceStore().dispatch({ action: 'get' });
    assert.equal(local.spaceWindowSnapshot.length, 1);
    assert.deepEqual(local.spaceWindowSnapshot[0].tabs.map(t => [t.url, t.index]), [[duplicate, 0], [duplicate, 1]]);

    const historical = structuredClone(local.spaceTabSnapshot);
    session = {}; chrome.storage.session = area(session);
    const competitors = twin(22, [30, 40]);
    tabs = [...twin(11, [10, 20]), helper(90, 11)];
    if (arrival === 'before-read') tabs.push(...competitors);
    if (arrival === 'navigated-during-io') tabs.push(...competitors.map(t => ({ ...t, url: `https://example.test/other-${t.index}` })));
    const cold = new SpaceStore();
    const firstRead = [], firstDecision = [], nameWrites = [];
    const peerIds = rows => rows.filter(t => t.windowId === 22 && t.url === duplicate).map(t => t.id);
    let ioStarted = false, appeared = arrival === 'before-read';
    const appear = () => {
        assert.equal(appeared, false);
        appeared = true;
        if (arrival === 'navigated-during-io') {
            for (const t of competitors) {
                const existing = tabs.find(row => row.id === t.id);
                existing.url = duplicate;
                chrome.tabs.onUpdated.emit(t.id, { url: duplicate }, structuredClone(existing));
            }
        } else {
            tabs.push(...competitors);
            if (arrival !== 'visible-without-event') for (const t of competitors) chrome.tabs.onCreated.emit(structuredClone(t));
        }
    };
    const read = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async query => {
        const result = await read(query);
        if (!firstRead.length) firstRead.push(...result.map(t => t.id));
        // The browser already took the returned snapshot before both real-shape events
        // arrived. Another unconditional query alone cannot certify this observation.
        if (!appeared && ioStarted && !firstDecision.length && arrival === 'created-across-native-read') appear();
        return result;
    };
    const epoch = chrome.storage.session.get.bind(chrome.storage.session);
    chrome.storage.session.get = async keys => {
        if (!ioStarted && keys === 'spaceExplicitTodayEpoch') {
            assert(firstRead.length >= 3);
            assert.equal(firstDecision.length, 0);
            ioStarted = true;
            if (['created-during-io', 'visible-without-event', 'navigated-during-io'].includes(arrival)) appear();
        }
        return epoch(keys);
    };
    const track = cold.track.bind(cold);
    cold.track = (tab, opts) => {
        if (!firstDecision.length && !cold.initialized && cold.restoreQueue.length) firstDecision.push(peerIds(tabs));
        return track(tab, opts);
    };
    const persist = cold.persist.bind(cold);
    cold.persist = async (...args) => {
        if (!appeared && arrival === 'after-first-match') {
            assert.equal(cold.restoreQueue.length, 0, 'expected an earlier admitted match before this control event');
            appear();
        }
        return persist(...args);
    };
    const write = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = async patch => {
        if (patch.tabNameOverridesById && Object.keys(patch.tabNameOverridesById).length)
            nameWrites.push(structuredClone(patch.tabNameOverridesById));
        return write(patch);
    };
    cold.install(); await cold.run(() => {}); await cold.chain;
    assert.equal(appeared, true, 'fixture missed its ordering');
    const after = arrival === 'after-first-match';
    assert.deepEqual(firstDecision, [after ? [] : [30, 40]]);
    const expected = after ? { 10: 'First', 20: 'Second' } : {};
    assert.deepEqual(nameWrites, after ? [expected] : [], 'no transient guessed name write');
    assert.deepEqual(local.tabNameOverridesById, expected);
    assert.deepEqual([...cold.restoreWindowKeys.keys()], after ? [11] : []);
    assert.deepEqual(cold.restoreQueue.filter(record => record.url === duplicate), after ? [] : historical);
    assert.deepEqual(cold.spaces.find(space => space.id === 'b').temporaryTabs, after ? [20] : []);
});


test('unavailable optional native evidence preserves exact history until a later complete read', async () => {
    const url = 'https://example.test/duplicate';
    tabs = [1, 2].map((id, index) => ({ id, index, windowId: 1, url }));
    local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    await new SpaceStore().dispatch({ action: 'get' });
    const historical = structuredClone(local.spaceTabSnapshot);
    session = {}; chrome.storage.session = area(session);
    tabs = [10, 20].map((id, index) => ({ id, index, windowId: 11, url }));
    const cold = new SpaceStore(), read = chrome.tabs.query.bind(chrome.tabs);
    const evidence = cold.readRestoreView.bind(cold);
    let optional = false, unavailable = true, refused = 0;
    cold.readRestoreView = async opts => {
        optional = opts?.optionalNativeRead === true;
        try { return await evidence(opts); } finally { optional = false; }
    };
    chrome.tabs.query = async query => {
        if (optional && unavailable) { refused++; throw Error('native evidence unavailable'); }
        return read(query);
    };
    await cold.dispatch({ action: 'get' });
    assert(refused > 0);
    assert.deepEqual(local.tabNameOverridesById, {});
    assert.deepEqual(cold.restoreQueue, historical);
    unavailable = false;
    await cold.run(() => cold.persist());
    assert.deepEqual(local.tabNameOverridesById, { 10: 'First', 20: 'Second' });
    assert.deepEqual(cold.restoreQueue, []);
});

test('a successful optional native read cannot suppress a failed containment observation', async () => {
    const store = new SpaceStore();
    store.transientWindows = { observe() {}, async flushObservedUnlocked() { throw Error('containment not confirmed'); } };
    await assert.rejects(store.readRestoreView({ optionalNativeRead: true }), /containment not confirmed/);
});

test('a preflight tab cannot inherit another current tab’s unique-URL record', async () => {
    const a = 'https://example.test/a', b = 'https://example.test/b', fresh = 'https://example.test/new';
    const strip = (ids, windowId) => [
        { id: ids[0], windowId, index: 0, url: a }, { id: ids[1], windowId, index: 1, url: b }
    ];
    tabs = strip([1, 2], 1); local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    await new SpaceStore().dispatch({ action: 'get' });
    session = {}; chrome.storage.session = area(session); tabs = strip([10, 20], 11);
    const cold = new SpaceStore(), epoch = chrome.storage.session.get.bind(chrome.storage.session);
    let changed = false;
    chrome.storage.session.get = async keys => {
        if (!changed && keys === 'spaceExplicitTodayEpoch') {
            changed = true;
            tabs[0] = { id: 10, windowId: 11, index: 2, url: fresh };
            tabs.push({ id: 30, windowId: 11, index: 0, url: a });
            chrome.tabs.onUpdated.emit(10, { url: fresh }, structuredClone(tabs[0]));
            chrome.tabs.onCreated.emit(structuredClone(tabs.at(-1)));
        }
        return epoch(keys);
    };
    const write = chrome.storage.local.set.bind(chrome.storage.local), captured = [];
    chrome.storage.local.set = async patch => {
        if (patch.tabNameOverridesById) captured.push(structuredClone(patch.tabNameOverridesById));
        return write(patch);
    };
    cold.install(); await cold.run(() => {}); await cold.chain;
    assert.equal(changed, true);
    assert(!captured.some(overrides => Object.hasOwn(overrides, 10)), 'the newly navigated ID never receives the old name');
    assert.deepEqual(local.tabNameOverridesById, { 20: 'Second', 30: 'First' });
    assert.equal(cold.restoreQueue.length, 0);
});

test('a direct reconcile cannot reuse a cached cohort after an observed creation', async () => {
    const duplicate = 'https://example.test/dupe';
    const rows = (ids, windowId) => ids.map((id, index) => ({ id, index, windowId, url: duplicate }));
    tabs = rows([1, 2], 1);
    local.tabNameOverridesById = { 1: 'First', 2: 'Second' };
    await new SpaceStore().dispatch({ action: 'get' });
    session = {}; chrome.storage.session = area(session);
    const first = rows([10, 20], 11), second = rows([30, 40], 22);
    tabs = [...first, ...second];
    const cold = new SpaceStore(); cold.install(); await cold.run(() => {}); await cold.chain;
    assert.equal(cold.restoreQueue.length, 2);
    await cold.run(async () => {
        // A synchronous reconciler has a complete, once-unique cache. The new
        // twin's handlers are queued behind us but its creation already invalidated it.
        tabs = [...first];
        await cold.refreshLiveTabs();
        tabs.push(...second);
        for (const t of second) chrome.tabs.onCreated.emit(structuredClone(t));
        for (const t of first) cold.track(t);
        assert.deepEqual([...cold.restoreWindowKeys], []);
        assert.equal(cold.restoreQueue.length, 2);
        assert.equal(cold.restoredMetadata.length, 0);
    });
    await cold.chain;
    assert.deepEqual(local.tabNameOverridesById, {});
    assert.equal(cold.restoreQueue.length, 2);
});

// Reproduce the native Helium failure with a real warm checkpoint and a new
// browser session, including its durable context without explicit placements.
const heliumColdCases = [
    { name: 'settled, no Setup', expected: true },
    { name: 'settled, Setup appended', extra: { url: 'chrome://setup/' }, expected: true },
    { name: 'unloaded with committed URL, no Setup', readiness: 'unloaded', expected: true },
    { name: 'unloaded with committed URL, Setup appended', readiness: 'unloaded', extra: { url: 'chrome://setup/' }, expected: true },
    { name: 'missing URL, no Setup', readiness: 'missing', settle: true },
    { name: 'missing URL, Setup appended', readiness: 'missing', extra: { url: 'chrome://setup/' }, settle: true },
    { name: 'pending URL only, no Setup', readiness: 'pending', settle: true },
    { name: 'pending URL only, Setup appended', readiness: 'pending', extra: { url: 'chrome://setup/' }, settle: true },
    { name: 'contradictory committed and pending URLs', readiness: 'contradictory' },
    { name: 'contradictory URLs, Setup appended', readiness: 'contradictory', extra: { url: 'chrome://setup/' } },
    { name: 'ordinary extra URL', extra: { url: 'https://example.test/unrelated' } },
    { name: 'unrelated browser URL', extra: { url: 'chrome://version/' } },
    { name: 'Setup URL lookalike', extra: { url: 'chrome://setup/other' } },
    { name: 'Setup navigating to an unrelated page', extra: { url: 'chrome://setup/', pendingUrl: 'https://example.test/unrelated' } },
    { name: 'pinned Setup', extra: { url: 'chrome://setup/', pinned: true } },
    { name: 'Setup interposed before the original positions', extra: { url: 'chrome://setup/' }, interposed: true },
    { name: 'Setup at a nonadjacent raw index', extra: { url: 'chrome://setup/', index: 3 } },
    { name: 'two appended Setup tabs', extra: { url: 'chrome://setup/' }, anotherSetup: true },
    { name: 'comparable rival without Setup', extra: { url: 'chrome://setup/' }, twin: true },
    { name: 'both comparable windows with Setup', extra: { url: 'chrome://setup/' }, twin: true, rivalSetup: true },
    { name: 'an otherwise exact strip has a Setup-suffixed rival', twin: true, rivalSetup: true },
    { name: 'a rival with a contradictory pending user URL is still possible', extra: { url: 'chrome://setup/' }, twin: true, rivalPending: 'user' },
    { name: 'an unsettled browser-owned Setup on a rival does not erase the rival', twin: true, rivalSetup: true, rivalPending: 'setup' },
    { name: 'an inverse pending navigation still makes the rival possible', extra: { url: 'chrome://setup/' }, twin: true, rivalPending: 'inverse-user' },
    { name: 'pending-only Setup on an otherwise exact rival cannot make it invisible', twin: true, rivalSetup: true, rivalPending: 'pending-setup' },
    { name: 'rival appears while a duplicate destination is awaiting commitment', readiness: 'pending', extra: { url: 'chrome://setup/' }, settle: true, settleWithTwin: true },
];
for (const example of heliumColdCases) test('Windows Helium cold legacy replay: ' + example.name, async () => {
    const { extra, expected, readiness, interposed, twin, rivalSetup, rivalPending, anotherSetup, settle, settleWithTwin } = example;
    const url = 'http://127.0.0.1:54137/arcify-today/synthetic';
    const row = (id, windowId, index, value = url) => ({
        id, windowId, index, url: value, pinned: false, incognito: false, groupId: -1, status: 'complete'
    });
    const beta = { name: 'QA Beta kept', originalDomain: '127.0.0.1' };
    const alpha = { name: 'QA Alpha kept', originalDomain: '127.0.0.1' };
    const expectedNames = { 10: beta, 20: alpha };
    local.spaces = [{ ...space('home', [2]), name: 'Home' }, { ...space('blue', [1]), name: 'QA Recovery Blue' }];
    tabs = [row(1, 1, 0), row(2, 1, 1)];
    chrome.tabs.get = async id => structuredClone(tabs.find(tab => tab.id === id));
    const warm = new SpaceStore();
    warm.favoriteStore = {
        initialize: async () => {}, reconcile: async () => {}, ownsTab: () => false,
        ownershipPersistence: { browserIdentity: async () => ({ epoch: 'old-browser-epoch', generation: 'test-package-generation' }) }
    };
    await warm.dispatch({ action: 'get' });
    assert.equal(local.spaceDurableTodayLayout.cohorts[0].placements.length, 2);
    await Utils.setTabNameOverride(1, url, beta.name);
    await Utils.setTabNameOverride(2, url, alpha.name);
    await warm.run(() => warm.persist());
    const historic = structuredClone(local.spaceTabSnapshot);
    const saved = [{ index: 0, url, pinned: false }, { index: 1, url, pinned: false }];
    assert.deepEqual(local.spaceWindowSnapshot.map(window => window.tabs), [saved]);
    assert.equal(local.spaceExplicitTodayCheckpoint, null);
    assert.deepEqual(local.spaceDurableTodayLayout.cohorts.map(cohort => ({
        signature: cohort.signature, placements: cohort.placements, overrides: cohort.overrides,
        nativeIds: cohort.binding.tabIds, epoch: cohort.binding.epoch.kind
    })), [{ signature: saved, placements: [], overrides: [], nativeIds: [1, 2], epoch: 'browser' }]);
    assert.deepEqual(historic.map(record => [record.tabIndex, record.spaceId, record.nameOverride]).sort(),
        [[0, 'blue', beta], [1, 'home', alpha]]);

    session = {}; chrome.storage.session = area(session);
    const liveBeta = row(10, 11, interposed ? 1 : 0);
    const liveAlpha = row(20, 11, interposed ? 2 : 1);
    if (readiness === 'unloaded') Object.assign(liveAlpha, { status: 'unloaded', discarded: true });
    if (readiness === 'pending' || readiness === 'missing') {
        delete liveAlpha.url;
        liveAlpha.status = 'loading';
        if (readiness === 'pending') liveAlpha.pendingUrl = url;
    }
    if (readiness === 'contradictory') Object.assign(liveAlpha, { status: 'loading', pendingUrl: 'https://example.test/other-target' });
    // Deliberately enumerate alpha before beta; the identity source is absolute native index.
    tabs = [liveAlpha, liveBeta];
    if (extra) tabs.push({ ...row(90, 11, interposed ? 0 : 2), ...extra });
    if (anotherSetup) tabs.push(row(92, 11, 3, 'chrome://setup/'));
    if (twin) {
        const rivalBeta = row(30, 22, 0);
        const rivalAlpha = row(40, 22, 1);
        if (rivalPending === 'user') rivalAlpha.pendingUrl = 'https://example.test/other-target';
        if (rivalPending === 'inverse-user') {
            Object.assign(rivalBeta, { url: 'https://example.test/beta-target', pendingUrl: url });
            Object.assign(rivalAlpha, { url: 'https://example.test/alpha-target', pendingUrl: url });
        }
        tabs.push(rivalBeta, rivalAlpha);
        if (rivalSetup) {
            const setup = row(91, 22, 2, 'chrome://setup/');
            if (rivalPending === 'setup') setup.pendingUrl = 'https://example.test/other-target';
            if (rivalPending === 'pending-setup') {
                delete setup.url;
                setup.pendingUrl = 'chrome://setup/';
            }
            tabs.push(setup);
        }
    }
    const cold = new SpaceStore();
    const decisions = [], writes = [];
    const track = cold.track.bind(cold);
    cold.track = (tab, options) => {
        if (!cold.initialized && [10, 20].includes(tab.id)) decisions.push({
            id: tab.id, index: tab.index, url: tab.url, pendingUrl: tab.pendingUrl,
            provisional: cold.layoutProvisional?.has(tab.id) ?? false,
            contextPlacements: cold.durableLayout.cohorts[0].placements.length,
            observed: options?.restoreView?.tabs.map(item => [item.id, item.index, item.url, item.pendingUrl])
        });
        return track(tab, options);
    };
    const write = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = async values => {
        if (values.tabNameOverridesById && Object.keys(values.tabNameOverridesById).length)
            writes.push(structuredClone(values.tabNameOverridesById));
        return write(values);
    };
    cold.install();
    await cold.dispatch({ action: 'get' });
    await cold.chain;
    assert.deepEqual(decisions.map(decision => decision.id), [20, 10]);
    assert(decisions.every(decision => decision.contextPlacements === 0 && decision.observed.length === tabs.length));
    const alive = decision => ({
        writes, overrides: local.tabNameOverridesById, destinations: [10,20].map(id => ownerOf(cold.spaces, id)?.id),
        queued: cold.restoreQueue.filter(tab => tab.url === url).map(tab => tab.tabId),
        decisions: decision ? decisions : undefined
    });
    if (process.env.ARCIFY_HELIUM_MATRIX_TRACE) console.log(example.name, JSON.stringify(alive(true)));
    assert.deepEqual(local.tabNameOverridesById, expected ? expectedNames : {}, 'active metadata after cold initial reconciliation');
    assert.deepEqual(writes, expected ? [expectedNames] : [], 'no transient guessed write');
    assert.equal(ownerOf(cold.spaces, 10)?.id, expected ? 'blue' : 'home');
    assert.equal(ownerOf(cold.spaces, 20)?.id, 'home');
    assert.deepEqual(cold.restoreQueue.filter(tab => tab.url === url), expected ? [] : historic);
    if (extra) {
        assert.equal(ownerOf(cold.spaces, 90)?.id, extra.pinned ? undefined : 'home', 'a helper must not be globally hidden');
        assert.equal(local.spaceTabSnapshot.find(tab => tab.tabId === 90)?.tabIndex,
            extra.pinned ? undefined : (extra.index ?? (interposed ? 0 : 2)), 'retain the actual Today row and raw index');
    }
    if (twin) {
        assert.equal(cold.restoreWindowKeys.size, 0);
        assert.equal(ownerOf(cold.spaces, 30)?.id, 'home');
        assert.equal(ownerOf(cold.spaces, 40)?.id, 'home');
    }
    if (settle) {
        if (settleWithTwin) {
            // A prior unique anchor may already be persisted after a partial
            // restore/worker suspension. It must not vouch for either new name.
            cold.restoreWindowKeys.set(11, historic[0].windowKey);
            tabs.push(row(30, 22, 0), row(40, 22, 1));
        }
        liveAlpha.url = url;
        delete liveAlpha.pendingUrl;
        liveAlpha.status = 'complete';
        chrome.tabs.onUpdated.emit(liveAlpha.id, { url, status: 'complete' }, structuredClone(liveAlpha));
        await cold.dispatch({ action: 'get' });
        await cold.chain;
        if (process.env.ARCIFY_HELIUM_MATRIX_TRACE) console.log(example.name + ' after settling', JSON.stringify(alive(false)));
        assert.deepEqual(local.tabNameOverridesById, settleWithTwin ? {} : expectedNames,
            'complete evidence permits placement only if the window is still distinguishable');
        assert.deepEqual(writes, settleWithTwin ? [] : [expectedNames], 'no partial write before the completed observation');
        assert.equal(ownerOf(cold.spaces, 10)?.id, settleWithTwin ? 'home' : 'blue');
        assert.equal(ownerOf(cold.spaces, 20)?.id, 'home');
        assert.deepEqual(cold.restoreQueue, settleWithTwin ? historic : []);
    }
    assert.deepEqual(mutations, []);
});

test('Windows Helium cold legacy matcher rechecks rivals despite a previously reserved window', async () => {
    const { matchRestoreRecord } = await import('../../space-restore.js');
    const url = 'https://duplicate.test/';
    const row = (id, windowId, index, overrides = {}) => ({ id, windowId, index, url, pinned: false, ...overrides });
    const queue = [0, 1].map(tabIndex => ({ windowKey: 'saved', url, tabIndex }));
    const saved = [{ key: 'saved', tabs: [0, 1].map(index => ({ index, url, pinned: false })) }];
    const current = [row(10, 11, 0), row(20, 11, 1), row(90, 11, 2, { url: 'chrome://setup/' })];
    const rival = [row(30, 22, 0, { url: 'https://navigating.test/', pendingUrl: url }), row(40, 22, 1)];
    assert.equal(matchRestoreRecord(current[0], queue, saved, new Map([[11, 'saved']]), current), 0);
    assert.equal(matchRestoreRecord(current[0], queue, saved, new Map([[11, 'saved']]), [...current, ...rival]), -1);
    assert.equal(matchRestoreRecord(current[1], queue, saved, new Map([[11, 'saved']]), [...current, ...rival]), -1);
});

test('Windows Helium cold legacy matcher preserves a historically recorded Setup slot', async () => {
    const { matchRestoreRecord } = await import('../../space-restore.js');
    const url = 'https://duplicate.test/';
    const slots = [{ index: 0, url, pinned: false }, { index: 1, url, pinned: false }];
    const setupSlot = { index: 2, url: 'chrome://setup/', pinned: false };
    const saved = [{ key: 'had-setup', tabs: [...slots, setupSlot] }];
    const newRows = [...slots, setupSlot].map((slot, index) => ({ ...slot, windowId: 11, id: index + 10 }));
    const queue = [0, 1].map(tabIndex => ({ windowKey: 'had-setup', url, tabIndex }));
    assert.equal(matchRestoreRecord(newRows[0], queue, saved, new Map(), newRows), 0);
    assert.equal(matchRestoreRecord(newRows[0], queue, saved, new Map(), newRows.slice(0, 2)), -1);
    // The browser's setup tab is not an anchor for choosing between two
    // otherwise comparable historical records.
    assert.equal(matchRestoreRecord(newRows[0],
        [...queue, ...queue.map(record => ({ ...record, windowKey: 'no-setup' }))],
        [...saved, { key: 'no-setup', tabs: slots }], new Map(), newRows), -1);
});

const coldRivalMatrix = [
    ['missing duplicate URL resolves equal', { missing: 1, resolution: 'equal' }],
    ['missing duplicate URL resolves different', { missing: 1, resolution: 'different' }],
    ['unknown rival closes and original resolves', { missing: 1, resolution: 'closed' }],
    ['an indefinitely unknown aligned rival stays pending across reads', { missing: 1, resolution: 'still-unknown' }],
    ['missing first URL and reverse enumeration', { missing: 0, reverse: true, resolution: 'equal' }],
    ['two missing URLs in a fully positioned rival', { missing: 'both', resolution: 'equal' }],
    ['missing trailing URL may be Setup', { missing: 2, resolution: 'equal' }],
    ['two full duplicate cores retain the separate durable ambiguity guard', { missing: 2, resolution: 'different', durableHolds: true }],
    ['different known regular slot rules out rival despite unknown sibling', { missing: 1, conflicting: 'url' }],
    ['different pin state rules out rival despite unknown sibling', { missing: 1, conflicting: 'pin' }],
    ['different absolute position rules out rival despite unknown sibling', { missing: 1, conflicting: 'index' }],
    ['extra third ordinary tab rules out rival despite unknown sibling', { missing: 1, conflicting: 'extra' }],
    ['private lookalike is not a competing regular window', { missing: 1, conflicting: 'private' }],
];
for (const [name, spec] of coldRivalMatrix) test('Cold competing strip: ' + name, async () => {
    const url = 'https://example.test/qa/duplicate', other = 'https://example.test/qa/unrelated', setup = 'chrome://setup/';
    const row = (id, windowId, index, value = url) => ({ id, windowId, index, url: value,
        pinned: false, incognito: false, groupId: -1, status: 'complete' });
    const labels = { 10: { name: 'First saved', originalDomain: 'example.test' },
        20: { name: 'Second saved', originalDomain: 'example.test' } };
    tabs = [row(1, 1, 0), row(2, 1, 1)];
    local.spaces = [{ ...space('blue', [1]), name: 'Blue' }, { ...space('home', [2]), name: 'Home' }];
    chrome.tabs.get = async id => structuredClone(tabs.find(tab => tab.id === id));
    const warm = new SpaceStore();
    warm.favoriteStore = { initialize: async () => {}, reconcile: async () => {}, ownsTab: () => false,
        ownershipPersistence: { browserIdentity: async () => ({ epoch: 'synthetic-old', generation: 'synthetic-package' }) } };
    await warm.dispatch({action:'get'});
    await Utils.setTabNameOverride(1, url, labels[10].name);
    await Utils.setTabNameOverride(2, url, labels[20].name);
    await warm.run(() => warm.persist());
    const historic = structuredClone(local.spaceTabSnapshot);
    assert.deepEqual(local.spaceWindowSnapshot.map(w => w.tabs.map(t => [t.index, t.url, t.pinned])),
        [[[0,url,false],[1,url,false]]]);
    assert.equal(local.spaceExplicitTodayCheckpoint, null);
    assert.deepEqual(local.spaceDurableTodayLayout.cohorts.map(c => [c.placements, c.overrides]), [[[],[]]]);

    session = {}; chrome.storage.session = area(session);
    const destination = [row(10,11,0),row(20,11,1),row(90,11,2,setup)];
    const rival = [row(30,22,0),row(40,22,1)];
    if (spec.missing === 2) rival.push(row(91,22,2,setup));
    const unseen = spec.missing === 'both' ? rival.slice() : [rival[spec.missing]];
    for (const t of unseen) { delete t.url; t.status = 'loading'; }
    if (spec.conflicting === 'url') rival[0].url = other;
    if (spec.conflicting === 'pin') rival[0].pinned = true;
    if (spec.conflicting === 'index') rival[1].index = 2;
    if (spec.conflicting === 'extra') rival.push(row(91,22,2,other));
    if (spec.conflicting === 'private') rival.forEach(t => t.incognito = true);
    tabs = spec.reverse ? [...rival,...destination].reverse() : [...destination,...rival];
    const cold = new SpaceStore(), writes = [], observations = [];
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = async value => {
        if (Object.keys(value.tabNameOverridesById || {}).length) writes.push(structuredClone(value.tabNameOverridesById));
        return set(value);
    };
    const track = cold.track.bind(cold);
    cold.track = function(t, options) {
        if (destination.slice(0,2).some(r => r.id === t.id) && !this.initialized) {
            const view = options.restoreView;
            observations.push({ target: t.id, coherent: view?.revision === (this.nativeRestoreRevision || 0),
                rival: view?.tabs.filter(p => p.windowId === 22).map(p => [p.id,p.index,p.url,p.pendingUrl]) });
        }
        return track(t, options);
    };
    cold.install();
    await cold.dispatch({action:'get'}); await cold.chain;
    assert.equal(observations.length,2);
    assert(observations.every(o => o.coherent && o.rival.length === (spec.conflicting === 'private' ? 0 : rival.length)));
    const expectNames = (match, phase) => {
        assert.deepEqual(local.tabNameOverridesById, match ? labels : {}, phase + ': no guessed labels');
        assert.deepEqual(writes, match ? [labels] : [], phase + ': includes transient name writes');
        assert.equal(ownerOf(cold.spaces,10)?.id, match ? 'blue' : 'home', phase + ': historical Space');
        assert.equal(ownerOf(cold.spaces,20)?.id, 'home');
        assert.deepEqual(cold.restoreQueue.filter(r => r.url === url), match ? [] : historic, phase + ': no lost history');
        if (!match && !(spec.durableHolds && phase === 'after settled observation'))
            assert.equal(cold.restoreWindowKeys.size, 0, phase + ': no guessed association');
    };
    expectNames(Boolean(spec.conflicting), 'before rival URLs arrive');
    if (!spec.resolution) return;
    if (spec.resolution === 'closed') {
        const removed = new Set(rival.map(t => t.id));
        tabs = tabs.filter(t => !removed.has(t.id));
        for (const id of removed) chrome.tabs.onRemoved.emit(id,{windowId:22,isWindowClosing:true});
        await cold.dispatch({action:'get'}); await cold.chain;
        expectNames(true, 'after rival closes');
        return;
    }
    if (spec.resolution === 'still-unknown') {
        const observed = await Promise.all([cold.dispatch({action:'get'}), cold.dispatch({action:'get'})]);
        assert.equal(observed.length,2);
        expectNames(false, 'repeated normal reads without a disambiguating event');
        assert.deepEqual(mutations, [], 'no synthetic tab-group or native moves');
        return;
    }
    for (const t of unseen) {
        t.url = spec.resolution === 'different' ? other : t.index === 2 ? setup : url;
        t.status = 'complete';
        chrome.tabs.onUpdated.emit(t.id,{url:t.url,status:t.status},structuredClone(t));
    }
    await cold.dispatch({action:'get'}); await cold.chain;
    // Both duplicate cores can remain durable candidates despite a different extra
    // URL. An otherwise valid legacy reservation must not override that separate guard.
    if (spec.durableHolds) assert([10,20,30,40].every(id => cold.layoutProvisional.has(id)));
    expectNames(spec.resolution === 'different' && !spec.durableHolds, 'after settled observation');
});

test('Cold competing strip: unrelated blank window does not block otherwise unique URL recovery', async () => {
    const a = 'https://a.test/unique', b = 'https://b.test/unique';
    const rows = (win, ids, urls) => ids.map((id,index) => ({id,windowId:win,index,url:urls[index],pinned:false,incognito:false}));
    tabs = rows(1,[1,2],[a,b]);
    local.tabNameOverridesById = { 1:'First unique', 2:'Second unique' };
    await new SpaceStore().dispatch({action:'get'});
    session = {}; chrome.storage.session = area(session);
    tabs = [...rows(22,[30,40],[]), ...rows(11,[10,20],[a,b])];
    const cold = new SpaceStore(); cold.install(); await cold.dispatch({action:'get'});
    assert.deepEqual(local.tabNameOverridesById, {10:'First unique',20:'Second unique'});
    assert.equal(ownerOf(cold.spaces, 10)?.id,'a');
    assert.equal(ownerOf(cold.spaces, 20)?.id,'b');
    assert.equal(cold.restoreQueue.length,0);
});

const uniqueSettleCases = [
 ['committed exact ordinary', 'F',null,null,true],
 ['same committed and pending URL is stable','F','F',null,true],
 ['discarded reporting committed URL remains recoverable','F',null,null,true,'discarded'],
 ['unreported URL resolves to saved page',null,null,'F',false],
 ['unreported URL resolves otherwise',null,null,'H',false],
 ['single pending resolves to saved page',null,'F','F',false],
 ['single pending redirects same origin',null,'F','H',false],
 ['committed old URL navigating away','F','H','H',false],
 ['committed different URL navigating to saved','H','F','F',false],
 ['conflicting navigation cancelled without URL-change event','F','H','F',false,'status'],
 ['pending-only commitment without URL-change event',null,'F','F',false,'status'],
 ['fragment remains exact, different commit is not a match','hash',null,null,false],
 ['different trailing fragment is not equal until exact commit','F','hash','hash',false],
 ['different fragment navigating back to exact saved URL','hash','F','F',false],
 ['native pin sharing saved URL does not authorize pending sibling','F','H','H',false,'pin']
];
for (const [name,initial,pending,settled,granted,kind] of uniqueSettleCases)
test('Unique Today committed-target gate: '+name,async()=>{
 const urls={F:'https://same.test/old#saved',H:'https://same.test/unrelated',hash:'https://same.test/old#different',G:'https://anchor.test/'};
 const row=(id,windowId,index,key,pinned=false)=>({id,windowId,index,...(key?{url:urls[key]}:{}),pinned,incognito:false,groupId:-1,status:'complete'});
 const pin=kind==='pin',i=pin?1:0;
 tabs=[...(pin?[row(3,1,0,'F',true)]:[]),row(1,1,i,'F'),row(2,1,i+1,'G')];
 local.spaces=[{...space('blue',[1]),name:'Blue'},{...space('home',[2]),name:'Home'}];
 chrome.tabs.get=async id=>structuredClone(tabs.find(t=>t.id===id));
 const warm=new SpaceStore();warm.favoriteStore={initialize:async()=>{},reconcile:async()=>{},ownsTab:()=>false,
     ownershipPersistence:{browserIdentity:async()=>({epoch:'synthetic-old',generation:'synthetic-package'})}};
 await warm.dispatch({action:'get'});await Utils.setTabNameOverride(1,urls.F,'Old named Today');await warm.run(()=>warm.persist());
 const historic=structuredClone(local.spaceTabSnapshot.find(r=>r.tabId===1)),label=historic.nameOverride;
 session={};chrome.storage.session=area(session);
 const target=row(10,11,i,initial);if(pending)target.pendingUrl=urls[pending];if(!initial||pending)target.status='loading';
 if(kind==='discarded')target.discarded=true;
 tabs=[...(pin?[row(30,11,0,null,true)]:[]),target,row(20,11,i+1,'G')];
 const writes=[],localSet=chrome.storage.local.set.bind(chrome.storage.local);
 chrome.storage.local.set=async(v)=>{writes.push(structuredClone(v));return localSet(v);};
 const cold=new SpaceStore();cold.install();await cold.dispatch({action:'get'});await cold.chain;
 const pendingHistory=()=>cold.restoreQueue.filter(t=>t.url===urls.F);
 const before=phase=>{
    assert.deepEqual(local.tabNameOverridesById,{},phase+': no assigned old name');
    assert(!writes.some(v=>Object.hasOwn(v.tabNameOverridesById||{},10)),phase+': no transient name write');
    assert.equal(ownerOf(cold.spaces,10)?.id,'home',phase+': only default Space');
    assert(!writes.some(v=>v.spaces?.some(s=>s.id==='blue'&&s.temporaryTabs.includes(10))),phase+': no old Space write');
    assert.deepEqual(pendingHistory(),[historic],phase+': exact historical role still available');
    assert(local.spaceTabSnapshot.some(r=>r.tabId===1&&r.nameOverride?.name===label.name&&r.spaceId==='blue'),phase+': history actually persisted');
 };
 const recovered=(tabId,phase)=>{
    assert.deepEqual(local.tabNameOverridesById,{[tabId]:label},phase);
    assert.equal(ownerOf(cold.spaces,tabId)?.id,'blue',phase);assert.deepEqual(pendingHistory(),[],phase);
 };
 if(granted)recovered(10,'already committed');else before('first cold observation');
 if(!settled)return;
 target.url=urls[settled];delete target.pendingUrl;target.status='complete';
 chrome.tabs.onUpdated.emit(10,kind==='status'?{status:'complete'}:{url:target.url,status:'complete'},structuredClone(target));await cold.chain;
 if(settled==='F'){recovered(10,'settled to exact old URL');return;}
 before('different page committed');
});

test('Unique Today committed-target gate: no window reservation from a pending-only or navigating anchor',async()=>{
 const {matchRestoreRecord}=await import('../../space-restore.js');
 const F='https://f.test/',G='https://g.test/',H='https://h.test/',X='https://x.test/';
 const saved=[{key:'old',tabs:[{url:F,index:0},{url:G,index:1}]}],q=[{windowKey:'old',url:F,tabIndex:0}];
 const caller={id:99,windowId:22,index:3,url:X};
 for(const nav of [{pendingUrl:F},{url:F,pendingUrl:H},{url:H,pendingUrl:F}]){
    const row={id:10,windowId:11,index:7,...nav}, keys=new Map();
    assert.equal(matchRestoreRecord(caller,q,saved,keys,[row,caller]),-1);assert.deepEqual([...keys],[]);
 }
});
test('Unique Today committed-target gate: all observed URLs can veto, only a committed one can establish an anchor',async()=>{
 const {matchRestoreRecord}=await import('../../space-restore.js');
 const F='https://f.test/',G='https://g.test/',H='https://h.test/';
 const saved=[{key:'old',tabs:[{url:F,index:0},{url:G,index:1}]}],q=[{windowKey:'old',url:F,tabIndex:0}];
 const a={id:10,windowId:11,index:7,url:F},b={id:20,windowId:22,index:6,url:H,pendingUrl:F};
 const keys=new Map();assert.equal(matchRestoreRecord(a,q,saved,keys,[a,b]),-1);assert.deepEqual([...keys],[]);
 delete b.pendingUrl;assert.equal(matchRestoreRecord(a,q,saved,keys,[a,b]),0);assert.deepEqual([...keys],[[11,'old']]);
});
test('Unique Today committed-target gate: pending same-window duplicate blocks a single scoped remaining history',async()=>{
 const {matchRestoreRecord}=await import('../../space-restore.js');
 const F='https://f.test/',G='https://g.test/',H='https://h.test/';
 const saved=[{key:'old',tabs:[{url:F,index:0},{url:F,index:1},{url:G,index:2}]}],q=[{windowKey:'old',url:F,tabIndex:1}];
 const a={id:10,windowId:11,index:5,url:F},b={id:20,windowId:11,index:6,url:H,pendingUrl:F}, keys=new Map([[11,'old']]);
 assert.equal(matchRestoreRecord(a,q,saved,keys,[a,b]),-1);
});
for(const format of ['legacy','current-only'])test('Unique Today committed-target gate: '+format+' global singleton must count contrary native pending URLs',async()=>{
 const {matchRestoreRecord}=await import('../../space-restore.js');
 const F='https://f.test/',H='https://h.test/';
 const saved=format==='current-only'?[{key:'new',recoveryRole:'current-only',tabs:[{url:F,index:0}]}]:[];
 const q=[{...(format==='current-only'?{windowKey:'new'}:{}),url:F,section:'temporaryTabs',tabIndex:0}];
 const a={id:10,windowId:11,index:0,url:F},b={id:20,windowId:22,index:3,url:H,pendingUrl:F};
 assert.equal(matchRestoreRecord(a,q,saved,new Map(),[a,b]),-1);
 delete b.pendingUrl;assert.equal(matchRestoreRecord(a,q,saved,new Map(),[a,b]),0);
});
test('Unique Today committed-target gate: ordinary status-only events without pending history do not add storage writes or native reads',async()=>{
 const store=new SpaceStore();store.install();await store.dispatch({action:'get'});await store.chain;
 const events=[];for(const [obj,key]of [[chrome.tabs,'query'],[chrome.storage.local,'set'],[chrome.storage.session,'set']]){
    const f=obj[key].bind(obj);obj[key]=async(...args)=>{events.push(key);return f(...args);};}
 for(const status of ['loading','complete','complete'])chrome.tabs.onUpdated.emit(1,{status},{...tabs[0],status});
 await store.chain;assert.deepEqual(events,[]);
});

for (const authority of ['current','legacy'])for(const exact of [false,true])test('Mixed saved Today multiplicity: '+authority+' independent context='+exact,async()=>{
 const F='https://same.test/f',G='https://g.test/',H='https://h.test/',X='https://other.test/';
 const row=(id,windowId,index,url)=>({id,windowId,index,url,pinned:false,incognito:false,groupId:-1,status:'complete'});
 tabs=[row(1,1,0,F),row(2,1,1,F),row(3,1,2,G),row(4,2,0,F),row(5,2,1,H)];
 local.spaces=[{...space('blue',[1,3]),name:'Blue'},{...space('red',[2,4]),name:'Red'},{...space('home',[5]),name:'Home'}];
 chrome.tabs.get=async id=>structuredClone(tabs.find(t=>t.id===id));
 const warm=new SpaceStore();warm.favoriteStore={initialize:async()=>{},reconcile:async()=>{},ownsTab:()=>false,ownershipPersistence:{browserIdentity:async()=>({epoch:'synthetic-old',generation:'synthetic-package'})}};
 await warm.dispatch({action:'get'});for(const [id,name] of [[1,'W1 First'],[2,'W1 Second'],[4,'W2 Only']])await Utils.setTabNameOverride(id,F,name);await warm.run(()=>warm.persist());
 // This is a real warm checkpoint. The legacy control removes only the newer
 // durable-layout authority, as on snapshots prior to that format.
 if(authority==='legacy')delete local.spaceDurableTodayLayout;const old=structuredClone(local.spaceTabSnapshot);session={};chrome.storage.session=area(session);
 tabs=[row(10,11,0,F),row(11,11,1,exact?H:X)];const cold=new SpaceStore();cold.install();await cold.dispatch({action:'get'});await cold.chain;
 const historicF=old.filter(r=>r.url===F),keyB=historicF.find(r=>r.tabId===4).windowKey;
 assert.equal(cold.restoreWindowKeys.get(11),exact?keyB:undefined);
 assert.deepEqual(local.tabNameOverridesById,exact?{10:historicF.find(r=>r.tabId===4).nameOverride}:{});
 assert.equal(ownerOf(cold.spaces,10)?.id,exact?'red':'home');
 assert.deepEqual(cold.restoreQueue.filter(r=>r.url===F).map(r=>r.tabId).sort(),exact?[1,2]:[1,2,4]);
});

for(const exact of [false,true])test('Frozen v5.1.0 upgrade: mixed saved multiplicity, independent context='+exact,async()=>{
    // Produced by unmodified SpaceStore at 1b55ffb3 (PR #77's parent); not a hand-written approximation.
    const {readFile}=await import('node:fs/promises');
    const bytes=await readFile(new URL('../fixtures/pre77-mixed-today.json',import.meta.url));
    const {createHash}=await import('node:crypto');
    assert.equal(createHash('sha256').update(bytes).digest('hex'),'00adedf92f93e6a10051baa4e4adbd832a5517f85fe82dc0313b39e9356f5ccf');
    local=JSON.parse(bytes);chrome.storage.local=area(local);
    assert(!Object.hasOwn(local,'spaceDurableTodayLayout'));assert(!Object.hasOwn(local,'spaceExplicitTodayCheckpoint'));
    const F='https://same.test/f',H='https://h.test/',X='https://other.test/';
    const historic=local.spaceTabSnapshot.filter(r=>r.url===F),ref=historic.find(r=>r.tabId===4);
    assert.equal(historic.length,3);assert.equal(new Set(historic.map(r=>r.windowKey)).size,2);
    session={};chrome.storage.session=area(session);
    tabs=[{id:10,index:0,windowId:11,url:F},{id:11,index:1,windowId:11,url:exact?H:X}].map(r=>({...r,pinned:false,incognito:false,status:'complete',groupId:-1}));
    chrome.tabs.get=async id=>structuredClone(tabs.find(t=>t.id===id));
    const writes=[],save=chrome.storage.local.set.bind(chrome.storage.local);chrome.storage.local.set=async v=>{writes.push(structuredClone(v));return save(v);};
    const cold=new SpaceStore();cold.install();await cold.dispatch({action:'get'});await cold.chain;
    assert.deepEqual([...cold.restoreWindowKeys],exact?[[11,ref.windowKey]]:[]);
    assert.deepEqual(local.tabNameOverridesById,exact?{10:ref.nameOverride}:{});
    assert.equal(ownerOf(cold.spaces,10)?.id,exact?'red':'home');
    assert.deepEqual(cold.restoreQueue.filter(r=>r.url===F).map(r=>r.tabId).sort(),exact?[1,2]:[1,2,4]);
    if(!exact){
        assert(!writes.some(v=>v.tabNameOverridesById?.[10]));assert(!writes.some(v=>v.spaces?.some(s=>s.id==='red'&&s.temporaryTabs.includes(10))));
        assert(local.spaceTabSnapshot.some(r=>r.tabId===4&&r.nameOverride?.name==='W2 Only'));
    }
});

test('Blank tab without history has no work on status alone',async()=>{
    // Ordinary no-URL tab, no legacy rows to settle.
    tabs.push({id:44,windowId:1,index:2,pinned:false,incognito:false,groupId:-1,status:'loading'});
    const store=new SpaceStore();store.install();await store.dispatch({action:'get'});await store.chain;
    assert.equal(store.restoreQueue.length,0);assert(store.provisional.has(44));
    const calls=[];for(const [obj,key]of [[chrome.tabs,'query'],[chrome.storage.local,'set'],[chrome.storage.session,'set']]){
        const fn=obj[key].bind(obj);obj[key]=async(...args)=>{calls.push(key);return fn(...args);};
    }
    for(const status of ['complete','complete'])chrome.tabs.onUpdated.emit(44,{status},{...tabs[2],status});
    await store.chain;assert.deepEqual(calls,[]);
});

for (const anchorPosition of [0,1,2]) test(`Cold named Today never adopts a rival with delayed anchor at position ${anchorPosition}`, async () => {
    const F='https://today.test/duplicate', X='https://today.test/independent-anchor';
    const row=(id,windowId,index,url=F)=>({id,windowId,index,url,pinned:false,incognito:false,groupId:-1,status:'complete'});
    const {durableRestartQueue}=await import('../../durable-today-layout.js');
    tabs=[row(1,1,0),row(2,1,1)];
    local.spaces=[{...space('blue',[1]),name:'Blue'},{...space('home',[2]),name:'Home'}];
    chrome.tabs.get=async id=>structuredClone(tabs.find(t=>t.id===id));
    const warm=new SpaceStore(); await warm.dispatch({action:'get'});
    await Utils.setTabNameOverride(1,F,'Kept Blue by original');
    await Utils.setTabNameOverride(2,F,'Kept Home by original');
    await warm.run(()=>warm.persist());
    const ordered=[3,4];ordered.splice(anchorPosition,0,5);
    for(const [index,id] of ordered.entries()) {
        const t=row(id,2,index,id===5?X:F);tabs.push(t);
        await warm.run(async()=>{warm.track(t,{nativeTabs:tabs,created:true});await warm.persist();});
    }
    const warmWindows=structuredClone(local.spaceWindowSnapshot), pending=structuredClone(await durableRestartQueue(local));
    assert.deepEqual(pending.map(t=>t.tabId).sort(),[1,2]);
    const sibling=warmWindows.find(w=>w.tabs.some(t=>t.url===X));
    assert(sibling && sibling.tabs.length===3 && !pending.some(t=>t.windowKey===sibling.key));

    session={};chrome.storage.session=area(session);
    const visible=[row(30,22,0),row(40,22,1)];tabs=visible.slice();
    const writes=[], setter=chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set=async value=>{
        if(Object.keys(value.tabNameOverridesById||{}).length)writes.push(structuredClone(value.tabNameOverridesById));
        return setter(value);
    };
    const expectHolding=async(current,phase)=>{
        await current.dispatch({action:'get'});await current.chain;
        assert.deepEqual(local.tabNameOverridesById,{},phase);
        assert(!local.spaces.find(s=>s.id==='blue').temporaryTabs.some(id=>[30,40].includes(id)),phase);
        assert.equal(current.restoreQueue.length,2,phase);
        assert.equal(current.restoreWindowKeys.size,0,phase);
        assert.deepEqual(local.spaceWindowSnapshot.find(w=>w.key===sibling.key),sibling,phase);
    };
    const beforeWorkerSleep=new SpaceStore();
    await expectHolding(beforeWorkerSleep,'first durable checkpoint');
    const resumed=new SpaceStore();resumed.install();
    await expectHolding(resumed,'fresh worker in same browser session');
    for(const t of [row(10,11,0),row(20,11,1)]){
        tabs.push(t);chrome.tabs.onCreated.emit(structuredClone(t));await expectHolding(resumed,'other window partial or unanchored');
    }
    for(const [index,id] of ordered.entries())if(id!==5)visible.find(t=>t.id===id*10).index=index;
    const settled=row(50,22,anchorPosition,X);
    tabs.push(settled);chrome.tabs.onCreated.emit(structuredClone(settled));
    // Full overlapping cohorts already have a separate durable ambiguity guard.
    await expectHolding(resumed,'settled sibling still cannot bypass the durable guard');
    assert.deepEqual(writes,[]);
    assert.deepEqual(mutations,[]);
});

for (const outcome of ['same worker', 'stale session after worker replacement', 'genuine retained duplicate']) {
    test(`A named legacy duplicate needs a genuine indexed strip after an observed close: ${outcome}`, async () => {
        const F = 'https://restore.example.invalid/duplicate';
        const X = 'https://restore.example.invalid/anchor';
        const Y = 'https://restore.example.invalid/sibling';
        const row = (id, windowId, index, url = F) => ({id, windowId, index, url, status:'complete', pinned:false, incognito:false, groupId:-1});
        const history = (key, urls) => ({key, tabs:urls.map((url,index)=>({url,index,pinned:false}))});
        const pending = {windowKey:'existing-a', tabId:1, tabIndex:0, section:'temporaryTabs', spaceId:'b',
            order:0, url:F, nameOverride:'Old first occurrence'};
        local.spaces = [space('a',[30]), space('b')];
        // Chrome storage preserves explicit nulls; the generic test mock treats
        // them as defaults. Exact checkpoint readback needs the native rule.
        chrome.storage.local.get = async keys => {
            const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || local);
            return Object.fromEntries(names.map(key => [key, structuredClone(Object.hasOwn(local,key) ? local[key] : keys?.[key])]));
        };
        local.spaceWindowSnapshot = [history('existing-a',[F,F,X]), history('sibling',[F,X,Y])];
        local.spaceTabSnapshot = [pending];
        Object.assign(session, { activeSpaces:{11:'a'}, spaceWindowKeys:[[11,'existing-a']],
            spaceRestoreWindowKeys:[[11,'existing-a']], spaceRestoreQueue:[pending] });
        tabs = [row(10,11,0), row(30,11,1,X)];
        let store = new SpaceStore();
        store.install();
        await store.dispatch({action:'get'});
        assert.equal(store.restoreQueue.length,1);
        assert(store.recoveryCandidates.has(10));
        assert(!local.spaceTabSnapshot.some(r=>r.tabId===10), 'unsettled tab is not already a local positive witness');
        const before = structuredClone(session.spaceRestoreQueue);
        const held = outcome !== 'genuine retained duplicate';
        const assertHold = () => {
            assert.equal(store.restoreQueue[0]?.legacyDuplicateCloseHold,true);
            assert.equal(session.spaceRestoreQueue[0]?.legacyDuplicateCloseHold,true);
            assert.equal(local.spaceTabSnapshot.find(r=>r.tabId===1)?.legacyDuplicateCloseHold,true);
            assert.deepEqual(local.tabNameOverridesById || {},{});
        };
        if (held) {
            tabs = [row(30,11,0,X)];
            chrome.tabs.onRemoved.emit(10,{windowId:11,isWindowClosing:false});
            assert.equal(store.restoreQueue[0]?.legacyDuplicateCloseHold,true, 'negative evidence precedes queued matching');
            await store.chain;
            assertHold();
        }
        if (outcome === 'stale session after worker replacement') {
            session.spaceRestoreQueue = before; // the local checkpoint finished, the session write did not
            for (const event of Object.values(chrome.tabs)) if (event.listeners) event.listeners = [];
            store = new SpaceStore();
            store.install();
            await store.dispatch({action:'get'});
            assertHold();
        }

        // The competing strip now has its own independent full anchor. The
        // primary strip arrives all at once, not as a compacted singleton.
        const rival = [row(40,22,0), row(50,22,1,X), row(60,22,2,Y)];
        tabs.push(...rival);
        for (const tab of rival) chrome.tabs.onCreated.emit(tab);
        await store.chain;
        tabs.find(t=>t.id===30).index=2;
        const arrivals = held ? [row(20,11,0), row(70,11,1)] : [row(20,11,1)];
        tabs.push(...arrivals);
        for (const tab of arrivals) chrome.tabs.onCreated.emit(tab);
        await store.chain;
        if (held) {
            assertHold();
            assert(!local.spaces.find(s=>s.id==='b').temporaryTabs.some(id=>[20,70].includes(id)));
        } else {
            assert.equal(store.restoreQueue.length,0);
            assert.deepEqual(Object.keys(local.tabNameOverridesById || {}).map(Number),[10]);
            assert.deepEqual(local.spaces.find(s=>s.id==='b').temporaryTabs,[10]);
        }
        assert.deepEqual(mutations,[]);
    });
}

// Two same-URL rows arrive before their identifying third tab. A close and
// exact same-slot refill must remain a different history from no close at all.
for (const mode of ['no close', 'close/refill', 'worker restart, stale session', 'creation still queued']) {
    test(`Unbound duplicate, replacement and late anchor: ${mode}`, async () => {
        const F='https://restore.test/f', X='https://restore.test/x';
        const row=(id,index,url=F)=>({id,index,windowId:11,url,status:'complete',pinned:false,incognito:false,groupId:-1});
        const record={windowKey:'primary', tabId:11, tabIndex:1, url:F, spaceId:'b', section:'temporaryTabs', order:0,
            nameOverride:{title:'Only original 11'}};
        local.spaces=[space('a'),space('b')];
        local.spaceTabSnapshot=[record];
        local.spaceWindowSnapshot=[{key:'primary',tabs:[F,F,X].map((url,index)=>({url,index,pinned:false}))}];
        session.spaceRestoreQueue=[record];
        session.activeSpaces={11:'a'};
        tabs=mode==='creation still queued'?[row(210,0)]:[row(210,0),row(211,1)];
        let store=new SpaceStore();store.install();await store.dispatch({action:'get'});
        assert.equal(store.restoreWindowKeys.size,0);
        if(mode==='creation still queued'){
            const victim={...row(211,1),url:'',pendingUrl:F};
            tabs.push(victim);chrome.tabs.onCreated.emit(victim);
            assert(!store.liveTabs.has(211),'creation has not yet been ingested');
        }else assert(store.recoveryCandidates.has(211));
        const before=structuredClone(session.spaceRestoreQueue);
        if(mode !== 'no close'){
            tabs=tabs.filter(t=>t.id!==211);
            chrome.tabs.onRemoved.emit(211,{windowId:11,isWindowClosing:false});
            assert.deepEqual(store.restoreQueue[0]?.legacyDuplicateCloseHold?.windowIds,[11]);
            await store.chain;
            assert.deepEqual(local.spaceTabSnapshot.find(r=>r.tabId===11)?.legacyDuplicateCloseHold?.windowIds,[11]);
            if(mode.startsWith('worker restart')){
                session.spaceRestoreQueue=before; // canonical local persisted before worker interruption
                for(const event of Object.values(chrome.tabs))if(event.listeners)event.listeners=[];
                store=new SpaceStore();store.install();await store.dispatch({action:'get'});
                assert.deepEqual(store.restoreQueue[0]?.legacyDuplicateCloseHold?.windowIds,[11]);
            }
            const refill=row(999,1);
            tabs.push(refill);chrome.tabs.onCreated.emit(refill);await store.chain;
        }
        assert.deepEqual(local.tabNameOverridesById||{},{}, 'not recovered before delayed anchor');
        const anchor=row(220,2,X);
        tabs.push(anchor);chrome.tabs.onCreated.emit(anchor);await store.chain;
        if(mode==='no close'){
            assert.deepEqual(local.tabNameOverridesById,{211:record.nameOverride});
            assert.equal(ownerOf(store.spaces,211)?.id,'b');
            assert.equal(store.restoreQueue.length,0);
        }else{
            assert.deepEqual(local.tabNameOverridesById||{},{});
            assert.equal(ownerOf(store.spaces,999)?.id,'a');
            assert.equal(ownerOf(store.spaces,210)?.id,'a');
            assert.equal(store.restoreQueue.length,1);
            assert.deepEqual(store.restoreQueue[0].nameOverride,record.nameOverride);
        }
        assert.deepEqual(mutations,[]);
    });
}


test('Unbound close captured while initial storage read is still queued excludes same-slot refill', async () => {
    const F='https://restore.test/early-f',X='https://restore.test/early-x';
    const native=(id,index,url=F)=>({id,index,windowId:11,url,pinned:false,incognito:false,status:'complete',groupId:-1});
    const record={windowKey:'w',tabId:11,tabIndex:1,url:F,spaceId:'b',section:'temporaryTabs',order:0,nameOverride:{title:'Original only'}};
    local.spaces=[space('a'),space('b')];
    local.spaceTabSnapshot=[record];session.spaceRestoreQueue=[record];session.activeSpaces={11:'a'};
    local.spaceWindowSnapshot=[{key:'w',tabs:[F,F,X].map((url,index)=>({url,index,pinned:false}))}];
    const store=new SpaceStore();store.install();
    tabs=[native(210,0),native(211,1)];
    chrome.tabs.onCreated.emit(tabs[1]);
    tabs.pop();chrome.tabs.onRemoved.emit(211,{windowId:11,isWindowClosing:false});
    tabs.push(native(999,1),native(220,2,X));
    chrome.tabs.onCreated.emit(tabs[1]);chrome.tabs.onCreated.emit(tabs[2]);
    await store.chain;
    assert.deepEqual(local.tabNameOverridesById||{},{});
    assert.equal(ownerOf(store.spaces,999)?.id,'a');
    assert.deepEqual(store.restoreQueue.map(r=>r.tabId),[11]);
    assert.deepEqual(mutations,[]);
});

for (const [prior, commit] of [['','committed'], ['https://restore.test/previous','committed'], ['https://restore.test/previous','pending'], ['https://restore.test/same','departed']]) {
    test(`An existing row updated to an alias then removed before tracking cannot attest a fresh tab: ${prior || 'blank'} / ${commit}`, async () => {
        const F='https://restore.test/same',X='https://restore.test/identifying';
        const tab=(id,index,url)=>({id,index,url,windowId:11,pinned:false,incognito:false,groupId:-1,status:'complete'});
        const original={windowKey:'original',tabId:11,tabIndex:1,url:F,spaceId:'b',section:'temporaryTabs',order:0,nameOverride:{title:'Original only'}};
        local.spaces=[space('a'),space('b')]; local.spaceTabSnapshot=[original];
        local.spaceWindowSnapshot=[{key:'original',tabs:[F,F,X].map((url,index)=>({index,url,pinned:false}))}];
        session.spaceRestoreQueue=[original]; session.activeSpaces={11:'a'};
        tabs=[tab(210,0,F),tab(211,1,prior)];
        const store=new SpaceStore();store.install();await store.dispatch({action:'get'});
        assert.equal(store.restoreWindowKeys.size,0);
        assert(!store.pendingCreations.has(211),'this row was not a pending creation');
        const before=store.liveTabs.get(211)?.url;
        if(commit==='pending'){tabs[1].pendingUrl=F;chrome.tabs.onUpdated.emit(211,{pendingUrl:F},structuredClone(tabs[1]));}
        else{tabs[1].url=commit==='departed'?'https://restore.test/other':F;chrome.tabs.onUpdated.emit(211,{url:tabs[1].url},structuredClone(tabs[1]));}
        assert.equal(store.liveTabs.get(211)?.url,before,'the native update is still queued');
        tabs.pop();chrome.tabs.onRemoved.emit(211,{windowId:11,isWindowClosing:false});
        tabs.push(tab(999,1,F),tab(220,2,X));
        chrome.tabs.onCreated.emit(tabs[1]);chrome.tabs.onCreated.emit(tabs[2]);
        await store.chain;
        assert.deepEqual(local.tabNameOverridesById||{},{});
        assert.equal(ownerOf(store.spaces,999)?.id,'a');
        assert.deepEqual(store.restoreQueue.map(r=>r.tabId),[11]);
        assert.deepEqual(mutations,[]);
    });
}

test('Moving a compromised duplicate strip cannot launder its late-arriving legacy identity', async context => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const F='https://restore.test/move-f', X='https://restore.test/move-x', Y='https://restore.test/other';
    const tab=(id,windowId,index,url)=>({id,windowId,index,url,pinned:false,incognito:false,groupId:-1,status:'complete'});
    const record={windowKey:'original',tabId:11,tabIndex:1,url:F,spaceId:'b',section:'temporaryTabs',order:0,nameOverride:{title:'Original only'}};
    local.spaces=[space('a'),space('b')];local.spaceTabSnapshot=[record];
    local.spaceWindowSnapshot=[{key:'original',tabs:[F,F,X].map((url,index)=>({index,url,pinned:false}))}];
    session.spaceSession=false;
    const event=()=>({listeners:[],addListener(fn){this.listeners.push(fn)},emit(...args){for(const fn of this.listeners)fn(...args)}});
    chrome.tabs.onDetached=event();chrome.tabs.onAttached=event();
    chrome.tabs.get=async id=>structuredClone(tabs.find(t=>t.id===id));
    tabs=[tab(210,1,0,F),tab(211,1,1,F)];
    const store=new SpaceStore();store.install();await store.dispatch({action:'get'});
    tabs=tabs.filter(t=>t.id!==211);chrome.tabs.onRemoved.emit(211,{windowId:1,isWindowClosing:false});await store.chain;
    const refill=tab(999,1,1,F),filler=tab(212,1,2,Y);
    tabs.push(refill,filler);chrome.tabs.onCreated.emit(refill);chrome.tabs.onCreated.emit(filler);await store.chain;
    const carried=[tabs.find(t=>t.id===210),refill];
    for(const [index,t] of carried.entries()){
        chrome.tabs.onDetached.emit(t.id,{oldWindowId:1,oldPosition:t.index});
        t.windowId=2;t.index=index;
        chrome.tabs.onAttached.emit(t.id,{newWindowId:2,newPosition:index});
    }
    filler.index=0;await store.chain;
    assert.deepEqual(store.restoreQueue[0]?.legacyDuplicateCloseHold?.windowIds,[1,2]);
    const anchor=tab(220,2,2,X);tabs.push(anchor);chrome.tabs.onCreated.emit(anchor);await store.chain;
    // onDetached schedules a later write. Finish it while this test still owns the mock browser.
    context.mock.timers.tick(200);
    await store.chain;
    assert.deepEqual(local.tabNameOverridesById||{},{});
    assert.equal(ownerOf(store.spaces,999)?.id,'a');
    assert.deepEqual(store.restoreQueue.map(r=>r.tabId),[11]);
    assert.deepEqual(mutations,[]);
});

for (const start of ['before initialization','after initialization']) {
    test(`Rejected canonical veto write keeps the known close through a retry: ${start}`, async () => {
        const F='https://restore.test/retry-f', X='https://restore.test/retry-x';
        const tab=(id,index,url=F)=>({id,index,windowId:11,url,pinned:false,incognito:false,status:'complete',groupId:-1});
        const record={windowKey:'w',tabId:11,tabIndex:1,url:F,spaceId:'b',section:'temporaryTabs',order:0,nameOverride:{title:'Original only'}};
        local.spaces=[space('a'),space('b')];local.spaceTabSnapshot=[record];session.spaceRestoreQueue=[record];session.activeSpaces={11:'a'};
        local.spaceWindowSnapshot=[{key:'w',tabs:[F,F,X].map((url,index)=>({url,index,pinned:false}))}];
        let rejected=0;
        const write=chrome.storage.local.set;
        chrome.storage.local.set=async data=>{
            if(!rejected && data.spaceTabSnapshot?.some(r=>r.legacyDuplicateCloseHold)){rejected++;throw Error('Synthetic one-time veto checkpoint rejection');}
            await write(data);
        };
        tabs=[tab(210,0),tab(211,1)];
        const store=new SpaceStore();store.install();
        if(start==='after initialization')await store.dispatch({action:'get'});
        else chrome.tabs.onCreated.emit(tabs[1]);
        tabs.pop();chrome.tabs.onRemoved.emit(211,{windowId:11,isWindowClosing:false});
        if(start==='after initialization')await store.chain;
        tabs.push(tab(999,1),tab(220,2,X));chrome.tabs.onCreated.emit(tabs[1]);chrome.tabs.onCreated.emit(tabs[2]);
        await store.chain;
        assert.equal(rejected,1);
        assert.deepEqual(local.tabNameOverridesById||{},{});
        assert.equal(ownerOf(store.spaces,999)?.id,'a');
        assert.deepEqual(store.restoreQueue.map(r=>r.tabId),[11]);
        assert.deepEqual(local.spaceTabSnapshot.find(r=>r.tabId===11)?.legacyDuplicateCloseHold?.windowIds,[11]);
        assert.equal(store.uncommittedLegacyCloseGuards.size,0,'guard retired after successful local write, not before');
        assert.deepEqual(mutations,[]);
    });
}

// Use the real queue and persist a previous browser session. The new strip
// is different, so the old layout must remain unresolved throughout the open.
async function savedSplitAfterRestart(t, { priorUrl = 'about:blank', destinationOverlap = false,
    lateCreation = false, pending = false, queuedChange, duringQuery } = {}) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    chrome.windows.onRemoved = event();
    chrome.tabs.onAttached = event();
    chrome.tabs.onDetached = event();
    const originals = ['right', 'left'].map((title, index) => ({
        id: String(20 - index), title, parentId: 'a', url: 'https://example.test/' + title
    }));
    const nodes = [{ id: 'root', title: 'Arcify' }, ...['a', 'b'].map(id => ({ id, parentId: 'root', title: id })),
        ...structuredClone(originals)];
    Object.assign(chrome.bookmarks, {
        search: async query => structuredClone(nodes.filter(node => Object.entries(query).every(([k,v]) => node[k] === v))),
        get: async id => structuredClone(nodes.filter(node => node.id === id)),
        getChildren: async parent => structuredClone(nodes.filter(node => node.parentId === parent)),
        create: async values => {
            const node = { id: '23', ...values };
            nodes.push(node);
            return structuredClone(node);
        }
    });
    const seed = (id, windowId, index, url) => ({ id, windowId, index, url, active: index === 0,
        groupId: -1, splitViewId: -1, pinned: false, incognito: false, status: 'complete' });
    local.spaces = [space('a', [1, 2]), space('b')];
    tabs = [seed(1, 1, 0, priorUrl), seed(2, 1, 1, destinationOverlap ? originals[0].url : 'https://before.test/')];
    await new SpaceStore().dispatch({ action: 'get' });
    for (const key of Object.keys(session)) delete session[key];
    tabs = [seed(11, 11, 0, 'about:blank'), seed(12, 11, 1, 'https://after.test/')];
    const store = new SpaceStore();
    // Finish the debounced split projection and any activation work before
    // the next test replaces the browser and its storage.
    t.after(async () => {
        t.mock.timers.tick(200);
        await store.chain;
    });
    store.install();
    await store.dispatch({ action: 'activate', windowId: 11, spaceId: 'a' });
    const tab = id => tabs.find(t => t.id === id);
    const creations = [], splits = [], provisionalAtSplit = [];
    Object.assign(chrome.tabs, {
        get: async id => structuredClone(tab(id)),
        create: async opts => {
            const out = seed(100 + creations.length, opts.windowId, tabs.length, opts.url);
            tabs.push(out);
            creations.push(structuredClone(out));
            if (!lateCreation) chrome.tabs.onCreated.emit(structuredClone(out));
            return structuredClone(out);
        },
        createSplit: async ids => {
            splits.push([...ids]);
            provisionalAtSplit.push(...ids.filter(id => store.layoutProvisional.has(id)));
            if (lateCreation === 'split') for (const created of creations) chrome.tabs.onCreated.emit(created);
            for (const id of ids) {
                tab(id).splitViewId = 87;
                chrome.tabs.onUpdated.emit(id, { splitViewId: 87 }, structuredClone(tab(id)));
            }
            return 87;
        },
        unsplit: async () => assert.fail('unexpected unsplit'),
        update: async (id, opts) => {
            if (opts.active) for (const t of tabs) t.active = t.id === id;
            if (opts.url) {
                const change = pending ? { pendingUrl: opts.url } : { url: opts.url };
                Object.assign(tab(id), change, { status: 'loading' });
                chrome.tabs.onUpdated.emit(id, change, structuredClone(tab(id)));
                if (id === 101 && lateCreation === 'query') {
                    const query = chrome.tabs.query;
                    chrome.tabs.query = async filter => {
                        chrome.tabs.query = query;
                        for (const created of creations) chrome.tabs.onCreated.emit(created);
                        return query(filter);
                    };
                }
                if (id === 101 && (queuedChange || duringQuery)) store.run(() => {
                    queuedChange?.({ store, nodes, tab });
                    if (!duringQuery) return;
                    const query = chrome.tabs.query;
                    chrome.tabs.query = async filter => {
                        const snapshot = await query(filter);
                        if (filter.windowId === 11) {
                            chrome.tabs.query = query;
                            duringQuery({ tab, nodes });
                        }
                        return snapshot;
                    };
                });
            }
            if (opts.active) chrome.tabs.onActivated.emit({ tabId: id, windowId: 11 });
            return structuredClone(tab(id));
        }
    });
    const run = (action, extra = {}) => runSplitPinAction(store, {
        type: 'splitPinAction', action, windowId: 11, spaceId: 'a', bookmarkFolderId: 'a', ...extra
    });
    const entries = originals.map(({ id: bookmarkId, ...rest }) => ({ bookmarkId, ...rest }));
    const { bookmarkId } = await run('saveFromBookmarks', { entries });
    assert.equal(tabs.length, 2);
    const activate = () => run('activate', { bookmarkId, deferFocusConfirmation: true });
    const list = () => run('list');
    function checkPreserved() {
        assert.equal(creations.length, 2);
        assert.deepEqual(splits, [[100, 101]]);
        assert.equal(tabs.length, 4);
        assert.deepEqual(nodes.filter(n => originals.some(o => o.id === n.id)), originals);
    }
    return { store, activate, list, bookmarkId, originals, provisionalAtSplit, checkPreserved };
}

for (const [name, options] of [
    ['historical blank', {}],
    ['navigation pending', { pending: true }],
    ['late onCreated', { priorUrl: 'https://old.test/', lateCreation: 'split' }],
    ['onCreated during the witness read', { priorUrl: 'https://old.test/', lateCreation: 'query' }]
]) test('saved split recognizes only the freshly opened panes after restart with ' + name, async t => {
    const fixture = await savedSplitAfterRestart(t, options);
    const { store, bookmarkId, activate, list } = fixture;
    const ids = [100, 101];
    assert.deepEqual((await activate()).tabIds, ids);
    if (!options.lateCreation) {
        assert.deepEqual(fixture.provisionalAtSplit, ids);
        assert.equal(store.layoutProvisional.has(11), true, 'unrelated blank stays protected');
    }
    const receipt = session[SPLIT_PIN_SESSION_KEY]['11:' + bookmarkId];
    assert.equal(receipt.version, 2);
    assert.equal(receipt.splitViewId, 87);
    assert.deepEqual(receipt.tabIds, ids);
    const current = await list();
    assert.equal(current.activePaneId, 100);
    assert.deepEqual(current.linkedSplitIndicators, [{ bookmarkId, paneIds: ids, live: true }]);
    for (const [index, t] of tabs.slice(2).entries()) {
        assert.equal(t.pendingUrl || t.url, fixture.originals[index].url);
        t.url = t.pendingUrl || t.url;
        delete t.pendingUrl;
        t.status = 'complete';
        chrome.tabs.onUpdated.emit(t.id, { url: t.url, status: t.status }, structuredClone(t));
    }
    await chrome.tabs.update(101, { active: true });
    const settled = await list();
    assert.equal(settled.activePaneId, 101);
    assert.deepEqual(settled.pins[0].tabIds, ids);
    assert.deepEqual(await activate(), { tabIds: ids, reused: true });
    fixture.checkPreserved();
});

for (const [name, options] of [
    ['a destination remains in recovery', { destinationOverlap: true }],
    ['a pending destination would reenter recovery', { pending: true, destinationOverlap: true }],
    ['a pending destination is protected without historical blanks', {
        priorUrl: 'https://after.test/', pending: true, destinationOverlap: true
    }],
    ['a competing navigation starts', { queuedChange: ({ tab }) => { tab(100).pendingUrl = 'https://elsewhere.test/'; } }],
    ['a competing navigation races the final read', { duringQuery: ({ tab }) => {
        tab(100).pendingUrl = 'https://elsewhere.test/';
        chrome.tabs.onUpdated.emit(100, { pendingUrl: tab(100).pendingUrl }, structuredClone(tab(100)));
    } }],
    ['a binding races the final read', { duringQuery: () => {
        local.pinnedTabStatesById = { 100: { bookmarkId: '20' } };
        chrome.storage.onChanged.emit({ pinnedTabStatesById: { newValue: local.pinnedTabStatesById } }, 'local');
    } }],
    ['the panes reverse', { queuedChange: ({ tab }) => { tab(100).index = 3; tab(101).index = 2; } }],
    ['the saved marker changes', { queuedChange: ({ nodes }) => { nodes.at(-1).title = 'Changed'; } }],
    ['the Space changes', { queuedChange: ({ store }) => { store.active[11] = 'b'; } }],
    ['another receipt wins', { queuedChange: () => { session[SPLIT_PIN_SESSION_KEY] = { '11:23': { tabIds: [300, 301] } }; } }]
]) test('saved split leaves both panes open without claiming them when ' + name, async t => {
    const fixture = await savedSplitAfterRestart(t, options);
    await assert.rejects(fixture.activate(), /Split View pin or its Space changed/);
    await fixture.store.chain;
    if (options.pending) for (const t of tabs.slice(2)) {
        t.url = t.pendingUrl;
        delete t.pendingUrl;
        chrome.tabs.onUpdated.emit(t.id, { url: t.url }, structuredClone(t));
    }
    await fixture.store.chain;
    if (options.destinationOverlap) assert.equal(fixture.store.layoutProvisional.has(100), true);
    assert.deepEqual(session[SPLIT_PIN_SESSION_KEY]?.['11:23'], name === 'another receipt wins' ? { tabIds: [300, 301] } : undefined);
    fixture.checkPreserved();
});
