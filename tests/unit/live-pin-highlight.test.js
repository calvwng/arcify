import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createUnresolvedSavedPinRow } from '../../unresolved-saved-pin-row.js';

globalThis.document = parseHTML('<html><body></body></html>').document;
const { activateTabInDOM } = await import('../../domManager.js');

function fixture() {
    const { document } = parseHTML(`<html><body>
        <div id="spacesList">
            <div class="space" style="display:none" data-space-id="previous">
                <div class="tab active" id="cached" data-tab-id="11"></div>
                <div class="tab" data-tab-id="33"></div>
            </div>
            <div class="space active" style="display:flex" data-space-id="current">
                <div data-tab-type="pinned">
                    <div class="tab bookmark-only" data-url="https://example.test/" data-bookmark-id="closed"></div>
                    <div class="tab" id="live" data-tab-id="11" data-bookmark-id="open" data-url="https://example.test/">
                        <button class="tab-close">−</button>
                    </div>
                </div>
                <div data-tab-type="temporary"><div class="tab" id="today" data-tab-id="22" data-url="https://example.test/"></div></div>
            </div>
        </div>
        <div id="pinnedFavicons">
            <div class="pinned-favicon saved-favorite" id="saved" data-tab-id="33"></div>
            <div class="pinned-favicon native-favorite" id="native" data-tab-id="44"></div>
        </div>
    </body></html>`);
    globalThis.document = document;
    return { document, highlighted: () => [...document.querySelectorAll('.tab.active, .pinned-favicon.active')].map(row => row.id) };
}

test('a hidden cached row cannot intercept a live pin highlight, including across Space switches', () => {
    const { document, highlighted } = fixture();
    activateTabInDOM(11);
    assert.deepEqual(highlighted(), ['live']);
    activateTabInDOM(22);
    assert.deepEqual(highlighted(), ['today']);
    const [previous, current] = document.querySelectorAll('.space');
    previous.classList.add('active'); previous.style.display = 'flex';
    current.classList.remove('active'); current.style.display = 'none';
    activateTabInDOM(11);
    assert.deepEqual(highlighted(), ['cached']);
    activateTabInDOM(22);
    assert.deepEqual(highlighted(), [], 'the only matching row is in a hidden Space');
});

test('only live projected rows or global Favorites may own the exact native ID', () => {
    const { document, highlighted } = fixture();
    document.body.insertAdjacentHTML('afterbegin', '<div class="tab" id="drag-copy" data-tab-id="44"></div>');
    activateTabInDOM(33); assert.deepEqual(highlighted(), ['saved']);
    activateTabInDOM(44); assert.deepEqual(highlighted(), ['native']);
    activateTabInDOM(null); assert.deepEqual(highlighted(), []);
    activateTabInDOM(99); assert.deepEqual(highlighted(), []);
});

test('an unresolved live pin remains a focus-only control distinct from same-URL tabs and bookmarks', () => {
    const { document, highlighted } = fixture();
    const unresolved = createUnresolvedSavedPinRow(document, { id: 55, active: true, url: 'https://example.test/' },
        { windowId: 1, spaceId: 'current', folderId: 'folder', api: {} });
    document.querySelector('[data-tab-type=pinned]').append(unresolved);
    activateTabInDOM(55);
    assert.deepEqual(highlighted(), [], 'no ordinary row should be selected by URL');
    assert.equal(unresolved.getAttribute('aria-current'), 'true');
    assert(!unresolved.matches('.tab, [data-tab-id], [data-bookmark-id]'));
    activateTabInDOM(11); assert.deepEqual(highlighted(), ['live']);
});

test('hidden projections in the current Space cannot intercept the exact live document', async () => {
    const { document, highlighted } = fixture();
    const current = document.querySelector('.space.active');
    for (const attributes of ['hidden', 'inert', 'aria-hidden="true"', 'style="display:none"',
        'style="visibility:hidden"', 'class="folder-content collapsed"', 'class="folder-collapsed-tabs"']) {
        current.insertAdjacentHTML('afterbegin', `<div ${attributes}><div class="tab" data-tab-id="11" id="copy"></div></div>`);
        activateTabInDOM(11);
        assert.deepEqual(highlighted(), ['live'], attributes);
        current.firstElementChild.remove();
    }
    const create = () => createUnresolvedSavedPinRow(document, { id: 66, active: true, url: 'https://example.test/' }, { api: {} });
    const old = create(), visible = create();
    document.querySelector('.space:not(.active)').append(old);
    current.append(visible);
    activateTabInDOM(66);
    assert.equal(old.hasAttribute('aria-current'), false);
    assert.equal(visible.getAttribute('aria-current'), 'true');
    assert.deepEqual(highlighted(), []);
    const { clearAllActiveStates } = await import('../../domManager.js');
    clearAllActiveStates();
    assert.equal(visible.hasAttribute('aria-current'), false);
});
