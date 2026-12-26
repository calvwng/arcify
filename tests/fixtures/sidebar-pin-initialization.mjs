import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';
import { parseHTML } from 'linkedom';
import { SpaceStore, applySpacePatch } from '../../space-store.js';
import { startSidebar } from '../../sidebar-context.js';

// Each worker imports a fresh real sidebar/module graph, like reopening the
// panel. Only Chrome facilities and DOM layout are substituted.
const { local, session, tabs, bookmarks, windowId = 10, concurrentPin } = workerData;
const { window } = parseHTML(await readFile(new URL('../../sidebar.html', import.meta.url), 'utf8'));
const { document } = window;
Object.defineProperty(document, 'readyState', { value: workerData.readyState || 'loading' });
window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 20, left: 0, right: 300, width: 300, height: 20 });
window.HTMLElement.prototype.scrollTo = () => {};
Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
    get() { return this.querySelector('option[selected]')?.value || ''; },
    set(value) { for (const option of this.querySelectorAll('option')) option.toggleAttribute('selected', option.value === value); }
});
const listeners = () => { const callbacks = []; return { addListener(callback) { callbacks.push(callback); }, removeListener(callback) { const i=callbacks.indexOf(callback); if (i>=0) callbacks.splice(i,1); }, async emit(...args) { await Promise.all([...callbacks].map(callback => callback(...args))); } }; };
let handoffObserved = false, handoffBefore = null;
const area = state => ({
    async get(keys) {
        const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || state);
        return Object.fromEntries(names.map(key => [key, structuredClone(state[key] ?? keys?.[key])]));
    },
    async set(next) { Object.assign(state, structuredClone(next)); },
    async remove(key) { delete state[key]; }
});
const patches = [], bookmarkWrites = [], warnings = [], actions = [];
let firstSpaceRead = true;
Object.assign(globalThis, {
    window, document, Event: window.Event, Node: window.Node,
    localStorage: { getItem() { return null; }, setItem() {} },
    getComputedStyle: () => ({ getPropertyValue() { return ''; } }),
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: window.MutationObserver,
    alert(message) { assert.fail(message); }
});
globalThis.chrome = {
    runtime: {
        onMessage: listeners(), getURL: path => `chrome-extension://fixture/${path}`, getManifest: () => ({ version: 'test' }),
        async sendMessage(message) {
            if (message.type === 'closeSelectedTabs') {
                actions.push(['close', message.entries[0].tabId]);
                return { success:false, uncertain:false, completed:[], error:'already moved' };
            }
            if (message.type === 'splitPinAction') {
                if (message.action === 'migrate') return { success: true, migrated: 0 };
                if (workerData.splitPinsUnavailable) throw new Error('Temporary metadata failure');
                if (workerData.splitPinList) {
                    actions.push(['split', structuredClone(message)]);
                    return { success: true, ...workerData.splitPinList };
                }
                return { success: true, pins: workerData.splitPins || [] };
            }
            if (message.type === 'arcifySharedToday') return { success: true, entries: [] };
            if (message.type === 'favoriteStore') return { success: true, favorites: [], nativeTabs: tabs.filter(tab => tab.pinned) };
            if (message.type === 'sidebarTour') return { success: true, state: null };
            assert.equal(message.type, 'spaceStore');
            if (message.action === 'get') {
                if (workerData.open?.replacementHold && message.openingPin) {
                    const store = new SpaceStore();
                    store.spaces = local.spaces;
                    store.discoverBookmarkSpaces = async () => false;
                    store.unconfirmedPinReplacements = new Map([[40, workerData.open.replacementHold]]);
                    try { return { success:true, spaces:await store.applyAction(message) }; }
                    catch (error) { return { success:false, error:error.message }; }
                }
                const spaces = structuredClone(local.spaces);
                if (firstSpaceRead && concurrentPin) {
                    local.spaces.find(space => space.id === concurrentPin.spaceId).spaceBookmarks.push(concurrentPin.tabId);
                    local.pinnedTabStatesById[concurrentPin.tabId] = concurrentPin.binding;
                }
                firstSpaceRead = false;
                return { success: true, spaces };
            }
            if (message.action === 'patch' || message.action === 'reconcilePins') {
                patches.push(structuredClone(message));
                if (message.action === 'patch' || JSON.stringify(local.spaces) === JSON.stringify(message.before)) local.spaces = applySpacePatch(local.spaces, message.before, message.after);
            }
            if (message.action === 'assign') {
                assert.equal(message.pinned, true);
                local.spaces.find(space => space.id === message.spaceId).spaceBookmarks.push(message.tabId);
            }
            if (message.action === 'activate') session.activeSpaces[message.windowId] = message.spaceId;
            return { success: true, spaces: structuredClone(local.spaces) };
        }
    },
    storage: { onChanged: listeners(), local: area(local), sync: area({ invertTabOrder: false }), session: area(session) },
    windows: { onFocusChanged:listeners(), onRemoved:listeners(), getCurrent(_options, callback) { callback?.({ id: windowId, incognito: false }); return Promise.resolve({ id: windowId, incognito: false }); } },
    tabs: {
        ...Object.fromEntries(['onActivated', 'onCreated', 'onUpdated', 'onRemoved', 'onAttached', 'onDetached', 'onMoved'].map(name => [name, listeners()])),
        async query(query) {
            if (workerData.handoffTabId && query.active && query.currentWindow && !handoffObserved) {
                handoffObserved = true;
                const tab = tabs.find(tab => tab.id === workerData.handoffTabId);
                handoffBefore = document.querySelector(`.space.active [data-tab-id="${tab.id}"] .tab-title-display`)?.textContent;
                tab.title = 'New title during initialization handoff';
                await chrome.tabs.onUpdated.emit(tab.id, { title: tab.title }, structuredClone(tab));
            }
            return structuredClone(tabs.filter(tab =>
            (!query.windowId || tab.windowId === query.windowId) && (!query.currentWindow || tab.windowId === windowId) &&
            (!query.active || tab.active) && (query.pinned === undefined || query.pinned === tab.pinned))); },
        async get(id) { const tab = tabs.find(tab => tab.id === id); if (!tab) throw new Error('Missing tab'); return structuredClone(tab); }
    },
    bookmarks: {
        async get(id) { return structuredClone(bookmarks.filter(node => node.id === id)); },
        async search({ title }) { return structuredClone(bookmarks.filter(node => node.title === title)); },
        async getChildren(id) { return structuredClone(bookmarks.filter(node => node.parentId === id)); },
        ...Object.fromEntries(['create', 'update', 'move', 'remove', 'removeTree'].map(name => [name, async (...args) => {
            bookmarkWrites.push([name, ...args]); throw new Error('Sidebar initialization must not mutate bookmarks');
        }]))
    },
    tabGroups: { async query() { return []; } }
};
const domReady = [];
const queuedInitialization = [];
const scheduleMicrotask = globalThis.queueMicrotask;
globalThis.queueMicrotask = callback => scheduleMicrotask(() => queuedInitialization.push(Promise.resolve(callback())));
const addListener = document.addEventListener.bind(document);
document.addEventListener = (name, callback, ...rest) => {
    if (name === 'DOMContentLoaded') domReady.push(callback);
    else addListener(name, callback, ...rest);
};
const { Logger } = await import('../../logger.js');
Logger.warn = (...args) => warnings.push(args.map(String));
Logger.error = (...args) => warnings.push(args.map(String));
await startSidebar({ chrome, document,
    loadNormal: () => import('../../sidebar.js'),
    loadPrivate: () => assert.fail('Normal window must never initialize private sidebar')
});
assert.equal(document.body.hasAttribute('data-sidebar-pending'), false);
assert.ok(document.getElementById('spacesList'), 'Normal sidebar DOM is retained at the entry boundary');
await Promise.all(domReady.map(callback => callback()));
await Promise.all(queuedInitialization);
globalThis.queueMicrotask = scheduleMicrotask;
assert.equal(document.querySelector('.private-sidebar'), null);
if (workerData.handoffTabId) {
    const deadline = Date.now() + 2500;
    while (document.querySelector(`.space.active [data-tab-id="${workerData.handoffTabId}"] .tab-title-display`)?.textContent !== 'New title during initialization handoff') {
        assert(Date.now() < deadline, 'The initialization handoff event must settle without another user action');
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}
let focusRefresh;
// Optional explicit opening against the real listeners after startup. Change
// canonical state without publishing a repaint to simulate a stale closed row.
if (workerData.open) {
    const { id, afterRender, twice, runtime, omitId, missingLocks, movedTabId } = workerData.open;
    if (missingLocks) Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    const space = local.spaces[0], mark = bookmarks.find(node => node.id === id);
    const row = document.querySelector(`.space.active .tab[data-bookmark-id="${id}"]`);
    const { stale, liveTabId } = workerData.open;
    if (workerData.open.collapsed) assert(row.closest('.folder-content.collapsed'));
    if (workerData.open.favicon) {
        chrome.windows.getCurrent = async () => ({id:windowId,type:'normal',focused:true,incognito:false});
        if (stale === 'edited saved address') {
            mark.url += '/edited';
            local.pinnedTabStatesById[liveTabId].pinnedUrl = mark.url;
        }
        if (stale === 'address away and back') {
            const get = chrome.tabs.get;
            chrome.tabs.get = async key => {
                chrome.tabs.get = get;
                const binding = local.pinnedTabStatesById[liveTabId];
                await chrome.storage.onChanged.emit({pinnedTabStatesById:{newValue:{[liveTabId]:{...binding,pinnedUrl:binding.pinnedUrl+'/edited'}}}},'local');
                await chrome.storage.onChanged.emit({pinnedTabStatesById:{newValue:local.pinnedTabStatesById}},'local');
                return get(key);
            };
        }
    }
    if (liveTabId) {
        assert.equal(row?.dataset.tabId, String(liveTabId));
        if (stale === 'early focus loss') {
            const query = chrome.tabs.query;
            chrome.tabs.query = async params => {
                const result = await query(params);
                chrome.tabs.query = query;
                await chrome.windows.onFocusChanged.emit(20);
                return result;
            };
        }
        if (stale === 'hidden') row.hidden = true;
        if (stale === 'other Space') row.closest('.space').classList.remove('active');
        if (stale === 'detached') row.remove();
        if (stale === 'tab ID') row.dataset.tabId = '77';
        if (stale === 'bookmark ID') row.dataset.bookmarkId = 'twin';
        if (stale === 'binding') local.pinnedTabStatesById[liveTabId].bookmarkId = 'twin';
        if (stale === 'session') session.activeSpaces[windowId] = 'other';
        if (stale === 'ownership') {
            space.spaceBookmarks = [];
            local.spaces.push({ id:'other', bookmarkFolderId:'elsewhere', spaceBookmarks:[liveTabId], temporaryTabs:[] });
        }
        if (stale === 'close while opening') {
            const get = chrome.tabs.get;
            chrome.tabs.get = async id => {
                const result = await get(id);
                if (id === liveTabId) {
                    chrome.tabs.get = get;
                    row.querySelector('.tab-close').dispatchEvent(new window.Event('click', { bubbles:true }));
                }
                return result;
            };
        }
        if (stale === 'newer activation' || workerData.open.foreignActivation) {
            const get = chrome.tabs.get;
            chrome.tabs.get = async id => {
                const result = await get(id);
                if (id === liveTabId) {
                    chrome.tabs.get = get;
                    await chrome.tabs.onActivated.emit({ tabId:1, windowId:workerData.open.foreignActivation ? 20 : windowId });
                }
                return result;
            };
        }
        if (stale === 'detached during get') {
            const get = chrome.tabs.get;
            chrome.tabs.get = async id => {
                const result = await get(id);
                if (id === liveTabId && result.windowId === windowId) {
                    tabs.find(tab => tab.id === id).windowId = 20;
                    await chrome.tabs.onDetached.emit(id, { oldWindowId:windowId });
                }
                return result;
            };
        }
    } else if (movedTabId) {
        assert.equal(row?.dataset.tabId, String(movedTabId));
        tabs.find(tab => tab.id === movedTabId).windowId = 20;
    } else assert(row?.matches('.bookmark-only'), 'a closed saved bookmark must be rendered before the gesture');
    if (afterRender) {
        tabs.push(...afterRender.tabs);
        space.spaceBookmarks.push(...afterRender.pins);
        Object.assign(local.pinnedTabStatesById, afterRender.bindings);
        Object.assign(mark, afterRender.change);
    }

    const { attachPinPort } = await import('./sidebar-pin-port.js');
    const pinStore = new SpaceStore();
    pinStore.run = operation => {
        Object.assign(pinStore, { spaces:local.spaces, active:session.activeSpaces,
            provisional:new Set(), recoveryCandidates:new Set(),
            async persist({ beforeWrite } = {}) { await beforeWrite?.(); } });
        return operation();
    };
    chrome.windows.get = async id => ({ id, type:'normal', incognito:false });
    chrome.runtime.id = 'fixture';
    attachPinPort(pinStore, { tabs });
    if (stale === 'hidden closed') row.hidden = true;
    if (omitId) delete row.dataset.bookmarkId;
    const choose = id => { for (const tab of tabs) if (tab.windowId === windowId) tab.active = tab.id === id; };
    chrome.tabs.create = async options => {
        actions.push(['create', options]);
        const tab = { id: 700 + actions.length, title: '', pinned: false, incognito: false, ...options };
        tabs.push(tab); if (options.active) choose(tab.id);
        return structuredClone(tab);
    };
    chrome.tabs.update = async (id, options) => {
        actions.push(['update', id, options]); if (options.active) choose(id);
        if (options.url) tabs.find(tab => tab.id === id).url = options.url;
        const focused = await chrome.tabs.get(id);
        const during = workerData.open.duringUpdate;
        if (during === 'session recovery' || during === 'foreign recovery') session.spaceRecoveryCandidates = [during === 'session recovery' ? id : 99];
        if (during === 'protected Favorite') session.favoriteRestartRecovery = { protectedTabs:[{ tabId:id, windowId }] };
        if (during === 'session reset') session.spaceSession = false;
        if (during === 'window closed') await chrome.windows.onRemoved.emit(windowId);
        if (during === 'newer minus') row.querySelector('.tab-close').dispatchEvent(new window.Event('click', { bubbles:true }));
        if (during === 'detach') {
            tabs.find(tab => tab.id === id).windowId = 20;
            await chrome.tabs.onDetached.emit(id, { oldWindowId:windowId });
        }
        if (during === 'panel moved') chrome.windows.getCurrent = async () => ({ id:20 });
        if (during === 'rebound') local.pinnedTabStatesById[id].bookmarkId = 'twin';
        if (during === 'session switch') session.activeSpaces[windowId] = 'other';
        if (during === 'newer Today' && id === liveTabId) {
            const get = chrome.tabs.get;
            chrome.tabs.get = async requested => {
                if (requested === 1) {
                    chrome.tabs.get = get;
                    await new Promise(resolve => setImmediate(resolve));
                }
                return get(requested);
            };
            const next = document.querySelector('.space.active .tab[data-tab-id="1"]');
            const event = new window.Event('click', { bubbles:true }); event.button = 0; next.dispatchEvent(event);
        }
        if (during === 'newer pin' && id === liveTabId) {
            const next = document.querySelector('.space.active .tab[data-bookmark-id="twin"]');
            const event = new window.Event('click', { bubbles:true }); event.button = 0; next.dispatchEvent(event);
        }
        if (['own activation','foreign activation','newer activation'].includes(during)) {
            await chrome.tabs.onActivated.emit({ tabId:during === 'own activation' ? id : 1,
                windowId:during === 'foreign activation' ? 20 : windowId });
        }
        return focused;
    };
    chrome.windows.update = async (id, options) => actions.push(['window', id, options]);
    if (workerData.open.favoriteRefresh) {
        // A new Favorite of this bookmark is a separate global tab. Run its
        // debounced sidebar refresh while the live click awaits SpaceStore.
        const favorite = { id: 99, windowId, pinned: true, active: false, incognito: false, url: mark.url, title: mark.title };
        tabs.push(favorite);
        session.favoriteSession = { version: 1, bindings: [{ favoriteId: 'fav', tabId: favorite.id, windowId }], attempts: [] };
        await chrome.storage.onChanged.emit({ favoriteSession: { newValue: session.favoriteSession } }, 'session');
        const schedule = globalThis.setTimeout;
        let wake;
        globalThis.setTimeout = (callback, ms, ...args) => {
            if (ms !== 100) return schedule(callback, ms, ...args);
            wake = callback;
            return 1;
        };
        try { await chrome.tabs.onUpdated.emit(favorite.id, { url: favorite.url }, favorite); }
        finally { globalThis.setTimeout = schedule; }
        assert.equal(typeof wake, 'function');
        await chrome.tabs.onActivated.emit({ windowId: 20, tabId: 3 });
        const send = chrome.runtime.sendMessage;
        chrome.runtime.sendMessage = async message => {
            if (message.type === 'spaceStore' && message.action === 'get') {
                chrome.runtime.sendMessage = send;
                await wake();
                focusRefresh = { connectedDuringRead: row.isConnected };
                if (stale === 'removed during refresh') row.remove();
            }
            return send(message);
        };
    }
    if (runtime) await chrome.runtime.onMessage.emit({ action: 'activatePinnedTab', spaceId: space.id, spaceName: space.name,
        bookmarkUrl: row.dataset.url, bookmarkId: omitId ? undefined : id }, {}, () => {});
    else for (let n = 0; n < (twice ? 2 : 1); n++) {
        const event = new window.Event('click', { bubbles: true }); event.button = 0; (workerData.open.favicon ? row.querySelector('.tab-favicon') : row).dispatchEvent(event);
    }
    // All simulated Chrome APIs resolve via microtasks. Allow the ordinary
    // debounced view reconciliation to settle after the gesture.
    await new Promise(resolve => setTimeout(resolve, 250));
    if (focusRefresh) focusRefresh.replacedAfterClick = !row.isConnected;
}
parentPort.postMessage({
    actions, tabs, status: document.getElementById('favoritesDropStatus').textContent,
    projected: Boolean(document.querySelector('.folder-collapsed-tabs .tab.active[data-bookmark-id="pin"]')),
    unresolved: document.querySelectorAll('.space.active .unresolved-saved-pin').length,
    handoffObserved, handoffBefore, focusRefresh,
    splitPresentation: { panelCount: document.querySelectorAll('.saved-splits-panel').length,
        current: [...document.querySelectorAll('.space.active .split-pin-current, .space.active .split-pin[aria-current]')]
            .map(row => ({ bookmarkId: row.dataset.bookmarkId, outlined: row.classList.contains('split-pin-current'),
                ariaCurrent: row.getAttribute('aria-current') })),
        today: [...document.querySelectorAll('.space.active [data-tab-type="temporary"] .tab[data-tab-id]')]
            .map(row => ({ tabId: Number(row.dataset.tabId), active: row.classList.contains('active') })),
        pins: [...document.querySelectorAll('.space.active .split-pin')].map(row => ({ bookmarkId: row.dataset.bookmarkId,
            live: row.dataset.splitLive, closeControl: Boolean(row.querySelector('.tab-close')), actionHidden: row.querySelector('.tab-close, .tab-remove')?.hidden,
            title: row.querySelector('.tab-title-display')?.textContent })) },
    local, session, patches, bookmarkWrites, warnings,
    rows: [...document.querySelectorAll('.space.active .tab')].map(row => ({
        tabId: row.dataset.tabId ? Number(row.dataset.tabId) : null,
        bookmarkId: row.dataset.bookmarkId || null, pinnedUrl: row.dataset.pinnedUrl || null,
        title: row.querySelector('.tab-title-input')?.value,
        navigated: Boolean(row.querySelector('.tab-url-changed-slash.visible'))
    }))
});
