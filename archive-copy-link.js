const ARCHIVE_KEY = 'archivedTabs';
const STALE = 'This archived link or its view changed. Reopen the archive to copy it. Nothing was copied.';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const archiveId = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
const nativeId = value => Number.isSafeInteger(value) && value > 0;
const encode = value => JSON.stringify(value, (_key, item) => record(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);

export function isCopyableArchivedLink(url) {
    if (typeof url !== 'string' || url.length > 16384 || !/^https?:\/\//i.test(url) || /[\s\u0000-\u0020\u007f\\]/.test(url)) return false;
    try {
        const parsed = new URL(url);
        return ['http:', 'https:'].includes(parsed.protocol) && !!parsed.hostname && !parsed.username && !parsed.password;
    } catch { return false; }
}

// Renderer already holds this global archived row. A copy needs neither its
// old native tab nor its former Space to exist, but must still be the exact
// unchanged archived record. Read raw storage only: never normalize IDs,
// migrate records, issue a restore request or create any other state.
export function exactArchivedLink(entries, expected) {
    if (!Array.isArray(entries) || !entries.every(record) || !record(expected) || !archiveId(expected.entryId) || !isCopyableArchivedLink(expected.url)) return null;
    const matches = entries.filter(entry => record(entry) && entry.entryId === expected.entryId);
    return matches.length === 1 && encode(matches[0]) === encode(expected) ? expected.url : null;
}

export function observeArchivedCopy({ api, document, windowId }) {
    let changed = false;
    const cleanups = [], invalidate = () => { changed = true; };
    const native = (event, listener) => {
        if (!event?.addListener || !event.removeListener) throw new Error(STALE);
        cleanups.push(() => event.removeListener(listener)); event.addListener(listener);
    };
    const dom = (target, event, listener, capture = false) => {
        if (!target?.addEventListener || !target.removeEventListener) throw new Error(STALE);
        cleanups.push(() => target.removeEventListener(event, listener, capture)); target.addEventListener(event, listener, capture);
    };
    const stop = () => { for (const cleanup of cleanups.splice(0)) try { cleanup(); } catch { /* Continue detaching. */ } };
    try {
        native(api.storage.onChanged, (changes, area) => {
            if (area === 'local' && Object.hasOwn(changes || {}, ARCHIVE_KEY)) invalidate();
        });
        native(api.windows.onFocusChanged, id => { if (id !== windowId) invalidate(); });
        native(api.windows.onRemoved, id => { if (id === windowId) invalidate(); });
        dom(document, 'visibilitychange', () => { if (document.visibilityState !== 'visible') invalidate(); });
        dom(document.defaultView, 'blur', invalidate);
        dom(document.defaultView, 'pagehide', invalidate);
        // A later real user action (including closing/filtering the popup or
        // selecting a different row) wins over a delayed read/clipboard request.
        for (const event of ['pointerdown', 'keydown', 'input']) dom(document, event, e => { if (e.isTrusted) invalidate(); }, true);
    } catch (error) { stop(); throw error; }
    return { valid: () => !changed, stop };
}

export function createArchivedLinkCopy({ api, document, copy = text => navigator.clipboard.writeText(text) }) {
    let pending = false, generation = 0;
    return async ({ expected, windowId, current, status, trusted }) => {
        if (!trusted || !current()) return;
        const attempt = ++generation;
        const report = text => { if (generation === attempt && current()) status(text); };
        // A native write already submitted cannot be cancelled. Never let its
        // later completion say the newer requested link was copied.
        if (pending) { report('This link was not copied. Another copy was in progress. Choose Copy again.'); return; }
        pending = true;
        let observation;
        const valid = () => generation === attempt && current() && api.extension?.inIncognitoContext === false
            && document.visibilityState === 'visible' && !document.hidden && document.hasFocus?.() === true
            && (!observation || observation.valid());
        try {
            if (!valid() || !nativeId(windowId)) throw new Error(STALE);
            observation = observeArchivedCopy({ api, document, windowId });
            const window = await api.windows.getCurrent({ populate: false });
            if (!valid() || window?.id !== windowId || window.type !== 'normal' || window.incognito !== false || window.focused !== true) throw new Error(STALE);
            const stored = await api.storage.local.get(ARCHIVE_KEY);
            const url = exactArchivedLink(stored?.[ARCHIVE_KEY], expected);
            if (!url || !valid()) throw new Error(STALE);
            try { await copy(url); }
            catch { report('Could not confirm the clipboard copy. Nothing was retried.'); return; }
            report('Copied archived link.');
        } catch { report(STALE); }
        finally { observation?.stop(); pending = false; }
    };
}
