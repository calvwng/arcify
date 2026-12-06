import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { Utils } from '../../utils.js';
const source = readFileSync(new URL('../../options.js', import.meta.url), 'utf8').replace(/^import .*;\s*$/gm, '');

function editor(model, initial = { autoArchiveEnabled: true, autoArchiveIdleMinutes: 360 }) {
    const handlers = {}, writes = [], messages = [];
    const control = props => ({ addEventListener(event, fn) { (handlers[this.id] ??= {})[event] = fn; }, ...props });
    const elements = Object.fromEntries([
        control({ id: 'autoArchiveEnabled', checked: initial.autoArchiveEnabled }), control({ id: 'debugLoggingEnabled', checked: false }),
        control({ id: 'autoArchiveIdleMinutes', value: String(initial.autoArchiveIdleMinutes), disabled: !initial.autoArchiveEnabled, reportValidity() { return true; } }),
        control({ id: 'autoArchiveIdleMinutesContainer', style: {} })
    ].map(element => [element.id, element]));
    const context = { DEFAULT_SPACE_COLORS: {}, document: { getElementById: id => elements[id], addEventListener() {} },
        setTimeout, clearTimeout, Utils: { getTodayOrderInverted: async () => false },
        setSpaceColorOverrides() {}, Logger: { log() {}, error() {} },
        chrome: { storage: { sync: { async set(patch) { const own = structuredClone(patch); writes.push(own); Object.assign(model, own); } } },
            runtime: { async sendMessage(message) { messages.push(message); } } } };
    runInNewContext(source, context); context.setupAutoSave();
    return { handlers, elements, writes, messages };
}

test('a stale ordinary Settings event cannot re-enable cleanup, shorten its interval or restart the alarm', async () => {
    const saved = { autoArchiveEnabled: false, autoArchiveIdleMinutes: 1440, custom: 'untouched' }, old = editor(saved);
    old.elements.debugLoggingEnabled.checked = true;
    await old.handlers.debugLoggingEnabled.change();
    assert.equal(old.writes.length, 1); assert.equal(old.writes[0].debugLoggingEnabled, true);
    assert(!Object.hasOwn(old.writes[0], 'autoArchiveEnabled')); assert(!Object.hasOwn(old.writes[0], 'autoArchiveIdleMinutes'));
    assert.equal(saved.autoArchiveEnabled, false); assert.equal(saved.autoArchiveIdleMinutes, 1440); assert.equal(saved.custom, 'untouched');
    assert.deepEqual(old.messages, []);
});

test('only the explicit switch owns opt-in; it cannot overwrite the interval or unrelated preferences', async () => {
    const saved = { autoArchiveEnabled: false, autoArchiveIdleMinutes: 1440, debugLoggingEnabled: true }, old = editor(saved);
    for (const enabled of [true, false]) {
        old.elements.autoArchiveEnabled.checked = enabled;
        await old.handlers.autoArchiveEnabled.change();
        assert.deepEqual(old.writes.at(-1), { autoArchiveEnabled: enabled });
        assert.equal(old.elements.autoArchiveIdleMinutes.disabled, !enabled);
    }
    assert.deepEqual(saved, { autoArchiveEnabled: false, autoArchiveIdleMinutes: 1440, debugLoggingEnabled: true });
});

test('an explicit interval commit never implicitly opts in or serializes a cleared, fractional or disabled field', async () => {
    const saved = { autoArchiveEnabled: false, autoArchiveIdleMinutes: 1440 }, old = editor(saved), input = old.elements.autoArchiveIdleMinutes;
    for (const value of ['', '0', '-1', '1.5', '1e3', '9007199254740992']) {
        input.value = value; await old.handlers.autoArchiveIdleMinutes.change();
    }
    input.disabled = true; input.value = '60'; await old.handlers.autoArchiveIdleMinutes.change();
    assert.deepEqual(old.writes, []);
    input.disabled = false; input.value = '120'; await old.handlers.autoArchiveIdleMinutes.change();
    assert.deepEqual(old.writes, [{ autoArchiveIdleMinutes: 120 }]); assert.equal(saved.autoArchiveEnabled, false);
});


test('mixed editors: sidebar opt-out survives a stale Options save; a newer explicit interval beats an earlier sidebar edit', async t => {
    const model = { autoArchiveEnabled: true, autoArchiveIdleMinutes: 360, custom: 'unchanged' };
    const old = editor(model, { ...model });
    const { document, window } = parseHTML('<html><body><div data-space-id="s"><div class="archived-tabs-popup"><div class="no-archived-tabs-message"></div><div class="archived-tabs-list"></div></div></div></body></html>');
    const prior = { document: globalThis.document, chrome: globalThis.chrome };
    let holdReads = false, releaseReads;
    const held = new Promise(res => { releaseReads = res; });
    const tick = () => new Promise(res => setImmediate(res));
    const change = node => node.dispatchEvent(new window.Event('change', { bubbles: true }));
    const observed = () => ({ enabled: model.autoArchiveEnabled, minutes: model.autoArchiveIdleMinutes, custom: model.custom });
    try {
        globalThis.document = document;
        globalThis.chrome = { windows: { getCurrent: async () => ({ id: 10 }) },
            storage: { onChanged: { addListener() {} }, sync: { async get(defaults) {
                if (holdReads) await held;
                return Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, Object.hasOwn(model, key) ? model[key] : value]));
            },
                async set(patch) { Object.assign(model, structuredClone(patch)); } } } };
        t.mock.method(Utils, 'getArchiveView', async () => ({ entries: [] }));
        const { showArchivedTabsPopup } = await import('../../domManager.js');
        await showArchivedTabsPopup('s');
        let interval = document.querySelector('.archiving-time-input');
        const toggle = document.querySelector('.archiving-toggle input');
        interval.value = '1440'; change(interval); await tick();
        toggle.checked = false; change(toggle); await tick();
        assert.deepEqual(observed(), { enabled: false, minutes: 1440, custom: 'unchanged' });
        // This older Options document still has the original enabled / six-hour form.
        old.elements.debugLoggingEnabled.checked = true;
        await old.handlers.debugLoggingEnabled.change();
        assert.deepEqual(observed(), { enabled: false, minutes: 1440, custom: 'unchanged' }, 'an unrelated stale Options edit must not replay archive fields');

        const fresh = editor(model, { ...model });
        assert.equal(fresh.elements.autoArchiveEnabled.checked, false);
        fresh.elements.autoArchiveEnabled.checked = true;
        await fresh.handlers.autoArchiveEnabled.change();
        assert.deepEqual(observed(), { enabled: true, minutes: 1440, custom: 'unchanged' });
        await showArchivedTabsPopup('s');
        interval = document.querySelector('.archiving-time-input');
        assert.equal(interval.disabled, false); assert.equal(interval.value, '1440');
        // Old sidebar setter blocks on a redundant read and can issue a late
        // write after the newer explicit Options commit has already completed.
        holdReads = true; interval.value = '60'; change(interval);
        fresh.elements.autoArchiveIdleMinutes.value = '2880';
        await fresh.handlers.autoArchiveIdleMinutes.change();
        releaseReads(); await tick();
        assert.deepEqual(observed(), { enabled: true, minutes: 2880, custom: 'unchanged' }, 'earlier sidebar interval must not be issued after a later explicit Options save');
        assert.deepEqual(old.messages, []); assert.deepEqual(fresh.messages, []);
    } finally {
        releaseReads();
        for (const [key, value] of Object.entries(prior)) {
            if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
        }
    }
});
