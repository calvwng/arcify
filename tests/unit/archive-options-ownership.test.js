import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const source = readFileSync(new URL('../../options.js', import.meta.url), 'utf8').replace(/^import .*;\s*$/gm, '');

function editor(model) {
    const handlers = {}, writes = [], messages = [];
    const control = props => ({ addEventListener(event, fn) { (handlers[this.id] ??= {})[event] = fn; }, ...props });
    const elements = Object.fromEntries([
        control({ id: 'autoArchiveEnabled', checked: true }), control({ id: 'debugLoggingEnabled', checked: false }),
        control({ id: 'autoArchiveIdleMinutes', value: '360', disabled: false, reportValidity() { return true; } }),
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
