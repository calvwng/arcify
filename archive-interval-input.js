// Both archive editors use the stored unit: whole minutes. A displayed draft
// must never become scheduler configuration just because the user pauses typing.
const presets = [[60, '1 hour'], [360, '6 hours'], [720, '12 hours'], [1440, '1 day'], [4320, '3 days'], [10080, '1 week'], [43200, '30 days']];

let nextListId = 0;

export function archiveMinutes(value) {
    if (typeof value === 'string' && !/^\d+$/.test(value)) return null;
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const minutes = Number(value);
    return Number.isSafeInteger(minutes) && minutes >= 1 ? minutes : null;
}

export function bindArchiveIntervalInput(input, save, onError) {
    input.min = '1';
    input.step = '1';
    input.required = true;
    const choices = input.ownerDocument.createElement('datalist');
    choices.id = 'archive-minute-presets-' + ++nextListId;
    for (const [minutes, label] of presets) {
        const option = input.ownerDocument.createElement('option');
        option.value = String(minutes);
        option.label = label;
        choices.appendChild(option);
    }
    input.after(choices);
    input.setAttribute('list', choices.id);
    // Input events (including a temporarily empty field) are just an edit.
    input.addEventListener('input', () => input.setCustomValidity(''));
    let pending = Promise.resolve();
    input.addEventListener('change', () => {
        if (input.disabled) return;
        const minutes = archiveMinutes(input.value);
        input.setCustomValidity(minutes === null ? 'Enter whole minutes using digits (at least 1). Your previous interval was not changed.' : '');
        if (!input.reportValidity() || minutes === null) return;
        input.value = String(minutes);
        // Preserve the order of committed edits if the storage adapter is slow.
        pending = pending.then(() => save(minutes)).catch(onError);
    });
}
