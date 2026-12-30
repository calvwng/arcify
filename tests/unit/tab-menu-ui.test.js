import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createTabMenuActions, requestTabEdit } from '../../tab-menu-ui.js';

function fixture() {
    const { document, window } = parseHTML('<html><body><button id="previous">Previous</button></body></html>');
    let focused = document.getElementById('previous'); Object.defineProperty(document, 'activeElement', { get: () => focused });
    window.HTMLElement.prototype.focus = function () { focused = this; };
    const event = (node, type, properties = {}) => { const e = new window.Event(type, { bubbles: true, cancelable: true }); Object.assign(e, properties); node.dispatchEvent(e); return e; };
    const calls = [], statuses = [], copies = []; let context = { windowId: 10, spaceId: 's' }, result = { success: true, title: '<b>Alias</b>', url: 'https://saved.test/', currentUrl: 'https://live.test/', expected: { url: 'https://saved.test/', alias: '' }, muted: false };
    let begins = 0, ends = 0, refreshes = 0, beforeCopy;
    const actions = createTabMenuActions({ document, getContext: () => context, sendRequest: async request => { calls.push(request); return result; }, showStatus: value => statuses.push(value),
        begin: () => begins++, end: () => ends++, refresh: async () => { refreshes++; }, copy: async url => { await beforeCopy?.(url); copies.push(url); } });
    return { document, event, calls, statuses, copies, actions, setContext(value) { context = value; }, setResult(value) { result = value; }, setBeforeCopy(callback) { beforeCopy = callback; }, counts: () => ({ begins, ends, refreshes }) };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const target = { windowId: 10, spaceId: 's', bookmarkFolderId: 'root', tabId: 1 };

test('editor escapes markup, requires saved value, cancels on Escape/backdrop and restores focus', async () => {
    const f = fixture(); const promise = requestTabEdit(f.document, { action: 'rename', value: '<img onerror=bad>', saved: true });
    const input = f.document.getElementById('tabEditValue'); assert.equal(input.value, '<img onerror=bad>'); assert.equal(f.document.querySelector('#tabEditDialog img'), null);
    input.value = ''; f.event(input, 'input'); assert.equal(f.document.getElementById('tabEditSave').disabled, true);
    assert.equal(await requestTabEdit(f.document, { action: 'rename' }), null);
    f.event(input, 'keydown', { key: 'Escape' }); assert.equal(await promise, null); assert.equal(f.document.activeElement.id, 'previous');
    const second = requestTabEdit(f.document, { action: 'editUrl' }); f.event(f.document.getElementById('tabEditDialog'), 'click'); assert.equal(await second, null);
});

test('action Cancel writes nothing, prevents repeated launch and releases busy gate exactly once', async () => {
    const f = fixture(), actions = f.actions(target); const promise = actions.rename(); await tick();
    await actions.rename(); assert.equal(f.calls.length, 1);
    f.event(f.document.getElementById('tabEditCancel'), 'click'); await promise;
    assert.deepEqual(f.calls.map(call => call.action), ['describe']); assert.deepEqual(f.counts(), { begins: 1, ends: 1, refreshes: 0 });
});

test('rename commits original exact snapshot once and carries user text as data', async () => {
    const f = fixture(), promise = f.actions(target).rename(); await tick();
    const input = f.document.getElementById('tabEditValue'); input.value = '<script>name</script>'; f.event(input.closest('form'), 'submit'); await promise;
    assert.deepEqual(f.calls.map(call => call.action), ['describe', 'rename']); assert.equal(f.calls[1].tabId, 1); assert.equal(f.calls[1].value, '<script>name</script>');
    assert.deepEqual(f.counts(), { begins: 1, ends: 1, refreshes: 1 });
});

test('changing active Space during dialog prevents mutation and surfaces error', async () => {
    const f = fixture(), promise = f.actions(target).rename(); await tick(); f.setContext({ windowId: 10, spaceId: 'other' });
    f.event(f.document.getElementById('tabEditValue').closest('form'), 'submit'); await promise;
    assert.deepEqual(f.calls.map(call => call.action), ['describe']); assert.match(f.statuses.at(-1), /active Space changed/);
});

test('Copy Link requests exact target and never invents an active-tab fallback on an error', async () => {
    const f = fixture(); await f.actions(target).copyLink(); assert.deepEqual(f.copies, ['https://saved.test/']);
    f.setResult({ success: false, error: 'Clicked tab closed' }); await f.actions(target).copyLink(); assert.deepEqual(f.copies, ['https://saved.test/']); assert.equal(f.statuses.at(-1), 'Clicked tab closed');
});

test('muting reads fresh state and multi-selection blocks singleton actions without writes', async () => {
    const f = fixture(); f.setResult({ success: true, muted: true }); await f.actions(target, { muted: false }).mute();
    assert.deepEqual(f.calls.map(call => call.action), ['describe', 'mute']); assert.equal(f.calls[1].value, false);
    const previous = f.calls.length; const multiple = f.actions(target, { selectionCount: 2 }); await multiple.rename(); await multiple.duplicate(); await multiple.copyLink(); assert.equal(f.calls.length, previous);
});

test('use current URL preserves expected saved metadata and requires no navigation command', async () => {
    const f = fixture(); await f.actions({ ...target, bookmarkId: 'pin', parentId: 'folder' }).useCurrentUrl();
    assert.deepEqual(f.calls.map(call => call.action), ['describe', 'editUrl']); assert.equal(f.calls[1].value, 'https://live.test/');
    assert.equal(f.actions({ ...target, bookmarkId: 'pin' }).duplicate, undefined);
    const closed = { ...target, bookmarkId: 'pin' }; delete closed.tabId; assert.equal(f.actions(closed).mute, undefined);
});


for (const action of ['rename', 'editUrl']) test(`a superseding gesture aborts pending ${action} describe without an obsolete editor`, async () => {
    const f = fixture(); let release;
    f.setResult(new Promise(resolve => { release = resolve; }));
    const promise = f.actions({ ...target, ...(action === 'editUrl' ? { bookmarkId: 'pin', parentId: 'root' } : {}) })[action](); f.actions.cancelEdit();
    release({ success: true, title: 'Obsolete', expected: { url: 'https://saved.test/', alias: '' } });
    await promise;
    assert.equal(f.document.getElementById('tabEditDialog'), null);
    assert.deepEqual(f.calls.map(call => call.action), ['describe']);
    assert.deepEqual(f.counts(), { begins: 1, ends: 1, refreshes: 0 }); assert.deepEqual(f.statuses, []);
});

test('a superseding gesture dismisses an already-visible Tab editor without a write', async () => {
    const f = fixture(), promise = f.actions(target).rename(); await tick();
    assert(f.document.getElementById('tabEditDialog')); f.actions.cancelEdit(); await promise;
    assert.equal(f.document.getElementById('tabEditDialog'), null);
    assert.deepEqual(f.calls.map(call => call.action), ['describe']); assert.equal(f.document.activeElement.id, 'previous');
    assert.deepEqual(f.counts(), { begins: 1, ends: 1, refreshes: 0 });
});

test('later menus do not cancel or suppress an already-submitted Tab write', async () => {
    const f = fixture(), promise = f.actions(target).rename(); await tick(); let release;
    f.setResult(new Promise(resolve => { release = resolve; }));
    f.event(f.document.getElementById('tabEditValue').closest('form'), 'submit'); await tick();
    assert.deepEqual(f.calls.map(call => call.action), ['describe', 'rename']);
    f.actions.cancelEdit(); release({ success: false, error: 'Committed write needs attention' }); await promise;
    assert.equal(f.statuses.at(-1), 'Committed write needs attention');
    assert.deepEqual(f.counts(), { begins: 1, ends: 1, refreshes: 1 });
});


test('Escape cancels a pending description before the Tab dialog is mounted', async () => {
    const f = fixture(); let release;
    f.setResult(new Promise(resolve => { release = resolve; }));
    const promise = f.actions(target).rename(); f.event(f.document.body, 'keydown', { key: 'Escape' });
    release({ success: true, title: 'Obsolete', expected: {} }); await promise;
    assert.equal(f.document.getElementById('tabEditDialog'), null);
    assert.deepEqual(f.calls.map(call => call.action), ['describe']);
    assert.deepEqual(f.counts(), { begins: 1, ends: 1, refreshes: 0 });
});

test('Move to New Window sends the captured live identity once; closed/multi rows cannot dispatch', async () => {
 const f = fixture(); await f.actions(target).moveToNewWindow();
 assert.deepEqual(f.calls, [{ type: 'moveTabToNewWindow', ...target }]);
 assert.equal(f.actions(target, { selectionCount: 2 }).moveToNewWindow, undefined);
 const closed = { ...target, bookmarkId: 'pin' }; delete closed.tabId;
 assert.equal(f.actions(closed).moveToNewWindow, undefined);
 f.setContext({ windowId: 11, spaceId: 's' }); await f.actions(target).moveToNewWindow();
 assert.equal(f.calls.length, 1); assert.match(f.statuses.at(-1), /active Space changed/);
});

test('Move to New Window rejects changed selection at dispatch without sending a request',async()=>{
 const f=fixture();let valid=true;const action=f.actions(target,{validate:()=>valid}).moveToNewWindow;valid=false;await action();
 assert.deepEqual(f.calls,[]);assert.match(f.statuses.at(-1),/selection changed/);
});

const savedTarget = { ...target, bookmarkId: 'pin', parentId: 'folder' };
const savedCopyExpected = Object.freeze({ currentUrl: 'https://current.test/away?keep#this', savedUrl: 'https://saved.test/archive?q=keep#hash' });

test('Copy Saved URL copies only the worker-confirmed saved address, without replacing Copy Link or refreshing', async () => {
    const f = fixture();
    const witness = { ...savedCopyExpected };
    const actions = f.actions(savedTarget, { copySavedUrlExpected: witness });
    witness.savedUrl = 'https://obsolete.test/';
    f.setResult({ success: true, url: savedCopyExpected.savedUrl });
    await actions.copySavedUrl();
    assert.deepEqual(f.calls, [{ type: 'tabMenuAction', ...savedTarget, action: 'copySavedUrl', expected: savedCopyExpected }]);
    assert.deepEqual(f.copies, [savedCopyExpected.savedUrl]);
    assert.deepEqual(f.statuses, ['Saved URL copied.']);
    f.setResult({ success: true, url: savedCopyExpected.currentUrl });
    await actions.copyLink();
    assert.deepEqual(f.calls[1], { type: 'tabMenuAction', ...savedTarget, action: 'copyLink' });
    assert.deepEqual(f.copies, [savedCopyExpected.savedUrl, savedCopyExpected.currentUrl]);
    assert.deepEqual(f.statuses, ['Saved URL copied.', 'Link copied.']);
    assert.deepEqual(f.counts(), { begins: 2, ends: 2, refreshes: 0 });
});

test('Copy Saved URL requires one live saved pin and different safe HTTP(S) origin/path; other rows keep Copy Link', () => {
    const f = fixture();
    const closed = { ...savedTarget }; delete closed.tabId;
    for (const [row, options] of [
        [target, {}], [closed, {}], [savedTarget, { selectionCount: 2 }],
        [savedTarget, { copySavedUrlExpected: null }],
        [savedTarget, { copySavedUrlExpected: { savedUrl: savedCopyExpected.savedUrl, currentUrl: 'https://saved.test/archive?unimportant#different' } }],
        [savedTarget, { copySavedUrlExpected: { savedUrl: 'chrome://settings', currentUrl: savedCopyExpected.currentUrl } }],
        [savedTarget, { copySavedUrlExpected: { savedUrl: savedCopyExpected.savedUrl, currentUrl: 'file:///tmp/local.html' } }],
        [savedTarget, { copySavedUrlExpected: { savedUrl: 'https://username:password@saved.test/', currentUrl: savedCopyExpected.currentUrl } }]
    ]) {
        const actions = f.actions(row, { copySavedUrlExpected: savedCopyExpected, ...options });
        assert.equal(actions.copySavedUrl, undefined);
        assert.equal(typeof actions.copyLink, 'function');
    }
    assert.deepEqual(f.calls, []);
});

test('Copy Saved URL rejects a changed row or context before dispatch', async () => {
    const f = fixture(); let valid = true;
    const action = f.actions(savedTarget, { copySavedUrlExpected: savedCopyExpected, validate: () => valid }).copySavedUrl;
    valid = false; await action();
    valid = true; f.setContext({ windowId: 10, spaceId: 'other' }); await action();
    f.setContext({ windowId: 10, spaceId: 's', pendingActiveSpaceId: 'other' }); await action();
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.copies, []);
    assert(f.statuses.every(message => /could not be confirmed/.test(message)));
    assert.deepEqual(f.counts(), { begins: 3, ends: 3, refreshes: 0 });
});

for (const mode of ['replacement', 'window', 'space', 'pending-space', 'wrong-url', 'missing-url', 'denied', 'transport']) {
    test(`Copy Saved URL leaves the clipboard untouched on ${mode} after dispatch`, async () => {
        const f = fixture(); let valid = true, release, reject;
        const action = f.actions(savedTarget, { copySavedUrlExpected: savedCopyExpected, validate: () => valid }).copySavedUrl;
        f.setResult(new Promise((resolve, fail) => { release = resolve; reject = fail; }));
        const operation = action();
        await action(); // an in-flight request cannot dispatch twice
        if (mode === 'replacement') valid = false;
        if (mode === 'window') f.setContext({ windowId: 11, spaceId: 's' });
        if (mode === 'space') f.setContext({ windowId: 10, spaceId: 'other' });
        if (mode === 'pending-space') f.setContext({ windowId: 10, spaceId: 's', pendingActiveSpaceId: 'other' });
        const url = mode === 'wrong-url' ? 'https://wrong.test/' : mode === 'missing-url' ? undefined : savedCopyExpected.savedUrl;
        if (mode === 'transport') reject(new Error('https://private-detail.invalid/'));
        else release(mode === 'denied' ? { success: false, error: 'https://private-detail.invalid/' } : { success: true, url });
        await operation;
        assert.deepEqual(f.calls, [{ type: 'tabMenuAction', ...savedTarget, action: 'copySavedUrl', expected: savedCopyExpected }]);
        assert.deepEqual(f.copies, []);
        assert.match(f.statuses.at(-1), /could not be confirmed/);
        assert.doesNotMatch(f.statuses.at(-1), /https:/);
        assert.deepEqual(f.counts(), { begins: 1, ends: 1, refreshes: 0 });
    });
}

test('Copy Saved URL reports success only after clipboard completion, and never retries clipboard denial', async () => {
    const f = fixture(); let release;
    f.setResult({ success: true, url: savedCopyExpected.savedUrl });
    f.setBeforeCopy(() => new Promise(resolve => { release = resolve; }));
    const action = f.actions(savedTarget, { copySavedUrlExpected: savedCopyExpected }).copySavedUrl;
    const operation = action(); await tick();
    assert.equal(typeof release, 'function');
    assert.deepEqual(f.statuses, []); assert.deepEqual(f.copies, []);
    release(); await operation;
    assert.deepEqual(f.statuses, ['Saved URL copied.']);
    assert.deepEqual(f.copies, [savedCopyExpected.savedUrl]);
    let attempts = 0;
    f.setBeforeCopy(() => { attempts++; throw new Error('https://private-detail.invalid/'); });
    await action();
    assert.equal(attempts, 1);
    assert.deepEqual(f.copies, [savedCopyExpected.savedUrl]);
    assert.match(f.statuses.at(-1), /could not be copied to the clipboard/);
    assert.doesNotMatch(f.statuses.at(-1), /https:/);
    assert.deepEqual(f.counts(), { begins: 2, ends: 2, refreshes: 0 });
});

test('Open saved URL captures the exact live pin and its two observed addresses', async () => {
    const f = fixture(), pin = { ...target, bookmarkId: 'pin', parentId: 'root' };
    const savedAddress = { currentUrl: 'https://current.test/form', savedUrl: 'https://saved.test/' };
    const action = f.actions(pin, { savedAddress }).openSavedAddress;
    await Promise.all([action(), action()]);
    assert.deepEqual(f.calls, [{ type: 'tabMenuAction', ...pin, action: 'openSavedAddress', expected: savedAddress }]);
    assert.match(f.statuses.at(-1), /original pinned tab is still open/);
    assert.equal(f.counts().refreshes, 1);
    assert.equal(f.actions(target, { savedAddress }).openSavedAddress, undefined);
    const closed = { ...pin }; delete closed.tabId;
    assert.equal(f.actions(closed, { savedAddress }).openSavedAddress, undefined);
    assert.equal(f.actions(pin, { savedAddress: { currentUrl: 'https://saved.test/?same', savedUrl: 'https://saved.test/' } }).openSavedAddress, undefined);
    const captured = f.actions(pin, { savedAddress, validate: () => false }).openSavedAddress;
    await captured(); assert.equal(f.calls.length, 1);
});

test('a cancelled pin editor does not swallow the next adjacent new-tab action', async () => {
    const f = fixture(), pin = { ...target, bookmarkId: 'pin', parentId: 'root' };
    const savedAddress = { currentUrl: 'https://current.test/form', savedUrl: 'https://saved.test/' };
    let release;
    f.setResult(new Promise(resolve => { release = resolve; }));
    const actions = f.actions(pin, { savedAddress });
    const old = actions.editUrl();
    f.actions.cancelEdit();
    await tick();
    f.setResult({ success: true });
    try {
        await actions.openSavedAddress();
        assert.deepEqual(f.calls.map(c => c.action), ['describe', 'openSavedAddress']);
        assert.equal(f.document.getElementById('tabEditDialog'), null);
    } finally {
        // A later transport rejection should not revive the dismissed editor
        // or report its stale spinner/status over the valid subsequent action.
        release({ success: false, error: 'Late obsolete reply' }); await old;
    }
    assert.match(f.statuses.at(-1), /original pinned tab is still open/);
    assert.deepEqual(f.counts(), { begins: 2, ends: 2, refreshes: 1 });
});
