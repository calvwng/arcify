import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { archiveMinutes, bindArchiveIntervalInput } from '../../archive-interval-input.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(saveOverride) {
    const { document, window } = parseHTML('<html><body><input type="number"></body></html>');
    const input = document.querySelector('input'), writes = [], errors = [];
    let message = '';
    input.setCustomValidity = text => { message = text; };
    input.reportValidity = () => !message;
    bindArchiveIntervalInput(input, async minutes => { writes.push(minutes); await saveOverride?.(minutes); }, error => errors.push(error));
    const fire = (event, value) => { if (value !== undefined) input.value = value; input.dispatchEvent(new window.Event(event)); };
    return { document, input, writes, errors, fire, message: () => message };
}

test('custom positive whole minute values are exact; incomplete, non-decimal or unsafe input never becomes a default', () => {
    for (const [value, expected] of [['1', 1], ['7', 7], ['0017', 17], [1440, 1440], ['43200', 43200]]) assert.equal(archiveMinutes(value), expected);
    for (const value of ['', ' ', '0', 0, -2, '1.5', '0x20', '1e3', '9007199254740992', null, {}, NaN, Infinity]) assert.equal(archiveMinutes(value), null);
});

test('no timer or blank/invalid blur writes the stored interval; committing after correction writes once', async () => {
    const f = fixture();
    f.fire('input', '1'); await tick(); assert.deepEqual(f.writes, []);
    for (const bad of ['', '0', '-1', '1.5', '1e3']) {
        f.fire('change', bad); await tick();
        assert.deepEqual(f.writes, []); assert.match(f.message(), /previous interval was not changed/);
    }
    f.fire('input', '7'); assert.equal(f.message(), '');
    f.fire('change', '7'); await tick(); assert.deepEqual(f.writes, [7]);
    f.input.disabled = true; f.fire('change', '1'); await tick(); assert.deepEqual(f.writes, [7]);
    const presets = f.document.getElementById(f.input.getAttribute('list'));
    assert.ok([...presets.querySelectorAll('option')].some(option => option.value === '1440' && option.label === '1 day'));
});

test('ordered committed saves do not overtake a pending write, and a reported failure does not poison later changes', async () => {
    let release;
    const f = fixture(async minutes => {
        if (minutes === 1440) await new Promise(resolve => { release = resolve; });
        if (minutes === 7) throw new Error('save unavailable');
    });
    f.fire('change', '1440'); f.fire('change', '7'); f.fire('change', '43200');
    await tick(); assert.deepEqual(f.writes, [1440]);
    release(); await tick(); assert.deepEqual(f.writes, [1440, 7, 43200]);
    assert.equal(f.errors.length, 1); assert.match(f.errors[0].message, /unavailable/);
});
