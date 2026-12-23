import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {createUnresolvedSavedPinRow} from '../../unresolved-saved-pin-row.js';

test('sidebar activation highlights only the exact unresolved live copy and clears it on switching', async () => {
    const {document} = parseHTML('<html><body><div class="tab active" data-tab-id="1"></div></body></html>');
    globalThis.document = document;
    try {
        const {activateTabInDOM} = await import('../../domManager.js');
        const first = createUnresolvedSavedPinRow(document, {id:2,url:'https://example.test/',active:true}, {api:{}});
        const second = createUnresolvedSavedPinRow(document, {id:3,url:'https://example.test/',active:false}, {api:{}});
        document.body.append(first,second);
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
