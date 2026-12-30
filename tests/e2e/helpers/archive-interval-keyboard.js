import assert from 'node:assert/strict';

// Test-side only: attach a passive observer to the unique real number input.
// Never assign its value, dispatch a synthetic event, or replace the writer.
export function beginArchiveIntervalObservation(selector) {
    const nodes = [...document.querySelectorAll(selector)];
    if (nodes.length !== 1) throw Error('Require one exact archive interval input.');
    const field = nodes[0], rect = field.getBoundingClientRect();
    if (!field.isConnected || field.type !== 'number' || field.disabled ||
        !document.hasFocus() || document.visibilityState !== 'visible' ||
        document.activeElement !== field || rect.width <= 0 || rect.height <= 0)
        throw Error('Exact archive interval input must be focused, visible and enabled.');
    if (globalThis.__archiveMinuteObservation) throw Error('Archive interval receipt already active.');
    const events = [], types = ['keydown', 'input', 'change'];
    const listener = event => {
        if (event.target !== field) return;
        events.push({ type: event.type, trusted: event.isTrusted, key: event.key ?? null,
            ctrl: Boolean(event.ctrlKey), alt: Boolean(event.altKey), meta: Boolean(event.metaKey),
            shift: Boolean(event.shiftKey), repeat: Boolean(event.repeat), composing: Boolean(event.isComposing),
            value: field.value, inputType: event.inputType ?? null,
            same: field.isConnected && document.querySelector(selector) === field,
            focused: document.activeElement === field });
    };
    for (const type of types) document.addEventListener(type, listener, true);
    globalThis.__archiveMinuteObservation = { field, selector, events, types, listener, original: field.value };
    return { value: field.value, same: true, focused: true };
}

export function readArchiveIntervalObservation({ finish = false } = {}) {
    const observation = globalThis.__archiveMinuteObservation;
    if (!observation) throw Error('No exact archive interval receipt.');
    const { field, selector, events, types, listener, original } = observation;
    const nodes = [...document.querySelectorAll(selector)];
    const result = { original, value: field.value, same: field.isConnected && nodes.length === 1 && nodes[0] === field,
        focused: document.activeElement === field, visible: document.visibilityState === 'visible' && document.hasFocus(),
        enabled: !field.disabled, events: [...events] };
    if (finish) {
        for (const type of types) document.removeEventListener(type, listener, true);
        delete globalThis.__archiveMinuteObservation;
    }
    return result;
}

export function assertArchiveIntervalKeyboardReceipt(before, draft, committed, expected) {
    assert.equal(typeof expected, 'string');
    assert.equal(before.same, true); assert.equal(before.focused, true);
    assert.notEqual(before.value, expected, 'Fixture must change the exact prior value.');
    for (const stage of [draft, committed]) {
        assert.equal(stage.original, before.value); assert.equal(stage.same, true);
        assert.equal(stage.visible, true); assert.equal(stage.enabled, true); assert.equal(stage.value, expected);
        assert(stage.events.every(event => event.trusted && event.same && !event.repeat && !event.composing && !event.alt && !event.meta && !event.shift));
    }
    assert.equal(draft.focused, true); assert.equal(committed.focused, false);
    assert.deepEqual(committed.events.slice(0, draft.events.length), draft.events, 'Append-only trusted event receipt.');
    const keys = committed.events.filter(event => event.type === 'keydown');
    const selectAll = keys.filter(event => event.ctrl && event.key.toLowerCase() === 'a');
    assert.equal(selectAll.length, 1); assert.equal(selectAll[0].focused, true);
    assert.equal(keys.filter(event => event.key === 'Backspace' && !event.ctrl && event.focused).length, 1);
    assert.equal(keys.filter(event => event.key === 'Tab' && !event.ctrl && event.focused).length, 1);
    assert.equal(keys.at(-1).key, 'Tab');
    const inputs = draft.events.filter(event => event.type === 'input');
    assert(inputs.length > 0 && inputs.every(event => event.focused), 'Require real editing input, not a script value assignment.');
    assert.equal(inputs.at(-1).value, expected);
    assert.deepEqual(draft.events.filter(event => event.type === 'change'), [], 'No commit before genuine Tab.');
    const changes = committed.events.filter(event => event.type === 'change');
    assert.equal(changes.length, 1); assert.equal(changes[0].value, expected);
    assert(committed.events.indexOf(changes[0]) > committed.events.indexOf(keys.at(-1)), 'Require a real blur commit after Tab.');
}

/** Exactly one keyboard entry; no synthetic DOM assignment, fallback or retry. */
export async function enterArchiveInterval(page, selector, expected, report = console.info, acquire = () => page.click(selector)) {
    let before, draft, committed, active = false, primary;
    try {
        await acquire(); // Default is the genuine pointer click used by existing callers.
        before = await page.evaluate(beginArchiveIntervalObservation, selector); active = true;
        await page.keyboard.down('Control');
        try { await page.keyboard.press('KeyA'); } finally { await page.keyboard.up('Control'); }
        await page.keyboard.press('Backspace');
        if (expected) await page.keyboard.type(expected);
        draft = await page.evaluate(readArchiveIntervalObservation);
        assert.equal(draft.same && draft.focused && draft.visible && draft.enabled, true);
        assert.equal(draft.value, expected, 'Exact real typed draft must exist before Tab.');
        await page.keyboard.press('Tab');
        committed = await page.evaluate(readArchiveIntervalObservation, { finish: true }); active = false;
        assertArchiveIntervalKeyboardReceipt(before, draft, committed, expected);
        return { before, draft, committed };
    } catch (error) {
        primary = error;
        if (active) try { committed = await page.evaluate(readArchiveIntervalObservation, { finish: true }); }
        catch { /* Never mask the original failure. */ }
        throw error;
    } finally {
        // Retain evidence even if the product feedback assertion later times out.
        try { report('Archive interval real keyboard receipt:', JSON.stringify({ selector, expected, before, draft, committed, error: primary?.message })); }
        catch { /* Reporting is not an action retry. */ }
    }
}
