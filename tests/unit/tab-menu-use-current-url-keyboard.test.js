import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';

test('Use Current URL for Pin is an explicit keyboard menu action without replay or focus theft', async t => {
    const previous = { document: globalThis.document, window: globalThis.window };
    const { document, window } = parseHTML('<html><body><button id="outside">Outside</button></body></html>');
    Object.assign(globalThis, { document, window });
    const { showTabContextMenu, closeTabContextMenu } = await import('../../domManager.js');
    let focused = document.body;
    Object.defineProperty(document, 'activeElement', { get: () => focused.isConnected ? focused : document.body });
    const oldFocus = window.HTMLElement.prototype.focus, oldRect = window.HTMLElement.prototype.getBoundingClientRect;
    window.HTMLElement.prototype.focus = function () { focused = this; };
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 160, height: 100 });
    const keyboard = (node, key, extras = {}) => {
        const event = new window.Event('keydown', { bubbles: true, cancelable: true });
        Object.assign(event, { key, ...extras }); node.dispatchEvent(event); return event;
    };
    const tick = () => new Promise(resolve => setImmediate(resolve));
    function fixture({ pinned = true, closed = false, selectionCount = 1 } = {}) {
        const origin = document.createElement('div'); origin.className = 'tab'; origin.tabIndex = 0;
        origin.dataset.bookmarkId = 'pin'; origin.textContent = 'Live saved pin'; document.body.append(origin);
        const tab = { id: 81, url: 'https://example.test/current' }, calls = [];
        let release;
        const hold = new Promise(resolve => { release = resolve; });
        const action = async (...args) => { calls.push(args); await hold; };
        origin.focus();
        showTabContextMenu(10, 10, tab, pinned, closed, origin, assert.fail, [], () => {}, () => {}, [], () => {},
            action, null, null, { selectionCount, rename: assert.fail }, { keyboard: true });
        const menu = document.querySelector('#tab-context-menu');
        return { origin, tab, calls, release, menu, option: [...menu.querySelectorAll('.context-menu-item')].find(item => item.textContent === 'Use Current URL for Pin') || null };
    }
    try {
        for (const key of ['Enter', ' ']) await t.test(`${key} dispatches only the clicked saved-pin callback once`, async () => {
            const f = fixture();
            assert(f.option); assert.equal(f.option.getAttribute('role'), 'menuitem');
            assert.equal(f.option.getAttribute('tabindex'), '0'); assert.equal(f.option.textContent, 'Use Current URL for Pin');
            keyboard(f.menu, 'Home'); keyboard(f.menu, 'ArrowDown');
            assert.equal(document.activeElement.dataset.action, 'useCurrentUrl');
            for (const extra of [{ ctrlKey: true }, { shiftKey: true }, { isComposing: true }]) {
                assert.equal(keyboard(f.option, key, extra).defaultPrevented, false);
                assert.equal(f.calls.length, 0);
            }
            assert.equal(keyboard(f.option, key, { repeat: true }).defaultPrevented, true);
            assert.equal(f.calls.length, 0);
            assert.equal(keyboard(f.option, key).defaultPrevented, true);
            keyboard(f.option, key, { repeat: true }); f.option.click();
            assert.equal(f.calls.length, 1);
            assert.equal(f.calls[0][0].id, f.tab.id); assert.equal(f.calls[0][1].dataset.bookmarkId, 'pin');
            assert.equal(f.menu.isConnected, true);
            f.release(); await tick();
            assert.equal(f.menu.isConnected, false);
            assert.equal(document.activeElement.dataset.bookmarkId, 'pin');
            f.option.click(); assert.equal(f.calls.length, 1);
            f.origin.remove();
        });
        await t.test('pending keyboard action cannot steal focus from a later gesture', async () => {
            const f = fixture(); assert(f.option); f.option.focus(); keyboard(f.option, 'Enter');
            const outside = document.getElementById('outside'); outside.focus(); outside.click();
            f.release(); await tick();
            assert.equal(f.calls.length, 1); assert.equal(document.activeElement.id, 'outside');
            assert.equal(f.menu.isConnected, false); f.origin.remove();
        });
        await t.test('mouse retains the same asynchronous callback and menu close', async () => {
            const f = fixture(); assert(f.option); f.option.click();
            assert.equal(f.calls.length, 1); assert.equal(f.menu.isConnected, true);
            f.release(); await tick(); assert.equal(f.menu.isConnected, false); f.origin.remove();
        });
        for (const scope of [{ pinned: false }, { closed: true }, { selectionCount: 2 }]) await t.test(`retains original scope ${JSON.stringify(scope)}`, () => {
            const f = fixture(scope);
            assert.equal(f.option, null);
            assert(![...f.menu.querySelectorAll('.context-menu-item')].some(node => node.textContent === 'Use Current URL for Pin'));
            closeTabContextMenu(); f.origin.remove(); assert.equal(f.calls.length, 0);
        });
    } finally {
        closeTabContextMenu();
        window.HTMLElement.prototype.focus = oldFocus; window.HTMLElement.prototype.getBoundingClientRect = oldRect;
        for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
    }
});
