// A read-only, user-requested inventory of durable saved web links.
// This is deliberately not a restorable Arcify backup or ownership receipt.
const SECTIONS = Object.freeze([
    Object.freeze({ key: 'persistentFavorites', category: 'favorites', label: 'Favorites', item: 'Favorite link' }),
    Object.freeze({ key: 'archivedTabs', category: 'archive', label: 'Archive links', item: 'Archive link' }),
    Object.freeze({ key: 'savedSplitRecipesV1', category: 'savedSplits', label: 'saved Split Views', item: 'saved Split View' })
]);
export const SAVED_LINKS_KEYS = Object.freeze(SECTIONS.map(section => section.key));
export const SAVED_LINKS_CATEGORIES = Object.freeze(SECTIONS.map(section => section.category));
const MAX_ROWS = 10000;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const record = value => value !== null && typeof value === 'object'
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const text = (value, max = 4096) => typeof value === 'string' && value.length <= max;
const own = (value, key) => record(value) && Object.hasOwn(value, key);
const count = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const list = values => values.length < 2 ? values[0] ?? '' : values.length === 2 ? values.join(' and ')
    : `${values.slice(0, -1).join(', ')}, and ${values.at(-1)}`;
function normalizeIncluded(included) {
    if (!Array.isArray(included) || !included.length || new Set(included).size !== included.length
        || Array.from(included).some(category => !SAVED_LINKS_CATEGORIES.includes(category))) throw new Error('Choose at least one saved-link category.');
    return SAVED_LINKS_CATEGORIES.filter(category => included.includes(category));
}
const sameScope = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((category, index) => category === b[index]);
function webUrl(value) {
    if (typeof value !== 'string' || value.length > 16384 || !/^https?:\/\//i.test(value) || /[\s\u0000-\u0020\u007f\\]/.test(value)) return false;
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password;
    } catch { return false; }
}
function link(value, titleField, maxTitle = 4096) {
    if (!own(value, titleField) || !own(value, 'url') || !text(value[titleField], maxTitle) || !webUrl(value.url)) return null;
    return { title: value[titleField], url: value.url };
}
function split(value) {
    if (!own(value, 'name') || !text(value.name, 160) || !value.name.length || !own(value, 'pages') || !Array.isArray(value.pages) || value.pages.length !== 2) return null;
    const pages = Array.from(value.pages, page => link(page, 'title', 160));
    return pages.every(Boolean) ? { name: value.name, pages } : null;
}

export function prepareSavedLinksInventory(stored, included = SAVED_LINKS_CATEGORIES) {
    if (!record(stored)) throw new Error('Saved links unavailable.');
    const scope = normalizeIncluded(included);
    // Version 2 identifies the selected categories. Absent sections are
    // deliberately excluded, not empty; only included omissions are counted.
    const inventory = { schemaVersion: 2, inventoryOnly: true, included: scope };
    const omitted = {};
    let rowsSeen = 0, projectedBytes = 0;
    const projectors = { favorites: value => link(value, 'title'), archive: value => link(value, 'name'), savedSplits: split };
    for (const { key, category } of SECTIONS) {
        if (!scope.includes(category)) continue;
        inventory[category] = []; omitted[category] = 0;
        const rows = own(stored, key) ? stored[key] : [];
        if (!Array.isArray(rows) || rowsSeen + rows.length > MAX_ROWS) throw new Error('Saved links unavailable or too large.');
        rowsSeen += rows.length;
        for (const row of rows) {
            const output = projectors[category](row);
            if (!output) { omitted[category]++; continue; }
            projectedBytes += encoder.encode(JSON.stringify(output)).byteLength;
            if (projectedBytes > MAX_JSON_BYTES) throw new Error('Saved links inventory too large.');
            inventory[category].push(output);
        }
    }
    inventory.omitted = omitted;
    const json = JSON.stringify(inventory, null, 2) + '\n';
    if (encoder.encode(json).byteLength > MAX_JSON_BYTES) throw new Error('Saved links inventory too large.');
    return { inventory, json };
}

export function mountSavedLinksInventory(document, api = chrome, {
    timeoutMs = 10000, revokeDelayMs = 60000, urlApi = globalThis.URL, BlobClass = globalThis.Blob
} = {}) {
    const prepareButton = document.getElementById('saved-links-prepare');
    const downloadButton = document.getElementById('saved-links-download');
    const notice = document.getElementById('saved-links-notice');
    const controls = SECTIONS.map(({ category }) => document.getElementById('saved-links-include-' + category));
    if (!prepareButton || !downloadButton || !notice || controls.some(control => !control || control.type !== 'checkbox')) return () => {};
    const selection = () => SAVED_LINKS_CATEGORIES.filter((_, index) => controls[index].checked === true);
    let prepared = null, pendingScope = null, generation = 0, pending = false, disposed = false, timer;
    const normalContext = api.extension?.inIncognitoContext === false;
    const canObserveChanges = typeof api.storage?.onChanged?.addListener === 'function'
        && typeof api.storage?.onChanged?.removeListener === 'function';
    let available = false; // Enable only after the actual observer registration succeeds.
    const buttons = () => {
        const scope = selection();
        prepareButton.disabled = !available || pending || disposed || !scope.length;
        downloadButton.disabled = !available || pending || disposed || !prepared || !sameScope(prepared.scope, scope);
        for (const control of controls) control.disabled = !available || disposed;
    };
    const clear = (message) => {
        clearTimeout(timer); generation++; pending = false; pendingScope = null; prepared = null; buttons();
        if (message) notice.textContent = message;
    };
    const hidden = () => document.visibilityState === 'hidden';
    function canUse(event) { return event?.isTrusted === true && available && !hidden() && !pending && !disposed; }
    async function prepare(event) {
        if (!canUse(event)) return;
        const scope = selection();
        if (!scope.length) { clear('Choose at least one saved-link category. Nothing was read.'); return; }
        clear(); const ticket = ++generation; pending = true; pendingScope = scope; buttons();
        notice.textContent = 'Reading the selected saved links on this profile.';
        timer = setTimeout(() => {
            if (!disposed && generation === ticket) clear('Saved links could not be read in time. Nothing was downloaded. Prepare again to retry.');
        }, timeoutMs);
        try {
            // A single explicit local read of only the selected durable link lists. Do
            // not call store methods that may migrate, reconcile or write.
            const result = await api.storage.local.get(SECTIONS.filter(section => scope.includes(section.category)).map(section => section.key));
            if (disposed || generation !== ticket) return;
            if (hidden()) { clear('Prepared links cleared. Prepare again when you return.'); return; }
            if (!sameScope(scope, selection())) { clear('Category selection changed. Prepare a fresh inventory; nothing was downloaded.'); return; }
            const { inventory, json } = prepareSavedLinksInventory(result, scope);
            prepared = { json, scope };
            const skipped = Object.values(inventory.omitted).reduce((total, value) => total + value, 0);
            const included = SECTIONS.filter(section => scope.includes(section.category));
            const excluded = SECTIONS.filter(section => !scope.includes(section.category));
            notice.textContent = `Prepared ${list(included.map(section => count(inventory[section.category].length, section.item)))}. `
                + (excluded.length ? `Excluded: ${list(excluded.map(section => section.label))}. ` : '')
                + (skipped ? `${count(skipped, 'unsupported or unreadable entry', 'unsupported or unreadable entries')} omitted. Check the original lists; this is incomplete. ` : '')
                + 'This is a point-in-time inventory, not a guarantee that the saved lists stayed unchanged. Nothing has been downloaded yet. Download JSON only if you want to keep these private links locally.';
        } catch {
            if (!disposed && generation === ticket) clear('Saved links could not be prepared safely. Nothing was downloaded.');
        } finally {
            if (!disposed && generation === ticket) { clearTimeout(timer); pending = false; pendingScope = null; buttons(); }
        }
    }
    function download(event) {
        if (!canUse(event) || !prepared) return;
        if (!sameScope(prepared.scope, selection())) { clear('Category selection changed. Prepare a fresh inventory; nothing was downloaded.'); return; }
        const { json } = prepared;
        // Consume the prepared snapshot; no repeated or automatic downloads.
        clear();
        let href, anchor;
        try {
            href = urlApi.createObjectURL(new BlobClass([json], { type: 'application/json' }));
            anchor = document.createElement('a'); anchor.href = href;
            anchor.download = `arcify-saved-links-${new Date().toISOString().slice(0,10)}.json`;
            document.body.append(anchor);
            anchor.click();
            notice.textContent = 'JSON download requested. Check your browser downloads. Keep the file private; it is not an Arcify restore file.';
        } catch {
            notice.textContent = 'The download could not be requested. Prepare again if you want to retry.';
        } finally {
            anchor?.remove();
            if (href) setTimeout(() => urlApi.revokeObjectURL(href), revokeDelayMs);
        }
    }
    const changed = (changes, area) => {
        const scope = pendingScope || prepared?.scope;
        if (area === 'local' && changes && scope && SECTIONS.some(section => scope.includes(section.category) && Object.hasOwn(changes, section.key)))
            clear('Saved links changed. Prepare a fresh inventory; nothing was downloaded.');
    };
    const scopeChanged = () => {
        clear(selection().length ? 'Category selection changed. Prepare a fresh inventory; nothing was downloaded.'
            : 'Choose at least one saved-link category. Nothing was read or downloaded.');
    };
    const visibility = () => { if (hidden() && (pending || prepared)) clear('Prepared links cleared. Prepare again when you return.'); };
    const dispose = () => {
        if (disposed) return;
        disposed = true; clear();
        prepareButton.removeEventListener('click', prepare); downloadButton.removeEventListener('click', download);
        for (const control of controls) control.removeEventListener('change', scopeChanged);
        document.removeEventListener('visibilitychange', visibility);
        document.defaultView?.removeEventListener('pagehide', dispose);
        if (available) api.storage.onChanged.removeListener(changed);
    };
    buttons();
    if (!normalContext) notice.textContent = 'Saved links inventory is unavailable unless the normal extension context is confirmed.';
    else if (!canObserveChanges) notice.textContent = 'Saved links inventory is unavailable because saved-list changes cannot be observed.';
    else {
        try { api.storage.onChanged.addListener(changed); }
        catch {
            // Merely having the API methods does not prove we can observe.
            try { api.storage.onChanged.removeListener(changed); } catch { /* Still unavailable. */ }
            notice.textContent = 'Saved links inventory is unavailable because saved-list changes cannot be observed.';
            return dispose;
        }
        prepareButton.addEventListener('click', prepare); downloadButton.addEventListener('click', download);
        for (const control of controls) control.addEventListener('change', scopeChanged);
        document.addEventListener('visibilitychange', visibility);
        document.defaultView?.addEventListener('pagehide', dispose);
        available = true;
        buttons();
    }
    return dispose;
}
