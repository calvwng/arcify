import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {createUnresolvedSavedPinRow} from '../../unresolved-saved-pin-row.js';

test('sidebar activation highlights only the exact unresolved live copy and clears it on switching', async () => {
    const {document} = parseHTML('<html><body><div id="spacesList"><div class="space active" data-space-id="a"><div class="tab active" data-tab-id="1"></div></div></div></body></html>');
    globalThis.document = document;
    try {
        const {activateTabInDOM} = await import('../../domManager.js');
        const first = createUnresolvedSavedPinRow(document, {id:2,url:'https://example.test/',active:true}, {api:{}});
        const second = createUnresolvedSavedPinRow(document, {id:3,url:'https://example.test/',active:false}, {api:{}});
        document.querySelector('.space.active').append(first,second);
        const normal = document.querySelector('.tab');
        assert.equal(first.getAttribute('aria-current'),'true');
        assert.equal(first.matches('.tab,[data-tab-id]'),false);
        assert.equal(first.draggable,false);
        activateTabInDOM(3);
        assert.equal(normal.classList.contains('active'),false);
        assert.equal(first.hasAttribute('aria-current'),false);
        assert.equal(second.getAttribute('aria-current'),'true');
        activateTabInDOM(1);
        assert.equal(normal.classList.contains('active'),true);
        assert.equal(second.hasAttribute('aria-current'),false);
        activateTabInDOM(2);
        assert.equal(first.getAttribute('aria-current'),'true');
        activateTabInDOM(99);
        assert.equal(first.hasAttribute('aria-current'),false);
    } finally { delete globalThis.document; }
});

for (const mode of ['control', 'other window activation', 'hidden', 'inactive Space', 'session changed',
    'new local activation', 'rebound', 'duplicate owner', 'other window', 'removed during read']) {
    test('unresolved focus retains its native identity and checks ' + mode, async () => {
        const { document, window } = parseHTML('<html><body><div id="spacesList"><div class="space active" data-space-id="s"></div></div></body></html>');
        const space = { id:'s', bookmarkFolderId:'r', spaceBookmarks:[11], temporaryTabs:[] };
        const tab = { id:11, windowId:5, incognito:false, pinned:false, url:'https://example.test/' };
        const listeners = new Set(), effects = [];
        const api = {
            tabs: {
                onActivated: { addListener(fn) { listeners.add(fn); }, removeListener(fn) { listeners.delete(fn); } },
                async get() {
                    if (mode === 'removed during read') button.remove();
                    if (mode === 'new local activation' || mode === 'other window activation')
                        for (const fn of listeners) fn({ windowId:mode === 'new local activation' ? 5 : 6, tabId:77 });
                    return { ...tab, windowId:mode === 'other window' ? 6 : 5 };
                },
                async update(id, update) { effects.push([id, update]); }
            },
            storage: {
                local:{ get:async () => ({ spaces:mode === 'duplicate owner' ? [space,{ ...space, spaceBookmarks:[] }] : [space],
                    pinnedTabStatesById:mode === 'rebound' ? { 11:{ bookmarkId:'other' } } : {} }) },
                session:{ get:async () => ({ activeSpaces:{ 5:mode === 'session changed' ? 'different' : 's' } }) }
            }
        };
        const button = createUnresolvedSavedPinRow(document, tab, { spaceId:'s', folderId:'r', windowId:5, api });
        const owner = document.querySelector('.space');
        owner.append(button);
        // A presentation-only attribute must never choose the action target.
        button.dataset.unresolvedTabId = '22';
        if (mode === 'hidden') button.hidden = true;
        if (mode === 'inactive Space') owner.classList.remove('active');
        const click = new window.Event('click', { bubbles:true, cancelable:true });
        Object.defineProperty(click, 'isTrusted', { value:true });
        button.dispatchEvent(click); await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(effects, ['control','other window activation'].includes(mode) ? [[11,{ active:true }]] : []);
        assert.equal(button.matches('.tab,[data-tab-id],[data-bookmark-id]'), false);
        assert.equal(button.draggable, false);
        assert.equal(listeners.size, 0);
    });
}
