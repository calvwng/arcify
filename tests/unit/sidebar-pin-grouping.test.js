import test from 'node:test';
import assert from 'node:assert/strict';
import { target, baseIds, makeTab, baseline, reload, events, opened, pinKeys, owns } from '../fixtures/group-history-interleaving.js';
import { attachPinPort } from '../fixtures/sidebar-pin-port.js';
import { BookmarkUtils } from '../../bookmark-utils.js';
import { Utils } from '../../utils.js';

// Mock only native events, storage and the extension transport. In a warm
// window, race a pin's metadata against observed creation, then close its
// neighbour while the worker checkpoints the neighbour's new strip index.
for (const early of [false, true]) for (const overlap of [false, true])
test(`sidebar pin preserves group projection after reload (early creation=${early}, overlapping close=${overlap})`, async () => {
    const f = await baseline(), here = () => f.tabs.filter(t => t.windowId === target);
    f.identity = { epoch: crypto.randomUUID(), generation: crypto.randomUUID() };
    await f.store.persist();
    let store = await reload(f);
    events(); store.install(); await store.chain;
    assert(!here().some(t => owns(store, t)), 'previous browser witnesses have expired');
    const helper = await opened(f, store, 201, 'helper');
    const pin = makeTab(202, 8, 'pin');
    const bookmark = { id: 'exact', parentId: 'source-root', title: 'Named pin', url: pin.url };
    f.nodes.push(bookmark);
    chrome.tabs.get = async id => structuredClone(f.tabs.find(t => t.id === id));
    chrome.runtime.sendMessage = async message => ({ success: true, spaces: await store.dispatch(message) });
    attachPinPort(store, { tabs: f.tabs });
    const notify = () => {
        void chrome.tabs.onCreated.emit(structuredClone(pin));
        void chrome.tabs.onActivated.emit({ windowId: target, tabId: pin.id });
    };
    chrome.tabs.create = async options => {
        assert.deepEqual(options, { active: true, windowId: target, url: bookmark.url });
        here().forEach(t => { t.active = false; });
        pin.active = true; f.tabs.push(pin);
        if (early) notify();
        return structuredClone(pin);
    };
    // An alias written before binding can land during the worker's folder
    // read. An already bound pin never needs to wait for a Today read.
    let reading, bound;
    const atRead = new Promise(resolve => { reading = resolve; });
    const saved = new Promise(resolve => { bound = resolve; });
    f.hooks.bookmark = () => {
        if (!early || !store.spaces.some(s => s.temporaryTabs.includes(pin.id))) return;
        reading(); return saved;
    };
    f.hooks.beforeSet = (area, data) => {
        if (area === 'local' && early && data.tabNameOverridesById?.[pin.id] && !f.local.pinnedTabStatesById[pin.id]) return atRead;
    };
    f.hooks.afterSet = (area, data) => {
        if (area !== 'local' || !data.pinnedTabStatesById?.[pin.id]) return;
        if (!early) notify();
        bound();
    };
    const start = f.effects.length;
    await BookmarkUtils.openBookmarkAsTab({ ...bookmark, bookmarkId: bookmark.id }, 'source', null,
        { currentWindow: { id: target }, spaces: structuredClone(store.spaces), Utils, saveSpaces() {} }, true);
    await store.chain;
    delete f.hooks.beforeSet; delete f.hooks.afterSet; delete f.hooks.bookmark;
    assert.equal(f.local.pinnedTabStatesById[pin.id].bookmarkId, bookmark.id);
    assert(store.spaces[0].spaceBookmarks.includes(pin.id));
    const checkpoints = f.effects.slice(start).filter(([area, data]) => area === 'local' && data.spaceTabSnapshot);
    assert(checkpoints.length > 0);
    const close = tab => {
        f.tabs.splice(f.tabs.indexOf(tab), 1);
        here().forEach((t, i) => { t.index = i; });
        return chrome.tabs.onRemoved.emit(tab.id, { windowId: target, isWindowClosing: false });
    };
    const passive = await opened(f, store, 203, 'passive');
    pin.active = false; here()[2].active = true;
    await chrome.tabs.onActivated.emit({ windowId: target, tabId: here()[2].id });
    await close(helper);
    let closing;
    if (overlap) f.hooks.beforeSet = (area, data) => {
        if (area !== 'local' || !data.spaceTabSnapshot || closing) return;
        const index = value => value.spaceTabSnapshot.find(row => row.tabId === passive.id).tabIndex;
        assert.equal(index(f.local), 8);
        assert.equal(index(data), 7);
        closing = close(passive);
    };
    await close(pin);
    if (!overlap) closing = close(passive);
    assert(closing); await closing; await store.chain;
    delete f.hooks.beforeSet;
    const later = await opened(f, store, 204, 'later');
    const prior = structuredClone(f.local.spaces);
    for (const key of Object.keys(f.session)) delete f.session[key];
    store = await reload(f);
    events(); store.install(); await store.chain;
    assert.deepEqual(f.local.spaces.map(s => s.temporaryTabs), prior.map(s => s.temporaryTabs));
    await close(later);
    await chrome.storage.sync.set({ syncTabGroups: true });
    await chrome.storage.onChanged.emit({ syncTabGroups: { oldValue: false, newValue: true } }, 'sync');
    await store.chain;
    assert.deepEqual(here().map(t => t.id), baseIds);
    assert.deepEqual(pinKeys(f), ['bookmark-101', 'bookmark-102']);
    for (const tab of f.tabs) {
        const owner = store.spaces.find(s => s.spaceBookmarks.includes(tab.id) || s.temporaryTabs.includes(tab.id));
        assert(tab.groupId >= 0, 'all surviving tabs must be grouped');
        assert.equal(tab.groupId, f.session.spaceGroupProjection[owner.id + ':' + tab.windowId]);
    }
    for (const [, data] of checkpoints) {
        const rows = data.spaceTabSnapshot.filter(row => row.tabId === pin.id);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].section, 'spaceBookmarks');
        assert.equal(rows[0].pinnedState.bookmarkId, bookmark.id);
        assert.equal(rows[0].currentOwnership, undefined);
    }
});
