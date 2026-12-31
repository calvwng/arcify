import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';
import { enqueueBookmarkOperation } from '../../bookmark-writer.js';
import { applySpacePatch } from '../../space-store.js';
import { moveSpace } from '../../space-order.js';
import { createNativeSplitWriteGuard } from '../../native-split-safety.js';

// Import and initialize the real sidebar and all its modules against a DOM.
// Only browser facilities and persisted fixtures are substituted; no source
// extraction or replacement implementation of the event/render paths is used.
const { window } = parseHTML(await readFile(new URL('../../sidebar.html', import.meta.url), 'utf8'));
const { document } = window;
window.innerHeight = 800; window.innerWidth = 300;
window.HTMLElement.prototype.getBoundingClientRect = function () { return this._rect || { top: 10, bottom: this.classList.contains('space-content') ? 700 : 40, left: 0, right: 280, width: 280, height: this.classList.contains('space-content') ? 690 : 30 }; };
window.HTMLElement.prototype.scrollTo = () => {};
// LinkeDOM exposes the select getter but does not implement browser assignment.
Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
    get() { return this.querySelector('option[selected]')?.value || ''; },
    set(value) { for (const option of this.querySelectorAll('option')) option.toggleAttribute('selected', option.value === value); }
});
const listeners = () => {
    const callbacks = [];
    return { callbacks, addListener(callback) { callbacks.push(callback); },
        removeListener(callback) { const index = callbacks.indexOf(callback); if (index >= 0) callbacks.splice(index, 1); },
        async emit(...args) { await Promise.all([...callbacks].map(callback => callback(...args))); } };
};
const onChanged = listeners();
const tabs = [1, 2, 3].map(id => ({ id, windowId: 10, active: id === 2, pinned: false, title: `Tab ${id}`, url: `https://tab-${id}.test/` }));
let storedSpaces;
const local = { tabGroupImportDismissed: true };
const settings = { invertTabOrder: false, syncTabGroups: false, showAllOpenTabsInCollapsedFolders: true };
const session = { activeSpaces: { 10: 'alpha' } };
let tree, writes = [], alerts = [], nextId = 10, hooks = {};
const bookmark = (id, tabId = null) => ({ id, title: id, url: tabId ? tabs[tabId - 1].url : `https://${id}.test/` });
function resetData() {
    tree = { id: 'root', title: 'Arcify', children: [{ id: 'p', title: 'Alpha', children: [
        bookmark('a', 1), { id: 'f', title: 'Folder', children: [bookmark('b', 2), bookmark('closed')] },
        { id: 'g', title: 'Empty', children: [] }, bookmark('c')
    ] }] };
    storedSpaces = [{ id: 'alpha', name: 'Alpha', color: 'blue', bookmarkFolderId: 'p', spaceBookmarks: [1, 2], temporaryTabs: [3] }];
    Object.assign(local, { spaces: storedSpaces, pinnedTabStatesById: { 1: { bookmarkId: 'a', pinnedUrl: tabs[0].url }, 2: { bookmarkId: 'b', pinnedUrl: tabs[1].url } },
        'folderCollapsed:f': true, 'folderCollapsed:g': true });
    writes = []; alerts = [];
}
resetData();
function nodes(node = tree, parentId = null) { return [{ ...node, parentId }, ...(node.children || []).flatMap(child => nodes(child, node.id))]; }
function getNode(id, node = tree) { return node.id === id ? node : (node.children || []).map(child => getNode(id, child)).find(Boolean); }
const ids = parent => getNode(parent).children.map(node => node.id);
const allIds = () => nodes().map(node => node.id).sort();
const area = state => ({ async get(keys, callback) {
    if (state === local) await hooks.storageRead?.(keys);
    const result = typeof keys === 'string' ? { [keys]: structuredClone(state[keys]) } : structuredClone({ ...(Array.isArray(keys) ? {} : keys), ...state });
    if (state === local) await hooks.storageReadResult?.(keys, result);
    callback?.(result); return result;
}, async set(next) {
    if (state === local) await hooks.beforeStorageSet?.(next);
    Object.assign(state, structuredClone(next));
    if (state === local) await hooks.storageSet?.(next);
}, async remove() {} });
const onActivated = listeners();

globalThis.window = window;
globalThis.document = document;
globalThis.Event = window.Event;
globalThis.Node = window.Node;
globalThis.alert = message => alerts.push(message);
globalThis.localStorage = { getItem() { return null; }, setItem() {} };
globalThis.getComputedStyle = () => ({ getPropertyValue() { return ''; } });
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.MutationObserver = window.MutationObserver;
globalThis.chrome = {
    runtime: { onMessage: listeners(), getURL: path => `chrome-extension://fixture/${path}`, getManifest: () => ({ version: 'test' }),
        async sendMessage(message) {
            if (message.type === 'splitPinAction' && hooks.splitAction) return hooks.splitAction(message);
            if (message.type === 'splitPinAction') return { success: true, pins: (local.splitPinsV1?.pins || []).map(pin => ({ ...pin, tabIds: [] })) };
            if (message.type === 'favoriteStore') return { success: true, favorites: [], nativeTabs: tabs.filter(tab => tab.pinned) };
            if (message.type === 'sidebarTour') return { success: true, state: null };
            if (message.type === 'bookmarkOrder') {
                try {
                    const result = await enqueueBookmarkOperation(message.operation, { beforeWrite: createNativeSplitWriteGuard(message.guardTab) });
                    hooks.bookmarkCommitted?.(message.operation.relocation);
                    return { success: true, ...result };
                } catch (error) { return { success: false, error: error.message, code: error.code, moved: error.moved, createdId: error.createdId }; }
            }
            if (message.type === 'arcifySharedToday') return { success: true, entries: [] };
            if (message.type === 'reorderSpaceWithUndo') {
                storedSpaces = moveSpace(storedSpaces, message);
                return { success: true, spaces: structuredClone(storedSpaces), undoToken: 'test-undo-token' };
            }
            assert.equal(message.type, 'spaceStore');
            if (message.action === 'get') { const result = structuredClone(storedSpaces); return { success: true, spaces: result }; }
            if (message.action === 'patch') storedSpaces = applySpacePatch(storedSpaces, message.before, message.after);
            if (message.action === 'reorder') storedSpaces = moveSpace(storedSpaces, message);
            if (message.action === 'activate') session.activeSpaces[message.windowId] = message.spaceId;
            return { success: true, spaces: structuredClone(storedSpaces) };
        } },
    storage: { onChanged, local: area(local), sync: area(settings), session: area(session) },
    windows: { getCurrent(_options, callback) { if (callback) callback({ id: 10 }); return Promise.resolve({ id: 10 }); } },
    tabs: { createSplit() {}, unsplit() {}, onActivated, ...Object.fromEntries(['onCreated', 'onUpdated', 'onRemoved', 'onAttached', 'onDetached', 'onMoved'].map(name => [name, listeners()])),
        async query(query) { return structuredClone(tabs.filter(tab => (!query.windowId || tab.windowId === query.windowId) && (!query.active || tab.active) && (query.pinned === undefined || query.pinned === tab.pinned))); },
        async get(id, callback) { const result = structuredClone(tabs.find(tab => tab.id === id)); callback?.(result); return result; } },
    bookmarks: { ...Object.fromEntries(['onChanged', 'onMoved', 'onRemoved'].map(name => [name, listeners()])), async get(id) { await hooks.bookmarkGet?.(id); return structuredClone(nodes().filter(node => node.id === id)); },
        async search({ title }) { return structuredClone(nodes().filter(node => node.title === title)); },
        async getChildren(id) { return structuredClone((getNode(id)?.children || []).map(node => ({ ...node, parentId: id }))); },
        async move(id, { parentId, index }) {
            const node = getNode(id), parent = nodes().find(item => item.children?.some(child => child.id === id));
            if (!node || !parent) throw new Error('Missing bookmark');
            const oldParent = getNode(parent.id);
            oldParent.children.splice(oldParent.children.findIndex(child => child.id === id), 1);
            getNode(parentId).children.splice(index, 0, node);
            writes.push({ kind: 'move', id, parentId, index });
            await chrome.bookmarks.onMoved.emit(id, { parentId, oldParentId: parent.id, index });
            return structuredClone(node);
        },
        async create(data) { const node = { ...data, id: `created-${nextId++}` }; getNode(data.parentId).children.splice(data.index, 0, node); writes.push({ kind: 'create', id: node.id }); await hooks.afterCreate?.(node); return structuredClone(node); },
        async remove(id) {
            const parent = nodes().find(item => item.children?.some(child => child.id === id));
            const [node] = getNode(parent.id).children.splice(getNode(parent.id).children.findIndex(child => child.id === id), 1);
            writes.push({ kind: 'remove', id });
            await chrome.bookmarks.onRemoved.emit(id, { parentId: parent.id, node });
            await hooks.afterRemove?.(id);
        }
    },
    tabGroups: { async query() { return []; } }
};
// Capture the asynchronous DOMContentLoaded callback so initialization failures
// fail this test instead of being lost in event dispatch.
const domReady = [];
const originalAddListener = document.addEventListener.bind(document);
document.addEventListener = (name, callback, ...rest) => {
    if (name === 'DOMContentLoaded') domReady.push(callback);
    else originalAddListener(name, callback, ...rest);
};
await import('../../sidebar.js');
await Promise.all(domReady.map(callback => callback()));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const row = id => document.querySelector(`#spacesList [data-bookmark-id="${id}"]`);
const root = () => document.querySelector('#spacesList [data-tab-type="pinned"]');
const temporary = () => document.querySelector('#spacesList [data-tab-type="temporary"]');
function rect(element, top, height = 30) { element._rect = { top, bottom: top + height, left: 12, right: 270, width: 258, height }; }
function drag(element, type, y = 100, extra = {}) {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: 30, clientY: y, dataTransfer: { setData() {} }, ...extra });
    element.dispatchEvent(event); return event;
}
async function reset({ inverted = false, todayInverted = false, empty = false } = {}) {
    resetData();
    settings.invertTabOrder = inverted;
    local.todayOrderRepresentation = { version: 1, inverted: todayInverted };
    if (empty) { getNode('p').children = []; storedSpaces[0].spaceBookmarks = []; storedSpaces[0].temporaryTabs = [1, 2, 3]; local.pinnedTabStatesById = {}; }
    await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
    await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' });
    await wait(180);
    alerts = []; writes = [];
}
async function drop(source, target, y) {
    const handle = source.classList.contains('folder') ? source.querySelector(':scope > .folder-header') : source;
    drag(handle, 'dragstart'); drag(target, 'dragover', y);
    drag(target, 'drop', y); drag(handle, 'dragend'); await wait(180);
}

test('actual sidebar persists folder reorder and keeps every descendant identity', async () => {
    await reset(); const before = allIds();
    assert.equal(row('f').firstElementChild.draggable, true);
    rect(row('a'), 80);
    await drop(row('f'), row('a'), 81);
    assert.deepEqual(ids('p'), ['f', 'a', 'g', 'c']);
    assert.deepEqual(ids('f'), ['b', 'closed']);
    assert.deepEqual(allIds(), before);
    assert(writes.length > 0 && writes.every(write => write.kind === 'move'));
    assert.deepEqual(alerts, []);
});

test('actual sidebar nests an empty folder, then moves it back beside the whole parent', async () => {
    await reset(); const before = allIds();
    rect(row('f').firstElementChild, 80, 32);
    await drop(row('g'), row('f').firstElementChild, 96);
    assert.deepEqual(ids('p'), ['a', 'f', 'c']); assert.deepEqual(ids('f'), ['b', 'closed', 'g']);
    rect(row('f').firstElementChild, 80, 32);
    await drop(row('g'), row('f').firstElementChild, 111);
    assert.deepEqual(ids('p'), ['a', 'f', 'g', 'c']); assert.deepEqual(ids('f'), ['b', 'closed']);
    assert.deepEqual(allIds(), before); assert.deepEqual(alerts, []);
});

for (const inverted of [false, true]) test(`projected open tab drops preserve canonical bookmark order (inverted=${inverted})`, async () => {
    await reset({ inverted });
    assert.equal(row('b').parentElement.className, 'folder-collapsed-tabs');
    rect(row('c'), 100);
    await drop(row('b'), row('c'), 101);
    assert.deepEqual(ids('f'), ['closed']);
    assert.deepEqual(ids('p'), inverted ? ['a', 'f', 'g', 'c', 'b'] : ['a', 'f', 'g', 'b', 'c']);
    assert.deepEqual(alerts, []);
});

test('dropping after a projected row uses the hidden sibling as its persisted insertion reference', async () => {
    await reset(); rect(row('b'), 100);
    await drop(row('c'), row('b'), 126);
    assert.deepEqual(ids('f'), ['b', 'c', 'closed']); assert.deepEqual(ids('p'), ['a', 'f', 'g']);
    assert.deepEqual(alerts, []);
});

test('folder self/cycle and temporary-section attempts do not mutate bookmark or visible hierarchy', async () => {
    await reset(); const before = allIds(), order = ids('p');
    rect(row('b'), 100);
    await drop(row('f'), row('b'), 101);
    await drop(row('f'), temporary(), 101);
    await drop(row('c'), temporary(), 101);
    assert.deepEqual(ids('p'), order); assert.deepEqual(allIds(), before);
    assert(row('f').parentElement === root(), 'The folder must remain at the root');
    assert(row('c').parentElement === root(), 'The bookmark must remain at the root');
    assert.deepEqual(writes, []); assert.deepEqual(alerts, []);
});

test('temporary-to-pinned insertion creates exactly one bookmark at the indicated empty slot', async () => {
    await reset({ empty: true });
    const source = temporary().querySelector('[data-tab-id="3"]');
    await drop(source, root(), 20);
    assert.equal(ids('p').length, 1);
    assert.equal(getNode(ids('p')[0]).url, tabs[2].url);
    assert.equal(writes.filter(write => write.kind === 'create').length, 1);
    assert(storedSpaces[0].spaceBookmarks.includes(3));
    assert(!storedSpaces[0].temporaryTabs.includes(3));
    assert.deepEqual(alerts, []);
});

test('Escape and leaving a folder cancel the delayed auto-open and remove feedback', async () => {
    for (const cancel of ['Escape', 'dragleave']) {
        await reset(); const source = row('c'), header = row('f').firstElementChild;
        rect(header, 80, 32);
        drag(source, 'dragstart'); drag(header, 'dragover', 96);
        assert(header.classList.contains('sidebar-drop-inside'));
        if (cancel === 'Escape') { const event = new window.Event('keydown', { bubbles: true }); event.key = 'Escape'; document.dispatchEvent(event); }
        else drag(root(), 'dragleave', 96, { relatedTarget: temporary() });
        await wait(280);
        assert(row('f').classList.contains('collapsed'));
        assert.equal(header.classList.contains('sidebar-drop-inside'), false);
        assert.equal(document.querySelector('.sidebar-drop-anchor').hidden, true);
        drag(source, 'dragend');
        assert.deepEqual(writes, []);
    }
});

test('a stale bookmark baseline fails safely and restores the saved tree', async () => {
    await reset();
    const source = row('f'); rect(row('a'), 80);
    drag(source.firstElementChild, 'dragstart'); drag(row('a'), 'dragover', 81);
    getNode('p').children.reverse(); // Simulate another editor before this drop commits.
    const saved = ids('p');
    drag(row('a'), 'drop', 81); drag(source.firstElementChild, 'dragend'); await wait(180);
    assert.deepEqual(ids('p'), saved); assert.deepEqual(writes, []);
    assert.equal(alerts.length, 1); assert.match(alerts[0], /changed before/);
    assert.deepEqual([...root().children].filter(element => element.dataset.bookmarkId).map(element => element.dataset.bookmarkId), saved);
});

for (const inverted of [false, true]) for (const todayInverted of [false, true]) test(`live pin-to-temporary drop keeps all other bookmarks and the indicated tab order (bookmarks=${inverted}, Today=${todayInverted})`, async () => {
    await reset({ inverted, todayInverted });
    const target = temporary().querySelector('[data-tab-id="3"]'); rect(target, 100);
    await drop(row('a'), target, 101);
    assert.deepEqual(ids('p'), ['f', 'g', 'c']); assert.deepEqual(ids('f'), ['b', 'closed']);
    assert.deepEqual(storedSpaces[0].temporaryTabs, todayInverted ? [3, 1] : [1, 3]);
    assert.deepEqual([...temporary().querySelectorAll('.tab[data-tab-id]')].map(row => Number(row.dataset.tabId)), [1, 3]);
    assert.deepEqual(writes, [{ kind: 'remove', id: 'a' }]);
    assert.deepEqual(alerts, []);
});

test('temporary tab reorder persists the indicated slot without touching bookmarks', async () => {
    await reset({ empty: true });
    const source = temporary().querySelector('[data-tab-id="1"]');
    const target = temporary().querySelector('[data-tab-id="3"]'); rect(target, 100);
    await drop(source, target, 128);
    assert.deepEqual(storedSpaces[0].temporaryTabs, [2, 3, 1]);
    assert.deepEqual(writes, []); assert.deepEqual(alerts, []);
});

test('hover opens a collapsed folder without changing its resolved inside destination', async () => {
    await reset(); const source = row('c'), header = row('f').firstElementChild; rect(header, 80, 32);
    drag(source, 'dragstart'); drag(header, 'dragover', 96);
    assert(header.classList.contains('sidebar-drop-inside'));
    await wait(280);
    assert.equal(row('f').classList.contains('collapsed'), false);
    assert(header.classList.contains('sidebar-drop-inside'));
    drag(header, 'drop', 96); drag(source, 'dragend'); await wait(180);
    assert.deepEqual(ids('f'), ['b', 'closed', 'c']);
    assert.deepEqual(alerts, []);
});

test('folder sync policy rejects nesting before showing feedback or saving', async () => {
    await reset();
    settings.syncTabGroups = true;
    await onChanged.emit({ syncTabGroups: { newValue: true } }, 'sync');
    rect(row('f').firstElementChild, 80, 32);
    const source = row('g'), header = row('f').firstElementChild;
    drag(source.firstElementChild, 'dragstart');
    const over = drag(header, 'dragover', 96);
    assert.equal(over.defaultPrevented, false);
    assert.equal(header.classList.contains('sidebar-drop-inside'), false);
    drag(header, 'drop', 96); drag(source.firstElementChild, 'dragend'); await wait(180);
    assert.deepEqual(ids('p'), ['a', 'f', 'g', 'c']); assert.deepEqual(writes, []); assert.deepEqual(alerts, []);
    settings.syncTabGroups = false;
    await onChanged.emit({ syncTabGroups: { newValue: false } }, 'sync');
});

test('a folder cannot advertise the native Chrome favorites strip as a drop destination', async () => {
    await reset(); const source = row('f');
    drag(source.firstElementChild, 'dragstart');
    const favorites = document.getElementById('pinnedFavicons');
    const event = drag(favorites, 'dragover', 25);
    assert.equal(event.defaultPrevented, false);
    assert.equal(event.dataTransfer.dropEffect, 'none');
    assert.equal(favorites.classList.contains('drag-over'), false);
    assert.equal(document.querySelector('.drop-indicator-vertical'), null);
    drag(source.firstElementChild, 'dragend');
    assert.deepEqual(writes, []);
});


async function resetSpaces() {
    await reset();
    for (const id of ['beta', 'gamma']) {
        storedSpaces.push({ id, name: id, color: 'blue', bookmarkFolderId: id, spaceBookmarks: [], temporaryTabs: [] });
        tree.children.push({ id, title: id, children: [] });
    }
    await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
    await wait(180);
}
const spaceChips = () => [...document.querySelectorAll('#spaceSwitcher button[data-space-id]')];
const chipIds = () => spaceChips().map(button => button.dataset.spaceId);
function spaceRects() {
    spaceChips().forEach((button, index) => { button._rect = { left: index * 90, width: 80, right: index * 90 + 80, top: 720, bottom: 752, height: 32 }; });
}

test('actual sidebar Space drag saves relative order, preserves membership/selection and does not touch bookmarks', async () => {
    await resetSpaces(); spaceRects();
    const baseline = structuredClone(storedSpaces), active = structuredClone(session.activeSpaces);
    const source = spaceChips()[2], target = spaceChips()[0];
    drag(source, 'dragstart', 730); drag(target, 'dragover', 730, { clientX: 1 });
    assert(target.classList.contains('space-drop-before'));
    drag(target, 'drop', 730, { clientX: 1 });
    drag(source, 'click', 730, { detail: 1 }); drag(source, 'dragend', 730);
    await wait(180);
    assert.deepEqual(chipIds(), ['gamma', 'alpha', 'beta']);
    assert.deepEqual(storedSpaces.map(space => space.id), chipIds());
    assert.deepEqual(session.activeSpaces, active);
    for (const space of storedSpaces) assert.deepEqual(space, baseline.find(old => old.id === space.id));
    assert.deepEqual(writes, []); assert.deepEqual(alerts, []);
});

test('actual sidebar defers bookmark/storage refresh during Space drag and cancels cleanly', async () => {
    await resetSpaces(); spaceRects();
    const source = spaceChips()[2]; drag(source, 'dragstart', 730);
    storedSpaces[0].name = 'Renamed Alpha'; tree.children[0].title = 'Renamed Alpha';
    await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
    await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' });
    await wait(180); assert(source.isConnected); assert.equal(spaceChips()[0].querySelector('.space-switcher-name').textContent, 'Alpha');
    drag(document, 'keydown', 730, { key: 'Escape' }); await wait(180);
    assert.deepEqual(chipIds(), ['alpha', 'beta', 'gamma']);
    assert.equal(spaceChips()[0].querySelector('.space-switcher-name').textContent, 'Renamed Alpha');
    assert.equal(document.querySelector('.dragging-switcher'), null); assert.deepEqual(writes, []);
});

test('actual sidebar keyboard ordering persists and repeated renders install one handler', async () => {
    await resetSpaces();
    for (let i = 0; i < 3; i++) {
        await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(150);
    }
    drag(spaceChips()[2], 'keydown', 730, { key: 'ArrowLeft', altKey: true, shiftKey: true });
    await wait(180); assert.deepEqual(chipIds(), ['alpha', 'gamma', 'beta']);
    drag(spaceChips()[1], 'keydown', 730, { key: 'ArrowLeft', altKey: true, shiftKey: true });
    await wait(180); assert.deepEqual(chipIds(), ['gamma', 'alpha', 'beta']);
    assert.deepEqual(storedSpaces.map(space => space.id), chipIds());
    assert.deepEqual(writes, []); assert.equal(session.activeSpaces[10], 'alpha');
});


test('actual sidebar rapid keyboard moves use the acknowledged order before scheduled refresh', async () => {
    await resetSpaces();
    drag(spaceChips()[0], 'keydown', 730, { key: 'ArrowRight', altKey: true, shiftKey: true });
    await wait(10); assert.deepEqual(chipIds(), ['beta', 'alpha', 'gamma']);
    drag(spaceChips()[1], 'keydown', 730, { key: 'ArrowRight', altKey: true, shiftKey: true });
    await wait(10); assert.deepEqual(chipIds(), ['beta', 'gamma', 'alpha']);
    assert.deepEqual(storedSpaces.map(space => space.id), chipIds());
    await wait(180); assert.deepEqual(chipIds(), ['beta', 'gamma', 'alpha']);
});

test('native Split rows cannot start ordinary sidebar drag', async () => {
    tabs[1].splitViewId = 71;
    try {
        await reset();
        const source = row('b'), before = structuredClone(storedSpaces), bookmarkIds = allIds();
        const start = drag(source, 'dragstart');
        assert(start.defaultPrevented); assert.equal(document.querySelector('.dragging'), null);
        assert.match(document.getElementById('favoritesDropNotice').textContent, /End Split View/);
        assert.deepEqual(storedSpaces, before); assert.deepEqual(allIds(), bookmarkIds); assert.deepEqual(writes, []);
    } finally { delete tabs[1].splitViewId; }
});

test('a native split appearing during drag is rejected before a projected bookmark or anchor can move', async () => {
    await reset(); const source = row('b'), target = row('c'), before = structuredClone(storedSpaces), beforeTree = structuredClone(tree);
    rect(target, 100); drag(source, 'dragstart'); drag(target, 'dragover', 101);
    tabs[1].splitViewId = 72;
    try {
        drag(target, 'drop', 101); drag(source, 'dragend'); await wait(200);
        assert.deepEqual(tree, beforeTree); assert.deepEqual(storedSpaces, before); assert.deepEqual(writes, []);
        assert(alerts.some(message => /End Split View/.test(message)));
        assert.equal(row('b').parentElement.className, 'folder-collapsed-tabs'); assert.deepEqual(ids('f'), ['b', 'closed']);
    } finally { delete tabs[1].splitViewId; }
});


for (const phase of ['root-read', 'created', 'binding-read', 'binding-write']) test(`quick pin rechecks native split at ${phase} boundary`, async () => {
    await reset(); const before = structuredClone(storedSpaces), beforeBindings = structuredClone(local.pinnedTabStatesById);
    if (phase === 'root-read') hooks.bookmarkGet = async id => { if (id === 'p') { hooks.bookmarkGet = null; tabs[2].splitViewId = 81; } };
    else hooks.afterCreate = async () => {
        hooks.afterCreate = null;
        if (phase === 'created') tabs[2].splitViewId = 81;
        else if (phase === 'binding-read') hooks.storageRead = async key => { if (key === 'pinnedTabStatesById') { hooks.storageRead = null; tabs[2].splitViewId = 81; } };
        else hooks.storageSet = async next => { if (next.pinnedTabStatesById) { hooks.storageSet = null; tabs[2].splitViewId = 81; } };
    };
    try {
        await chrome.runtime.onMessage.emit({ command: 'toggleSpacePin', tabId: 3 }); await wait(220);
        assert.deepEqual(storedSpaces, before); assert.deepEqual(local.pinnedTabStatesById, beforeBindings);
        assert.equal(writes.filter(write => write.kind === 'create').length, phase === 'root-read' ? 0 : 1);
        const message = document.getElementById('favoritesDropNotice').textContent;
        assert.match(message, /End Split View/);
        if (phase !== 'root-read') assert.match(message, /bookmark was saved.*live-tab update.*Nothing was retried/);
        await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(180);
        assert(temporary().querySelector('[data-tab-id="3"]')); assert.deepEqual(local.pinnedTabStatesById, beforeBindings); assert.deepEqual(storedSpaces, before);
    } finally { hooks = {}; delete tabs[2].splitViewId; }
});

for (const phase of ['root-read', 'created', 'binding-read', 'binding-write']) test(`live bookmark drop rechecks native split at ${phase} boundary`, async () => {
    await reset(); const before = structuredClone(storedSpaces), beforeBindings = structuredClone(local.pinnedTabStatesById);
    const source = temporary().querySelector('[data-tab-id="3"]'), target = row('c'); rect(target, 100);
    if (phase === 'root-read') hooks.bookmarkGet = async id => { if (id === 'p') { hooks.bookmarkGet = null; tabs[2].splitViewId = 82; } };
    else hooks.afterCreate = async () => {
        hooks.afterCreate = null;
        if (phase === 'created') tabs[2].splitViewId = 82;
        else if (phase === 'binding-read') hooks.storageRead = async key => { if (key === 'pinnedTabStatesById') { hooks.storageRead = null; tabs[2].splitViewId = 82; } };
        else hooks.storageSet = async next => { if (next.pinnedTabStatesById) { hooks.storageSet = null; tabs[2].splitViewId = 82; } };
    };
    try {
        await drop(source, target, 101);
        assert.deepEqual(storedSpaces, before); assert.deepEqual(local.pinnedTabStatesById, beforeBindings);
        assert.equal(writes.filter(write => write.kind === 'create').length, phase === 'root-read' ? 0 : 1);
        assert(alerts.some(message => /End Split View/.test(message)));
        if (phase !== 'root-read') assert(alerts.some(message => /bookmark was saved.*live-tab update.*Nothing was retried/.test(message)));
        await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(180);
        assert(temporary().querySelector('[data-tab-id="3"]')); assert.deepEqual(local.pinnedTabStatesById, beforeBindings); assert.deepEqual(storedSpaces, before);
    } finally { hooks = {}; delete tabs[2].splitViewId; }
});


for (const phase of ['lookup', 'deleted', 'binding-write']) test(`saved-pin demotion stops native split at ${phase} without changing ownership`, async () => {
    await reset(); const before = structuredClone(storedSpaces), bindings = structuredClone(local.pinnedTabStatesById);
    if (phase === 'lookup') hooks.bookmarkGet = async id => { if (id === 'p') { hooks.bookmarkGet = null; tabs[1].splitViewId = 91; } };
    else hooks.afterRemove = async () => {
        hooks.afterRemove = null;
        if (phase === 'deleted') tabs[1].splitViewId = 91;
        else hooks.storageSet = async next => { if (next.pinnedTabStatesById) { hooks.storageSet = null; tabs[1].splitViewId = 91; } };
    };
    try {
        await drop(row('b'), temporary(), 101);
        assert.deepEqual(storedSpaces, before); assert.deepEqual(local.pinnedTabStatesById, bindings);
        assert.equal(writes.filter(write => write.kind === 'remove').length, phase === 'lookup' ? 0 : 1);
        assert(alerts.some(message => /End Split View/.test(message)));
        if (phase !== 'lookup') assert(alerts.some(message => /saved pin was removed.*Nothing was retried or recreated/.test(message)));
        await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(180);
        assert.deepEqual(storedSpaces, before); assert.deepEqual(local.pinnedTabStatesById, bindings);
        assert(document.querySelector('#spacesList [data-tab-id="2"]'), 'The same native tab remains represented even when a deleted bookmark requires fallback rendering');
    } finally { hooks = {}; delete tabs[1].splitViewId; }
});

// Folder toggles stay immediate even while the real sidebar builds a detached
// replacement. Gate recovery too, so a transient stale commit cannot be hidden
// by a later correct repaint.
function renderGate() {
    let reached, release, entered = false;
    const ready = new Promise(resolve => { reached = resolve; });
    const blocked = new Promise(resolve => { release = resolve; });
    return { ready, release, get entered() { return entered; }, async pause() { entered = true; reached(); await blocked; } };
}
async function until(predicate, message) {
    const deadline = Date.now() + 2500;
    while (!predicate()) {
        assert(Date.now() < deadline, message);
        await wait(5);
    }
}
async function reached(gate) {
    let timer;
    try { await Promise.race([gate.ready, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Render gate not reached')), 2500); })]); }
    finally { clearTimeout(timer); }
}
function toggleFolder(id = 'f') {
    row(id).querySelector(':scope > .folder-header').dispatchEvent(new window.Event('click', { bubbles: true }));
}
function assertFolder(collapsed) {
    assert.equal(row('f').classList.contains('collapsed'), collapsed);
    assert.equal(row('f').getAttribute('aria-expanded'), String(!collapsed));
    assert.equal(row('f').querySelector(':scope > .folder-content').classList.contains('collapsed'), collapsed);
    assert.equal(row('f').querySelector('.folder-toggle').getAttribute('aria-expanded'), String(!collapsed));
    assert.equal(row('b').parentElement.className, collapsed ? 'folder-collapsed-tabs' : 'folder-content');
    assert.equal(document.querySelectorAll('#spacesList [data-bookmark-id="b"]').length, 1);
}
async function startFolderRefresh(path) {
    if (path === 'coordinator') await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' });
    // Settings now coalesce through the coordinator. The native attachment
    // handler still has a real direct-render path; dispatch without awaiting
    // the deliberate render gate, and surface any asynchronous failure.
    else {
        // This race deliberately targets a full saved-tree read. A Today-only
        // attachment can now correctly skip it, so establish a bookmark revision
        // first without scheduling a coordinator render or mutating fixture data.
        await chrome.bookmarks.onChanged.emit('f', { title: getNode('f').title });
        void chrome.tabs.onAttached.emit(2, { newWindowId: 10 }).catch(error => alerts.push(error.message));
    }
}
function folderRaceViewport() {
    const content = root().closest('.space-content');
    const originalRect = window.HTMLElement.prototype.getBoundingClientRect;
    const originalFocus = window.HTMLElement.prototype.focus;
    let focused = document.body, top = 400;
    const scrollWrites = [];
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => focused });
    window.HTMLElement.prototype.focus = function (options) { focused = this; this.focusOptions = options; };
    Object.defineProperties(content, {
        scrollHeight: { configurable: true, value: 1200 },
        clientHeight: { configurable: true, value: 210 },
        scrollTop: { configurable: true, get: () => top, set(value) { top = value; scrollWrites.push(value); } }
    });
    window.HTMLElement.prototype.getBoundingClientRect = function () {
        // The active bookmark is deliberately offscreen. An accidental reveal
        // during folder-state recovery would visibly change scrollTop.
        const top = this.dataset.tabId === '2' ? -300 : 10;
        if (this === content) return { top: 0, bottom: 210, left: 0, right: 280, width: 280, height: 210 };
        return { top, bottom: top + 30, left: 0, right: 280, width: 280, height: 30 };
    };
    row('f').querySelector('.folder-toggle').focus();
    return {
        assert() {
            assert.equal(content.scrollTop, 400);
            assert(scrollWrites.every(value => value === 400), 'Folder recovery must never transiently reveal the offscreen active tab');
            assert(document.activeElement === row('f').querySelector('.folder-toggle'), 'Focus must stay on the managed folder control');
        },
        restore() {
            window.HTMLElement.prototype.getBoundingClientRect = originalRect;
            window.HTMLElement.prototype.focus = originalFocus;
            delete document.activeElement;
            for (const property of ['scrollHeight', 'clientHeight', 'scrollTop']) delete content[property];
        }
    };
}
function folderRaceBaseline() {
    const baseline = structuredClone({ tree, storedSpaces, tabs, session, bindings: local.pinnedTabStatesById });
    return () => {
        assert.deepEqual({ tree, storedSpaces, tabs, session, bindings: local.pinnedTabStatesById }, baseline,
            'A folder repaint cannot change bookmarks, tab ownership, bindings, selection or browser tabs');
        assert.deepEqual(writes, []);
        assert.deepEqual(alerts, []);
    };
}

for (const path of ['coordinator', 'direct']) {
    for (const scenario of ['expand', 'collapse', 'rapid toggles']) test(`folder ${scenario} survives an older ${path} render without a stale commit`, async () => {
        await reset();
        if (scenario === 'collapse') {
            toggleFolder();
            await until(() => local['folderCollapsed:f'] === false, 'Initial expansion must persist');
        }
        const old = row('f'), oldRender = renderGate(), recovery = renderGate();
        const viewport = folderRaceViewport(), assertUnchanged = folderRaceBaseline();
        const folderWrites = [];
        let reads = 0;
        hooks.storageRead = key => (Array.isArray(key) && key.includes('folderCollapsed:g')) ? (++reads === 1 ? oldRender.pause() : reads === 2 ? recovery.pause() : undefined) : undefined;
        hooks.storageSet = next => { if ('folderCollapsed:f' in next) folderWrites.push(next['folderCollapsed:f']); };
        const collapsed = scenario === 'collapse';
        try {
            await startFolderRefresh(path); await reached(oldRender);
            assert(row('f') === old);
            toggleFolder(); assertFolder(collapsed); viewport.assert();
            if (scenario === 'rapid toggles') {
                toggleFolder(); assertFolder(true);
                toggleFolder(); assertFolder(false);
            }
            await until(() => folderWrites.length === (scenario === 'rapid toggles' ? 3 : 1), 'Every toggle must persist in order');
            assert.deepEqual(folderWrites, scenario === 'rapid toggles' ? [false, true, false] : [collapsed]);
            oldRender.release();
            await until(() => recovery.entered || row('f') !== old, 'Recovery must start after rejecting the old render');
            assert(row('f') === old, 'The stale detached tree must never replace the clicked folder');
            await reached(recovery);
            assertFolder(collapsed); viewport.assert();
            recovery.release();
            await until(() => row('f') !== old, 'A fresh repaint must complete');
            assertFolder(collapsed); viewport.assert();
            assert.deepEqual(document.activeElement.focusOptions, { preventScroll: true });
            assert.equal(local['folderCollapsed:f'], collapsed);
            assertUnchanged();
        } finally {
            hooks = {}; oldRender.release(); recovery.release(); viewport.restore();
            await wait(150);
        }
    });

    test(`folder toggle fences a pending ${path} storage read and waits for its durable write`, async () => {
        await reset();
        const old = row('f'), oldRead = renderGate(), write = renderGate(), recovery = renderGate();
        const viewport = folderRaceViewport(), assertUnchanged = folderRaceBaseline();
        let first = true, recovering = false;
        hooks.storageReadResult = (key, result) => {
            if (Array.isArray(key) && key.includes('folderCollapsed:f') && first) {
                first = false; assert.equal(result['folderCollapsed:f'], true); return oldRead.pause();
            }
        };
        hooks.beforeStorageSet = next => 'folderCollapsed:f' in next ? write.pause() : undefined;
        hooks.storageRead = key => Array.isArray(key) && key.includes('folderCollapsed:g') && recovering ? recovery.pause() : undefined;
        try {
            await startFolderRefresh(path); await reached(oldRead);
            toggleFolder(); assertFolder(false); await reached(write);
            assert.equal(local['folderCollapsed:f'], true, 'The test holds the write before persistence');
            oldRead.release();
            await wait(180); // Let recovery start; its folder read must wait for the held write.
            assert(row('f') === old, 'Neither the old render nor recovery may replace the live toggle with unpersisted state');
            assertFolder(false); viewport.assert();
            recovering = true; write.release(); await reached(recovery);
            assert(row('f') === old); assert.equal(local['folderCollapsed:f'], false);
            recovery.release();
            await until(() => row('f') !== old, 'Recovery must finish after the pending write');
            assertFolder(false); viewport.assert(); assertUnchanged();
        } finally {
            hooks = {}; oldRead.release(); write.release(); recovery.release(); viewport.restore();
            await wait(150);
        }
    });

    for (const change of [false, undefined]) test(`external folder state ${change === false ? 'expansion' : 'removal'} invalidates an older ${path} render`, async () => {
        await reset();
        if (change === undefined) {
            toggleFolder();
            await until(() => local['folderCollapsed:f'] === false, 'Initial expansion must persist');
        }
        const old = row('f'), oldRender = renderGate(), recovery = renderGate();
        const viewport = folderRaceViewport(), assertUnchanged = folderRaceBaseline();
        let reads = 0;
        hooks.storageRead = key => (Array.isArray(key) && key.includes('folderCollapsed:g')) ? (++reads === 1 ? oldRender.pause() : reads === 2 ? recovery.pause() : undefined) : undefined;
        try {
            await startFolderRefresh(path); await reached(oldRender);
            const oldValue = local['folderCollapsed:f'];
            if (change === undefined) delete local['folderCollapsed:f'];
            else local['folderCollapsed:f'] = change;
            await onChanged.emit({ 'folderCollapsed:f': { oldValue, newValue: change } }, 'local');
            oldRender.release();
            await until(() => recovery.entered || row('f') !== old, 'Recovery must start after the external state change');
            assert(row('f') === old, 'An external state event fences direct renders as well as coordinated renders');
            await reached(recovery);
            recovery.release();
            await until(() => row('f') !== old, 'External state change must repaint');
            assertFolder(change !== false); viewport.assert(); assertUnchanged();
        } finally {
            hooks = {}; oldRender.release(); recovery.release(); viewport.restore();
            await wait(150);
        }
    });
}

test('folder storage changes repaint an idle sidebar without affecting unrelated or sync storage', async () => {
    await reset();
    const original = row('f'), viewport = folderRaceViewport(), assertUnchanged = folderRaceBaseline();
    try {
        await onChanged.emit({ unrelated: { newValue: 1 } }, 'local');
        await onChanged.emit({ 'folderCollapsed:f': { newValue: false } }, 'sync');
        await wait(160);
        assert(row('f') === original);
        local['folderCollapsed:f'] = false;
        await onChanged.emit({ 'folderCollapsed:f': { oldValue: true, newValue: false } }, 'local');
        await until(() => row('f') !== original, 'An idle sidebar must receive the changed folder state');
        assertFolder(false); viewport.assert(); assertUnchanged();
    } finally { viewport.restore(); await wait(150); }
});

for (const todayInverted of [false, true]) test(`saved reversal and prospective placement cannot reorder existing Today rows (frozen=${todayInverted})`, async () => {
    await reset({ todayInverted });
    tabs.push(...[4, 5].map(id => ({ id, windowId: 10, pinned: false, active: false, title: `Tab ${id}`, url: `https://tab-${id}.test/` })));
    storedSpaces[0].temporaryTabs = [3, 4, 5];
    try {
        await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local'); await wait(180);
        const before = structuredClone(storedSpaces), bookmarkIds = allIds();
        for (const bookmarkInverted of [true, false]) for (const newTabsAtTop of [true, false]) {
            settings.invertTabOrder = bookmarkInverted; settings.todayNewTabsAtTop = newTabsAtTop;
            await onChanged.emit({ invertTabOrder: { newValue: bookmarkInverted }, todayNewTabsAtTop: { newValue: newTabsAtTop } }, 'sync'); await wait(180);
            assert.deepEqual([...temporary().querySelectorAll('.tab[data-tab-id]')].map(row => Number(row.dataset.tabId)), todayInverted ? [5, 4, 3] : [3, 4, 5]);
            assert.deepEqual([...root().children].filter(row => row.dataset.bookmarkId).map(row => row.dataset.bookmarkId), bookmarkInverted ? ['c', 'g', 'f', 'a'] : ['a', 'f', 'g', 'c']);
            assert.deepEqual(storedSpaces, before); assert.deepEqual(allIds(), bookmarkIds); assert.deepEqual(writes, []);
            assert.equal(temporary().dataset.todayOrderInverted, String(todayInverted));
        }
    } finally { tabs.splice(3); delete settings.todayNewTabsAtTop; await reset(); }
});

for (const todayInverted of [false, true]) for (const inverted of [false, true]) {
    test(`unavailable bookmark tree preserves saved-pin and Today orders independently (Today=${todayInverted}, saved=${inverted})`, async () => {
        await reset({ todayInverted, inverted });
        tabs.push({ id: 4, windowId: 10, pinned: false, active: false, title: 'Other Today tab', url: 'https://tab-4.test/' });
        storedSpaces[0].temporaryTabs = [3, 4];
        const before = structuredClone(storedSpaces), beforeTree = structuredClone(tree), beforeBindings = structuredClone(local.pinnedTabStatesById);
        try {
            hooks.bookmarkGet = id => { if (id === 'p') throw new Error('Bookmark tree unavailable'); };
            await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
            await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(180);
            assert(root().querySelector('.bookmark-association-error'));
            const fallback = [...temporary().querySelectorAll('.favorite-fallback')];
            const today = [...temporary().querySelectorAll('.tab:not(.favorite-fallback)')];
            assert.deepEqual(fallback.map(row => Number(row.dataset.tabId)), inverted ? [2, 1] : [1, 2]);
            assert.deepEqual(today.map(row => Number(row.dataset.tabId)), todayInverted ? [4, 3] : [3, 4]);
            assert.deepEqual(fallback.map(row => row.dataset.bookmarkId), inverted ? ['b', 'a'] : ['a', 'b']);
            assert(fallback.every(row => !row.draggable));
            const allRows = [...temporary().querySelectorAll('.tab[data-tab-id]')];
            assert.equal(allRows.length, 4); assert.equal(new Set(allRows.map(row => row.dataset.tabId)).size, 4);
            assert.deepEqual(storedSpaces, before); assert.deepEqual(tree, beforeTree);
            assert.deepEqual(local.pinnedTabStatesById, beforeBindings); assert.deepEqual(writes, []);
            delete hooks.bookmarkGet;
            await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(180);
            assert.equal(temporary().querySelector('.favorite-fallback'), null);
            assert.deepEqual([...temporary().querySelectorAll('.tab[data-tab-id]')].map(row => Number(row.dataset.tabId)), todayInverted ? [4, 3] : [3, 4]);
            assert.equal(root().querySelectorAll('[data-tab-id="1"]').length, 1);
            assert.equal(root().querySelectorAll('[data-tab-id="2"]').length, 1);
            assert.deepEqual(storedSpaces, before); assert.deepEqual(writes, []);
        } finally { delete hooks.bookmarkGet; tabs.splice(3); await reset(); }
    });
}
for (const todayInverted of [false, true]) for (const closePeer of [false, true]) test(`new Today top survives an actual stale sidebar drag inverted=${todayInverted} closePeer=${closePeer}`, async () => {
    const originalTabs = structuredClone(tabs);
    await reset({ empty: true, todayInverted }); settings.todayNewTabsAtTop = true;
    const sourceId = todayInverted ? 1 : 3, targetId = todayInverted ? 3 : 1;
    const source = temporary().querySelector(`[data-tab-id="${sourceId}"]`);
    const target = temporary().querySelector(`[data-tab-id="${targetId}"]`);
    try {
        rect(target, 80); drag(source, 'dragstart');
        tabs.push({ id: 4, windowId: 10, active: false, pinned: false, title: 'Tab 4', url: 'https://tab-4.test/' });
        if (todayInverted) storedSpaces[0].temporaryTabs.push(4);
        else storedSpaces[0].temporaryTabs.unshift(4);
        if (closePeer) {
            tabs.splice(tabs.findIndex(tab => tab.id === 2), 1);
            storedSpaces[0].temporaryTabs = storedSpaces[0].temporaryTabs.filter(id => id !== 2);
        }
        await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local'); await wait(180);
        assert.deepEqual([...temporary().querySelectorAll('.tab[data-tab-id]')].map(row => Number(row.dataset.tabId)),
            todayInverted ? [3, 2, 1] : [1, 2, 3], 'drag holds the stale captured rows while refresh is busy');
        drag(target, 'dragover', 81); drag(target, 'drop', 81); drag(source, 'dragend'); await wait(180);
        const expected = todayInverted ? [2, 3, 1, 4] : [4, 3, 1, 2];
        assert.deepEqual(storedSpaces[0].temporaryTabs, closePeer ? expected.filter(id => id !== 2) : expected);
        assert.deepEqual(writes, []); assert.deepEqual(alerts, []);
    } finally {
        drag(source, 'dragend'); tabs.splice(0, tabs.length, ...originalTabs);
        delete settings.todayNewTabsAtTop; await reset();
    }
});

for (const inverted of [false, true]) for (const targetKind of ['header', 'empty']) test(`closed inline split pin moves into an empty folder and back (inverted=${inverted}, ${targetKind})`, async () => {
    await reset({ inverted });
    const recipeId = '12345678-1234-4123-8123-123456789abc';
    const marker = getNode('c');
    marker.url = chrome.runtime.getURL(`saved-split.html#${recipeId}`);
    local.splitPinsV1 = { version: 1, destination: { spaceId: 'alpha', parentId: 'p' }, pins: [{ recipeId, bookmarkId: 'c', parentId: 'p', phase: 'committed' }] };
    local.savedSplitRecipesV1 = [{ id: recipeId, name: 'Pair', pages: [{ url: 'https://one.test/' }, { url: 'https://two.test/' }] }];
    local['folderCollapsed:g'] = false;
    try {
        await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(180);
        assert(row('c').classList.contains('split-pin')); assert.equal(row('c').dataset.splitLive, 'false');
        assert.equal(row('c').draggable, true);
        const baseline = structuredClone({ recipes: local.savedSplitRecipesV1, pins: local.splitPinsV1, session, tabs, spaces: storedSpaces, bindings: local.pinnedTabStatesById });
        const folder = row('g'), header = folder.firstElementChild;
        rect(header, 80, 32);
        const target = targetKind === 'header' ? header : folder.querySelector('.folder-content');
        assert(target);
        // Both DOM placement and the mock tree update precede writer
        // verification. Start the return gesture only after that response.
        const committed = [];
        hooks.bookmarkCommitted = move => {
            if (move?.kind === 'move' && move.bookmarkId === 'c') committed.push(move.parentId);
        };
        await drop(row('c'), target, targetKind === 'header' ? 96 : 125);
        await until(() => committed.includes('g'), 'The split marker move into the folder must finish');
        assert.deepEqual(ids('g'), ['c']); assert.equal(row('c').closest('.folder').dataset.bookmarkId, 'g');
        rect(row('a'), 80);
        await drop(row('c'), row('a'), 81);
        await until(() => committed.includes('p'), 'The split marker return to the root must finish');
        // Comparing the DOM objects directly can exhaust memory when Node
        // formats their cyclic LinkeDOM trees on an assertion failure.
        assert(row('c').parentElement === root(), 'The split marker must return to the root');
        assert.deepEqual(ids('g'), []);
        assert.deepEqual(committed, ['g', 'p']);
        assert.deepEqual({ recipes: local.savedSplitRecipesV1, pins: local.splitPinsV1, session, tabs, spaces: storedSpaces, bindings: local.pinnedTabStatesById }, baseline);
        assert(writes.length > 0 && writes.every(write => write.kind === 'move' && write.id === 'c'));
        assert.deepEqual(alerts, []);
    } finally { delete hooks.bookmarkCommitted; delete local.splitPinsV1; delete local.savedSplitRecipesV1; await reset(); }
});

for (const inverted of [false, true]) test(`actual Today split drag sends one pair pin operation without one-tab writes (inverted=${inverted})`, async () => {
    await reset({ empty: true, inverted });
    const original = structuredClone(tabs), requests = [];
    for (let i = 0; i < 2; i++) Object.assign(tabs[i], { index: i, groupId: -1, splitViewId: 7, incognito: false });
    hooks.splitAction = message => { requests.push(structuredClone(message)); return { success: true }; };
    try {
        await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(180);
        const source = temporary().querySelector('[data-tab-id="2"]');
        await drop(source, root(), 20);
        const pins = requests.filter(r => r.action === 'pin');
        assert.equal(pins.length, 1); assert.deepEqual(pins[0].entries.map(e => e.tabId), [1, 2]);
        assert.deepEqual(pins[0].destination, { parentId: 'p', expectedCanonicalIds: [], beforeId: null });
        assert.deepEqual(writes, []); assert.deepEqual(storedSpaces[0].temporaryTabs, [1, 2, 3]);
        assert.deepEqual(local.pinnedTabStatesById, {}); assert.deepEqual(alerts, []);
    } finally { hooks = {}; tabs.splice(0, tabs.length, ...original); await reset(); }
});

for (const inverted of [false, true]) for (const live of [false, true]) test(`actual split marker Today drop is ${live ? 'compound release' : 'not advertised'} (inverted=${inverted})`, async () => {
    await reset({ empty: true, todayInverted: inverted });
    const recipeId = '12345678-1234-4123-8123-123456789abc';
    getNode('p').children.push({ id: 'pair', title: 'Pair', url: chrome.runtime.getURL(`saved-split.html#${recipeId}`) });
    local.splitPinsV1 = { version: 1, destination: 'p', pins: [{ recipeId, bookmarkId: 'pair', parentId: 'p', phase: 'committed' }] };
    const requests = [], entries = [1, 2].map((tabId, index) => ({ tabId, index, url: tabs[index].url, groupId: -1, pinned: false, splitViewId: 7 }));
    hooks.splitAction = message => { requests.push(structuredClone(message)); return { success: true, pins: [{ bookmarkId: 'pair', tabIds: live ? [1, 2] : [], entries: live ? entries : [], splitViewId: 7 }] }; };
    try {
        await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(180);
        const source = row('pair'), target = temporary().querySelector('[data-tab-id="3"]'); rect(target, 100);
        const start = drag(source, 'dragstart'); assert.equal(start.defaultPrevented, false);
        const over = drag(target, 'dragover', 101); assert.equal(over.defaultPrevented, live);
        drag(target, 'drop', 101); drag(source, 'dragend'); await wait(180);
        const releases = requests.filter(r => r.action === 'release'); assert.equal(releases.length, live ? 1 : 0);
        if (live) {
            assert.deepEqual(releases[0].entries, entries);
            assert.deepEqual(releases[0].bookmark, { parentId: 'p', title: 'Pair', url: getNode('pair').url });
            assert.deepEqual(releases[0].today, { expectedCanonicalIds: [1, 2, 3], beforeId: inverted ? null : 3 });
        }
        assert.deepEqual(writes, []); assert.deepEqual(alerts, []);
    } finally { hooks = {}; delete local.splitPinsV1; await reset(); }
});

test('compound pin uses frozen displayed inversion when preference changes during drag', async () => {
    await reset({ empty: true });
    const original = structuredClone(tabs), requests = [];
    getNode('p').children.push(bookmark('anchor1'), bookmark('anchor2'));
    for (let i = 0; i < 2; i++) Object.assign(tabs[i], { index: i, groupId: -1, splitViewId: 7, incognito: false });
    hooks.splitAction = message => { requests.push(structuredClone(message)); return { success: true }; };
    try {
        await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(180);
        const source = temporary().querySelector('[data-tab-id="2"]'), target = row('anchor2'); rect(target, 100);
        drag(source, 'dragstart');
        settings.invertTabOrder = true;
        await onChanged.emit({ invertTabOrder: { oldValue: false, newValue: true } }, 'sync');
        drag(target, 'dragover', 101); drag(target, 'drop', 101); drag(source, 'dragend'); await wait(180);
        const pins = requests.filter(r => r.action === 'pin'); assert.equal(pins.length, 1);
        assert.deepEqual(pins[0].destination, { parentId: 'p', expectedCanonicalIds: ['anchor1', 'anchor2'], beforeId: 'anchor2' });
        assert.deepEqual(writes, []); assert.deepEqual(alerts, []);
    } finally { hooks = {}; tabs.splice(0, tabs.length, ...original); await reset(); }
});

for (const inverted of [false, true]) for (const partial of [false, true]) test(`compound release adopts acknowledged Today order before refresh without storage event (inverted=${inverted}, partial=${partial})`, async () => {
    await reset({ empty: true, todayInverted: inverted });
    const recipeId = '12345678-1234-4123-8123-123456789abc';
    getNode('p').children.push({ id: 'pair', title: 'Pair', url: chrome.runtime.getURL(`saved-split.html#${recipeId}`) });
    local.splitPinsV1 = { version: 1, destination: 'p', pins: [{ recipeId, bookmarkId: 'pair', parentId: 'p', phase: 'committed' }] };
    const entries = [1, 2].map((tabId, index) => ({ tabId, index, url: tabs[index].url, groupId: -1, pinned: false, splitViewId: 7 }));
    let released = false;
    hooks.splitAction = message => {
        if (message.action === 'release') {
            assert.deepEqual(message.today, { expectedCanonicalIds: [1, 2, 3], beforeId: null });
            storedSpaces = structuredClone(storedSpaces); storedSpaces[0].temporaryTabs = [3, 1, 2];
            local.spaces = structuredClone(storedSpaces); getNode('p').children = []; local.splitPinsV1.pins = []; released = true;
        }
        return { success: !(partial && message.action === 'release'), error: partial ? 'Metadata cleanup incomplete' : undefined, pins: released ? [] : [{ bookmarkId: 'pair', tabIds: [1, 2], entries, splitViewId: 7 }] };
    };
    try {
        await chrome.runtime.onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(180);
        const target = temporary().querySelector('[data-tab-id="3"]'); rect(target, 100);
        await drop(row('pair'), target, inverted ? 101 : 127);
        assert.equal(released, true); assert.equal(row('pair'), null);
        assert.deepEqual([...temporary().querySelectorAll('.tab[data-tab-id]')].map(node => Number(node.dataset.tabId)), inverted ? [2, 1, 3] : [3, 1, 2]);
        assert.deepEqual(alerts, partial ? ['Metadata cleanup incomplete'] : []); assert.deepEqual(writes, []);
    } finally { hooks = {}; delete local.splitPinsV1; await reset(); }
});

for (const first of ['button', 'middle click']) test('real split close sends only the rendered pair once via ' + first, async () => {
    await reset({ empty:true });
    const recipeId = '12345678-1234-4123-8123-123456789abc';
    getNode('p').children.push({ id:'pair', title:'Pair', url:chrome.runtime.getURL(`saved-split.html#${recipeId}`) });
    local.splitPinsV1 = { version:1, destination:'p', pins:[{ recipeId, bookmarkId:'pair', parentId:'p', phase:'committed' }] };
    const entries = [1,2].map((tabId,index) => ({ tabId, index, url:tabs[index].url, groupId:-1, pinned:false, splitViewId:7 }));
    const expected = structuredClone(entries), requests = [];
    let reply;
    hooks.splitAction = message => {
        if (message.action === 'close') {
            requests.push(structuredClone(message));
            return new Promise(resolve => { reply = resolve; });
        }
        return { success:true, pins:[{ bookmarkId:'pair', tabIds:[1,2], entries, splitViewId:7 }] };
    };
    try {
        await chrome.runtime.onMessage.emit({action:'arcifyBookmarksChanged'});
        await until(() => row('pair')?.dataset.splitLive === 'true', 'live split pin appeared');
        const source = row('pair'), close = source.querySelector('.tab-close');
        const middle = () => source.dispatchEvent(Object.assign(new window.Event('auxclick', {bubbles:true}), {button:1}));
        entries[0].url = 'https://late-change.test/';
        if (first === 'button') close.click();
        else middle();
        middle();
        close.click();
        assert.deepEqual(requests, [{ type:'splitPinAction', action:'close', bookmarkId:'pair', windowId:10,
            spaceId:'alpha', bookmarkFolderId:'p', entries:expected }]);
        reply({success:true});
        await until(() => !source.isConnected, 'refreshed split row');
        middle();
        assert.equal(requests.length, 1);
        const replacement = row('pair');
        replacement.dataset.bookmarkId = 'substitute';
        replacement.querySelector('.tab-close').click();
        assert.equal(requests.length, 1);
        assert.deepEqual(writes, []);
    } finally {
        reply?.({success:true});
        hooks = {}; delete local.splitPinsV1; await reset();
    }
});

test('real split list and sidebar project one verified live pin, then revalidate a linked pair after loading', async () => {
    const { runSplitPinAction } = await import('../../split-pins.js');
    await reset({ empty: true });
    const originalTabs = structuredClone(tabs);
    const originalWindow = chrome.windows.get, originalReplacement = chrome.tabs.onReplaced, originalSearch = chrome.bookmarks.search;
    try {
        chrome.windows.get = async id => ({ id, type: 'normal', incognito: false });
        chrome.tabs.onReplaced = listeners();
        chrome.bookmarks.search = async query => query.url ? structuredClone(nodes().filter(n => n.url === query.url)) : originalSearch(query);
        tabs.forEach((tab,index) => Object.assign(tab, { index, active: index === 1, status: 'complete',
            incognito: false, pinned: false, splitViewId: index < 2 ? 0 : -1, groupId: -1 }));
        const before = structuredClone(tabs);
        const store = { spaces: storedSpaces, active: { 10: 'alpha' }, run: task => task() };
        const route = { type:'splitPinAction', windowId:10, spaceId:'alpha', bookmarkFolderId:'p' };
        const entries = tabs.slice(0,2).map(({id:tabId,url,index,groupId,pinned,splitViewId}) =>
            ({tabId,url,index,groupId,pinned,splitViewId}));
        const { bookmarkId } = await runSplitPinAction(store,{...route, action:'pin', entries});
        const action = (action, extra = {}) => runSplitPinAction(store,{ ...route, bookmarkId, action, ...extra });
        hooks.splitAction = async message => ({success:true, ...await runSplitPinAction(store,message)});
        const today = () => [...temporary().querySelectorAll('.tab[data-tab-id]')].map(el => Number(el.dataset.tabId));
        const current = () => row(bookmarkId)?.getAttribute('aria-current') === 'true';
        await chrome.runtime.onMessage.emit({action:'arcifyBookmarksChanged'});
        await until(current, 'the second pane must highlight its live pin');
        assert.equal(row(bookmarkId).dataset.splitLive, 'true');
        assert.deepEqual(today(),[3]);
        // A move into a collapsed folder keeps both Today rows suppressed.
        // The one current indicator follows the outermost visible folder.
        const child = { id:'pin-child', title:'Child', children:[getNode('p').children.shift()] };
        getNode('p').children.push({ id:'pin-parent', title:'Parent', children:[child] });
        local['folderCollapsed:pin-parent'] = local['folderCollapsed:pin-child'] = true;
        await chrome.runtime.onMessage.emit({action:'arcifyBookmarksChanged'});
        await until(() => row(bookmarkId)?.closest('.folder-content.collapsed'), 'moved into collapsed folders');
        const indicator = () => document.querySelector('#spacesList .split-pin-current');
        for (const folder of ['pin-parent', 'pin-child']) {
            assert.equal(document.querySelectorAll('#spacesList .split-pin-current').length, 1);
            assert(indicator() === row(folder).querySelector(':scope > .folder-header'));
            assert.equal(indicator().getAttribute('aria-current'), 'true');
            assert(!indicator().closest('.folder-content.collapsed'));
            assert(!current());
            assert.deepEqual(today(), [3]);
            toggleFolder(folder);
        }
        assert(current());
        toggleFolder('pin-parent');
        assert(!current());
        assert(indicator() === row('pin-parent').querySelector(':scope > .folder-header'));
        toggleFolder('pin-parent');
        assert(current());
        await wait(100);
        const oldValue = session.splitPinInstancesV1;
        delete session.splitPinInstancesV1;
        await onChanged.emit({splitPinInstancesV1:{oldValue}},'session');
        await until(() => row(bookmarkId)?.dataset.splitLive === 'false', 'loss of the witness must reveal the panes');
        assert.equal(current(),false);
        assert.deepEqual(today(),[1,2,3]);
        const { candidates } = await action('attachCandidates');
        await action('attach',{candidateToken:candidates[0].candidateToken});
        await onChanged.emit({splitPinFocusLinksV1:{newValue:session.splitPinFocusLinksV1}},'session');
        await until(current, 'advisory link must highlight the same bookmark');
        tabs[1].status = 'loading';
        await chrome.tabs.onUpdated.emit(2,{status:'loading'},tabs[1]);
        assert.equal(current(),false);
        tabs[1].status = 'complete';
        await chrome.tabs.onUpdated.emit(2,{status:'complete'},tabs[1]);
        await until(current, 'completion alone must refresh the receipt');
        assert.equal(row(bookmarkId).dataset.splitLive,'false');
        assert.equal(row(bookmarkId).querySelector('.tab-remove').hidden,true);
        assert.deepEqual(today(),[1,2,3]);
        assert.deepEqual(tabs,before);
        assert.deepEqual(writes.map(w => w.kind),['create']);
    } finally {
        chrome.windows.get = originalWindow;
        chrome.tabs.onReplaced = originalReplacement;
        chrome.bookmarks.search = originalSearch;
        delete local.splitPinsV1; delete local.savedSplitRecipesV1;
        delete session.splitPinInstancesV1; delete session.splitPinFocusLinksV1;
        hooks = {};
        tabs.splice(0,tabs.length,...originalTabs);
        await reset();
    }
});

test('actual sidebar decorates an exact linked split without a new queue request or altering Today', async () => {
    await reset({ empty: true });
    const originalTabs = structuredClone(tabs);
    const recipeId = '12345678-1234-4123-8123-123456789abc';
    getNode('p').children.push({ id:'linked',title:'Linked pair',url:chrome.runtime.getURL(`saved-split.html#${recipeId}`) });
    local.splitPinsV1 = { version:1,destination:'p',pins:[{recipeId,bookmarkId:'linked',parentId:'p',phase:'committed'}] };
    let eligible=true;
    const requests=[];
    hooks.splitAction = message => {
        requests.push(message.action);
        return { success:true, pins:[{bookmarkId:'linked',tabIds:[],focusLinkPresent:true}], ...(eligible?{
            linkedSplitIndicators:[{bookmarkId:'linked',paneIds:[1,2]}],activePaneId:tabs.find(tab=>tab.active)?.id
        }:{}) };
    };
    async function select(tabId) {
        for (const tab of tabs) tab.active=tab.id===tabId;
        await onActivated.emit({windowId:10,tabId});
        await until(()=>temporary().querySelector('.tab.active')?.dataset.tabId===String(tabId),'native active pane');
    }
    try {
        await chrome.runtime.onMessage.emit({action:'arcifyBookmarksChanged'});
        await until(()=>row('linked')?.classList.contains('split-pin-current'),'initial linked decoration');
        const rowIdentity=row('linked');
        assert.equal(rowIdentity.dataset.splitLive,'false');
        assert.ok(rowIdentity.classList.contains('inactive'));
        assert.equal(rowIdentity.querySelector('.tab-remove').hidden,true);
        const afterInitial=[...requests];
        await select(3);
        assert.equal(row('linked').hasAttribute('aria-current'),false);
        await select(1);
        assert.equal(row('linked').getAttribute('aria-current'),'true');
        assert.equal(row('linked'),rowIdentity);
        assert.equal(temporary().querySelectorAll('.tab[data-tab-id]').length,3);
        await chrome.tabs.onUpdated.emit(3,{status:'loading'},tabs[2]);
        await chrome.tabs.onUpdated.emit(3,{status:'complete'},tabs[2]);
        assert.equal(row('linked').getAttribute('aria-current'),'true');
        assert.deepEqual(requests,afterInitial);
        assert.deepEqual(writes,[]);
        await chrome.tabs.onUpdated.emit(2,{status:'loading'},tabs[1]);
        assert.equal(row('linked').hasAttribute('aria-current'),false);
        await chrome.runtime.onMessage.emit({action:'arcifyBookmarksChanged'});
        await until(()=>row('linked')?.hasAttribute('aria-current'),'ordinary render revalidates decoration');
        eligible=false;
        await onChanged.emit({splitPinFocusLinksV1:{oldValue:{},newValue:{}}},'session');
        assert.equal(row('linked').hasAttribute('aria-current'),false);
        await select(2);
        assert.equal(row('linked').hasAttribute('aria-current'),false);
    } finally {
        hooks={};delete local.splitPinsV1;
        tabs.splice(0,tabs.length,...originalTabs);
        await reset();
    }
});

test('the wired saved Split refresh cannot remove a newer Space reorder result and Undo', async () => {
    await resetSpaces();
    const recipeId='12345678-1234-4123-8123-123456789abc';
    getNode('c').url=chrome.runtime.getURL(`saved-split.html#${recipeId}`);
    local.splitPinsV1={version:1,destination:{spaceId:'alpha',parentId:'p'},
        pins:[{recipeId,bookmarkId:'c',parentId:'p',phase:'committed'}]};
    local.savedSplitRecipesV1=[{id:recipeId,name:'Pair',pages:[{url:'https://one.test/'},{url:'https://two.test/'}]}];
    const originalCreate=document.createElement, originalQuery=chrome.tabs.query;
    let openCalls=0, armed=false, rejectRefresh;
    try {
        document.createElement=function(tag,...args) {
            const el=originalCreate.call(this,tag,...args);
            if(tag==='dialog'){el.showModal=()=>{};el.close=()=>{};}
            return el;
        };
        hooks.splitAction=message=>{
            if(message.action==='activate')return {success:true,openReview:true,candidates:[],openNewToken:'once'};
            if(message.action==='openNew'){assert.equal(message.candidateToken,'once');openCalls++;armed=true;return {success:true};}
            return {success:true,pins:[{bookmarkId:'c',tabIds:[]}]};
        };
        chrome.tabs.query=function(query) {
            if(armed && query.active && query.currentWindow) {
                armed=false;
                return new Promise((_,reject)=>{rejectRefresh=reject;});
            }
            return originalQuery.call(this,query);
        };
        await chrome.runtime.onMessage.emit({action:'arcifyBookmarksChanged'});
        await until(()=>row('c')?.classList.contains('split-pin'),'saved Split row');
        drag(row('c'),'click',100,{button:0});
        await until(()=>document.querySelector('[data-action="openNewSplit"]'),'open-new choice');
        document.querySelector('[data-action="openNewSplit"]').click();
        await until(()=>typeof rejectRefresh==='function','accepted Split awaiting actual sidebar refresh');
        assert.equal(document.querySelector('.split-pin-recovery-dialog'),null);
        drag(spaceChips()[2],'keydown',730,{key:'ArrowLeft',altKey:true,shiftKey:true});
        const notice=document.getElementById('favoritesDropStatus'), undo=document.getElementById('generalUndo');
        await until(()=>notice.textContent==='Space order updated.'&&!undo.hidden,'newer Space result and Undo');
        rejectRefresh(Error('fixture: superseded Split refresh failed'));
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(openCalls,1);
        assert.equal(notice.textContent,'Space order updated.');
        assert.equal(undo.hidden,false);
    } finally {
        document.createElement=originalCreate;chrome.tabs.query=originalQuery;hooks={};
        delete local.splitPinsV1;delete local.savedSplitRecipesV1;
        await reset();
    }
});

for (const [route, superseded] of [['direct',true],['chooser',true],['direct-error',true],['direct',false],['chooser',false]]) {
    test(`wired Split ${route} focus receipt ${superseded?'respects newer Undo':'continues its read-only confirmation'}`,async()=>{
        await resetSpaces();
        const id='12345678-1234-4123-8123-123456789abc';
        getNode('c').url=chrome.runtime.getURL(`saved-split.html#${id}`);
        local.splitPinsV1={version:1,destination:{spaceId:'alpha',parentId:'p'},pins:[{recipeId:id,bookmarkId:'c',parentId:'p',phase:'committed'}]};
        local.savedSplitRecipesV1=[{id,name:'Pair',pages:[{url:'https://one.test/'},{url:'https://two.test/'}]}];
        const make=document.createElement, calls=[];
        let release;
        try {
            document.createElement=function(tag,...rest) {
                const node=make.call(this,tag,...rest);
                if(tag==='dialog'){node.showModal=()=>{};node.close=()=>{};}
                return node;
            };
            hooks.splitAction=m=>{
                calls.push(m.action);
                if(m.action==='activate'&&route==='chooser')return {success:true,openReview:true,openNewToken:'no',candidates:[{candidateToken:'one',entries:[{tabId:1,index:0,title:'Pane',url:'https://one.test/'}]}]};
                if(m.action===(route==='chooser'?'focusExisting':'activate')){
                    assert.equal(m.deferFocusConfirmation,true);
                    return new Promise(resolve=>{release=()=>resolve(route==='direct-error'?{success:false,error:'Unconfirmed old receipt.'}:{success:true,activeTabId:1,confirmationToken:'proof',pendingMessage:'Checking pair.',expiresAt:Date.now()+1000});});
                }
                if(m.action==='confirmFocus'){assert.equal(m.confirmationToken,'proof');return {success:true,confirmed:false};}
                return {success:true,pins:[{bookmarkId:'c',tabIds:[]}]};
            };
            await chrome.runtime.onMessage.emit({action:'arcifyBookmarksChanged'});
            await until(()=>row('c')?.classList.contains('split-pin'),'saved Split row');
            drag(row('c'),'click',100,{button:0});
            if(route==='chooser'){
                const focus=()=>[...document.querySelectorAll('.split-pin-recovery-dialog button')].find(b=>b.textContent==='Focus existing');
                await until(focus,'choose existing pair');focus().click();
            }
            await until(()=>release,'deferred receipt');
            const notice=document.getElementById('favoritesDropStatus'),undo=document.getElementById('generalUndo');
            if(superseded){
                drag(spaceChips()[2],'keydown',730,{key:'ArrowLeft',altKey:true,shiftKey:true});
                await until(()=>notice.textContent==='Space order updated.'&&!undo.hidden,'real Space reorder and Undo');
            }
            release();
            await new Promise(resolve=>setImmediate(resolve));
            if(superseded){
                assert.equal(notice.textContent,'Space order updated.');assert.equal(undo.hidden,false);
            }else{
                await until(()=>notice.textContent==="Couldn't confirm focus on this split. No new tabs were opened.",'observed current read-only confirmation');
            }
            assert.equal(calls.filter(a=>a==='confirmFocus').length,superseded?0:1);
            assert.equal(calls.filter(a=>a==='activate').length,1);
            assert.equal(calls.filter(a=>a==='focusExisting').length,route==='chooser'?1:0);
        }finally{
            document.createElement=make;hooks={};delete local.splitPinsV1;delete local.savedSplitRecipesV1;await reset();
        }
    });
}
test('activation paints a just-projected live child without requiring another refresh', async () => {
    await reset();
    const activate = async tabId => {
        for (const tab of tabs) tab.active = tab.id === tabId;
        await onActivated.emit({windowId:10, tabId});
        await wait(80);
    };
    await activate(1);
    await onChanged.emit({showAllOpenTabsInCollapsedFolders:{newValue:false}},'sync');
    const b = row('b');
    assert.equal(b.parentElement.classList.contains('folder-content'),true);
    assert.equal(b.parentElement.classList.contains('collapsed'),true);
    await activate(2);
    assert.equal(row('b').parentElement.classList.contains('folder-collapsed-tabs'),true);
    assert.equal(row('b').classList.contains('active'),true);
});

function directFolderPreview(id) {
    const folder = row(id), header = folder.querySelector(':scope > .folder-header');
    return { folder, title: header.querySelector('.folder-title'), toggle: header.querySelector('.folder-toggle') };
}
function assertDirectFolderPreview(id, { label, summary }) {
    const { folder, title, toggle } = directFolderPreview(id);
    assert.equal(toggle.getAttribute('aria-label'), label);
    assert.equal(toggle.getAttribute('aria-description'), summary ?? null);
    assert.equal(title.getAttribute('title'), summary ?? null);
    assert.equal(toggle.getAttribute('title'), summary ?? label);
    assert.equal(toggle.getAttribute('aria-expanded'), String(!folder.classList.contains('collapsed')));
    return { folder, title, toggle };
}
test('real collapsed pinned-folder hint counts live projected bookmark once, and hover/focus do not expand or write', async () => {
    await reset();
    assert.equal(document.querySelector('.folder-search-panel'), null, 'Default-off fixture must not mount the interactive preview');
    const { folder, title, toggle } = assertDirectFolderPreview('f', { label: 'Expand folder: Folder', summary:'2 saved items: b; closed' });
    assertDirectFolderPreview('g', { label: 'Expand folder: Empty', summary:'0 saved items' });
    assert.equal(row('b').parentElement.className, 'folder-collapsed-tabs');
    const modelBefore = structuredClone(storedSpaces);
    let folderWrites = 0, bookmarkReads = 0;
    hooks.storageSet = next => { if ('folderCollapsed:f' in next) folderWrites++; };
    hooks.bookmarkGet = () => bookmarkReads++;
    try {
        for (const element of [title, toggle]) {
            drag(element, 'mouseenter');
            drag(element, 'pointerenter');
            drag(element, 'pointerover');
            drag(element, 'focus');
        }
        await wait(50);
        assert.equal(row('f'), folder);
        assert.equal(toggle.getAttribute('aria-expanded'),'false');
        assert.equal(folderWrites,0); assert.equal(bookmarkReads,0); assert.deepEqual(writes,[]);
        assert.deepEqual(storedSpaces,modelBefore);
        // The existing button action still uses the existing header toggle;
        // focus and hover above never invoked it.
        drag(toggle,'click');
        assertDirectFolderPreview('f',{ label:'Collapse folder: Folder' });
        await until(()=>local['folderCollapsed:f']===false,'persist expansion');
        assert.equal(row('b').parentElement.className,'folder-content');
        drag(directFolderPreview('f').toggle,'click');
        assertDirectFolderPreview('f',{ label:'Expand folder: Folder',summary:'2 saved items: b; closed' });
        await until(()=>local['folderCollapsed:f']===true,'persist collapse');
        assert.deepEqual(writes,[]);
    } finally {hooks={}; await reset();}
});
