import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';
import { createBookmarkSelection } from '../../bookmark-selection.js';
import { createFavoritesDragSource, createSavedBookmarkFavoriteDrop, describeBookmarkBatchOutcome } from '../../favorites-drop.js';
import { favoriteRequest } from '../../saved-favorites-ui.js';

const htmlRow = (id, extra = '') => `<div class="tab" data-bookmark-id="${id}" data-url="https://same.test/" ${extra}><img class="tab-favicon"><span>${id}</span><button>Close</button></div>`;
function fixture(extra = '') {
    const { document, window } = parseHTML(`<html><body><div id="pinnedFavicons"></div><div id="spacesList"><div class="space active" data-space-id="s"><div class="pinned-tabs" data-tab-type="pinned">
        ${htmlRow('a')}<div class="folder" data-bookmark-id="folder"><div class="folder-header">Folder</div><div class="folder-content">${htmlRow('b', 'data-tab-id="7"')}${htmlRow('c')}</div><div class="folder-collapsed-tabs"></div></div>
        <div class="folder collapsed" data-bookmark-id="hidden-folder"><div class="folder-content collapsed">${htmlRow('hidden')}</div><div class="folder-collapsed-tabs">${htmlRow('projected', 'data-tab-id="8"')}</div></div>
        ${htmlRow('d')}${htmlRow('e')}${extra}</div><div data-tab-type="temporary">${htmlRow('temporary')}</div></div><div class="space" data-space-id="other"><div data-tab-type="pinned">${htmlRow('other')}</div></div></div><div class="new-tab-btn-container"></div></body></html>`);
    const context = { windowId: 10, activeSpaceId: 's', spaces: [{ id: 's', bookmarkFolderId: 'root' }, { id: 'other', bookmarkFolderId: 'other-root' }] };
    const selection = createBookmarkSelection({ document, getContext: () => context });
    for (const row of document.querySelectorAll('.tab')) selection.register(row);
    const row = id => [...document.querySelectorAll('.tab')].find(row => row.dataset.bookmarkId === id);
    const event = (node, type, props = {}) => { const e = new window.Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { button: 0, ...props }); node.dispatchEvent(e); return e; };
    const click = (id, props = {}) => event(row(id), 'click', props);
    const ids = () => [...document.querySelectorAll('.bookmark-selected')].map(row => row.dataset.bookmarkId);
    const drag = createFavoritesDragSource({ document, getContext: () => context, selection });
    const start = id => { row(id).classList.add('dragging'); return drag.start(row(id)); };
    return { document, window, context, selection, row, event, click, ids, drag, start };
}

test('singleton drag count is an out-of-flow, pointer-transparent badge outside the Space list', async () => {
    const f = fixture(), source = f.row('a'), status = f.document.getElementById('bookmarkSelectionStatus');
    assert.equal(status.parentElement, f.document.querySelector('.new-tab-btn-container'));
    assert.equal(f.document.getElementById('spacesList').contains(status), false);
    assert.equal(status.hidden, true);
    const started = f.start('a');
    assert.equal(status.hidden, false); assert.equal(status.dataset.count, '1');
    assert.equal(f.row('a'), source); assert.equal(f.selection.validate(started.source.selectionSnapshot), true);
    // LinkeDOM has no layout engine. Enforce the CSS contract here; real native
    // source geometry/drag continuation is checked by the paired Chrome case.
    const css = await readFile(new URL('../../styles.css', import.meta.url), 'utf8');
    const rule = css.match(/\.bookmark-selection-status\s*\{([^}]+)\}/)?.[1];
    assert.match(rule, /position:\s*absolute\s*;/); assert.match(rule, /pointer-events:\s*none\s*;/);
    assert.match(rule, /bottom:\s*calc\(100% \+ 8px\)\s*;/);
});

test('Ctrl/Cmd toggles exact bookmark IDs without activating rows or conflating equal URLs', () => {
    const f = fixture(); let activations = 0;
    for (const row of f.document.querySelectorAll('.tab')) row.addEventListener('click', () => activations++);
    f.click('a', { ctrlKey: true }); f.click('d', { metaKey: true });
    assert.deepEqual(f.ids(), ['a', 'd']); assert.equal(activations, 0);
    assert.equal(f.row('a').getAttribute('aria-selected'), 'true'); assert.equal(f.row('d').getAttribute('role'), 'treeitem');
    assert.equal(f.document.getElementById('bookmarkSelectionStatus').dataset.count, '2');
    f.click('a', { metaKey: true }); assert.deepEqual(f.ids(), ['d']);
});

test('dismiss Favorites message preserves exact selected bookmark IDs and range anchor', () => {
    const f = fixture();
    const notice = f.document.createElement('div');notice.id='favoritesDropNotice';
    const dismiss = f.document.createElement('button');dismiss.id='favoritesDropDismiss';notice.append(dismiss);f.document.body.append(notice);
    f.click('a',{ctrlKey:true});f.click('b',{ctrlKey:true});
    f.event(dismiss,'click');assert.deepEqual(f.ids(),['a','b']);
    f.click('d',{shiftKey:true});assert.deepEqual(f.ids(),['b','c','projected','d']);
});

test('saved-folder preview controls preserve the captured folder interaction, but outside clicks and Escape still invalidate it', () => {
    const f=fixture(),panel=f.document.createElement('section'),control=f.document.createElement('button');panel.className='saved-folder-preview';panel.append(control);f.document.body.append(panel);
    f.selection.clear();const captured=f.selection.captureInteraction();f.event(control,'click');assert(captured());
    f.event(f.document,'keydown',{key:'Escape'});assert.equal(captured(),false);
    const fresh=f.selection.captureInteraction();f.event(f.document.body,'click');assert.equal(fresh(),false);
});

test('Shift ranges span visible open folder boundaries; hidden descendants/folders are excluded and projections included', () => {
    const f = fixture(); f.click('a', { ctrlKey: true }); f.click('d', { shiftKey: true });
    assert.deepEqual(f.ids(), ['a', 'b', 'c', 'projected', 'd']);
    assert.equal(f.document.querySelector('[data-bookmark-id="hidden-folder"]').classList.contains('collapsed'), true);
    assert.equal(f.row('hidden').getAttribute('aria-selected'), 'false');
    assert.equal(f.document.querySelectorAll('.folder.bookmark-selected').length, 0);
    f.click('b', { shiftKey: true }); assert.deepEqual(f.ids(), ['a', 'b'], 'range anchor stays at a');
});

test('Ctrl/Cmd+Shift adds visible ranges and reverse ranges follow displayed order', () => {
    const f = fixture(); f.click('e', { ctrlKey: true }); f.click('c', { shiftKey: true });
    assert.deepEqual(f.ids(), ['c', 'projected', 'd', 'e']);
    f.click('a', { ctrlKey: true }); f.click('b', { metaKey: true, shiftKey: true });
    assert.deepEqual(f.ids(), ['a', 'b', 'c', 'projected', 'd', 'e']);
    f.selection.clear(); f.click('c', { shiftKey: true }); assert.deepEqual(f.ids(), ['c'], 'no anchor starts a singleton');
});

test('ordinary click activates and seeds an independent exact-row Shift anchor until the view changes', () => {
    const f = fixture(); let activated = 0;
    f.row('a').addEventListener('click', () => activated++);
    f.click('d', { ctrlKey: true }); f.click('a');
    assert.deepEqual(f.ids(), []); assert.equal(activated, 1);
    f.click('c', { shiftKey: true }); assert.deepEqual(f.ids(), ['a', 'b', 'c']);
    f.click('a'); f.row('a').dataset.url = 'https://changed.test/'; f.selection.reconcile();
    f.click('d', { shiftKey: true }); assert.deepEqual(f.ids(), ['d'], 'changed anchor does not survive by bookmark ID alone');
    f.click('b'); f.selection.onActivation(7); f.click('d', { shiftKey: true });
    assert.deepEqual(f.ids(), ['b', 'c', 'projected', 'd'], 'own activation retains its plain-click anchor');
    f.selection.onActivation(8); assert.deepEqual(f.ids(), [], 'other navigation clears the selected batch');
});

test('selection order follows rendered/inverted order rather than click order', () => {
    const f = fixture(), root = f.row('a').parentElement;
    root.prepend(f.row('e')); root.prepend(f.row('d'));
    f.click('e', { ctrlKey: true }); f.click('d', { ctrlKey: true }); f.click('a', { ctrlKey: true });
    const snapshot = f.selection.freeze(f.row('e'));
    assert.deepEqual(snapshot.entries.map(entry => entry.bookmarkId), ['d', 'e', 'a']);
    assert.equal(snapshot.entries[0].parentId, 'root');
});

test('logical ordinary-click anchor survives closed-to-live render and blur, without preserving any selected rows', () => {
    const f = fixture(); f.click('a');
    const original = f.row('a'), replacement = original.cloneNode(true);
    replacement.dataset.tabId = '42'; replacement.dataset.pinnedUrl = original.dataset.url;
    f.selection.register(replacement); original.replaceWith(replacement); f.selection.reconcile();
    f.selection.onActivation(42); f.event(f.window, 'blur');
    assert.deepEqual(f.ids(), []);
    f.click('c', { shiftKey: true }); assert.deepEqual(f.ids(), ['a', 'b', 'c']);
    replacement.dataset.pinnedUrl = 'https://other-saved.test/'; f.selection.reconcile();
    f.click('d', { shiftKey: true }); assert.deepEqual(f.ids(), ['d']);
});

test('ordinary activation, controls, outside click and Escape clear selection without changing their actions', () => {
    const f = fixture(); let activated = 0, closed = 0;
    f.row('a').addEventListener('click', () => activated++);
    f.row('d').querySelector('button').addEventListener('click', e => { closed++; e.stopPropagation(); });
    f.click('a', { ctrlKey: true }); f.click('a'); assert.deepEqual(f.ids(), []); assert.equal(activated, 1);
    f.click('d', { ctrlKey: true }); f.event(f.row('d').querySelector('button'), 'click', { ctrlKey: true });
    // LinkeDOM does not implement ancestor capture; exercise the handler target
    // separately below. Native capture/buttons are covered by paired Chrome.
    assert.equal(closed, 1);
    f.event(f.document.body, 'keydown', { key: 'Escape' }); assert.deepEqual(f.ids(), []);
    f.click('a', { ctrlKey: true }); f.event(f.document.body, 'click'); assert.deepEqual(f.ids(), []);
});

test('Space and pinned-root changes clear selection and never reuse an old anchor', () => {
    const f = fixture(); f.click('a', { ctrlKey: true });
    f.context.activeSpaceId = 'other'; f.selection.reconcile(); assert.deepEqual(f.ids(), []);
    f.context.activeSpaceId = 's'; f.click('d', { shiftKey: true }); assert.deepEqual(f.ids(), ['d']);
    f.context.spaces[0].bookmarkFolderId = 'replacement'; f.selection.reconcile(); assert.deepEqual(f.ids(), []);
});

test('hidden, moved, removed, changed saved URL and duplicate rows are pruned instead of matched by URL', () => {
    for (const change of ['hidden', 'moved', 'removed', 'saved-url', 'duplicate']) {
        const f = fixture(); f.click('b', { ctrlKey: true }); f.click('d', { ctrlKey: true });
        if (change === 'hidden') f.row('b').parentElement.classList.add('collapsed');
        if (change === 'moved') f.row('a').parentElement.append(f.row('b'));
        if (change === 'removed') f.row('b').remove();
        if (change === 'saved-url') f.row('b').dataset.url = 'https://other-saved.test/';
        if (change === 'duplicate') { const duplicate = f.row('b').cloneNode(true); f.selection.register(duplicate); f.row('b').after(duplicate); }
        f.selection.reconcile(); assert.deepEqual(f.ids(), ['d'], change);
    }
});

test('registered replacement rows retain exact saved-bookmark UI selection but never old drag authority', () => {
    const f = fixture(); f.click('a', { ctrlKey: true }); f.click('d', { shiftKey: true });
    const snapshot = f.selection.freeze(f.row('a'));
    const expected = ['a', 'b', 'c', 'projected', 'd'];
    for (const id of expected) {
        const original = f.row(id), replacement = original.cloneNode(true);
        replacement.querySelector('span').textContent = `New title for ${id}`;
        f.selection.register(replacement); original.replaceWith(replacement);
    }
    assert.equal(f.selection.validate(snapshot), false, 'replacement rejects authority even before observer reconciliation');
    f.selection.reconcile();
    assert.deepEqual(f.ids(), expected);
    assert.equal(f.document.getElementById('bookmarkSelectionStatus').dataset.count, '5');
    for (const id of expected) assert.equal(f.row(id).getAttribute('aria-selected'), 'true');
    assert.equal(f.selection.validate(snapshot), false);
    const fresh = f.selection.freeze(f.row('b'));
    assert.equal(f.selection.validate(fresh), true);
    assert.deepEqual(fresh.entries.map(entry => entry.bookmarkId), expected);
    assert(fresh.entries.every(entry => entry.element === f.row(entry.bookmarkId)));
});

test('pre-drag selection follows exact saved bookmarks through closed/live rebinding and live navigation', () => {
    for (const change of ['open', 'rebind', 'close', 'navigate']) {
        const f = fixture();
        f.row('b').dataset.pinnedUrl = f.row('b').dataset.url;
        f.click('a', { ctrlKey: true }); f.click('b', { ctrlKey: true });
        const snapshot = f.selection.freeze(f.row('a'));
        const id = change === 'open' ? 'a' : 'b';
        const original = f.row(id), replacement = original.cloneNode(true);
        if (change === 'open') { replacement.dataset.tabId = '42'; replacement.dataset.pinnedUrl = original.dataset.url; }
        if (change === 'rebind') replacement.dataset.tabId = '43';
        if (change === 'close') delete replacement.dataset.tabId;
        if (change === 'navigate') replacement.dataset.url = 'https://live-navigation.test/';
        f.selection.register(replacement); original.replaceWith(replacement); f.selection.reconcile();
        assert.deepEqual(f.ids(), ['a', 'b'], change);
        assert.equal(f.selection.validate(snapshot), false, change);
        const fresh = f.selection.freeze(f.row('a'));
        assert.equal(f.selection.validate(fresh), true, change);
        const entry = fresh.entries.find(entry => entry.bookmarkId === id);
        assert.equal(entry.tabId, replacement.dataset.tabId === undefined ? null : Number(replacement.dataset.tabId));
        assert.equal(entry.url, replacement.dataset.url);
    }
});

test('same-element metadata changes retain selection and frozen identity; saved identity changes do not', () => {
    const f = fixture(); f.click('a', { ctrlKey: true }); f.click('b', { ctrlKey: true });
    const snapshot = f.selection.freeze(f.row('a'));
    f.row('a').title = 'Updated title'; f.row('a').querySelector('span').textContent = 'Updated title';
    f.row('a').querySelector('img').src = 'https://same.test/icon.png'; f.selection.reconcile();
    assert.deepEqual(f.ids(), ['a', 'b']); assert.equal(f.selection.validate(snapshot), true);
    f.row('b').dataset.pinnedUrl = 'https://new-saved.test/'; f.selection.reconcile();
    assert.deepEqual(f.ids(), ['a']); assert.equal(f.selection.validate(snapshot), false);
});

test('unselected visible changes invalidate frozen view order and never restore old authority', () => {
    for (const change of ['order', 'hidden', 'removed', 'replaced', 'binding', 'added']) {
        const f = fixture(); f.click('a', { ctrlKey: true }); f.click('b', { ctrlKey: true });
        const snapshot = f.selection.freeze(f.row('a')), e = f.row('e'), root = e.parentElement;
        if (change === 'order') root.prepend(e);
        if (change === 'hidden') e.hidden = true;
        if (change === 'removed') e.remove();
        if (change === 'replaced') { const replacement = e.cloneNode(true); f.selection.register(replacement); e.replaceWith(replacement); }
        if (change === 'binding') e.dataset.tabId = '42';
        if (change === 'added') { const added = e.cloneNode(true); added.dataset.bookmarkId = 'added'; f.selection.register(added); root.append(added); }
        assert.equal(f.selection.validate(snapshot), false, `${change} before reconciliation`);
        f.selection.reconcile();
        assert.deepEqual(f.ids(), ['a', 'b'], change);
        if (change === 'added') f.row('added').remove();
        else if (change === 'replaced') f.row('e').replaceWith(e);
        else if (change === 'binding') delete e.dataset.tabId;
        else { e.hidden = false; root.append(e); }
        f.selection.reconcile();
        assert.equal(f.selection.validate(snapshot), false, `${change} cannot revive an invalidated snapshot`);
    }
});

test('deferred activation respects newer input, but harmless render revisions cannot suppress its clear', () => {
    for (const intent of ['modifier', 'ordinary', 'escape', 'clear', 'drag']) {
        const f = fixture(); f.click('a', { ctrlKey: true }); f.click('b', { ctrlKey: true });
        const complete = f.selection.captureActivation();
        if (intent === 'modifier') f.click('d', { ctrlKey: true });
        if (intent === 'ordinary') { f.click('c'); f.click('d', { shiftKey: true }); }
        if (intent === 'escape') { f.event(f.document.body, 'keydown', { key: 'Escape' }); f.click('d', { ctrlKey: true }); }
        if (intent === 'clear') { f.selection.clear(); f.click('d', { ctrlKey: true }); }
        if (intent === 'drag') f.selection.freeze(f.row('a'));
        const expected = f.ids(); complete(); assert.deepEqual(f.ids(), expected, intent);
    }
    const f = fixture(); f.click('a', { ctrlKey: true });
    const complete = f.selection.captureActivation(), original = f.row('a'), replacement = original.cloneNode(true);
    f.selection.register(replacement); original.replaceWith(replacement); f.selection.reconcile();
    assert.deepEqual(f.ids(), ['a']); complete(); assert.deepEqual(f.ids(), [], 'only a render occurred, so activation still clears');
});

test('logical retention never crosses a changed source window and blur still clears the batch', () => {
    const f = fixture(); f.click('a', { ctrlKey: true }); f.click('b', { ctrlKey: true });
    f.context.windowId = 11; f.selection.reconcile(); assert.deepEqual(f.ids(), []);
    f.click('d', { shiftKey: true }); assert.deepEqual(f.ids(), ['d'], 'old window anchor is discarded');
    f.event(f.window, 'blur'); assert.deepEqual(f.ids(), []);
    f.click('a', { shiftKey: true }); assert.deepEqual(f.ids(), ['a', 'b', 'c', 'projected', 'd']);
    f.event(f.document.body, 'keydown', { key: 'Escape' }); assert.deepEqual(f.ids(), []);
    f.click('c', { shiftKey: true }); assert.deepEqual(f.ids(), ['c'], 'Escape discards the anchor too');
    assert.deepEqual(fixture().ids(), [], 'a new sidebar instance starts without saved selection');
});

test('selection never accepts temporary, inactive-space, unregistered or hidden rows', () => {
    const f = fixture();
    for (const id of ['temporary', 'other', 'hidden']) f.click(id, { ctrlKey: true });
    assert.deepEqual(f.ids(), []);
    const fake = f.row('a').cloneNode(true); fake.dataset.bookmarkId = 'forged'; f.row('a').after(fake);
    assert.equal(f.selection.freeze(fake), null);
});

test('dragging a selected member freezes the whole ordered batch; unselected member becomes singleton', () => {
    const f = fixture(); f.click('d', { ctrlKey: true }); f.click('b', { ctrlKey: true });
    const result = f.start('b');
    assert.equal(result.source.kind, 'bookmarks'); assert.equal(f.drag.isBatch(), true);
    assert.deepEqual(f.drag.inspect().source.bookmarks.map(entry => [entry.bookmarkId, entry.parentId, entry.tabId]), [['b', 'folder', 7], ['d', 'root', null]]);
    assert(Object.isFrozen(result.source.selectionSnapshot.entries));
    f.row('b').classList.remove('dragging'); f.drag.clear();
    f.start('a'); assert.equal(f.drag.inspect().source.kind, 'bookmark'); assert.deepEqual(f.ids(), ['a']);
});

test('frozen drag rejects every selected-source/context/order change without silently shrinking the batch', () => {
    for (const change of ['removed', 'replaced', 'parent', 'bookmark', 'tab', 'url', 'pinned-url', 'hidden', 'order', 'selection', 'window', 'space', 'root']) {
        const f = fixture(); f.click('a', { ctrlKey: true }); f.click('b', { ctrlKey: true }); f.start('a');
        if (change === 'removed') f.row('b').remove();
        if (change === 'replaced') { const replacement = f.row('b').cloneNode(true); f.selection.register(replacement); f.row('b').replaceWith(replacement); }
        if (change === 'parent') f.row('a').parentElement.append(f.row('b'));
        if (change === 'bookmark') f.row('b').dataset.bookmarkId = 'forged';
        if (change === 'tab') f.row('b').dataset.tabId = '100';
        if (change === 'url') f.row('b').dataset.url = 'https://changed.test/';
        if (change === 'pinned-url') f.row('b').dataset.pinnedUrl = 'https://changed.test/';
        if (change === 'hidden') f.row('b').parentElement.classList.add('collapsed');
        if (change === 'order') f.row('a').parentElement.append(f.row('a'));
        if (change === 'selection') f.click('b', { ctrlKey: true });
        if (change === 'window') f.context.windowId = 11;
        if (change === 'space') f.context.activeSpaceId = 'other';
        if (change === 'root') f.context.spaces[0].bookmarkFolderId = 'other-root';
        assert.match(f.drag.inspect().error, /changed/, change); assert.equal(f.drag.isBatch(), true, 'stale batch still blocks legacy drops');
        assert.equal(f.drag.take().source, undefined); assert.equal(f.drag.isBatch(), false);
    }
});

test('selection limit is explicit and never truncates 101 selected bookmarks', () => {
    const f = fixture(Array.from({ length: 101 }, (_, i) => htmlRow(`limit-${i}`)).join(''));
    f.click('limit-0', { ctrlKey: true }); f.click('limit-100', { shiftKey: true });
    assert.equal(f.ids().length, 101);
    assert.match(f.document.getElementById('bookmarkSelectionStatus').textContent, /at most 100/);
    assert.match(f.start('limit-50').error, /at most 100/);
    assert.equal(f.drag.inspect().source, undefined);
});

test('drag image carries the selected count and is removed on end/blur', () => {
    const f = fixture(); let image;
    f.selection.dragImage({ dataTransfer: { setDragImage(node) { image = node; } } }, 3);
    assert.equal(image.dataset.count, '3'); assert.match(image.textContent, /3 bookmarks/); assert(image.isConnected);
    f.event(f.document.body, 'dragend'); assert(!image.isConnected);
});

test('keyboard Space toggles and Shift+Space extends selection without invoking activation', () => {
    const f = fixture(); f.event(f.row('a'), 'keydown', { key: ' ' });
    f.event(f.row('c'), 'keydown', { key: ' ', shiftKey: true });
    assert.deepEqual(f.ids(), ['a', 'b', 'c']);
});

test('modified Enter, IME, repeated keys and inner controls do not activate or toggle a bookmark', () => {
    const f = fixture(); let activated = 0;
    f.row('a').addEventListener('click', () => activated++);
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { isComposing: true }, { repeat: true }]) {
        f.event(f.row('a'), 'keydown', { key: 'Enter', ...modifiers });
    }
    f.event(f.row('a'), 'keydown', { key: ' ', isComposing: true });
    f.event(f.row('a'), 'keydown', { key: ' ', repeat: true });
    f.event(f.row('a').querySelector('button'), 'keydown', { key: ' ' });
    assert.equal(activated, 0); assert.deepEqual(f.ids(), []);
    f.event(f.row('a'), 'keydown', { key: 'Enter' }); assert.equal(activated, 1, 'plain Enter retains activation');
});

test('batch request sends exact IDs/context in frozen order without source URLs or DOM data', async () => {
    const f = fixture(); f.click('b', { ctrlKey: true }); f.click('d', { ctrlKey: true }); f.start('b');
    const calls = [], api = { runtime: { async sendMessage(message) { calls.push(message); return { success: true }; } } };
    const add = createSavedBookmarkFavoriteDrop({ getContext: () => f.context, api });
    await add(f.drag.take().source, 'anchor');
    assert.deepEqual(calls, [{ type: 'favoriteStore', action: 'addBookmarks', windowId: 10, spaceId: 's', bookmarkFolderId: 'root', beforeId: 'anchor',
        bookmarks: [{ bookmarkId: 'b', parentId: 'folder', tabId: 7 }, { bookmarkId: 'd', parentId: 'root' }] }]);
});

test('partial failure data survives request rejection and reports completed, failed, and unattempted exact IDs', async () => {
    const batch = { complete: false, entries: [{ bookmarkId: 'a', status: 'completed', favoriteId: 'fa', tabId: 7 },
        { bookmarkId: 'b', status: 'failed', error: 'Pin was not verified.', code: 'UNCERTAIN' }, { bookmarkId: 'c', status: 'unattempted' }] };
    const api = { runtime: { async sendMessage() { return { success: false, error: 'Partial batch', code: 'UNCERTAIN', batch }; } } };
    await assert.rejects(favoriteRequest('addBookmarks', {}, api), error => error.batch === batch && error.code === 'UNCERTAIN');
    const text = describeBookmarkBatchOutcome(batch);
    assert.match(text, /1 completed, 1 failed, 1 not attempted/); assert.match(text, /Completed bookmark IDs: a/);
    assert.match(text, /Failed bookmark b: Pin was not verified/); assert.match(text, /Not attempted bookmark IDs: c/); assert.match(text, /Nothing was retried automatically/);
    assert.match(describeBookmarkBatchOutcome({ complete: true, entries: batch.entries.slice(0, 1) }), /1 completed, 0 failed, 0 not attempted/);
});

test('mixed successful batch names unsupported bookmarks and keeps skipped distinct from failed', () => {
    const batch = { complete: true, entries: [
        { bookmarkId: 'a', status: 'completed' },
        { bookmarkId: '28', status: 'skipped', title: 'Extension Settings', reason: 'Only HTTP and HTTPS bookmarks can be saved as Favorites.' }
    ] };
    const text = describeBookmarkBatchOutcome(batch);
    assert.match(text, /1 completed, 0 failed, 0 not attempted, 1 skipped/);
    assert.match(text, /Skipped “Extension Settings” \(bookmark 28\): Only HTTP and HTTPS/);
    assert.match(text, /Source bookmarks stay in their folders/);
    const allSkipped = describeBookmarkBatchOutcome({ complete: true, entries: batch.entries.slice(1) });
    assert.match(allSkipped, /0 completed, 0 failed, 0 not attempted, 1 skipped/);
    const partial = describeBookmarkBatchOutcome({ complete: false, entries: [...batch.entries,
        { bookmarkId: 'later', status: 'failed', error: 'Result unknown' }, { bookmarkId: 'last', status: 'unattempted' }] });
    assert.match(partial, /1 completed, 1 failed, 1 not attempted, 1 skipped/);
    assert.match(partial, /Skipped “Extension Settings”/); assert.match(partial, /Nothing was retried automatically/);
});


test('ordinary saved-row activation followed by Ctrl-click includes the exact saved anchor', () => {
    const f=fixture();f.click('a');f.selection.captureActivation()();f.event(f.window,'blur');
    const old=f.row('a'),replacement=old.cloneNode(true);replacement.dataset.tabId='42';old.replaceWith(replacement);f.selection.register(replacement);f.selection.reconcile();
    f.click('b',{ctrlKey:true});
    assert.deepEqual(f.ids(),['a','b']);
    assert.deepEqual(f.selection.freeze(f.row('b')).entries.map(e=>e.bookmarkId),['a','b']);
});


test('plain-click additive seed is consumed once and never resurrects deselected rows', () => {
    const f=fixture();f.click('a');f.click('b',{ctrlKey:true});f.click('a',{ctrlKey:true});f.click('b',{ctrlKey:true});
    assert.deepEqual(f.ids(),[]);f.click('d',{ctrlKey:true});assert.deepEqual(f.ids(),['d']);
});

test('plain-click seed does not change Space toggle or singleton context target semantics', () => {
    const f=fixture();f.click('a');f.event(f.row('b'),'keydown',{key:' '});assert.deepEqual(f.ids(),['b']);
    f.selection.clear();f.click('a');assert.deepEqual(f.selection.freeze(f.row('b')).entries.map(e=>e.bookmarkId),['b']);
    f.selection.clear();f.click('a');f.click('a',{metaKey:true});assert.deepEqual(f.ids(),['a']);
});

test('cancelled, hidden, navigated or context-changed plain anchors cannot join a Ctrl-click batch', () => {
    for(const change of ['escape','outside','hidden','url','window','control']){
        const f=fixture();f.click('a');
        if(change==='escape')f.event(f.document.body,'keydown',{key:'Escape'});
        if(change==='outside')f.event(f.document.body,'click');
        if(change==='hidden')f.row('a').hidden=true;
        if(change==='url')f.row('a').dataset.url='https://changed.test/';
        if(change==='window')f.context.windowId=99;
        if(change==='control')f.event(f.row('a').querySelector('button'),'click');
        f.click('b',{ctrlKey:true});assert.deepEqual(f.ids(),['b'],change);
    }
});


test('Cmd-click extends a fresh activation, and late activation completion respects the newer gesture', () => {
    const f=fixture();f.click('a');const complete=f.selection.captureActivation();f.click('b',{metaKey:true});complete();
    assert.deepEqual(f.ids(),['a','b']);
});

test('removed plain-click anchor never substitutes an equal-URL row', () => {
    const f=fixture();f.click('a');f.row('a').remove();f.click('b',{ctrlKey:true});assert.deepEqual(f.ids(),['b']);
});


test('moved saved anchor loses pending additive eligibility', () => {
    const f=fixture();f.click('a');f.document.querySelector('.folder-content').append(f.row('a'));f.click('d',{ctrlKey:true});assert.deepEqual(f.ids(),['d']);
});

test('reconcile removes a selected and anchored ID when a second exact row appears', () => {
    const f = fixture();
    f.click('a', { ctrlKey: true });
    f.click('d', { ctrlKey: true });
    const frozen = f.selection.freeze(f.row('d'));
    const duplicate = f.row('d').cloneNode(true);
    f.selection.register(duplicate);
    f.row('d').after(duplicate);
    assert.equal(f.selection.validate(frozen), false);
    f.selection.reconcile();
    assert.deepEqual(f.ids(), ['a']);
    duplicate.remove();
    f.click('e', { shiftKey: true });
    assert.deepEqual(f.ids(), ['e'], 'restoring uniqueness must not revive the old anchor');
});

test('starting an ordinary drag outside a range retains only its exact same-address source', () => {
    const f = fixture(Array.from({ length: 250 }, (_, i) => htmlRow('pin' + i)).join(''));
    f.click('pin150');
    f.click('pin249', { shiftKey: true });
    assert.equal(f.ids().length, 100);
    const start = f.start('pin1');
    const frozen = start.source.selectionSnapshot;
    assert.deepEqual(frozen.entries.map(entry => entry.bookmarkId), ['pin1']);
    assert.equal(frozen.entries[0].element, f.row('pin1'));
    assert.equal(frozen.entries[0].parentId, 'root');
    assert.equal(f.selection.validate(frozen), true);
    f.row('pin0').after(f.row('pin249'));
    assert.equal(f.selection.validate(frozen), false, 'a sibling reorder invalidates the frozen source');
});

function withLiveStyleDeclarations(f, onRead, run) {
    const view = f.document.defaultView;
    const prior = Object.getOwnPropertyDescriptor(view, 'getComputedStyle');
    const calls = new Map(), displayReads = new Map(), visibilityReads = new Map();
    const hiddenDisplay = new Set(), hiddenVisibility = new Set();
    const state = { calls, displayReads, visibilityReads, hiddenDisplay, hiddenVisibility };
    const count = (map, node) => map.set(node, (map.get(node) || 0) + 1);
    Object.defineProperty(view, 'getComputedStyle', { configurable: true, writable: true, value: node => {
        count(calls, node);
        onRead?.(node, state);
        // Model the CSSOM's live declaration object, not a frozen style snapshot.
        return {
            get display() { count(displayReads, node); return hiddenDisplay.has(node) ? 'none' : 'block'; },
            get visibility() { count(visibilityReads, node); return hiddenVisibility.has(node) ? 'hidden' : 'visible'; }
        };
    } });
    try { return run(state); }
    finally {
        if (prior) Object.defineProperty(view, 'getComputedStyle', prior);
        else delete view.getComputedStyle;
    }
}

test('one fresh scan reuses only live style objects while reading shared ancestor properties afresh', () => {
    const f = fixture(Array.from({ length: 250 }, (_, i) => htmlRow('style-pin' + i)).join(''));
    const shared = f.row('a').parentElement;
    withLiveStyleDeclarations(f, null, ({ calls, displayReads, visibilityReads }) => {
        const frozen = f.selection.freeze(f.row('style-pin1'));
        assert.equal(frozen.entries[0].element, f.row('style-pin1'));
        assert.equal(frozen.entries[0].parentId, 'root');
        assert(frozen.visibleEntries.some(row => row.bookmarkId === 'projected'));
        assert(!frozen.visibleEntries.some(row => row.bookmarkId === 'hidden'));
        assert(calls.size >= 250);
        assert([...calls.values()].every(count => count === 1));
        assert.equal(calls.get(shared), 1);
        assert(displayReads.get(shared) > 250 && visibilityReads.get(shared) > 250,
            'the shared live declaration properties must still be read on every path');
        assert.equal(f.selection.validate(frozen), true);
        assert.equal(calls.get(shared), 2, 'validation must use a new scan, never the frozen style objects');
    });
});

test('shared live declaration observes a stylesheet-only ancestor visibility change during the scan', () => {
    const f = fixture(), shared = f.row('a').parentElement, later = f.row('d');
    withLiveStyleDeclarations(f, (node, { hiddenVisibility }) => {
        if (node === later) hiddenVisibility.add(shared);
    }, ({ calls, visibilityReads }) => {
        const ids = f.selection.reconcile().map(row => row.bookmarkId);
        assert(ids.includes('a'), 'earlier valid row remains its original observation');
        assert(!ids.includes('d') && !ids.includes('e'), 'later rows must read the now-hidden ancestor');
        assert.equal(calls.get(shared), 1);
        assert(visibilityReads.get(shared) > 1);
    });
});

test('stylesheet visibility changes between freeze and validation cannot reuse an earlier scan', () => {
    const f = fixture(), sibling = f.row('d');
    withLiveStyleDeclarations(f, null, ({ hiddenDisplay, calls }) => {
        hiddenDisplay.add(sibling);
        const frozen = f.selection.freeze(f.row('a'));
        assert(!frozen.visibleEntries.some(row => row.bookmarkId === 'd'));
        hiddenDisplay.delete(sibling);
        assert.equal(f.selection.validate(frozen), false, 'newly visible sibling changes the exact frozen list');
        assert.equal(calls.get(sibling), 2);
    });
});

test('live structural and identity checks cannot reuse a cached ancestor or detached row', () => {
    for (const change of ['ancestor-class', 'reparent', 'replacement']) {
        const f = fixture(), first = f.row('a'), later = f.row('d'), shared = first.parentElement;
        let changed = false;
        withLiveStyleDeclarations(f, node => {
            if (changed) return;
            if (change === 'ancestor-class' && node === later) {
                changed = true; shared.classList.add('hidden');
            } else if (change === 'reparent' && node === first) {
                changed = true; f.row('other').parentElement.append(later);
            } else if (change === 'replacement' && node === first) {
                changed = true;
                const replacement = later.cloneNode(true);
                f.selection.register(replacement);
                later.replaceWith(replacement);
            }
        }, () => {
            const entries = f.selection.reconcile();
            assert(changed, change);
            assert(entries.some(row => row.element === first), change);
            assert(!entries.some(row => row.bookmarkId === 'd'), change);
        });
    }
});
