import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';
import { applySpacePatch } from '../../space-store.js';
import { BookmarkUtils } from '../../bookmark-utils.js';

// Import and initialize the real sidebar and all its modules against a DOM.
// Only browser facilities and persisted fixtures are substituted; no source
// extraction or replacement implementation of the event/render paths is used.
const { window } = parseHTML(await readFile(new URL('../../sidebar.html', import.meta.url), 'utf8'));
const { document } = window;
const renderCommits = [];
const appendChild = window.HTMLElement.prototype.appendChild;
window.HTMLElement.prototype.appendChild = function (child) {
    if (child.nodeType === 11 && this.dataset.tabType === 'temporary') renderCommits.push({
        spaceId: this.closest('.space')?.dataset.spaceId, text: child.textContent
    });
    return appendChild.call(this, child);
};
window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 20, left: 0, right: 100, width: 100, height: 20 });
window.HTMLElement.prototype.scrollTo = () => {};
// LinkeDOM exposes the select getter but does not implement browser assignment.
Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
    get() { return this.querySelector('option[selected]')?.value || ''; },
    set(value) { for (const option of this.querySelectorAll('option')) option.toggleAttribute('selected', option.value === value); }
});
const listeners = () => {
    const callbacks = [];
    return { callbacks, addListener(callback) { callbacks.push(callback); },
        async emit(...args) { await Promise.all(callbacks.map(callback => callback(...args))); } };
};
const onChanged = listeners();
const tabs = [
    { id: 1, windowId: 10, active: true, pinned: false, title: 'Alpha tab', url: 'https://alpha.test/' },
    { id: 2, windowId: 10, active: false, pinned: false, title: 'Beta tab', url: 'https://beta.test/' }
];
let storedSpaces = [
    { id: 'alpha', name: 'Alpha', color: 'blue', bookmarkFolderId: 'folder-alpha', spaceBookmarks: [], temporaryTabs: [1], lastTab: 1 },
    { id: 'beta', name: 'Beta', color: 'red', bookmarkFolderId: 'folder-beta', spaceBookmarks: [], temporaryTabs: [2], lastTab: 2 },
    { id: 'empty', name: 'Empty', color: 'green', bookmarkFolderId: 'folder-empty', spaceBookmarks: [], temporaryTabs: [] }
];
const local = { tabGroupImportDismissed: true, spaces: storedSpaces };
const session = { activeSpaces: { 10: 'alpha' } };
const area = state => ({ async get(keys) {
    if (typeof keys === 'string') return { [keys]: structuredClone(state[keys]) };
    return structuredClone({ ...(Array.isArray(keys) ? {} : keys), ...state });
}, async set(next) { Object.assign(state, structuredClone(next)); }, async remove() {} });
const onActivated = listeners();
let beforeRead;
const newTabRequests = [];
let beforeNewTab;
let beforeWindow;
let currentWindowId = 10;
let beforeTree;
const folders = [{ id: 'root', title: 'Arcify' }, ...storedSpaces.map(space => ({ id: space.bookmarkFolderId, parentId: 'root', title: space.name }))];
globalThis.window = window;
globalThis.document = document;
globalThis.Event = window.Event;
globalThis.localStorage = { getItem() { return null; }, setItem() {} };
globalThis.getComputedStyle = () => ({ getPropertyValue() { return ''; } });
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.MutationObserver = window.MutationObserver;
globalThis.chrome = {
    runtime: { onMessage: listeners(), getURL: path => `chrome-extension://fixture/${path}`, getManifest: () => ({ version: 'test' }),
        async sendMessage(message) {
            if (message.type === 'spotlightBridgeLaunch') { newTabRequests.push(structuredClone(message)); return beforeNewTab?.(message) || { ok: true, outcome: 'spotlight' }; }
            if (message.type === 'favoriteStore') return { success: true, favorites: [], nativeTabs: tabs.filter(tab => tab.pinned) };
            if (message.type === 'sidebarTour') return { success: true, state: null };
            if (message.type === 'arcifySharedToday') return { success: true, entries: [] };
            assert.equal(message.type, 'spaceStore');
            if (message.action === 'get') { const result = structuredClone(storedSpaces); await beforeRead?.(); return { success: true, spaces: result }; }
            if (message.action === 'patch') storedSpaces = applySpacePatch(storedSpaces, message.before, message.after);
            if (message.action === 'activate') session.activeSpaces[message.windowId] = message.spaceId;
            return { success: true, spaces: structuredClone(storedSpaces) };
        } },
    storage: { onChanged, local: area(local), sync: area({}), session: area(session) },
    windows: { getCurrent(_options, callback) { if (callback) { if (beforeWindow) beforeWindow(callback); else callback({ id: currentWindowId }); } return Promise.resolve({ id: currentWindowId }); } },
    tabs: { onActivated, ...Object.fromEntries(['onCreated', 'onUpdated', 'onRemoved', 'onAttached', 'onDetached', 'onMoved'].map(name => [name, listeners()])),
        async query(query) { return structuredClone(tabs.filter(tab => (!query.windowId || tab.windowId === query.windowId) && (!query.active || tab.active) && (query.pinned === undefined || query.pinned === tab.pinned))); },
        async get(id) { return structuredClone(tabs.find(tab => tab.id === id)); } },
    bookmarks: { async get(id) { return structuredClone(folders.filter(folder => folder.id === id)); },
        async search({ title }) { return structuredClone(folders.filter(folder => folder.title === title)); },
        async getChildren(id) { await beforeTree?.(id); return structuredClone(folders.filter(node => node.parentId === id)); } },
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
const visible = () => [...document.querySelectorAll('#spacesList > .space')].filter(space => space.style.display !== 'none').map(space => space.dataset.spaceId);
const selected = () => [...document.querySelectorAll('#spaceSwitcher > button.active')].map(button => button.dataset.spaceId);
async function settled(spaceId) {
    for (let attempt = 0; attempt < 30; attempt++) {
        if (JSON.stringify(visible()) === JSON.stringify([spaceId]) && JSON.stringify(selected()) === JSON.stringify([spaceId])) return;
        await wait(20);
    }
    assert.deepEqual(visible(), [spaceId]);
    assert.deepEqual(selected(), [spaceId]);
}
async function selectSession(spaceId) {
    session.activeSpaces[10] = spaceId;
    await onChanged.emit({ activeSpaces: { newValue: structuredClone(session.activeSpaces) } }, 'session');
}
async function selectTab(id) {
    for (const tab of tabs) tab.active = tab.id === id;
    await onActivated.emit({ windowId: 10, tabId: id });
}

test('cold initialization renders the selected Space once and leaves hidden shells unloaded', () => {
    assert.deepEqual(renderCommits.map(item => item.spaceId), ['alpha']);
    assert.equal(document.querySelector('.space[data-space-id="beta"] .tab'), null);
    assert.equal(document.querySelector('.space[data-space-id="empty"] .tab'), null);
});

test('real sidebar renders session-only selection of an empty space', async () => {
    await settled('alpha');
    await selectSession('empty');
    await settled('empty');
    assert.equal(document.querySelector('[data-space-id="empty"].space').querySelectorAll('.tab').length, 0);
});

for (const sessionFirst of [true, false]) test(`real sidebar renders nonempty selection with ${sessionFirst ? 'session' : 'tab'} event first`, async () => {
    const id = sessionFirst ? 'beta' : 'alpha';
    const tabId = sessionFirst ? 2 : 1;
    if (sessionFirst) { await selectSession(id); await selectTab(tabId); }
    else { await selectTab(tabId); await selectSession(id); }
    await settled(id);
    const row = document.querySelector(`.space[data-space-id="${id}"] .tab[data-tab-id="${tabId}"]`);
    assert(row, 'The selected space must contain its actual rendered live-tab row');
    assert.equal(row.classList.contains('active'), true);
});

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}
function drag(row, type) {
    const event = new window.Event(type);
    event.dataTransfer = { setData() {} };
    row.dispatchEvent(event);
}

test('an active-view change during a delayed metadata read survives an already-fired wake', async () => {
    const started = deferred(), release = deferred();
    beforeRead = async () => { beforeRead = null; started.resolve(); await release.promise; };
    await selectSession('beta');
    await started.promise;
    await selectSession('empty');
    await wait(130); // Consume the newer scheduled wake while the drain is running.
    release.resolve();
    await settled('empty');
});

test('a newer active-view selection during rendering cannot commit the stale target', async () => {
    const original = document.querySelector('.space[data-space-id="beta"] .tab');
    const started = deferred(), release = deferred();
    beforeTree = async id => {
        if (id !== 'folder-beta') return;
        beforeTree = null; started.resolve(); await release.promise;
    };
    await selectSession('beta');
    await started.promise;
    await selectSession('alpha');
    await wait(130);
    release.resolve();
    await settled('alpha');
    assert.equal(document.querySelector('.space[data-space-id="beta"] .tab'), original, 'Stale asynchronous render must not replace rows');
});

for (const kind of ['editor', 'drag']) test(`active-view work stays pending until a busy ${kind} ends`, async () => {
    const space = document.querySelector('.space[data-space-id="alpha"]');
    const row = space.querySelector('.tab');
    const input = space.querySelector('.space-name');
    if (kind === 'editor') input.dispatchEvent(new window.Event('focus'));
    else drag(row, 'dragstart');
    await selectSession('beta');
    await selectTab(2);
    await wait(160);
    assert.deepEqual(visible(), ['alpha']);
    assert.deepEqual(selected(), ['alpha']);
    assert.equal(space.querySelector('.tab'), row, 'Busy interactions must retain their live DOM nodes');
    if (kind === 'editor') input.dispatchEvent(new window.Event('blur'));
    else drag(row, 'dragend');
    await settled('beta');
    await selectSession('alpha');
    await selectTab(1);
    await settled('alpha');
});

for (const kind of ['editor', 'drag']) test(`a busy ${kind} beginning during render defers the DOM switch until idle`, async () => {
    const original = document.querySelector('.space[data-space-id="beta"] .tab');
    const active = document.querySelector('.space[data-space-id="alpha"]');
    const input = active.querySelector('.space-name');
    const row = active.querySelector('.tab');
    const started = deferred(), release = deferred();
    beforeTree = async id => {
        if (id !== 'folder-beta') return;
        beforeTree = null; started.resolve(); await release.promise;
    };
    await selectSession('beta');
    await started.promise;
    if (kind === 'editor') input.dispatchEvent(new window.Event('focus'));
    else drag(row, 'dragstart');
    release.resolve();
    await wait(130);
    assert.deepEqual(visible(), ['alpha']);
    assert.equal(document.querySelector('.space[data-space-id="beta"] .tab'), original);
    if (kind === 'editor') input.dispatchEvent(new window.Event('blur'));
    else drag(row, 'dragend');
    await settled('beta');
    await selectSession('alpha');
    await settled('alpha');
});

test('session changes from another window do not change the rendered sidebar', async () => {
    await onChanged.emit({ activeSpaces: { newValue: { 10: 'alpha', 20: 'empty' } } }, 'session');
    await wait(130);
    assert.deepEqual(visible(), ['alpha']);
    assert.deepEqual(selected(), ['alpha']);
});

for (const kind of ['editor', 'drag']) test(`a busy ${kind} beginning during a metadata read defers adoption and switching`, async () => {
    const active = document.querySelector('.space[data-space-id="alpha"]');
    const input = active.querySelector('.space-name');
    const row = active.querySelector('.tab');
    const started = deferred(), release = deferred();
    beforeRead = async () => { beforeRead = null; started.resolve(); await release.promise; };
    await selectSession('beta');
    await started.promise;
    if (kind === 'editor') input.dispatchEvent(new window.Event('focus'));
    else drag(row, 'dragstart');
    release.resolve();
    await wait(130);
    assert.deepEqual(visible(), ['alpha']);
    assert.deepEqual(selected(), ['alpha']);
    assert.equal(active.querySelector('.tab'), row);
    if (kind === 'editor') input.dispatchEvent(new window.Event('blur'));
    else drag(row, 'dragend');
    await settled('beta');
    await selectSession('alpha');
    await settled('alpha');
});

function addStoredSpace(id, tabId) {
    const space = { id, name: id, color: 'purple', bookmarkFolderId: `folder-${id}`,
        spaceBookmarks: [], temporaryTabs: tabId ? [tabId] : [] };
    storedSpaces.push(space);
    folders.push({ id: space.bookmarkFolderId, parentId: 'root', title: space.name });
    if (tabId) tabs.push({ id: tabId, windowId: 10, active: false, pinned: false, title: `Tab ${tabId}`, url: `https://tab-${tabId}.test/` });
    return space;
}
async function publishSpaces() {
    await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
}

for (const sessionFirst of [true, false]) for (const empty of [true, false]) {
    test(`new ${empty ? 'empty' : 'nonempty'} space is selected with ${sessionFirst ? 'session' : 'metadata'} event first`, async () => {
        await selectSession('alpha');
        await settled('alpha');
        const id = `new-${sessionFirst}-${empty}`;
        const tabId = empty ? null : sessionFirst ? 3 : 4;
        addStoredSpace(id, tabId);
        if (sessionFirst) { await selectSession(id); await publishSpaces(); }
        else { await publishSpaces(); await selectSession(id); }
        if (tabId) await selectTab(tabId);
        await settled(id);
        const rows = document.querySelector(`.space[data-space-id="${id}"]`).querySelectorAll('.tab');
        assert.equal(rows.length, empty ? 0 : 1);
        if (tabId) assert.equal(rows[0].dataset.tabId, String(tabId));
    });
}

test('an unknown selection survives a completed old metadata read until its space arrives', async () => {
    await selectSession('alpha');
    await settled('alpha');
    const started = deferred(), release = deferred();
    beforeRead = async () => { beforeRead = null; started.resolve(); await release.promise; };
    await selectSession('later-empty');
    await started.promise;
    release.resolve();
    await wait(150);
    assert.deepEqual(visible(), ['alpha'], 'Missing metadata must retain the last visible view');
    addStoredSpace('later-empty');
    await publishSpaces();
    await settled('later-empty');
});

for (const next of ['alpha', 'beta']) test(`a newer ${next} selection supersedes an unresolved space before metadata arrives`, async () => {
    await selectSession('alpha');
    await settled('alpha');
    const pendingId = `superseded-by-${next}`;
    await selectSession(pendingId);
    await selectSession(next);
    addStoredSpace(pendingId);
    await publishSpaces();
    await settled(next);
    await wait(150);
    assert.deepEqual(visible(), [next]);
    assert.deepEqual(selected(), [next]);
});

test('a stale metadata read cannot erase a new-space selection made while it was pending', async () => {
    await selectSession('alpha');
    await settled('alpha');
    const started = deferred(), release = deferred();
    beforeRead = async () => { beforeRead = null; started.resolve(); await release.promise; };
    await publishSpaces();
    await started.promise;
    addStoredSpace('new-during-read');
    await publishSpaces();
    await selectSession('new-during-read');
    await wait(130);
    release.resolve();
    await settled('new-during-read');
});

test('stale tab ownership cannot supersede a pending newly discovered space', async () => {
    await selectSession('beta');
    await settled('beta');
    const space = addStoredSpace('moved-tab-new-space');
    storedSpaces.find(space => space.id === 'alpha').temporaryTabs = [];
    space.temporaryTabs = [1];
    await selectSession(space.id);
    await selectTab(1); // The sidebar still thinks tab 1 belongs to Alpha.
    await publishSpaces();
    await settled(space.id);
    assert(document.querySelector(`.space[data-space-id="${space.id}"] .tab[data-tab-id="1"].active`));
});

test('only the latest unresolved selection is applied as new metadata arrives', async () => {
    await selectSession('alpha');
    await settled('alpha');
    await selectSession('older-pending');
    await selectSession('latest-pending');
    addStoredSpace('older-pending');
    await publishSpaces();
    await wait(160);
    assert.deepEqual(visible(), ['alpha']);
    addStoredSpace('latest-pending');
    await publishSpaces();
    await settled('latest-pending');
});

test('a newly discovered empty-space selection waits for editing and ignores another window selection', async () => {
    await selectSession('alpha');
    await settled('alpha');
    const input = document.querySelector('.space[data-space-id="alpha"] .space-name');
    input.dispatchEvent(new window.Event('focus'));
    addStoredSpace('new-while-editing');
    await selectSession('new-while-editing');
    await onChanged.emit({ activeSpaces: { newValue: { 10: 'new-while-editing', 20: 'beta' } } }, 'session');
    await publishSpaces();
    await wait(160);
    assert.deepEqual(visible(), ['alpha']);
    assert.deepEqual(selected(), ['alpha']);
    input.dispatchEvent(new window.Event('blur'));
    await settled('new-while-editing');
});

test('real sidebar excludes startup launcher from native pinned favicons', async () => {
    const launcher = { id: 800, windowId: 10, pinned: true, active: false,
        url: chrome.runtime.getURL('startup-launcher.html'), title: 'Open Arcify sidebar' };
    tabs.push(launcher);
    await chrome.tabs.onCreated.emit(launcher);
    await wait(200);
    assert.equal(document.querySelector('#pinnedFavicons [data-tab-id="800"]'), null);
    assert.equal(document.querySelector('#spacesList [data-tab-id="800"]'), null);
    tabs.splice(tabs.indexOf(launcher), 1);
});


async function resetActivationOwners() {
    beforeWindow = null; beforeRead = null; currentWindowId = 10;
    for (const space of storedSpaces) {
        space.spaceBookmarks = space.spaceBookmarks.filter(id => id !== 1);
        space.temporaryTabs = space.temporaryTabs.filter(id => id !== 1);
    }
    storedSpaces.find(space => space.id === 'alpha').temporaryTabs.push(1);
    await publishSpaces(); await selectSession('alpha'); await selectTab(1); await settled('alpha'); await wait(180);
}

test('an older activation cannot switch Space or highlight after a newer authoritative read completes', async () => {
    await resetActivationOwners();
    const started = deferred(), release = deferred();
    beforeRead = async () => { beforeRead = null; started.resolve(); await release.promise; };
    await selectTab(1); await started.promise;
    await selectTab(2); await settled('beta');
    const latest = document.querySelector('.space[data-space-id="beta"] .tab[data-tab-id="2"]');
    assert(latest.classList.contains('active'));
    release.resolve(); await wait(240);
    assert.deepEqual(visible(), ['beta']); assert.deepEqual(selected(), ['beta']);
    assert(latest.classList.contains('active'), 'the older read must not replace the latest highlight');
    await selectSession('alpha'); await selectTab(1); await settled('alpha');
});

test('an older window callback cannot reset the latest activation before its authoritative read', async () => {
    await resetActivationOwners();
    let oldCallback;
    beforeWindow = callback => { beforeWindow = null; oldCallback = callback; };
    await selectTab(1); assert.equal(typeof oldCallback, 'function');
    await selectTab(2); await settled('beta');
    await oldCallback({ id: 10 }); await wait(240);
    assert.deepEqual(visible(), ['beta']);
    assert(document.querySelector('.space[data-space-id="beta"] .tab[data-tab-id="2"]').classList.contains('active'));
    await selectSession('alpha'); await selectTab(1); await settled('alpha');
});

test('another window activation does not discard a still-current local authoritative read', async () => {
    await resetActivationOwners();
    const started = deferred(), release = deferred();
    beforeRead = async () => { beforeRead = null; started.resolve(); await release.promise; };
    await selectTab(2); await started.promise;
    await onActivated.emit({ windowId: 99, tabId: 999 });
    release.resolve(); await settled('beta');
    assert(document.querySelector('.space[data-space-id="beta"] .tab[data-tab-id="2"]').classList.contains('active'));
    await selectSession('alpha'); await selectTab(1); await settled('alpha');
});

test('a panel window change during the authoritative read prevents stale activation side effects', async () => {
    await resetActivationOwners();
    const started = deferred(), release = deferred();
    beforeRead = async () => { beforeRead = null; started.resolve(); await release.promise; };
    await selectTab(2); await started.promise; currentWindowId = 99;
    release.resolve(); await wait(240);
    assert.deepEqual(visible(), ['alpha']); assert.deepEqual(selected(), ['alpha']);
    currentWindowId = 10; await selectTab(1); await settled('alpha');
});

test('a delayed callback from a previous panel window cannot cancel a newer local activation', async () => {
    await resetActivationOwners();
    let previousWindowCallback;
    currentWindowId = 99;
    beforeWindow = callback => { beforeWindow = null; previousWindowCallback = callback; };
    await onActivated.emit({ windowId: 99, tabId: 999 });
    assert.equal(typeof previousWindowCallback, 'function');
    currentWindowId = 10;
    const started = deferred(), release = deferred();
    beforeRead = async () => { beforeRead = null; started.resolve(); await release.promise; };
    await selectTab(2); await started.promise;
    await previousWindowCallback({ id: 99 });
    release.resolve(); await settled('beta');
    assert(document.querySelector('.space[data-space-id="beta"] .tab[data-tab-id="2"]').classList.contains('active'));
});

const newTabButton = document.getElementById('newTabBtn');
function assertNewTabRow(spaceId) {
    const space = document.querySelector(`.space[data-space-id="${spaceId}"]`);
    assert.equal(document.querySelectorAll('#newTabBtn').length, 1);
    assert.equal(space.querySelector('.temp-header').nextElementSibling, newTabButton);
    assert.equal(newTabButton.nextElementSibling, space.querySelector('[data-tab-type="temporary"]'));
    assert.equal(newTabButton.closest('.tabs-container'), null);
    assert.equal(document.getElementById('spotlightBtn'), null);
    assert.equal(document.querySelector('.new-tab-btn-container button'), null);
    assert.equal(newTabButton.hidden, false);
}

test('actual sidebar moves one New Tab identity across Spaces and preserves its parent on metadata edits', async () => {
    for (const id of ['empty', 'alpha', 'beta']) { await selectSession(id); await settled(id); assertNewTabRow(id); }
    const before = newTabButton.closest('.space');
    storedSpaces.find(space => space.id === 'beta').name = 'Beta renamed'; await publishSpaces(); await wait(240);
    assertNewTabRow('beta'); assert.equal(newTabButton.closest('.space'), before);
    assert.equal(before.querySelector('.space-name').value, 'Beta renamed');
    for (const id of ['bookmarkSelectionStatus', 'todaySelectionStatus', 'spotlightStatus', 'urlCopyToast']) {
        assert(document.querySelector('.new-tab-btn-container').contains(document.getElementById(id)), `${id} retains its stable notice host`);
    }
    assert(document.getElementById('arcify-tour').nextElementSibling.matches('.new-tab-btn-container'));
});

test('actual sidebar New Tab retains one in-flight gesture across external Space refresh and deletion', async () => {
    await selectSession('alpha'); await settled('alpha'); const gate = deferred(); beforeNewTab = () => gate.promise;
    const before = newTabRequests.length; newTabButton.click(); await wait(0);
    assert.equal(newTabButton.getAttribute('aria-busy'), 'true');
    await selectSession('empty'); await settled('empty'); assertNewTabRow('empty'); newTabButton.click();
    storedSpaces = storedSpaces.filter(space => space.id !== 'empty'); await publishSpaces(); await wait(240);
    assertNewTabRow(visible()[0]); newTabButton.click();
    assert.equal(newTabRequests.length, before + 1);
    assert.deepEqual(newTabRequests.at(-1), { type: 'spotlightBridgeLaunch', windowId: 10, spaceId: 'alpha', fallbackToNewTab: true });
    gate.resolve({ ok: true, outcome: 'spotlight' }); await wait(0); beforeNewTab = null;
    assert.equal(newTabButton.getAttribute('aria-busy'), 'false');
});

test('actual sidebar keeps New Tab fixed above Today independently of either ordering setting', async () => {
    await selectSession('alpha'); await settled('alpha');
    const alpha = storedSpaces.find(space => space.id === 'alpha'), beta = storedSpaces.find(space => space.id === 'beta');
    const beforeAlpha = [...alpha.temporaryTabs], beforeBeta = [...beta.temporaryTabs], beforeRepresentation = local.todayOrderRepresentation;
    beta.temporaryTabs = beta.temporaryTabs.filter(id => id !== 2); alpha.temporaryTabs = [1, 2];
    const get = chrome.storage.sync.get;
    try {
        for (const todayInverted of [false, true]) {
            local.todayOrderRepresentation = { version: 1, inverted: todayInverted };
            await publishSpaces(); await wait(240);
            for (const savedInverted of [false, true]) {
                chrome.storage.sync.get = async () => ({ invertTabOrder: savedInverted, todayNewTabsAtTop: !savedInverted });
                await onChanged.emit({ invertTabOrder: { newValue: savedInverted }, todayNewTabsAtTop: { newValue: !savedInverted } }, 'sync'); await wait(300);
                assertNewTabRow('alpha');
                assert.deepEqual([...newTabButton.nextElementSibling.querySelectorAll('.tab')].map(row => Number(row.dataset.tabId)), todayInverted ? [2, 1] : [1, 2]);
                assert.deepEqual(alpha.temporaryTabs, [1, 2]);
            }
        }
    } finally {
        chrome.storage.sync.get = get; alpha.temporaryTabs = beforeAlpha; beta.temporaryTabs = beforeBeta; local.todayOrderRepresentation = beforeRepresentation;
        await publishSpaces(); await onChanged.emit({ invertTabOrder: { newValue: false } }, 'sync'); await wait(300);
    }
});

test('actual sidebar restores focused New Tab only after destination visibility and synchronous metadata replacement', async () => {
    await selectSession('alpha'); await settled('alpha');
    let focused = document.body, hasFocus = true;
    const activeDescriptor = Object.getOwnPropertyDescriptor(document, 'activeElement'), hasFocusOriginal = document.hasFocus;
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => focused }); document.hasFocus = () => hasFocus;
    const ownFocus = newTabButton.focus;
    newTabButton.focus = function () {
        if (!this.isConnected) return;
        for (let node = this; node; node = node.parentElement) if (node.hidden || node.style?.display === 'none') return;
        focused = this;
    };
    try {
        newTabButton.focus(); await selectSession('beta'); await settled('beta');
        assertNewTabRow('beta'); assert.equal(document.activeElement, newTabButton);
        const space = newTabButton.closest('.space'), remove = space.remove;
        space.remove = function () { if (this.contains(focused)) focused = document.body; return remove.call(this); };
        storedSpaces.find(space => space.id === 'beta').color = 'purple'; await publishSpaces(); await wait(240);
        assertNewTabRow('beta'); assert.equal(document.activeElement, newTabButton);
        hasFocus = false; focused = document.body;
        storedSpaces.find(space => space.id === 'beta').color = 'blue'; await publishSpaces(); await wait(240);
        assert.equal(document.activeElement, document.body);
    } finally {
        newTabButton.focus = ownFocus; document.hasFocus = hasFocusOriginal;
        if (activeDescriptor) Object.defineProperty(document, 'activeElement', activeDescriptor); else delete document.activeElement;
    }
});

test('a deferred old-view New Tab click cannot target the hidden logical Space or disturb an editor draft', async () => {
    await selectSession('alpha'); await settled('alpha');
    const input = document.querySelector('.space[data-space-id="alpha"] .space-name');
    input.value = 'Unsubmitted Space draft'; input.dispatchEvent(new window.Event('focus'));
    const before = newTabRequests.length;
    try {
        await selectSession('beta'); await wait(160);
        assert.deepEqual(visible(), ['alpha']); assertNewTabRow('alpha');
        newTabButton.click(); await wait(0);
        assert.equal(newTabRequests.length, before); assert.equal(input.value, 'Unsubmitted Space draft');
        assert.match(document.getElementById('spotlightStatus').textContent, /finish loading/);
    } finally { input.dispatchEvent(new window.Event('blur')); }
    await settled('beta'); assertNewTabRow('beta');
});

test('actual sidebar profile theme and Space tint changes retain rows, New Tab and Today selection', async () => {
    await selectSession('alpha'); await settled('alpha'); await wait(200);
    const space = document.querySelector('.space[data-space-id="alpha"]'), row = space.querySelector('.tab');
    const editor = space.querySelector('.space-name'), button = document.querySelector('#spaceSwitcher button[data-space-id="alpha"]');
    const activeSpace = structuredClone(session.activeSpaces);
    row.classList.add('today-selected'); row.setAttribute('aria-selected', 'true');
    for (const themeMode of ['dark', 'light', 'system']) {
        await onChanged.emit({ sidebarAppearance: { newValue: { themeMode } } }, 'local');
        assert.equal(document.documentElement.dataset.themeMode, themeMode);
        assert.equal(document.querySelector('.space[data-space-id="alpha"]'), space);
        assert.equal(space.querySelector('.tab'), row); assert.equal(space.querySelector('.space-name'), editor);
        assert.equal(document.querySelector('#spaceSwitcher button[data-space-id="alpha"]'), button);
        assert.equal(row.getAttribute('aria-selected'), 'true'); assert(row.classList.contains('today-selected'));
    }
    for (const customTint of ['#000000', '#ffffff', '#aabbcc', null]) {
        storedSpaces.find(item => item.id === 'alpha').customTint = customTint;
        await publishSpaces(); await wait(200);
        assert.equal(document.querySelector('.space[data-space-id="alpha"]'), space); assert.equal(space.querySelector('.tab'), row);
        assertNewTabRow('alpha'); assert.equal(row.getAttribute('aria-selected'), 'true');
        assert.deepEqual(session.activeSpaces, activeSpace);
    }
    storedSpaces.find(item => item.id === 'alpha').color = 'purple'; await publishSpaces(); await wait(200);
    assert.equal(document.querySelector('.space[data-space-id="alpha"]'), space); assert.equal(space.querySelector('.tab'), row);
    assert.equal(space.querySelector('#spaceColorSelect').value, 'purple');
});

test('hidden Space uses fresh metadata on switch and an interrupted display batch cannot commit old aliases', async () => {
    await selectSession('alpha'); await settled('alpha'); await wait(200);
    local.tabNameOverridesById = { 2: { name: 'Hidden alias updated', originalDomain: 'beta.test' } };
    await onChanged.emit({ tabNameOverridesById: { newValue: structuredClone(local.tabNameOverridesById) } }, 'local');
    await wait(200);
    const started = deferred(), release = deferred();
    beforeTree = async id => { if (id !== 'folder-beta') return; beforeTree = null; started.resolve(); await release.promise; };
    const firstCommit = renderCommits.length;
    await selectSession('beta'); await started.promise;
    local.tabNameOverridesById[2].name = 'Newest alias after wait';
    await onChanged.emit({ tabNameOverridesById: { newValue: structuredClone(local.tabNameOverridesById) } }, 'local');
    release.resolve(); await settled('beta'); await wait(300);
    assert.equal(document.querySelector('.space[data-space-id="beta"] .tab-title-display').textContent, 'Newest alias after wait');
    assert(!renderCommits.slice(firstCommit).some(item => item.text?.includes('Hidden alias updated')), 'Do not commit a stale fragment then repair it');
    delete local.tabNameOverridesById;
    await onChanged.emit({ tabNameOverridesById: {} }, 'local'); await wait(250);
});

test('native update during a delayed render fences the old tab title and settles without duplicate commits', async () => {
    await selectSession('alpha'); await settled('alpha'); await wait(200);
    const started = deferred(), release = deferred();
    beforeTree = async id => { if (id !== 'folder-beta') return; beforeTree = null; started.resolve(); await release.promise; };
    const firstCommit = renderCommits.length;
    await selectSession('beta'); await started.promise;
    tabs[1].title = 'Native title after read';
    await chrome.tabs.onUpdated.emit(2, { title: tabs[1].title }, structuredClone(tabs[1]));
    release.resolve(); await settled('beta'); await wait(300);
    const commits = renderCommits.slice(firstCommit).filter(item => item.spaceId === 'beta');
    assert.equal(commits.length, 1);
    assert.equal(document.querySelector('.space[data-space-id="beta"] .tab-title-display').textContent, tabs[1].title);
});

test('ordering change during a held settings read cannot commit the earlier observation', async () => {
    await selectSession('alpha'); await settled('alpha'); await wait(200);
    const get = chrome.storage.sync.get, started = deferred(), release = deferred();
    let first = true;
    chrome.storage.sync.get = async keys => {
        const value = await get(keys);
        if (first && keys?.invertTabOrder !== undefined) { first = false; started.resolve(); await release.promise; }
        return value;
    };
    const firstCommit = renderCommits.length;
    try {
        await selectSession('beta'); await started.promise;
        await onChanged.emit({ invertTabOrder: { newValue: true } }, 'sync');
        release.resolve(); await settled('beta'); await wait(300);
        assert.equal(renderCommits.slice(firstCommit).filter(item => item.spaceId === 'beta').length, 1);
    } finally { release.resolve(); chrome.storage.sync.get = get; }
});

test('runtime pin opening waits for a never-rendered hidden Space and rejects superseded activation', async () => {
    const open = BookmarkUtils.openBookmarkAsTab, calls = [];
    BookmarkUtils.openBookmarkAsTab = async (bookmark, spaceId, row) => {
        calls.push({ bookmark, spaceId, connected: row.isConnected });
    };
    async function addSpace(id) {
        const space = { id, name: id, color: 'blue', bookmarkFolderId: 'folder-' + id, spaceBookmarks: [], temporaryTabs: [] };
        storedSpaces.push(space);
        folders.push({ id: space.bookmarkFolderId, parentId: 'root', title: id },
            { id: 'pin-' + id, parentId: space.bookmarkFolderId, title: 'Closed pin', url: 'https://closed.test/' + id });
        await publishSpaces(); await wait(220);
        assert.equal(document.querySelector(`.space[data-space-id="${id}"] .tab`), null);
    }
    try {
        await selectSession('alpha'); await settled('alpha'); await wait(200);
        for (const superseded of [false, true]) {
            const id = superseded ? 'hidden-stale' : 'hidden-pin'; await addSpace(id);
            const started = deferred(), release = deferred();
            beforeTree = async folderId => { if (folderId !== 'folder-' + id) return; beforeTree = null; started.resolve(); await release.promise; };
            await chrome.runtime.onMessage.emit({ action: 'activatePinnedTab', spaceId: id, spaceName: id,
                bookmarkId: 'pin-' + id, bookmarkUrl: 'https://closed.test/' + id }, {}, () => {});
            await started.promise;
            assert.equal(calls.length, superseded ? 1 : 0, 'No opening before the render completes');
            if (superseded) await selectSession('alpha');
            release.resolve(); await wait(350);
            assert.equal(calls.length, 1);
        }
        assert.equal(calls[0].spaceId, 'hidden-pin'); assert.equal(calls[0].bookmark.bookmarkId, 'pin-hidden-pin'); assert(calls[0].connected);
    } finally { BookmarkUtils.openBookmarkAsTab = open; beforeTree = null; }
});

test('unresolved saved twins remain under Pinned, separate from both exact closed bookmark rows and Today operations',async()=>{
    await selectSession('alpha');await settled('alpha');
    const id='saved-twin-membership', s=addStoredSpace(id);
    s.spaceBookmarks=[9691,9692];s.temporaryTabs=[9693];
    const url='https://same.invalid/read';
    for(const [tabId,title] of [[9691,'One native document'],[9692,'Two native document'],[9693,'Ordinary Today']])
        tabs.push({id:tabId,windowId:10,active:false,pinned:false,incognito:false,title,url});
    folders.push({id:'saved-twin-a',parentId:s.bookmarkFolderId,title:'First bookmark',url},
        {id:'saved-twin-b',parentId:s.bookmarkFolderId,title:'Second bookmark',url});
    await publishSpaces();await selectSession(id);await settled(id);await wait(220);
    const home=document.querySelector(`.space[data-space-id="${id}"]`);
    const pinned=home.querySelector('[data-tab-type=pinned]'),today=home.querySelector('[data-tab-type=temporary]');
    const rows=[...pinned.querySelectorAll('button.unresolved-saved-pin')];
    assert.equal(rows.length,2);assert(rows.some(r=>r.textContent.includes('One native document')));
    assert(rows.every(r=>!r.matches('.tab')&&!r.hasAttribute('data-tab-id')&&!r.hasAttribute('data-bookmark-id')));
    assert.equal(pinned.querySelectorAll('.tab.bookmark-only').length,2);
    assert.equal(today.querySelectorAll('.unresolved-saved-pin').length,0);
    assert.deepEqual([...today.querySelectorAll('.tab[data-tab-id]')].map(n=>n.dataset.tabId),['9693']);
    await onChanged.emit({ tabNameOverridesById: {newValue:{}} },'local');await wait(220);
    assert.equal(pinned.querySelectorAll('button.unresolved-saved-pin').length,2);
    await selectSession('alpha');await settled('alpha');
});

test('a rejected duplicate Space name does not stop the next created Today tab from appearing', async () => {
    await resetActivationOwners();
    const input = document.getElementById('newSpaceName');
    const toggle = document.getElementById('addSpaceBtn');
    if (!document.getElementById('addSpaceInputContainer').classList.contains('visible')) toggle.click();
    input.value = storedSpaces.find(s => s.id === 'alpha').name.toUpperCase();
    input.dispatchEvent(new window.Event('input'));
    document.getElementById('createSpaceBtn').click();
    assert.match(document.querySelector('#addSpaceInputContainer .error-popup')?.textContent ?? '', /already exists/);
    toggle.click();
    const tab = { id: 92614, windowId: 10, active: false, pinned: false, title: 'After duplicate', url: 'https://fixture.invalid/after-duplicate' };
    const alpha = storedSpaces.find(s => s.id === 'alpha');
    tabs.push(tab); alpha.temporaryTabs.push(tab.id);
    try {
        await chrome.tabs.onCreated.emit(tab); // Native event alone; no published layout or reload.
        for (let i = 0; i < 20 && !document.querySelector('.space.active [data-tab-id="92614"]'); i++) await wait(20);
        assert(document.querySelector('.space.active [data-tab-id="92614"]'), 'New Today tab should render after rejecting a duplicate Space.');
    } finally {
        tabs.splice(tabs.indexOf(tab), 1); alpha.temporaryTabs = alpha.temporaryTabs.filter(id => id !== tab.id); await publishSpaces();
    }
});

test('an overlapping rejected submission does not resume tab events before an earlier Space creation fails', async () => {
    const { LocalStorage } = await import('../../localstorage.js');
    await resetActivationOwners();
    const original = LocalStorage.getOrCreateSpaceFolder, started = deferred(), release = deferred();
    const toggle = document.getElementById('addSpaceBtn'), panel = document.getElementById('addSpaceInputContainer');
    const form = name => {
        if (!panel.classList.contains('visible')) toggle.click();
        const input = document.getElementById('newSpaceName');
        input.value = name; input.dispatchEvent(new window.Event('input'));
        document.getElementById('createSpaceBtn').click();
    };
    LocalStorage.getOrCreateSpaceFolder = async () => {
        started.resolve(); await release.promise; throw Error('synthetic folder creation did not commit');
    };
    const tab = { id: 92615, windowId: 10, active: false, pinned: false, title: 'After failed create', url: 'https://fixture.invalid/after-failure' };
    const alpha = storedSpaces.find(s => s.id === 'alpha');
    try {
        form('Pending synthetic Space'); await started.promise;
        form(alpha.name.toUpperCase()); toggle.click();
        tabs.push(tab); alpha.temporaryTabs.push(tab.id);
        let reads = 0; beforeRead = () => { reads++; };
        await chrome.tabs.onCreated.emit(tab);
        assert.equal(reads, 0, 'A rejected nested edit must not release the other in-flight operation.');
        release.resolve(); await wait(0);
        await chrome.tabs.onCreated.emit(tab);
        assert(reads > 0, 'Native tab handling must resume after the last creation rejects.');
        assert(document.querySelector('.space.active [data-tab-id="92615"]'));
        await selectTab(2); await settled('beta'); // Activation handling resumes as well.
    } finally {
        release.resolve(); beforeRead = null; LocalStorage.getOrCreateSpaceFolder = original;
        if (tabs.includes(tab)) tabs.splice(tabs.indexOf(tab), 1);
        alpha.temporaryTabs = alpha.temporaryTabs.filter(id => id !== tab.id);
        if (panel.classList.contains('visible')) toggle.click();
        await publishSpaces();
    }
});

test('ordinary live pin keeps its minus and exact highlight despite a cached hidden row and delayed activation', async () => {
    await resetActivationOwners();
    const space = addStoredSpace('pinned-highlight');
    const url = 'https://fixture.invalid/shared';
    space.spaceBookmarks = [9521]; space.temporaryTabs = [9522];
    for (const id of [9521, 9522]) tabs.push({ id, windowId: 10, active: false, pinned: false, incognito: false, title: 'Tab ' + id, url });
    folders.push({ id: 'live-9521', parentId: space.bookmarkFolderId, title: 'Saved', url });
    local.pinnedTabStatesById = { ...local.pinnedTabStatesById, 9521: { bookmarkId: 'live-9521', pinnedUrl: url } };
    await publishSpaces(); await selectSession(space.id); await selectTab(9521); await settled(space.id);
    const row = document.querySelector('.space.active [data-tab-type=pinned] .tab[data-tab-id="9521"]');
    assert.equal(row.querySelector('.tab-close').textContent, '−');
    assert(row.classList.contains('active'), 'paint the destination when switching Spaces');
    const cached = row.cloneNode(true);
    document.querySelector('.space[data-space-id=alpha] [data-tab-type=pinned]').append(cached);
    const highlighted = () => [...document.querySelectorAll('.tab.active')].map(el => [el.closest('.space').dataset.spaceId, el.dataset.tabId]);
    const started = deferred(), release = deferred();
    try {
        beforeRead = async () => { beforeRead = null; started.resolve(); await release.promise; };
        await selectTab(9522); await started.promise;
        await selectTab(9521); await wait(0);
        assert.deepEqual(highlighted(), [[space.id, '9521']]);
        release.resolve(); await wait(0);
        assert.deepEqual(highlighted(), [[space.id, '9521']], 'late same-URL activation never wins');
        await selectTab(9522); await wait(0);
        assert.deepEqual(highlighted(), [[space.id, '9522']]);

        // A refresh can read an old highlight before a newer event finishes.
        const query = chrome.tabs.query, queried = deferred(), resume = deferred();
        chrome.tabs.query = async options => {
            const result = await query(options);
            if (options.active && options.currentWindow) {
                chrome.tabs.query = query; queried.resolve(); await resume.promise;
            }
            return result;
        };
        try {
            await onChanged.emit({ invertTabOrder: { newValue: true } }, 'sync');
            await queried.promise;
            await selectTab(9521); await wait(0);
            resume.resolve(); await wait(0);
            assert.deepEqual(highlighted(), [[space.id, '9521']], 'a late refresh cannot restore the older highlight');
        } finally { chrome.tabs.query = query; resume.resolve(); }
    } finally {
        release.resolve(); beforeRead = null; cached.remove();
        await selectTab(1); await settled('alpha');
    }
});

for (const [index, mode] of ['control', 'superseded-display', 'newer-same', 'newer-other', 'blur', 'editor'].entries()) {
    test(`direct Space handoff retains only the current intent after ${mode}`, async () => {
        await resetActivationOwners();
        const destination = addStoredSpace('handoff-' + mode, 96500 + index);
        const helper = { id: 96600 + index, windowId: 10, active: true, pinned: false,
            url: 'chrome-extension://fixture/sidebar.html', title: 'Sidebar helper' };
        for (const tab of tabs) tab.active = false;
        tabs.push(helper);
        await publishSpaces();
        await wait(180);
        const originalUpdate = chrome.tabs.update, originalSend = chrome.runtime.sendMessage;
        const native = [], writes = [], started = deferred(), release = deferred();
        chrome.tabs.update = async (id, changes) => {
            native.push({ id, changes });
            if (changes.active) for (const tab of tabs) tab.active = tab.id === id;
            return structuredClone(tabs.find(tab => tab.id === id));
        };
        chrome.runtime.sendMessage = async message => {
            if (message.type === 'spaceStore' && message.action === 'activate') writes.push(message.spaceId);
            return originalSend(message);
        };
        const click = id => {
            const chip = document.querySelector(`#spaceSwitcher button[data-space-id="${id}"]`);
            assert(chip);
            const event = new window.Event('click', { bubbles: true });
            event.button = 0; event.detail = 1; chip.dispatchEvent(event);
        };
        const waitFor = async predicate => {
            for (let i = 0; i < 100 && !predicate(); i++) await wait(20);
            assert(predicate(), 'Expected direct handoff checkpoint');
        };
        let editor;
        try {
            if (mode !== 'control') beforeTree = async id => {
                if (id !== destination.bookmarkFolderId) return;
                beforeTree = null; started.resolve(); await release.promise;
            };
            click(destination.id);
            if (mode !== 'control') {
                await started.promise;
                assert.equal(session.activeSpaces[10], destination.id);
                if (mode === 'newer-same' || mode === 'newer-other') {
                    click(mode === 'newer-same' ? destination.id : 'alpha');
                    await waitFor(() => writes.length === 2);
                } else {
                    if (mode === 'blur') window.dispatchEvent(new window.Event('blur'));
                    if (mode === 'editor') {
                        editor = document.querySelector(`.space[data-space-id="${destination.id}"] .space-name`);
                        editor.dispatchEvent(new window.Event('focus'));
                    }
                    // A later equal-value Space observation supersedes the
                    // in-flight display but not the user's direct navigation.
                    // Real render checks see it via the normal storage listener.
                    const same = structuredClone(storedSpaces);
                    await onChanged.emit({ spaces: { oldValue: same, newValue: structuredClone(same) } }, 'local');
                }
                release.resolve();
            }
            if (mode === 'editor') { await wait(150); editor.dispatchEvent(new window.Event('blur')); }
            const targetSpace = mode === 'newer-other' ? 'alpha' : destination.id;
            const targetTab = targetSpace === 'alpha' ? 1 : destination.temporaryTabs[0];
            if (!['blur', 'editor'].includes(mode)) await waitFor(() => native.length > 0);
            await settled(targetSpace);
            await wait(180); // Allow a queued passive repaint; it must never activate.
            assert.equal(session.activeSpaces[10], targetSpace);
            assert.deepEqual(writes, [destination.id, ...(['newer-same','newer-other'].includes(mode) ? [targetSpace] : [])]);
            assert(document.querySelector(`.space.active .tab[data-tab-id="${targetTab}"]`));
            if (['blur','editor'].includes(mode)) {
                assert.deepEqual(native, []);
                assert.equal(tabs.find(tab => tab.active).id, helper.id);
            } else {
                assert.deepEqual(native, [{ id: targetTab, changes: { active: true } }]);
                assert.equal(tabs.find(tab => tab.active).id, targetTab);
            }
        } finally {
            release.resolve(); beforeTree = null;
            if (editor) editor.dispatchEvent(new window.Event('blur'));
            chrome.tabs.update = originalUpdate; chrome.runtime.sendMessage = originalSend;
            for (const id of [helper.id, ...destination.temporaryTabs]) {
                const index = tabs.findIndex(item => item.id === id);
                if (index >= 0) tabs.splice(index, 1);
            }
            storedSpaces = storedSpaces.filter(space => space.id !== destination.id);
            const folderIndex = folders.findIndex(folder => folder.id === destination.bookmarkFolderId);
            if (folderIndex >= 0) folders.splice(folderIndex, 1);
            await publishSpaces(); await selectSession('alpha'); await selectTab(1); await settled('alpha');
        }
    });
}
