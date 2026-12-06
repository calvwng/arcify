// A read-only, user-requested inventory of durable saved web links.
// This is deliberately not a restorable Arcify backup or ownership receipt.
export const SAVED_LINKS_KEYS = Object.freeze(['persistentFavorites', 'archivedTabs', 'savedSplitRecipesV1']);
const MAX_ROWS = 10000;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const record = value => value !== null && typeof value === 'object'
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const text = (value, max = 4096) => typeof value === 'string' && value.length <= max;
const own = (value, key) => record(value) && Object.hasOwn(value, key);
const count = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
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

export function prepareSavedLinksInventory(stored) {
    if (!record(stored)) throw new Error('Saved links unavailable.');
    const inventory = { schemaVersion: 1, inventoryOnly: true, favorites: [], archive: [], savedSplits: [],
        omitted: { favorites: 0, archive: 0, savedSplits: 0 } };
    let rowsSeen = 0, projectedBytes = 0;
    for (const [key, category, project] of [
        [SAVED_LINKS_KEYS[0], 'favorites', value => link(value, 'title')],
        [SAVED_LINKS_KEYS[1], 'archive', value => link(value, 'name')],
        [SAVED_LINKS_KEYS[2], 'savedSplits', split]
    ]) {
        const rows = own(stored, key) ? stored[key] : [];
        if (!Array.isArray(rows) || rowsSeen + rows.length > MAX_ROWS) throw new Error('Saved links unavailable or too large.');
        rowsSeen += rows.length;
        for (const row of rows) {
            const output = project(row);
            if (!output) { inventory.omitted[category]++; continue; }
            projectedBytes += encoder.encode(JSON.stringify(output)).byteLength;
            if (projectedBytes > MAX_JSON_BYTES) throw new Error('Saved links inventory too large.');
            inventory[category].push(output);
        }
    }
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
    if (!prepareButton || !downloadButton || !notice) return () => {};
    let prepared = null, generation = 0, pending = false, disposed = false, timer;
    const normalContext = api.extension?.inIncognitoContext === false;
    const canObserveChanges = typeof api.storage?.onChanged?.addListener === 'function'
        && typeof api.storage?.onChanged?.removeListener === 'function';
    const available = normalContext && canObserveChanges;
    const buttons = () => {
        prepareButton.disabled = !available || pending || disposed;
        downloadButton.disabled = !available || pending || disposed || !prepared;
    };
    const clear = (message) => {
        clearTimeout(timer); generation++; pending = false; prepared = null; buttons();
        if (message) notice.textContent = message;
    };
    const hidden = () => document.visibilityState === 'hidden';
    function canUse(event) { return event?.isTrusted === true && available && !hidden() && !pending && !disposed; }
    async function prepare(event) {
        if (!canUse(event)) return;
        clear(); const ticket = ++generation; pending = true; buttons();
        notice.textContent = 'Reading the saved links on this profile.';
        timer = setTimeout(() => {
            if (!disposed && generation === ticket) clear('Saved links could not be read in time. Nothing was downloaded. Prepare again to retry.');
        }, timeoutMs);
        try {
            // A single explicit local read of the three durable link lists. Do
            // not call store methods that may migrate, reconcile or write.
            const result = await api.storage.local.get([...SAVED_LINKS_KEYS]);
            if (disposed || generation !== ticket) return;
            if (hidden()) { clear('Prepared links cleared. Prepare again when you return.'); return; }
            const { inventory, json } = prepareSavedLinksInventory(result);
            prepared = json;
            const { favorites, archive, savedSplits, omitted } = inventory;
            const skipped = omitted.favorites + omitted.archive + omitted.savedSplits;
            notice.textContent = `Prepared ${count(favorites.length, 'Favorite link')}, ${count(archive.length, 'Archive link')}, and ${count(savedSplits.length, 'saved Split View')}. `
                + (skipped ? `${count(skipped, 'unsupported or unreadable entry', 'unsupported or unreadable entries')} omitted. Check the original lists; this is incomplete. ` : '')
                + 'This is a point-in-time inventory, not a guarantee that the saved lists stayed unchanged. Nothing has been downloaded yet. Download JSON only if you want to keep these private links locally.';
        } catch {
            if (!disposed && generation === ticket) clear('Saved links could not be prepared safely. Nothing was downloaded.');
        } finally {
            if (!disposed && generation === ticket) { clearTimeout(timer); pending = false; buttons(); }
        }
    }
    function download(event) {
        if (!canUse(event) || !prepared) return;
        const json = prepared;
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
        if (area === 'local' && changes && SAVED_LINKS_KEYS.some(key => Object.hasOwn(changes, key)) && (pending || prepared))
            clear('Saved links changed. Prepare a fresh inventory; nothing was downloaded.');
    };
    const visibility = () => { if (hidden() && (pending || prepared)) clear('Prepared links cleared. Prepare again when you return.'); };
    const dispose = () => {
        if (disposed) return;
        disposed = true; clear();
        prepareButton.removeEventListener('click', prepare); downloadButton.removeEventListener('click', download);
        document.removeEventListener('visibilitychange', visibility);
        document.defaultView?.removeEventListener('pagehide', dispose);
        api.storage?.onChanged?.removeListener?.(changed);
    };
    buttons();
    if (!normalContext) notice.textContent = 'Saved links inventory is unavailable unless the normal extension context is confirmed.';
    else if (!canObserveChanges) notice.textContent = 'Saved links inventory is unavailable because saved-list changes cannot be observed.';
    else {
        prepareButton.addEventListener('click', prepare); downloadButton.addEventListener('click', download);
        document.addEventListener('visibilitychange', visibility);
        document.defaultView?.addEventListener('pagehide', dispose);
        api.storage?.onChanged?.addListener?.(changed);
    }
    return dispose;
}
