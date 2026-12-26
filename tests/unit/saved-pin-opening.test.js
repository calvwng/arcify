import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

const url = 'https://saved.invalid/item';
const native = (id, patch) => ({ id, windowId: 10, active: false, incognito: false, pinned: false, title: 'Page ' + id, url, ...patch });
const binding = (bookmarkId = 'pin') => ({ bookmarkId, pinnedUrl: url });
const mark = id => ({ id, parentId: 'folder', title: id, url });

async function run({ saved = [], bindings = {}, marks = ['pin'], open = {} } = {}) {
    const workerData = {
        tabs: [native(1, { active: true }), ...saved],
        bookmarks: [{ id: 'root', title: 'Arcify' }, { id: 'folder', title: 'Work', parentId: 'root' }, ...marks.map(mark)],
        local: { tabGroupImportDismissed: true, pinnedTabStatesById: bindings,
            spaces: [{ id: 'work', name: 'Work', color: 'blue', bookmarkFolderId: 'folder',
                spaceBookmarks: saved.map(tab => tab.id), temporaryTabs: [1] }] },
        session: { activeSpaces: { 10: 'work' }, spaceSession: true },
        open: open && { id: 'pin', ...open }
    };
    if (open?.collapsed) {
        workerData.bookmarks.push({ id:'nested', parentId:'folder', title:'Nested' });
        workerData.bookmarks.find(node => node.id === 'pin').parentId = 'nested';
        workerData.local['folderCollapsed:nested'] = true;
    }
    const worker = new Worker(new URL('../fixtures/sidebar-pin-initialization.mjs', import.meta.url), { workerData });
    try {
        const result = await new Promise((resolve, reject) => {
            worker.once('message', resolve);
            worker.once('error', reject);
            worker.once('exit', code => reject(Error('No sidebar result, worker exit ' + code)));
        });
        assert.deepEqual(result.bookmarkWrites, []);
        assert.deepEqual(result.warnings, []);
        assert.equal(result.tabs[0].url, url);
        assert.deepEqual(result.tabs.slice(1, 1 + saved.length), saved.map(tab => {
            if (open?.favicon && tab.id === open.liveTabId) {
                if (open.favicon === 'return') return {...tab,active:true,url};
                if (open.favicon === 'query only') return {...tab,active:true};
                return tab;
            }
            if (tab.id === open?.movedTabId || open?.stale === 'detached during get') return { ...tab, windowId:20 };
            if (open?.duringUpdate === 'newer Today') return tab;
            if (open?.duringUpdate === 'newer pin') return { ...tab, active:tab.id === 3 };
            if (tab.id === open?.liveTabId && !open.stale) return { ...tab, active:true,
                ...(open.duringUpdate === 'detach' ? { windowId:20 } : {}) };
            return tab;
        }));
        return result;
    } finally { await worker.terminate(); }
}

test('closed pin reuses an exact newly bound navigated document despite stale sidebar membership', async () => {
    const result = await run({ open: { afterRender: {
        tabs: [native(2, { url: 'https://working.invalid/unsaved' })], pins: [2], bindings: { 2: binding() }
    } } });
    assert.deepEqual(result.actions.filter(([kind]) => kind !== 'window'), [['update', 2, { active: true }]]);
    assert.equal(result.tabs[1].url, 'https://working.invalid/unsaved');
    assert.equal(result.rows.find(row => row.bookmarkId === 'pin').tabId, 2);
    assert.deepEqual(result.local.pinnedTabStatesById, { 2: binding() });
});

test('zero saved candidates opens once even on rapid clicks, leaving a Today URL twin independent', async () => {
    const result = await run({ open: { twice: true } });
    assert.deepEqual(result.actions, [['create', { url, active: true, windowId: 10 }]]);
    assert.deepEqual(result.local.pinnedTabStatesById, { 701: binding() });
    assert.deepEqual(result.local.spaces[0].temporaryTabs, [1]);
});

test('the other exact bookmark may share an address without authorizing reuse', async () => {
    const result = await run({ marks: ['pin', 'twin'], saved: [native(2)], bindings: { 2: binding('twin') } });
    assert.deepEqual(result.actions, [['create', { url, active: true, windowId: 10 }]]);
    assert.deepEqual(result.local.pinnedTabStatesById, { 2: binding('twin'), 701: binding() });
});

for (const [name, saved, marks] of [
    ['one unresolved member and two saved identities', [native(2)], ['pin','twin']],
    ['two unresolved members', [native(2), native(3)], ['pin']],
    ['competing pending URL', [native(2), native(3, { url: 'about:blank', pendingUrl: url })], ['pin']],
    ['pending only', [native(2, { url: '', pendingUrl: url })], ['pin']]
]) test('opening refuses to guess or duplicate ' + name, async () => {
    const result = await run({ saved, marks });
    assert.deepEqual(result.actions, []);
    assert.deepEqual(result.local.pinnedTabStatesById, {});
    assert.equal(result.unresolved, saved.length);
    assert.match(result.status, /saved.*tab|tab.*saved/i);
});

for (const runtime of [false, true]) test('missing bookmark identity cannot open by URL via ' + (runtime ? 'message' : 'row'), async () => {
    const result = await run({ open: { omitId: true, runtime } });
    assert.deepEqual(result.actions, []);
    assert.match(result.status, /pin|bookmark/i);
});

test('changed bookmark URL cannot be opened from a stale row', async () => {
    const result = await run({ open: { afterRender: { tabs: [], pins: [], bindings: {}, change: { url: url + '/new' } } } });
    assert.deepEqual(result.actions, []);
    assert.match(result.status, /changed|refresh/i);
});

test('several exact live copies cannot be selected in query order from a stale row', async () => {
    const result = await run({ open: { afterRender: { tabs: [native(3), native(2)], pins: [2,3], bindings: { 2: binding(), 3: binding() } } } });
    assert.deepEqual(result.actions, []);
    assert.deepEqual(result.local.pinnedTabStatesById, { 2: binding(), 3: binding() });
    assert.match(result.status, /multiple|several|more than one/i);
});

test('Today membership with stale metadata does not replace a closed bookmark during rendering', async () => {
    const result = await run({ bindings: { 1: binding() }, open: null });
    assert.equal(result.rows.find(row => row.bookmarkId === 'pin').tabId, null);
    assert.equal(result.rows.find(row => row.tabId === 1).bookmarkId, null);
    assert.deepEqual(result.local.spaces[0].temporaryTabs, [1]);
});

test('a newly ambiguous binding or native change cancels the opening and releases its observers', async () => {
    const { withSavedPinOpen } = await import('../../saved-pin-open.js');
    const event = () => {
        const listeners = new Set();
        return { listeners, addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
            emit: (...args) => listeners.forEach(fn => fn(...args)) };
    };
    for (const kind of ['binding', 'membership', 'pending', 'replaced', 'bookmark', 'space']) {
        const storage = event(), updated = event(), replaced = event(), moved = event();
        globalThis.chrome = { storage: { onChanged: storage }, tabs: { onUpdated: updated, onReplaced: replaced }, bookmarks: { onMoved: moved } };
        await assert.rejects(withSavedPinOpen(10, 'pin', async check => {
            check();
            if (kind === 'binding') storage.emit({ pinnedTabStatesById: {} }, 'local');
            if (kind === 'membership') storage.emit({ spaces: { newValue: [{ id: 'space', spaceBookmarks: [2] }] } }, 'local');
            if (kind === 'pending') updated.emit(2, { pendingUrl: url }, { windowId: 10 });
            if (kind === 'replaced') replaced.emit(2, 2);
            if (kind === 'bookmark') moved.emit('pin', { parentId: 'away' });
            if (kind === 'space') storage.emit({ activeSpaces: { newValue: { 10: 'away' } } }, 'session');
            check();
        }), /changed/);
        for (const source of [storage, updated, replaced, moved]) assert.equal(source.listeners.size, 0);
    }
});

test('overlapping panel and worker requests for one identity cannot both create or block the worker queue', async () => {
    const { withSavedPinOpen } = await import('../../saved-pin-open.js');
    globalThis.chrome = { storage: {}, tabs: {}, bookmarks: {} };
    const held = new Set();
    const locks = { async request(key, options, operation) {
        assert.deepEqual(options, { ifAvailable: true });
        if (held.has(key)) return operation(null);
        held.add(key);
        try { return await operation({}); } finally { held.delete(key); }
    } };
    await withSavedPinOpen(10, 'pin', async check => {
        await assert.rejects(withSavedPinOpen(10, 'pin', () => assert.fail('second create'), locks), /already opening/);
        await withSavedPinOpen(10, 'other', otherCheck => otherCheck(), locks);
        await withSavedPinOpen(11, 'pin', otherCheck => otherCheck(), locks);
        check();
    }, locks);
    assert.equal(held.size, 0);
});

test('startup preserves a navigated saved member with a prior saved URL but no bookmark identity', async () => {
    const result = await run({ saved: [native(2, { url: 'https://working.invalid/unsaved' })], bindings: { 2: { pinnedUrl: url } } });
    assert.deepEqual(result.actions, []);
    assert.deepEqual(result.local.spaces[0].spaceBookmarks, [2]);
    assert.deepEqual(result.local.pinnedTabStatesById, { 2: { pinnedUrl: url } });
    assert.equal(result.unresolved, 1);
});

test('a rendered live pin that moved to another window cannot be recreated or activated here', async () => {
    const result = await run({ saved: [native(2)], bindings: { 2: binding() }, open: { movedTabId: 2 } });
    assert.deepEqual(result.actions, []);
    assert.deepEqual(result.local.pinnedTabStatesById, { 2: binding() });
});

test('without Web Locks a known exact document still wins over a pending rival and repeated clicks', async () => {
    const result = await run({ open: { missingLocks: true, twice: true, afterRender: {
        tabs: [native(2, { url: 'https://working.invalid/document' }), native(3, { url: '', pendingUrl: url })],
        pins: [2, 3], bindings: { 2: binding() }
    } } });
    assert.deepEqual(result.actions.filter(([kind]) => kind !== 'window'), [['update', 2, { active: true }]]);
    assert.deepEqual(result.local.pinnedTabStatesById, { 2: binding() });
});

test('a rejected browser lock never falls through to the opening operation', async () => {
    const { withSavedPinOpen } = await import('../../saved-pin-open.js');
    const locks = { request: async () => { throw new Error('unavailable'); } };
    await assert.rejects(withSavedPinOpen(10, 'pin', () => assert.fail('creation'), locks), /unavailable/);
});

for (const competing of ['committed', 'pending']) {
    test('a stale-ID ' + competing + ' URL rival cannot supply a duplicate legacy identity to the real opener', async () => {
        const other = competing === 'committed' ? { url: url + '?copy=2' }
            : { url: 'https://other.invalid/', pendingUrl: url + '?copy=2' };
        const result = await run({ saved: [native(2), native(3, other)],
            bindings: { 3: { bookmarkId: 'gone', pinnedUrl: 'https://old.invalid/' } } });
        assert.deepEqual(result.actions, []);
        assert.equal(result.unresolved, 1);
        assert.deepEqual(result.local.spaces[0].spaceBookmarks, [2]);
        assert.deepEqual(result.local.spaces[0].temporaryTabs, [1, 3]);
        assert.equal(result.local.pinnedTabStatesById[2], undefined);
        assert.equal(result.local.pinnedTabStatesById[3], undefined);
        assert.match(result.status, /saved.*tab|tab.*saved/i);
    });
}

for (const key of ['url', 'pendingUrl', 'pinnedUrl']) {
    test('a newly stale bookmark ID cannot excuse a competing ' + key + ' after render', async () => {
        const tab = native(2, { url: 'https://elsewhere.invalid/' });
        const state = { bookmarkId: 'removed', pinnedUrl: 'https://old.invalid/' };
        if (key === 'pinnedUrl') state.pinnedUrl = url;
        else tab[key] = url;
        const result = await run({ open: { afterRender: { tabs:[tab], pins:[2], bindings:{ 2:state } } } });
        assert.deepEqual(result.actions, []);
        assert.deepEqual(result.local.pinnedTabStatesById, { 2:state });
    });
}

test('a foreign live pin stays independent and a local exact copy takes precedence', async () => {
    const foreign = native(2, { windowId: 20 });
    const local = native(3, { url: 'https://working.invalid/draft' });
    const other = await run({ open: { afterRender: { tabs:[foreign], pins:[2], bindings:{ 2:binding() } } } });
    assert.deepEqual(other.actions, [['create', { url, active:true, windowId:10 }]]);
    assert.deepEqual(other.local.pinnedTabStatesById[2], binding());
    const both = await run({ open: { afterRender: { tabs:[foreign, local], pins:[2,3], bindings:{ 2:binding(), 3:binding() } } } });
    assert.deepEqual(both.actions, [['update',3,{ active:true }],['window',10,{ focused:true }]]);
});

for (const stale of ['hidden', 'other Space', 'detached', 'tab ID', 'bookmark ID', 'binding', 'ownership', 'session', 'newer activation', 'early focus loss', 'detached during get']) {
    test('a stale live pin cannot authorize focus or creation after ' + stale, async () => {
        const result = await run({ saved:[native(2)], bindings:{ 2:binding() }, marks:['pin','twin'],
            open:{ liveTabId:2, stale } });
        assert.deepEqual(result.actions, []);
    });
}

test('a hidden closed row cannot authorize creation', async () => {
    const result = await run({ open:{ stale:'hidden closed' } });
    assert.deepEqual(result.actions, []);
});

for (const foreignActivation of [false, true]) test('direct live pin focus preserves the exact navigated document, foreign activation ' + foreignActivation, async () => {
    const result = await run({ saved:[native(2, { url:'https://draft.invalid/work' })], bindings:{ 2:binding() },
        open:{ liveTabId:2, foreignActivation } });
    assert.deepEqual(result.actions, [['update',2,{ active:true }],['window',10,{ focused:true }]]);
    assert.equal(result.tabs[1].url, 'https://draft.invalid/work');
});

for (const removed of [false, true]) test('Favorite refresh during saved focus, clicked row removed externally = ' + removed, async () => {
    const result = await run({
        saved: [native(2), native(3, { windowId: 20, active: true }), native(4)],
        bindings: { 2: binding(), 3: binding(), 4: binding('twin') }, marks: ['pin', 'twin'],
        open: { liveTabId: 2, favoriteRefresh: true, stale: removed ? 'removed during refresh' : undefined }
    });
    assert.deepEqual(result.actions, removed ? [] : [['update', 2, { active: true }], ['window', 10, { focused: true }]]);
    assert.deepEqual(result.focusRefresh, { connectedDuringRead: true, replacedAfterClick: true });
    assert.equal(result.tabs.find(tab => tab.id === 3).active, true);
    assert.equal(result.tabs.find(tab => tab.id === 99).active, false);
    assert.equal(result.rows.find(row => row.bookmarkId === 'pin').tabId, 2);
});

test('a newer minus gesture cancels a pending live activation even if the close is refused', async () => {
    const result = await run({ saved:[native(2)], bindings:{ 2:binding() },
        open:{ liveTabId:2, stale:'close while opening' } });
    assert.deepEqual(result.actions, [['close', 2]]);
    assert.match(result.status, /already moved/);
});


for (const duringUpdate of ['newer minus', 'detach', 'panel moved', 'rebound', 'session switch',
    'own activation', 'foreign activation', 'newer activation']) {
    test('sidebar window focus after live pin update checks ' + duringUpdate, async () => {
        const result = await run({ saved:[native(2)], bindings:{ 2:binding() }, marks:['pin','twin'],
            open:{ liveTabId:2, duringUpdate } });
        const expected = [['update',2,{ active:true }]];
        if (duringUpdate === 'newer minus') expected.push(['close',2]);
        if (duringUpdate === 'own activation' || duringUpdate === 'foreign activation') expected.push(['window',10,{ focused:true }]);
        assert.deepEqual(result.actions, expected);
    });
}

test('a newer pin click owns the only sidebar window focus', async () => {
    const result = await run({ saved:[native(2),native(3)], bindings:{ 2:binding(), 3:binding('twin') },
        marks:['pin','twin'], open:{ liveTabId:2, duringUpdate:'newer pin' } });
    assert.deepEqual(result.actions, [
        ['update',2,{ active:true }], ['update',3,{ active:true }], ['window',10,{ focused:true }]
    ]);
});

test('an exact runtime activation may project its live row out of a collapsed folder', async () => {
    const result = await run({ saved:[native(2)], bindings:{ 2:binding() },
        open:{ runtime:true, liveTabId:2, duringUpdate:'own activation', collapsed:true } });
    assert.deepEqual(result.actions, [['update',2,{ active:true }], ['window',10,{ focused:true }]]);
    assert.equal(result.projected, true);
});

for (const duringUpdate of ['session recovery','protected Favorite','session reset','window closed','foreign recovery']) {
    test('sidebar protects window focus during ' + duringUpdate, async () => {
        const result = await run({ saved:[native(2)], bindings:{ 2:binding() }, open:{ liveTabId:2, duringUpdate } });
        const expected = [['update',2,{ active:true }]];
        if (duringUpdate === 'foreign recovery') expected.push(['window',10,{ focused:true }]);
        assert.deepEqual(result.actions, expected);
        if (duringUpdate !== 'foreign recovery') assert.match(result.status, /activated|may be active/i);
    });
}


test('a newer Today click supersedes a pending live pin window focus before native activation arrives', async () => {
    const result = await run({ saved:[native(2)], bindings:{ 2:binding() }, open:{ liveTabId:2, duringUpdate:'newer Today' } });
    assert.deepEqual(result.actions, [
        ['update',2,{ active:true }], ['update',1,{ active:true }], ['window',10,{ focused:true }]
    ]);
});

for (const state of ['pruned', 'refused', 'other pin', 'other window']) {
    test('explicit sidebar open after a replacement with ' + state + ' evidence', async () => {
        const result = await run({ marks:['pin','twin'], open:{
            replacementHold:{ windowId:state === 'other window' ? 20 : 10, spaceId:'work',
                bookmarkId:state === 'other pin' ? 'twin' : 'pin' },
            afterRender:{ tabs:[native(40,{ url:'https://working.invalid/unsaved' })],
                pins:state === 'refused' ? [40] : [], bindings:state === 'refused' ? { 4:binding() } : {} }
        } });
        if (state.startsWith('other')) assert.deepEqual(result.actions, [['create', { url, active:true, windowId:10 }]]);
        else {
            assert.deepEqual(result.actions, []);
            assert.match(result.status, /replaced/i);
        }
        assert.equal(result.tabs[1].url, 'https://working.invalid/unsaved');
    });
}
test('only a sidebar open tolerates an unrelated empty Space alongside unchanged identities', async () => {
    const { withSavedPinOpen } = await import('../../saved-pin-open.js');
    const { observeStartupPinInputs } = await import('../../startup-saved-pin-bindings.js');
    const listeners = new Set();
    globalThis.chrome = { storage: { onChanged: {
        addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn)
    } } };
    const oldValue = [{ id:'a', bookmarkFolderId:'one', spaceBookmarks:[2], temporaryTabs:[3] }];
    const unrelated = { id:'b', bookmarkFolderId:'two', spaceBookmarks:[], temporaryTabs:[] };
    const added = [...oldValue, unrelated];
    const change = (newValue, before = oldValue) => {
        for (const notify of listeners) notify({ spaces:{ oldValue:before, newValue } }, 'local');
    };
    const startup = observeStartupPinInputs(10);
    try {
        await withSavedPinOpen(10, 'pin', async check => { change(added); check(); }, null, oldValue);
        assert.throws(() => startup.check(), /changed/);
    } finally { startup.stop(); }
    assert.equal(listeners.size, 0);
    await assert.rejects(withSavedPinOpen(10, 'pin', async check => { change(added); check(); }, null), /changed/);
    for (const delta of [{ id:'a' }, { bookmarkFolderId:'one' }, { id:'' }, { bookmarkFolderId:'' },
        { spaceBookmarks:[2] }, { temporaryTabs:[4] }, { temporaryTabs:null }]) {
        await assert.rejects(withSavedPinOpen(10, 'pin', async check => {
            change([...oldValue, { ...unrelated, ...delta }]); check();
        }, null, oldValue), /changed/);
    }
    for (const delta of [{ id:'other' }, { bookmarkFolderId:'other' }, { spaceBookmarks:[5] }, { temporaryTabs:[] }]) {
        const changed = [{ ...oldValue[0], ...delta }];
        await assert.rejects(withSavedPinOpen(10, 'pin', async check => {
            change([...changed, unrelated]); change(added); check();
        }, null, oldValue), /changed/);
        await assert.rejects(withSavedPinOpen(10, 'pin', async check => {
            change(added, changed); check();
        }, null, oldValue), /changed/);
    }
    assert.equal(listeners.size, 0);
});

for (const [mode, stale, currentUrl] of [
    ['return', null, 'https://draft.invalid/edit'],
    ['query only', null, url+'?draft=2#here'],
    ['saved URL edited', 'edited saved address', 'https://draft.invalid/edit'],
    ['saved URL changed away and back', 'address away and back', 'https://draft.invalid/edit'],
    ['rebound', 'binding', 'https://draft.invalid/edit'],
    ['Space changed', 'session', 'https://draft.invalid/edit']
]) test('the pinned favicon respects the exact live document and saved address: '+mode, async()=>{
    const saved = [native(2,{url:currentUrl}),native(3,{url:currentUrl})];
    const result = await run({saved,bindings:{2:binding(),3:binding('twin')},marks:['pin','twin'],
        open:{liveTabId:2,favicon:mode,stale}});
    const expected = mode === 'return' ? [['update',2,{url,active:true}]] :
        mode === 'query only' ? [['update',2,{active:true}],['window',10,{focused:true}]] : [];
    assert.deepEqual(result.actions,expected);
    assert.deepEqual(result.tabs.map(tab=>tab.id),[1,2,3]);
    assert.equal(result.tabs[2].url,currentUrl);
});
