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

// Hold the session read open after local state has been captured. Notifications
// can invalidate a snapshot even if the same IDs are present when it settles.
for (const mode of ['unrelated changes', 'detach', 'replacement', 'remove', 'navigation', 'same-address reload',
    'binding', 'moved to Today', 'duplicate membership', 'Space changed and back', 'lost focus',
    'window closed', 'render object reused', 'read error']) {
    test('unresolved pin focus during a delayed read: ' + mode, async () => {
        const { document, window } = parseHTML('<main id="spacesList"><div class="space active" data-space-id="s"></div></main>');
        const tab = { id:11, windowId:5, incognito:false, pinned:false, url:'https://example.test/' };
        const native = { ...tab };
        const space = { id:'s', bookmarkFolderId:'r', spaceBookmarks:[11], temporaryTabs:[] };
        if (mode === 'duplicate membership') space.spaceBookmarks.push(11);
        const effects = [], errors = [], events = [];
        const event = () => {
            const listeners = new Set();
            events.push(listeners);
            return { addListener:fn => listeners.add(fn), removeListener:fn => listeners.delete(fn),
                emit:(...args) => listeners.forEach(fn => fn(...args)) };
        };
        let release;
        const session = new Promise(resolve => { release = resolve; });
        const api = {
            tabs: {
                onActivated:event(), onDetached:event(), onAttached:event(), onUpdated:event(), onReplaced:event(), onRemoved:event(),
                async get() { if (mode === 'read error') throw Error('gone'); return { ...native }; },
                async update(id, update) { effects.push([id, update]); }
            },
            storage: {
                onChanged:event(), local:{ get:async () => ({ spaces:[structuredClone(space)] }) },
                session:{ get:() => session }
            },
            windows:{ onRemoved:event(), onFocusChanged:event() }
        };
        const button = createUnresolvedSavedPinRow(document, tab,
            { spaceId:'s', folderId:'r', windowId:5, api, onError:e => errors.push(e) });
        document.querySelector('.space').append(button);
        const click = new window.Event('click', { bubbles:true, cancelable:true });
        Object.defineProperty(click, 'isTrusted', { value:true });
        button.dispatchEvent(click);
        await new Promise(resolve => setImmediate(resolve));
        if (mode !== 'read error') assert.equal(button.disabled, true);
        const { tabs, windows, storage } = api;
        switch (mode) {
            case 'detach': tabs.onDetached.emit(11, { oldWindowId:5 }); break;
            case 'replacement': tabs.onReplaced.emit(13, 11); break;
            case 'remove': tabs.onRemoved.emit(11); break;
            case 'navigation': tabs.onUpdated.emit(11, { pendingUrl:'https://other.test/' }); break;
            case 'same-address reload': tabs.onUpdated.emit(11, { status:'loading' }); break;
            case 'binding': storage.onChanged.emit({ pinnedTabStatesById:{ newValue:{ 11:{ bookmarkId:'other' } } } }, 'local'); break;
            case 'moved to Today':
                storage.onChanged.emit({ spaces:{ newValue:[{ ...space, spaceBookmarks:[], temporaryTabs:[11] }] } }, 'local');
                break;
            case 'Space changed and back':
                for (const id of ['t','s']) storage.onChanged.emit({ activeSpaces:{ newValue:{ 5:id } } }, 'session');
                break;
            case 'lost focus': windows.onFocusChanged.emit(6); break;
            case 'window closed': windows.onRemoved.emit(5); break;
            case 'render object reused': tab.id = 12; break;
            case 'unrelated changes':
                windows.onRemoved.emit(6);
                tabs.onDetached.emit(12, { oldWindowId:5 });
                tabs.onUpdated.emit(11, { title:'Another title' });
                storage.onChanged.emit({ pinnedTabStatesById:{ newValue:{ 12:{ bookmarkId:'other' } } } }, 'local');
                storage.onChanged.emit({ activeSpaces:{ newValue:{ 5:'s', 6:'t' } } }, 'session');
                break;
        }
        release({ activeSpaces:{ 5:'s' } });
        await new Promise(resolve => setImmediate(resolve));
        const allowed = mode === 'unrelated changes' || mode === 'render object reused';
        assert.deepEqual(effects, allowed ? [[11, { active:true }]] : []);
        assert.equal(errors.length, allowed ? 0 : 1);
        assert.equal(button.disabled, false);
        assert.ok(events.every(listeners => listeners.size === 0));
    });
}
