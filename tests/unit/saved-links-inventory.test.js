import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { SAVED_LINKS_KEYS, prepareSavedLinksInventory, mountSavedLinksInventory } from '../../saved-links-inventory.js';

const state = () => ({
    persistentFavorites: [
        { id: 'favorite-private-id', title: 'One <script>', url: 'https://example.invalid/same?q=keep#fragment', sourceBookmarkId: 'bookmark-private-id' },
        { id: 'different-private-id', title: 'Two', url: 'https://example.invalid/same?q=keep#fragment', sourceBookmarkId: null }
    ],
    archivedTabs: [
        { entryId: 'archive-private-id', name: 'Archived copy', url: 'https://example.invalid/same?q=keep#fragment', spaceId: 'space-private-id', archivedAt: 222 }
    ],
    savedSplitRecipesV1: [
        { id: 'recipe-private-id', name: 'Pair', pages: [
            { title: 'Left', url: 'https://example.invalid/left', tabId: 111 },
            { title: 'Right', url: 'https://example.invalid/right' }
        ] }
    ],
    splitPinsV1: { destination: 'pin-private-id' },
    favoriteSession: { tabId: 'session-private-id' }, settings: { secret: 'setting-private-value' }
});
const trusted = { isTrusted: true };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('inventory exports exactly durable saved web titles/URLs; duplicates and two-page order survive, raw IDs and extra values do not', () => {
    const raw = state(), original = structuredClone(raw);
    const result = prepareSavedLinksInventory(raw);
    assert.deepEqual(raw, original);
    assert.deepEqual(result.inventory, {
        schemaVersion: 1, inventoryOnly: true,
        favorites: raw.persistentFavorites.map(({title,url}) => ({title,url})),
        archive: [{ title: 'Archived copy', url: raw.archivedTabs[0].url }],
        savedSplits: [{ name: 'Pair', pages: raw.savedSplitRecipesV1[0].pages.map(({title,url}) => ({title,url})) }],
        omitted: { favorites: 0, archive: 0, savedSplits: 0 }
    });
    assert.deepEqual(JSON.parse(result.json), result.inventory);
    for (const secret of ['private-id','setting-private-value','archivedAt','sourceBookmarkId','spaceId','tabId','splitPinsV1','favoriteSession']) assert(!result.json.includes(secret), secret);
    assert.equal(result.inventory.favorites[0].url, result.inventory.favorites[1].url);
});

test('unsupported/malformed links and partial Split pairs are omitted and counted, never silently converted', () => {
    const bad = ['javascript:alert(1)','data:text/plain,secret','file:///secret','chrome://settings','about:blank',
        'https://user:pass@example.invalid/private',' https://example.invalid/space','https://example.invalid/\\escape', 'https://'];
    const raw = state();
    raw.persistentFavorites.push(...bad.map(url => ({ title: 'Not exported', url })), { url: 'https://example.invalid/no-title' }, null);
    raw.archivedTabs.push({ name: 'Private path', url: 'file:///secret' }, { title: 'Not the stored archive name field', url: 'https://example.invalid/old' });
    raw.savedSplitRecipesV1.push({ name: 'Bad pair', pages: [{ title: 'One good page', url: 'https://example.invalid/good' }, { title: 'Unsafe', url: 'data:text/plain,x' }] });
    const { inventory, json } = prepareSavedLinksInventory(raw);
    assert.deepEqual(inventory.omitted, { favorites: bad.length + 2, archive: 2, savedSplits: 1 });
    assert.equal(inventory.savedSplits.length, 1); assert(!json.includes('One good page')); assert(!json.includes('user:pass')); assert(!json.includes('Not exported'));
    assert.equal(inventory.favorites.length, 2); assert.equal(inventory.archive.length, 1);
});

test('absent sections are explicit empty; corrupt arrays and overlarge input fail closed', () => {
    assert.deepEqual(prepareSavedLinksInventory({}).inventory, { schemaVersion: 1, inventoryOnly: true, favorites: [], archive: [], savedSplits: [], omitted: { favorites: 0, archive: 0, savedSplits: 0 } });
    for (const bad of [null, [], new Date(), new Map(), { persistentFavorites: null }, { archivedTabs: {} }, { savedSplitRecipesV1: 'unreadable' },
        { persistentFavorites: new Array(10001) }]) assert.throws(() => prepareSavedLinksInventory(bad));
    const long = { title: 'x'.repeat(4000), url: 'https://example.invalid/' + 'z'.repeat(15000) };
    assert.throws(() => prepareSavedLinksInventory({ persistentFavorites: Array(500).fill(long) }), /too large/);
});

function fixture(get, { context = { inIncognitoContext: false }, observeChanges = true, rejectDownload = false, timeoutMs = 25 } = {}) {
    const { document, window } = parseHTML('<html><body><button id="saved-links-prepare">Prepare</button><button id="saved-links-download">Download</button><p id="saved-links-notice"></p></body></html>');
    const prepareButton = document.getElementById('saved-links-prepare'), downloadButton = document.getElementById('saved-links-download');
    const handlers = {}, blobs = [], requests = [], revoked = [], calls = [];
    for (const [name, button] of [['prepare', prepareButton], ['download', downloadButton]]) {
        const add = button.addEventListener.bind(button);
        button.addEventListener = (type, callback, ...rest) => { if (type === 'click') handlers[name] = callback; add(type, callback, ...rest); };
    }
    const create = document.createElement.bind(document);
    document.createElement = (tag, ...rest) => {
        const el = create(tag, ...rest);
        if (tag === 'a') el.click = () => { if (rejectDownload) throw new Error('Private details'); requests.push({ href: el.href, filename: el.download }); };
        return el;
    };
    let storageChange = null;
    const api = { extension: context, storage: {
        local: { get: async keys => { calls.push(keys); return get(keys); } },
        onChanged: observeChanges ? { addListener: callback => { storageChange = callback; }, removeListener: callback => { if (storageChange === callback) storageChange = null; } } : undefined
    }};
    const dispose = mountSavedLinksInventory(document, api, { timeoutMs, revokeDelayMs: 1,
        urlApi: { createObjectURL: blob => { blobs.push(blob); return 'blob:synthetic-local'; }, revokeObjectURL: href => revoked.push(href) } });
    return { document, window, prepareButton, downloadButton, dispose, blobs, requests, revoked, calls,
        prepare: (event=trusted) => handlers.prepare?.(event), download: (event=trusted) => handlers.download?.(event),
        change: (changes, area='local') => storageChange?.(changes, area),
        notice: () => document.getElementById('saved-links-notice').textContent,
        hide: () => { Object.defineProperty(document, 'visibilityState', { value:'hidden', configurable:true }); document.dispatchEvent(new window.Event('visibilitychange')); } };
}

test('nothing is read or requested on mount/untrusted gestures; trusted prepare and separate trusted download only', async () => {
    const f = fixture(async () => state());
    assert.equal(f.downloadButton.disabled, true); assert.equal(f.calls.length, 0);
    f.download(); await f.prepare({isTrusted:false}); await f.prepare({});
    assert.equal(f.calls.length, 0); assert.equal(f.requests.length, 0);
    await f.prepare();
    assert.deepEqual(f.calls, [[...SAVED_LINKS_KEYS]]);
    assert.match(f.notice(), /Prepared 2 Favorite links, 1 Archive link, and 1 saved Split View/);
    assert.match(f.notice(), /point-in-time inventory/); assert.match(f.notice(), /Nothing has been downloaded yet/); assert.equal(f.requests.length, 0);
    assert.equal(f.downloadButton.disabled, false);
    f.download({isTrusted:false}); assert.equal(f.requests.length, 0);
    f.download(); f.download();
    assert.equal(f.requests.length, 1); assert.equal(f.blobs.length, 1);
    assert.match(f.requests[0].filename, /^arcify-saved-links-\d{4}-\d{2}-\d{2}\.json$/);
    assert.equal(f.blobs[0].type, 'application/json'); assert.equal(await f.blobs[0].text(), prepareSavedLinksInventory(state()).json);
    assert.equal(f.downloadButton.disabled, true); assert.match(f.notice(), /download requested/);
    assert.equal(f.document.querySelectorAll('a').length, 0);
    await pause(5); assert.deepEqual(f.revoked, ['blob:synthetic-local']); f.dispose();
});

test('show omitted count and clear prepared snapshot when exact local list changes, not other storage', async () => {
    const raw = state(); raw.archivedTabs.push({name:'Unsupported',url:'chrome://newtab/'});
    const f = fixture(async () => raw); await f.prepare(); assert.match(f.notice(), /1 unsupported or unreadable entry omitted/);
    f.change({ spaces:{} }); f.change({archivedTabs:{}},'sync'); assert.equal(f.downloadButton.disabled,false);
    f.change({archivedTabs:{}}); assert.equal(f.downloadButton.disabled,true);
    f.download(); assert.equal(f.requests.length,0); assert.match(f.notice(),/changed/);
    await f.prepare(); f.hide(); f.download(); assert.equal(f.requests.length,0); assert.equal(f.downloadButton.disabled,true); f.dispose();
});

test('late reads cannot replace invalidated or timed-out snapshot; no auto retry or leaked error text', async () => {
    let resolve;
    const f = fixture(() => new Promise(r => { resolve=r; }));
    let pending = f.prepare(); assert.equal(f.prepareButton.disabled,true);
    f.change({persistentFavorites:{}}); resolve(state()); await pending;
    assert.equal(f.downloadButton.disabled,true); assert.match(f.notice(),/changed/);
    pending = f.prepare(); await pause(40); resolve(state()); await pending;
    assert.equal(f.downloadButton.disabled,true); assert.match(f.notice(),/could not be read in time/);
    assert.equal(f.calls.length,2); f.dispose();
    const bad=fixture(async()=>{throw new Error('private-url')}); await bad.prepare();
    assert.match(bad.notice(),/could not be prepared safely/); assert(!bad.notice().includes('private-url')); bad.dispose();
});

test('private context cannot read/export; failed download remains explicit and never retries', async () => {
    for (const context of [{inIncognitoContext:true}, {}, null, {inIncognitoContext:'false'}]) {
        const priv=fixture(async()=>state(),{context}); await priv.prepare();priv.download();
        assert.equal(priv.calls.length,0); assert.equal(priv.requests.length,0); assert.equal(priv.prepareButton.disabled,true); priv.dispose();
    }
    const missingWatcher=fixture(async()=>state(),{observeChanges:false}); await missingWatcher.prepare();missingWatcher.download();
    assert.equal(missingWatcher.calls.length,0); assert.equal(missingWatcher.requests.length,0); assert.equal(missingWatcher.prepareButton.disabled,true); missingWatcher.dispose();
    const failure=fixture(async()=>state(),{rejectDownload:true}); await failure.prepare();failure.download();failure.download();
    assert.equal(failure.blobs.length,1); assert.equal(failure.requests.length,0); assert.match(failure.notice(),/could not be requested/); assert(!failure.notice().includes('Private details')); failure.dispose();
});

test('real Options source mounts the inventory with accessible, initially disabled download control and no new permission', () => {
    const html=readFileSync(new URL('../../options.html',import.meta.url),'utf8');
    const { document } = parseHTML(html);
    for (const id of ['saved-links-prepare','saved-links-download']) {
        const button=document.getElementById(id); assert(button); assert.equal(button.getAttribute('type'),'button');
        assert.equal(button.getAttribute('aria-describedby'),'saved-links-description');
    }
    assert(document.getElementById('saved-links-download').hasAttribute('disabled'));
    assert.equal(document.getElementById('saved-links-notice').getAttribute('role'),'status');
    assert.match(document.getElementById('saved-links-description').textContent,/not a restorable backup/);
    const options=readFileSync(new URL('../../options.js',import.meta.url),'utf8');
    assert.match(options,/mountSavedLinksInventory\(document, chrome\)/);
    const manifest=JSON.parse(readFileSync(new URL('../../manifest.json',import.meta.url),'utf8'));
    assert(!manifest.permissions.includes('downloads'));
});
