import { isSplitPinUrl } from '../../split-pin-identity.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getTabRowAction } from '../../tab-row-action.js';
import { Utils } from '../../utils.js';
import { removeSpacePin } from '../../space-bookmarks.js';
import { captureSidebarViewport } from '../../sidebar-viewport.js';
import { parseHTML } from 'linkedom';
import { createPinnedRowClose, createSelectedTabClose } from '../../selected-tab-close-ui.js';
import { closeSelectedTabs } from '../../selected-tab-close.js';

for (const [isPinned, isBookmarkOnly, expected] of [
    [true, false, { className: 'tab-close', glyph: '−', label: 'Close Tab (keep pin)' }],
    [true, true, { className: 'tab-remove', glyph: '×', label: 'Remove Pin (delete bookmark)' }],
    [false, false, { className: 'tab-close', glyph: '×', label: 'Close Tab' }],
    // Preserve existing bookmark-only gating even when the caller omits isPinned.
    [false, true, { className: 'tab-remove', glyph: '×', label: 'Remove Pin (delete bookmark)' }]
]) test(`tab-row control matches live/closed state (pinned=${isPinned}, bookmarkOnly=${isBookmarkOnly})`, () => {
    assert.deepEqual(getTabRowAction({ isPinned, isBookmarkOnly }), expected);
});

test('default row remains a normal close control and removal is never described as archive', () => {
    assert.deepEqual(getTabRowAction(), { className: 'tab-close', glyph: '×', label: 'Close Tab' });
    assert.match(getTabRowAction({ isBookmarkOnly: true }).label, /delete bookmark/);
    assert.doesNotMatch(getTabRowAction({ isBookmarkOnly: true }).label, /archive/i);
});

// Execute the unchanged production handler rather than reimplementing its
// destructive branches in the test. Only Chrome/DOM collaborators are mocked.
// This is unit coverage, not a claim that a browser row was clicked.
const sidebarSource = await readFile(new URL('../../sidebar.js', import.meta.url), 'utf8');
const start = sidebarSource.indexOf('const pendingPinActions = ');
const end = sidebarSource.indexOf('async function createTabElement(', start);
assert(start >= 0 && end > start, 'Production closeTab handler must be available for effect tests');
const makeCloseTab = new Function('isSplitPinUrl', 'Logger', 'spaces', 'removeSpacePin', 'chrome', 'updatePinnedSectionPlaceholders', 'captureSidebarViewport', 'closePinnedRow', 'Utils', 'currentWindow', 'activeSpaceId', `${sidebarSource.slice(start, end)}\nreturn closeTab;`);

function fixture(bookmarkId = 'bound', spaceId = 'space-a') {
    const nodes = [
        { id: 'root', title: 'Arcify' },
        { id: 'folder-a', parentId: 'root', title: 'A' },
        { id: 'folder-b', parentId: 'root', title: 'B' },
        { id: 'nested', parentId: 'folder-a', title: 'Nested' },
        { id: 'first-twin', parentId: 'nested', title: 'First twin', url: 'https://same.test/' },
        { id: 'bound', parentId: 'nested', title: 'Bound twin', url: 'https://same.test/' },
        { id: 'other-space', parentId: 'folder-b', title: 'Other space twin', url: 'https://same.test/' }
    ];
    const effects = { closedTabs: [], removedBookmarks: [], removedRows: 0, placeholderRefreshes: 0 };
    const spaces = [{ id: 'space-a', bookmarkFolderId: 'folder-a', spaceBookmarks: [7] }, { id: 'space-b', bookmarkFolderId: 'folder-b', spaceBookmarks: [] }];
    globalThis.chrome = {
        storage: {
            local: { async get() { return { pinnedTabStatesById: { 7: { bookmarkId: 'bound', pinnedUrl: 'https://same.test/' } } }; } },
            session: { async get() { return { spaceSession: true, activeSpaces: { 10: 'space-a' }, spaceRecoveryCandidates: [] }; } }
        },
        windows: { async get(id) { return { id, type: 'normal' }; } },
        tabs: {
            async query() { return []; },
            async get(id) { return { id, windowId: 10, active: false, url: 'https://navigated-away.test/' }; },
            async remove(id) { effects.closedTabs.push(id); }
        },
        bookmarks: {
            ...Object.fromEntries(['onMoved', 'onRemoved', 'onChanged'].map(name => [name, { addListener() {}, removeListener() {} }])),
            async get(id) { return structuredClone(nodes.filter(node => node.id === id)); },
            async search({ title }) { return structuredClone(nodes.filter(node => node.title === title)); },
            async getChildren(id) { return structuredClone(nodes.filter(node => node.parentId === id)); },
            async remove(id) { effects.removedBookmarks.push(id); const index = nodes.findIndex(node => node.id === id); if (index >= 0) nodes.splice(index, 1); }
        }
    };
    const { document } = parseHTML(`<div id="spacesList"><div class="space active">
        <div data-tab-type="pinned"><div class="folder" data-bookmark-id="nested">
            <div class="tab" data-tab-id="7" data-url="https://navigated-away.test/"></div>
        </div></div><div data-tab-type="temporary"><div class="tab" data-tab-id="9" data-url="https://same.test/"></div></div>
    </div></div>`);
    const row = document.querySelector('[data-tab-id="7"]');
    const today = document.querySelector('[data-tab-id="9"]');
    row.closest('.space').dataset.spaceId = spaceId;
    row.dataset.bookmarkId = bookmarkId;
    const remove = row.remove.bind(row);
    row.remove = () => { effects.removedRows++; remove(); };
    const store = { spaces, active: { 10: 'space-a' }, run: task => task() };
    const requests = [];
    const selectedTabClose = createSelectedTabClose({
        sendRequest(request) { requests.push(request); return closeSelectedTabs(store, request); },
        showStatus() {}
    });
    const closePinnedRow = createPinnedRowClose({
        getContext: () => ({ windowId: 10, activeSpaceId: store.active[10], spaces }),
        selectedTabClose, showStatus() {}
    });
    const close = makeCloseTab(isSplitPinUrl, { log() {} }, spaces, removeSpacePin, chrome, () => { effects.placeholderRefreshes++; }, captureSidebarViewport, closePinnedRow, Utils, { id:10 }, spaceId);
    return { nodes, effects, row, today, requests, close };
}

test('live pin minus closes only the live tab and preserves all duplicate bookmarks after navigation', async () => {
    const { close, row, nodes, effects } = fixture();
    assert.equal(getTabRowAction({ isPinned: true }).glyph, '−');
    await close(row, { id: 7, url: 'https://navigated-away.test/' }, true, false);
    assert.deepEqual(effects, { closedTabs: [7], removedBookmarks: [], removedRows: 0, placeholderRefreshes: 0 });
    assert.deepEqual(nodes.filter(node => node.url).map(node => node.id), ['first-twin', 'bound', 'other-space']);
});

test('closed pin cross deletes only its exact nested bookmark and leaves equal-URL siblings untouched', async () => {
    const { close, row, nodes, effects } = fixture();
    assert.equal(getTabRowAction({ isPinned: true, isBookmarkOnly: true }).glyph, '×');
    await close(row, { url: 'https://same.test/' }, true, true);
    assert.deepEqual(effects, { closedTabs: [], removedBookmarks: ['bound'], removedRows: 1, placeholderRefreshes: 1 });
    assert.deepEqual(nodes.filter(node => node.url).map(node => node.id), ['first-twin', 'other-space']);
});

test('temporary tab cross retains its ordinary close behavior without touching same-URL pins', async () => {
    const { close, today, nodes, effects, requests } = fixture();
    assert.equal(getTabRowAction({ isPinned: false, isBookmarkOnly: false }).glyph, '×');
    await close(today, { id: 9, url: 'https://same.test/' }, false, false);
    assert.deepEqual(requests, []);
    assert.deepEqual(effects.closedTabs, [9]); assert.deepEqual(effects.removedBookmarks, []);
    assert.equal(nodes.filter(node => node.url).length, 3);
});

for (const reason of ['hidden', 'old-tab', 'other-space', 'equal-url-sibling', 'unresolved']) {
    test(`stale pin controls never fall back to direct tab removal (${reason})`, async () => {
        const { close, row, nodes, effects, requests } = fixture();
        if (reason === 'hidden') row.closest('.folder').hidden = true;
        if (reason === 'old-tab') row.dataset.tabId = '8';
        if (reason === 'other-space') row.closest('.space').dataset.spaceId = 'space-b';
        if (reason === 'equal-url-sibling') row.dataset.bookmarkId = 'first-twin';
        if (reason === 'unresolved') delete row.dataset.bookmarkId;
        await close(row, { id: 7, url: row.dataset.url }, true, false);
        assert.equal(requests.length, reason === 'equal-url-sibling' ? 1 : 0);
        assert.deepEqual(effects, { closedTabs: [], removedBookmarks: [], removedRows: 0, placeholderRefreshes: 0 });
        assert.equal(nodes.filter(node => node.url).length, 3);
    });
}

for (const bookmarkId of ['missing', 'other-space']) test(`closed-pin removal never substitutes URL identity for ${bookmarkId}`, async () => {
    const { close, row, nodes, effects } = fixture(bookmarkId);
    await close(row, { url: 'https://same.test/' }, true, true);
    assert.deepEqual(effects.closedTabs, []); assert.deepEqual(effects.removedBookmarks, []);
    assert.equal(nodes.filter(node => node.url).length, 3);
});

test('closed-pin removal does nothing when its owning space is stale', async () => {
    const { close, row, effects } = fixture('bound', 'deleted-space');
    await close(row, { url: 'https://same.test/' }, true, true);
    assert.deepEqual(effects, { closedTabs: [], removedBookmarks: [], removedRows: 0, placeholderRefreshes: 0 });
});
