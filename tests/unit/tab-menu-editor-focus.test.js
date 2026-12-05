import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createTabMenuActions } from '../../tab-menu-ui.js';

// Mount the same menu and editor used by the sidebar. Both saved rows have the
// same label and URL; neither can be used to recover the other's focus.
test('ordinary saved-pin keyboard editor preserves the exact focus origin', async t => {
    const previous = { document: globalThis.document, window: globalThis.window };
    const { document, window } = parseHTML('<html><body></body></html>');
    Object.assign(globalThis, { document, window });
    const { showTabContextMenu, closeTabContextMenu } = await import('../../domManager.js');
    const row = id => {
        const el = document.createElement('div'); el.className = 'tab'; el.tabIndex = 0;
        el.dataset.bookmarkId = id; el.dataset.url = 'https://pin.example'; el.textContent = 'Same pin';
        document.body.append(el); return el;
    };
    let focused = document.body;
    Object.defineProperty(document, 'activeElement', { get: () => focused.isConnected ? focused : document.body });
    const oldFocus = window.HTMLElement.prototype.focus, oldRect = window.HTMLElement.prototype.getBoundingClientRect;
    window.HTMLElement.prototype.focus = function () { focused = this; };
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 160, height: 100 });
    const keyboard = (node, key) => {
        const event = new window.Event('keydown', { bubbles: true, cancelable: true }); event.key = key; node.dispatchEvent(event);
    };
    try {
        for (const [action, mode] of [['rename', 'Escape'], ['editUrl', 'Cancel'], ['rename', 'delayed-focus'],
            ['editUrl', 'delayed-replace'], ['rename', 'visible-focus'], ['editUrl', 'visible-replace']]) {
            await t.test(action + ': ' + mode, async () => {
                const twin = row('first'), origin = row('second');
                const calls = [];
                let done, reply;
                const result = new Promise(resolve => { reply = resolve; });
                const context = { windowId: 1, spaceId: 'A' };
                const actions = createTabMenuActions({ document, getContext: () => context,
                    sendRequest: request => { calls.push(request); return result; }, showStatus: assert.fail });
                const target = actions({ ...context, bookmarkId: 'second', parentId: 'folder' }, { validate: () => origin.isConnected });
                const perform = target[action];
                target[action] = () => { done = perform(); };
                origin.focus();
                showTabContextMenu(10, 10, { url: origin.dataset.url }, true, true, origin,
                    () => {}, [], () => {}, () => {}, [], () => {}, null, null, null, target, { keyboard: true });
                const menu = document.querySelector('#tab-context-menu');
                for (let n = menu.children.length; n > 0 && document.activeElement.dataset.action !== action; n--) keyboard(menu, 'ArrowDown');
                assert.equal(document.activeElement.dataset.action, action);
                keyboard(document.activeElement, 'Enter');
                assert.equal(document.activeElement, origin); assert.equal(menu.isConnected, false);
                if (mode === 'delayed-focus') twin.focus();
                if (mode === 'delayed-replace') origin.replaceWith(origin.cloneNode(true));
                reply({ success: true, title: 'Same pin', url: origin.dataset.url, expected: {} });
                await new Promise(resolve => setImmediate(resolve));
                const dialog = document.querySelector('#tabEditDialog [role="dialog"]');
                if (mode.startsWith('delayed')) assert.equal(dialog, null);
                else {
                    assert(dialog);
                    const description = document.getElementById(dialog.getAttribute('aria-describedby'));
                    assert(dialog.contains(description));
                    assert.match(description.textContent, action === 'rename' ? /saved pin’s name/ : /open tab stays on its current page/);
                    assert.equal(document.activeElement.id, 'tabEditValue');
                    if (mode === 'visible-focus') twin.focus();
                    if (mode === 'visible-replace') origin.replaceWith(origin.cloneNode(true));
                    if (mode === 'Cancel') document.getElementById('tabEditCancel').click();
                    else keyboard(document.activeElement, 'Escape');
                }
                await done; assert.equal(document.getElementById('tabEditDialog'), null);
                assert.equal(document.activeElement, mode.endsWith('focus') ? twin : mode.endsWith('replace') ? document.body : origin);
                assert.deepEqual(calls.map(c => [c.bookmarkId, c.action]), [['second', 'describe']]);
                document.body.replaceChildren();
            });
        }
    } finally {
        closeTabContextMenu();
        window.HTMLElement.prototype.focus = oldFocus; window.HTMLElement.prototype.getBoundingClientRect = oldRect;
        for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
    }
});
