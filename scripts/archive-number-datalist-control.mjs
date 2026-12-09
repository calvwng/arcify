// Synthetic test-only browser comparison. The result classifies what one real
// input sequence achieved; it does not assert that the production Archive UI
// is correct, or use a failed control to waive any product gate.
import assert from 'node:assert/strict';

export const NUMBER_INPUT_ARMS = Object.freeze([
    { name: 'plain-click', datalist: false, pointer: true },
    { name: 'datalist-click', datalist: true, pointer: true },
    { name: 'plain-focus', datalist: false, pointer: false },
    { name: 'datalist-focus', datalist: true, pointer: false }
]);

export function syntheticNumberPage(datalist) {
    return `<!doctype html><html><head><meta charset="utf-8"><title>Isolated numeric input control</title></head><body>
<label for="interval">Minutes</label><input id="interval" type="number" min="1" step="1" required value="7"${datalist ? ' list="presets"' : ''}>
${datalist ? '<datalist id="presets"><option value="60" label="1 hour"><option value="360" label="6 hours"><option value="720" label="12 hours"><option value="1440" label="1 day"></datalist>' : ''}
<button type="button" id="next">Next</button></body></html>`;
}

export async function runNumberInputArm(page, arm) {
    await page.bringToFront();
    await page.setContent(syntheticNumberPage(arm.datalist));
    if (arm.pointer) await page.click('#interval'); else await page.focus('#interval');
    const before = await page.evaluate(() => {
        const field = document.getElementById('interval'), events = []; let dropped = 0;
        const sample = () => ({ value: field.value, same: document.getElementById('interval') === field && field.isConnected,
            focused: document.activeElement === field, visible: document.visibilityState === 'visible' && document.hasFocus(),
            enabled: !field.disabled, badInput: field.validity.badInput });
        for (const type of ['keydown', 'input', 'change']) field.addEventListener(type, event => {
            if(events.length < 32) events.push({ type, key: event.key ?? null, ctrl: !!event.ctrlKey,
                alt: !!event.altKey, meta: !!event.metaKey, shift: !!event.shiftKey, repeat: !!event.repeat, composing: !!event.isComposing,
                trusted: event.isTrusted, inputType: event.inputType ?? null, ...sample() });
            else dropped++;
        }, true);
        globalThis.__numberControlRead = () => ({ ...sample(), events: [...events], dropped });
        return globalThis.__numberControlRead();
    });
    assert.equal(before.same && before.focused && before.visible && before.enabled, true, 'The exact control must be ready before one action.');
    assert.equal(before.value,'7');
    await page.keyboard.down('Control');
    try { await page.keyboard.press('KeyA'); } finally { await page.keyboard.up('Control'); }
    await page.keyboard.press('Backspace');
    const draft = await page.evaluate(() => globalThis.__numberControlRead());
    await page.keyboard.press('Tab');
    const after = await page.evaluate(() => globalThis.__numberControlRead());
    return { arm: arm.name, before, draft, after, classification: classifyNumberArm({ before, draft, after }) };
}

export function classifyNumberArm({ before, draft, after }) {
    assert.equal(before.same && before.focused && before.visible && before.enabled, true);
    assert.equal(before.value, '7'); assert.equal(before.badInput, false);
    assert.deepEqual(before.events, []); assert.equal(before.dropped, 0);
    if (![draft, after].every(state => state.same && state.visible && state.enabled) || !draft.focused)
        return 'inconclusive-control-lost';
    assert.deepEqual(after.events.slice(0, draft.events.length), draft.events);
    const draftKeys = draft.events.filter(event => event.type === 'keydown');
    const keys = after.events.filter(event => event.type === 'keydown');
    const exactKeys = [['Control', true], ['a', true], ['Backspace', false], ['Tab', false]];
    const qualifyKey = (event, index) => event.trusted === true && event.same === true && event.visible === true && event.enabled === true && event.focused === true &&
        event.key === exactKeys[index]?.[0] && event.ctrl === exactKeys[index]?.[1] &&
        event.alt === false && event.meta === false && event.shift === false && event.repeat === false && event.composing === false;
    if (draft.dropped !== 0 || after.dropped !== 0 || draftKeys.length !== 3 || keys.length !== 4 ||
        !draftKeys.every(qualifyKey) || !keys.every(qualifyKey)) return 'inconclusive-input-receipt';
    const inputEvents = after.events.filter(event => event.type === 'input');
    const draftInputs = draft.events.filter(event => event.type === 'input');
    const changes = after.events.filter(event => event.type === 'change');
    const validEvent = event => event.trusted === true && event.same === true && event.visible === true && event.enabled === true;
    if (draft.badInput === false && after.badInput === false && draft.value === '' && after.value === '' &&
        draftInputs.length > 0 && inputEvents.length === draftInputs.length && draftInputs.at(-1)?.value === '' &&
        draftInputs.every(event => validEvent(event) && event.focused) && !after.focused &&
        draft.events.indexOf(draftInputs[0]) > draft.events.indexOf(draftKeys[2]) &&
        changes.length === 1 && !draft.events.some(event => event.type === 'change') && validEvent(changes[0]) && changes[0].value === '' &&
        after.events.indexOf(changes[0]) > after.events.indexOf(keys[3])) return 'cleared-and-committed';
    if (draft.badInput === false && after.badInput === false && draft.value === '7' && after.value === '7' &&
        !inputEvents.length && !changes.length) return after.focused ? 'no-edit-focus-retained' : 'no-edit-observed';
    return 'other-observed-behavior';
}
