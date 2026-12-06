import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { Utils } from '../../utils.js';

globalThis.document = parseHTML('<html><body></body></html>').document;
const { showArchivedTabsPopup } = await import('../../domManager.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
function gate() {
    let open;
    const wait = new Promise(resolve => { open = resolve; });
    return { wait, open };
}
const settings = hours => ({ autoArchiveEnabled: true, autoArchiveIdleMinutes: hours * 60 });
const view = id => ({ context: { windowId: 10, sourceTabId: 1 }, entries: id ? [{
    entry: { entryId: id, name: id, url: 'https://example.test/', archivedAt: 12, spaceId: 'a' }, bookmarkFolderId: 'folder-a'
}] : [] });
function fixture() {
    const shell = id => '<div data-space-id="' + id + '"><div class="archived-tabs-popup"><div class="no-archived-tabs-message"></div><div class="archived-tabs-list"></div></div></div>';
    const { document, window } = parseHTML('<html><body>' + shell('a') + shell('b') + '</body></html>');
    globalThis.document = document;
    globalThis.chrome = { windows: { getCurrent: async () => ({ id: 10 }) }, runtime: { getURL: path => 'chrome-extension://test/' + path } };
    const writes = [], restores = [];
    Utils.getSettings = async () => settings(3);
    Utils.getArchiveView = async () => view('current');
    Utils.restoreArchivedTab = async record => { restores.push(record.entryId); return { consumed: true }; };
    Utils.setArchiveTime = async minutes => { writes.push(minutes); };
    Utils.setArchivingEnabled = async enabled => { writes.push(enabled); };
    const root = id => document.querySelector('[data-space-id="' + id + '"]');
    const rows = id => [...root(id).querySelectorAll('.archived-item')].map(node => node.dataset.archiveEntryId);
    const fire = (node, type) => node.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }));
    return { root, rows, fire, writes, restores };
}

test('older pending settings cannot append a second set of controls or rows after reopening', async () => {
    const f = fixture(), old = gate();
    let calls = 0;
    Utils.getSettings = () => ++calls === 1 ? old.wait : Promise.resolve(settings(9));
    const first = showArchivedTabsPopup('a');
    await showArchivedTabsPopup('a');
    old.open(settings(2)); await first;
    const intervals = [...f.root('a').querySelectorAll('.archiving-time-input')];
    assert.deepEqual(intervals.map(el => el.value), ['540']);
    assert.deepEqual(f.rows('a'), ['current']);
    assert.deepEqual(f.writes, []);
});

test('an out-of-order archive response cannot append a stale selectable row or hide current rows', async () => {
    for (const staleId of ['outdated', null]) {
        const f = fixture(), old = gate();
        let calls = 0;
        Utils.getArchiveView = () => ++calls === 1 ? old.wait : Promise.resolve(view('current'));
        const first = showArchivedTabsPopup('a'); await tick();
        await showArchivedTabsPopup('a');
        old.open(view(staleId)); await first;
        assert.deepEqual(f.rows('a'), ['current']);
        assert.equal(f.root('a').querySelector('.archived-tabs-list').style.display, 'block');
        assert.equal(f.root('a').querySelector('.no-archived-tabs-message').textContent, '');
        f.fire(f.root('a').querySelector('.tab-restore'), 'click'); await tick();
        assert.deepEqual(f.restores, ['current']);
    }
});

test('the old post-consumption refresh cannot overwrite a newer popup message or visibility', async () => {
    const f = fixture(), oldRefresh = gate();
    let calls = 0;
    Utils.getArchiveView = () => ++calls === 2 ? oldRefresh.wait : Promise.resolve(view(calls === 1 ? 'consumed' : null));
    Utils.restoreArchivedTab = async () => ({ consumed: true, warning: 'Earlier reopen warning' });
    await showArchivedTabsPopup('a');
    f.fire(f.root('a').querySelector('.tab-restore'), 'click'); await tick();
    await showArchivedTabsPopup('a');
    oldRefresh.open(view('newer')); await tick();
    assert.equal(f.root('a').querySelector('.no-archived-tabs-message').textContent, 'No archived tabs.');
    assert.equal(f.root('a').querySelector('.archived-tabs-list').style.display, 'none');
});

test('independent Space popups can finish in either order', async () => {
    const f = fixture(), old = gate(); let calls = 0;
    Utils.getArchiveView = () => ++calls === 1 ? old.wait : Promise.resolve(view('b-entry'));
    const first = showArchivedTabsPopup('a'); await tick();
    await showArchivedTabsPopup('b'); old.open(view('a-entry')); await first;
    assert.deepEqual(f.rows('a'), ['a-entry']); assert.deepEqual(f.rows('b'), ['b-entry']);
});

test('controls from a superseded render cannot change stored archive settings', async () => {
    const f = fixture();
    await showArchivedTabsPopup('a');
    const oldToggle = f.root('a').querySelector('input[type=checkbox]');
    const oldTime = f.root('a').querySelector('.archiving-time-input');
    await showArchivedTabsPopup('a');
    oldToggle.checked = false; oldTime.value = '480';
    f.fire(oldToggle, 'change'); f.fire(oldTime, 'change');
    await tick(); assert.deepEqual(f.writes, []);
    const currentTime = f.root('a').querySelector('.archiving-time-input');
    currentTime.value = '360'; f.fire(currentTime, 'change'); await tick();
    assert.deepEqual(f.writes, [360]);
});

test('sidebar interval preserves exact minute values, rejects invalid drafts and leaves opt-in independent', async () => {
    const f = fixture();
    Utils.getSettings = async () => ({ autoArchiveEnabled: true, autoArchiveIdleMinutes: 7 });
    await showArchivedTabsPopup('a');
    await showArchivedTabsPopup('b');
    const root = f.root('a'), control = root.querySelector('.archiving-time-input');
    const status = root.querySelector('.archive-interval-status');
    assert.equal(control.value, '7');
    assert.equal(control.getAttribute('aria-label'), 'Auto-archive inactivity interval in minutes');
    assert.equal(control.getAttribute('aria-describedby'), status.id);
    assert.notEqual(status.id, f.root('b').querySelector('.archive-interval-status').id);
    assert.notEqual(control.getAttribute('list'), f.root('b').querySelector('.archiving-time-input').getAttribute('list'));
    const toggle = root.querySelector('input[role="switch"]');
    for (const value of ['', '0', '-1', '1.5', '1e3', '9007199254740992']) {
        control.value = value;
        f.fire(control, 'input');
        await tick();
        assert.equal(f.writes.length, 0, 'typing never writes');
        f.fire(control, 'change'); await tick();
        assert.equal(control.value, value, 'invalid input is not rewritten to a default');
        assert.equal(control.getAttribute('aria-invalid'), 'true');
        assert.match(status.textContent, /not saved/i);
        assert.equal(f.writes.length, 0);
    }
    const invalid = status.textContent;
    // Return to the same rejected text before blur. Native change may not fire.
    control.value = '80'; f.fire(control, 'input');
    control.value = '9007199254740992'; f.fire(control, 'input'); await tick();
    assert.equal(status.textContent, invalid);
    assert.equal(control.getAttribute('aria-invalid'), 'true');
    assert.deepEqual(f.writes, []);
    toggle.checked = false; f.fire(toggle, 'change'); await tick();
    assert.equal(control.disabled, true);
    control.value = '60'; f.fire(control, 'change'); await tick();
    toggle.checked = true; f.fire(toggle, 'change'); await tick();
    assert.equal(control.disabled, false); assert.equal(status.textContent, invalid);
    assert.deepEqual(f.writes, [false, true]);
    control.value = '61'; f.fire(control, 'input'); f.fire(control, 'change'); await tick();
    assert.deepEqual(f.writes, [false, true, 61]);
    assert.equal(status.textContent, '');
    assert.equal(control.hasAttribute('aria-invalid'), false);
});

test('new committed interval issues before an older completion, and stale failures cannot obscure a newer edit', async () => {
    const f = fixture(), old = gate(), latest = gate();
    let calls = 0, model = 360;
    Utils.setArchiveTime = async minutes => {
        f.writes.push(minutes); model = minutes;
        if (++calls === 1) await old.wait.then(() => { throw Error('older failure'); });
        else if (calls === 2) await latest.wait;
        else throw Error('current failure');
    };
    await showArchivedTabsPopup('a');
    const input = f.root('a').querySelector('.archiving-time-input');
    const message = f.root('a').querySelector('.archive-interval-status');
    input.value = '60'; f.fire(input, 'change');
    input.value = '90'; f.fire(input, 'change');
    assert.deepEqual(f.writes, [60, 90], 'the second user commit must issue before the first returns');
    // A subsequent Options write is independent of completions in this editor.
    model = 1440;
    latest.open(); old.open(); await tick();
    assert.equal(model, 1440);
    assert.equal(message.textContent, '');
    input.value = '61'; f.fire(input, 'change'); await tick();
    assert.match(message.textContent, /Could not confirm interval/);
    const uncertain = message.textContent;
    input.value = '50'; f.fire(input, 'input');
    input.value = '61'; f.fire(input, 'input'); await tick();
    assert.equal(message.textContent, uncertain, 'a reverted draft cannot clear unknown persistence');
    assert.equal(input.hasAttribute('aria-invalid'), false, 'unknown persistence is not invalid input');
    await showArchivedTabsPopup('a');
    assert.equal(f.root('a').querySelector('.archive-interval-status').textContent, '');
});
