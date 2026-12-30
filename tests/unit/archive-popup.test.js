import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { readFileSync } from 'node:fs';
import { Utils } from '../../utils.js';

globalThis.document = parseHTML('<html><body></body></html>').document;
const { showArchivedTabsPopup } = await import('../../domManager.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
const entry = (id, spaceId = 's') => ({ entryId: id, name: '<b>Archived</b>', url: 'https://same.test/', archivedAt: 12, spaceId });
function fixture() {
    const { document, window } = parseHTML('<html><body><div data-space-id="s"><div class="archived-tabs-popup"><div class="no-archived-tabs-message"></div><div class="archived-tabs-list"></div></div></div></body></html>');
    globalThis.document = document;
    globalThis.chrome = { windows: { getCurrent: async () => ({ id: 10 }) }, runtime: { getURL: path => `chrome-extension://arcify/${path}` } };
    const requests = [], hooks = {}; let views = 0;
    Utils.getSettings = async () => ({ autoArchiveEnabled: false, autoArchiveIdleMinutes: 60 });
    Utils.getArchiveView = async windowId => { assert.equal(windowId, 10); views++;
        return { context: { windowId, sourceTabId: views, sourceUrl: `https://source${views}.test/`, spaceId: 's', bookmarkFolderId: 'folder' },
            entries: hooks.entries || [{ entry: entry('one'), bookmarkFolderId: 'folder' }, { entry: entry('two', 'another-space'), bookmarkFolderId: 'another-folder' }] }; };
    Utils.restoreArchivedTab = async (...args) => { requests.push(args); return hooks.restore ? hooks.restore(...args) : { consumed: true }; };
    const click = node => node.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));
    return { document, window, requests, hooks, click, views: () => views, list: () => document.querySelector('.archived-tabs-list'),
        message: () => document.querySelector('.no-archived-tabs-message') };
}

test('global archive popup preserves same-URL rows across Spaces and renders names as text', async () => {
    const f = fixture(); await showArchivedTabsPopup('s');
    assert.equal(f.list().children.length, 2); assert.equal(f.list().querySelector('b'), null);
    assert.deepEqual([...f.list().children].map(node => node.dataset.archiveEntryId), ['one', 'two']);
    assert.equal(f.list().children[0].querySelector('.tab-title-display').textContent, '<b>Archived</b>');
});
test('identical archived titles show original Spaces; button activation restores only the selected exact entry', async () => {
    const f = fixture();
    const spaces = [{ id: 's', bookmarkFolderId: 'folder', name: 'Personal' },
        { id: 'another-space', bookmarkFolderId: 'another-folder', name: '<b>Work</b>' }];
    await showArchivedTabsPopup('s', () => spaces);
    const [personal, work] = f.list().children;
    assert.equal(personal.querySelector('.archive-space-label').textContent, 'Original Space: Personal');
    assert.equal(work.querySelector('.archive-space-label').textContent, 'Original Space: <b>Work</b>');
    assert.equal(f.list().querySelector('b'), null);
    assert.equal(work.querySelector('button').getAttribute('aria-label'), 'Restore <b>Archived</b> to <b>Work</b>');
    // A native button click also represents the browser's Enter/Space activation.
    f.click(work.querySelector('button')); await tick();
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.requests[0][0], entry('two', 'another-space'));
    assert.equal(f.requests[0][1].bookmarkFolderId, 'another-folder');
    assert.equal(f.list().children.length, 1);
    assert.equal(f.list().children[0].dataset.archiveEntryId, 'one');
});
test('reopening the popup uses the current Space name without altering archived records', async () => {
    const f = fixture(), work = { id: 'another-space', bookmarkFolderId: 'another-folder', name: 'Work' };
    await showArchivedTabsPopup('s', () => [work]);
    assert.equal(f.list().children[1].querySelector('.archive-space-label').textContent, 'Original Space: Work');
    work.name = 'Design';
    await showArchivedTabsPopup('s', () => [work]);
    assert.equal(f.list().children[1].querySelector('.archive-space-label').textContent, 'Original Space: Design');
    assert.equal(f.requests.length, 0);
});
test('missing, mismatched, ambiguous and unnamed original Spaces are not guessed from the active Space', async () => {
    for (const spaces of [
        [], null, [{ id: 'another-space', bookmarkFolderId: 'folder', name: 'Wrong folder' }],
        [{ id: 'another-space', bookmarkFolderId: 'another-folder', name: 'First' }, { id: 'another-space', bookmarkFolderId: 'other', name: 'Second' }],
        [{ id: 'another-space', bookmarkFolderId: 'another-folder', name: 'First' }, { id: 'other', bookmarkFolderId: 'another-folder', name: 'Second' }],
        [{ id: 'another-space', bookmarkFolderId: 'another-folder', name: 'First' }, { bookmarkFolderId: 'another-folder' }],
        [{ id: 'another-space', bookmarkFolderId: 'another-folder', name: '   ' }],
    ]) {
        const f = fixture(); await showArchivedTabsPopup('s', () => spaces);
        const row = f.list().children[1];
        assert.equal(row.querySelector('.archive-space-label').textContent, 'Original Space: unknown');
        assert.equal(row.querySelector('button').getAttribute('aria-label'), 'Restore <b>Archived</b> (original Space unknown)');
        assert.equal(row.dataset.archiveEntryId, 'two');
        assert.equal(f.requests.length, 0);
    }
});
test('pending reopen keeps exact row visible and suppresses double clicks until confirmation', async () => {
    const f = fixture(); let resolve; f.hooks.restore = () => new Promise(done => { resolve = done; });
    await showArchivedTabsPopup('s'); const row = f.list().children[0];
    f.click(row); f.click(row); await tick();
    assert.equal(f.requests.length, 1); assert.equal(f.list().children.length, 2); assert.equal(row.querySelector('button').disabled, true);
    const [expected, context] = f.requests[0]; assert.equal(expected.entryId, 'one'); assert.equal(context.windowId, 10); assert.equal(context.bookmarkFolderId, 'folder'); assert.equal(context.context.sourceTabId, 1);
    resolve({ consumed: true }); await tick(); assert.equal(f.list().children.length, 1); assert.equal(f.list().children[0].dataset.archiveEntryId, 'two');
});
test('reopen refusal or unknown result leaves row and displays explanatory error', async () => {
    for (const unknown of [false, true]) {
        const f = fixture(); f.hooks.restore = async () => { if (unknown) return { consumed: false }; throw new Error('An earlier reopen is uncertain. No second tab was created.'); };
        await showArchivedTabsPopup('s'); const row = f.list().children[0]; f.click(row); await tick();
        assert.equal(f.list().children.length, 2); assert.equal(row.querySelector('button').disabled, false);
        assert.match(f.message().textContent, unknown ? /retained/ : /uncertain/);
    }
});
test('confirmed partial success removes only exact row and retains warning; subsequent row gets fresh source context', async () => {
    const f = fixture(); f.hooks.restore = async () => ({ consumed: true, status: 'partial', warning: 'Reopened; focus failed.' });
    await showArchivedTabsPopup('s'); f.click(f.list().children[0]); await tick();
    assert.equal(f.list().children.length, 1); assert.equal(f.message().textContent, 'Reopened; focus failed.'); assert.equal(f.views(), 2);
    f.click(f.list().children[0]); await tick();
    assert.equal(f.requests[1][0].entryId, 'two'); assert.equal(f.requests[1][1].context.sourceTabId, 2); assert.equal(f.requests[1][1].bookmarkFolderId, 'another-folder');
    assert.equal(f.list().children.length, 0); assert.equal(f.list().style.display, 'none');
});
test('detached rendered row cannot start another operation, and stale response cannot remove newly rendered twin', async () => {
    const f = fixture(); let resolve; f.hooks.restore = () => new Promise(done => { resolve = done; });
    await showArchivedTabsPopup('s'); const old = f.list().children[0]; f.click(old); await tick();
    await showArchivedTabsPopup('s'); f.click(old); assert.equal(f.requests.length, 1);
    resolve({ consumed: true }); await tick(); assert.equal(f.list().children.length, 2); assert.equal(f.list().children[0].dataset.archiveEntryId, 'one');
});
test('stale sidebar row fallback no longer chooses or reconstructs a first URL match', () => {
    const source = readFileSync(new URL('../../sidebar.js', import.meta.url), 'utf8');
    const start = source.indexOf('// A stale ordinary row'), end = source.indexOf('// Tab not found and not in archive', start), fallback = source.slice(start, end);
    assert.match(fallback, /Utils\.getArchiveView\(currentWindow\.id\)/); assert.match(fallback, /Open the archive and choose its entry/);
    assert.doesNotMatch(fallback, /restoreArchivedTab|chrome\.tabs\.create|chrome\.tabs\.update|pinnedTabState/);
});

const searchRows = () => [
    {entry:{...entry('one'),name:'Alpha report'},bookmarkFolderId:'folder'},
    {entry:{...entry('two','another-space'),name:'Alpha twin'},bookmarkFolderId:'another-folder'},
    {entry:{...entry('other'),name:'Different page',url:'https://different.test/'},bookmarkFolderId:'folder'}
];
function search(f,value,input=f.document.querySelector('.archive-search-input')){
    input.value=value;input.dispatchEvent(new f.window.Event('input',{bubbles:true,cancelable:true}));return input;
}
const visibleIds=f=>[...f.list().children].filter(row=>!row.hidden).map(row=>row.dataset.archiveEntryId);
const status=f=>f.document.querySelector('.archive-search-status');
test('local case-insensitive title/address terms filter existing exact rows without reads, writes, reorder or Enter restore',async()=>{
    const f=fixture();f.hooks.entries=searchRows();await showArchivedTabsPopup('s');
    const rows=[...f.list().children],input=f.document.querySelector('.archive-search-input');
    assert.equal(input.type,'search');assert.equal(input.disabled,false);assert.match(input.parentElement.textContent,/Search archived tabs/);
    assert.equal(status(f).getAttribute('role'),'status');assert.equal(status(f).textContent,'Showing 3 of 3 archived tabs.');
    search(f,'  ALPHA   same.test  ');assert.deepEqual(visibleIds(f),['one','two']);assert.equal(status(f).textContent,'Showing 2 of 3 archived tabs.');
    assert.deepEqual([...f.list().children],rows);
    search(f,'twin');assert.deepEqual(visibleIds(f),['two']);
    const enter=new f.window.Event('keydown',{bubbles:true,cancelable:true});Object.defineProperty(enter,'key',{value:'Enter'});input.dispatchEvent(enter);
    assert(enter.defaultPrevented);assert.deepEqual(f.requests,[]);assert.equal(f.views(),1);
    search(f,'no matches');assert.deepEqual(visibleIds(f),[]);assert.equal(status(f).textContent,'No matching archived tabs.');assert.equal(f.message().textContent,'');
    search(f,'');assert.deepEqual(visibleIds(f),['one','two','other']);assert.deepEqual([...f.list().children],rows);
    assert.deepEqual(f.requests,[]);assert.equal(f.views(),1);
});
test('hidden exact rows cannot restore; visible same-URL twin uses original exact receipt and result count is independent of warning',async()=>{
    const f=fixture();f.hooks.entries=searchRows();f.hooks.restore=async()=>({consumed:true,warning:'Reopened; focus warning.'});await showArchivedTabsPopup('s');
    const [one,two,other]=f.list().children;search(f,'twin');f.click(one);f.click(other.querySelector('.tab-restore'));await tick();
    assert.deepEqual(f.requests,[]);assert.equal(f.views(),1);
    f.click(two.querySelector('.tab-restore'));await tick();assert.equal(f.requests.length,1);assert.equal(f.requests[0][0].entryId,'two');
    assert.equal(f.requests[0][1].bookmarkFolderId,'another-folder');assert.equal(f.requests[0][1].context.sourceTabId,1);
    assert.deepEqual([...f.list().children],[one,other]);assert.equal(status(f).textContent,'No matching archived tabs.');
    assert.equal(f.message().textContent,'Reopened; focus warning.');
    search(f,'');assert.deepEqual(visibleIds(f),['one','other']);assert.equal(status(f).textContent,'Showing 2 of 2 archived tabs.');
    assert.equal(f.message().textContent,'Reopened; focus warning.');
});
test('filter changes while exact restore pending do not replay or remove another row; failed result retains warning and row',async()=>{
    const f=fixture();f.hooks.entries=searchRows();let resolve;f.hooks.restore=()=>new Promise(r=>{resolve=r;});
    await showArchivedTabsPopup('s');search(f,'twin');const row=f.list().children[1];f.click(row);await tick();
    search(f,'different');assert(row.hidden);f.click(row);assert.equal(f.requests.length,1);
    resolve({consumed:false});await tick();assert.equal(f.list().children.length,3);assert.match(f.message().textContent,/retained/);
    search(f,'twin');assert.deepEqual(visibleIds(f),['two']);assert.equal(row.querySelector('.tab-restore').disabled,false);assert.equal(f.requests.length,1);
});
test('reopening clears query, keeps exactly one search control, and detached old filters cannot affect new rows',async()=>{
    const f=fixture();f.hooks.entries=searchRows();await showArchivedTabsPopup('s');
    const old=search(f,'twin');assert.deepEqual(visibleIds(f),['two']);await showArchivedTabsPopup('s');
    const current=f.document.querySelector('.archive-search-input');assert.notEqual(current,old);assert.equal(current.value,'');
    assert.equal(f.document.querySelectorAll('.archive-search-input').length,1);assert.deepEqual(visibleIds(f),['one','two','other']);
    search(f,'no matches',old);assert.deepEqual(visibleIds(f),['one','two','other']);assert.equal(f.views(),2);assert.deepEqual(f.requests,[]);
});
test('empty archive is distinct from no matching rows; search is disabled and CSS guarantees hidden rows are absent from layout',async()=>{
    const f=fixture();f.hooks.entries=[];await showArchivedTabsPopup('s');assert(f.document.querySelector('.archive-search-input').disabled);
    assert.equal(f.message().textContent,'No archived tabs.');assert.equal(status(f).textContent,'');assert.equal(f.list().style.display,'none');
    const css=readFileSync(new URL('../../styles.css',import.meta.url),'utf8');
    assert.match(css,/\.archived-tabs-list \.archived-item\[hidden\] \{ display: none !important; \}/);
    assert.match(css,/\.archived-tabs-popup:not\(\.visible\) \.archive-search-controls \{ display: none; \}/);
});

test('copy button is separate from restore, hidden/unsupported rows cannot copy, and successful exact clipboard copy is only local',async()=>{
    const f=fixture();f.hooks.entries=[...searchRows(),{entry:{...entry('unsupported'),url:'chrome://settings/'},bookmarkFolderId:'folder'}];
    const copies=[],listeners=()=>({addListener(){},removeListener(){}});
    f.document.querySelector('[data-space-id="s"]').classList.add('space','active');
    const popup=f.document.querySelector('.archived-tabs-popup');popup.classList.add('visible');
    Object.defineProperties(f.document,{visibilityState:{value:'visible'},hidden:{value:false},hasFocus:{value:()=>true}});
    chrome.extension={inIncognitoContext:false};chrome.windows={getCurrent:async()=>({id:10,type:'normal',focused:true,incognito:false}),onFocusChanged:listeners(),onRemoved:listeners()};
    chrome.storage={onChanged:listeners(),local:{get:async key=>{assert.equal(key,'archivedTabs');return {archivedTabs:f.hooks.entries.map(record=>record.entry)};}}};
    // Node 20 lacks the global Navigator that newer Node versions expose.
    const previous=Object.getOwnPropertyDescriptor(globalThis,'navigator');
    Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:{writeText:async text=>copies.push(text)}}});
    const mockTrustedClick=node=>{const e=new f.window.Event('click',{bubbles:true,cancelable:true});Object.defineProperty(e,'isTrusted',{value:true});node.dispatchEvent(e);};
    try{
        await showArchivedTabsPopup('s');const [one,two,other,unsupported]=f.list().children;
        assert.equal(unsupported.querySelector('.tab-archive-copy'),null);assert.equal(two.querySelector('.tab-archive-copy').getAttribute('aria-label'),'Copy archived link for Alpha twin. Original Space: unknown');
        f.click(two.querySelector('.tab-archive-copy'));await tick();assert.deepEqual(copies,[]);assert.deepEqual(f.requests,[]);
        search(f,'twin');mockTrustedClick(one.querySelector('.tab-archive-copy'));await tick();assert.deepEqual(copies,[]);assert.deepEqual(f.requests,[]);
        mockTrustedClick(two.querySelector('.tab-archive-copy'));await tick();assert.deepEqual(copies,[entry('two').url]);assert.deepEqual(f.requests,[]);assert.equal(f.views(),1);
        assert.equal(f.document.querySelector('.archive-copy-status').textContent,'Copied archived link.');assert.equal(f.message().textContent,'');assert.deepEqual([...f.list().children],[one,two,other,unsupported]);
        popup.classList.remove('visible');mockTrustedClick(two.querySelector('.tab-archive-copy'));await tick();assert.equal(copies.length,1);assert.deepEqual(f.requests,[]);
        popup.classList.add('visible');await showArchivedTabsPopup('s');mockTrustedClick(two.querySelector('.tab-archive-copy'));await tick();assert.equal(copies.length,1);assert.deepEqual(f.requests,[]);
    }finally{if(previous)Object.defineProperty(globalThis,'navigator',previous);else delete globalThis.navigator;}
});

test('distinct valid Spaces with the same displayed name use their current switcher positions, never as restore identity', async () => {
    const f = fixture(), spaces = [
        { id: 's', bookmarkFolderId: 'folder', name: 'Work' },
        { id: 'third', bookmarkFolderId: 'third-folder', name: 'Personal' },
        { id: 'another-space', bookmarkFolderId: 'another-folder', name: ' Work ' }
    ];
    const labels = () => [...f.list().querySelectorAll('.archive-space-label')].map(el => el.textContent);
    await showArchivedTabsPopup('s', () => spaces);
    assert.deepEqual(labels(), ['Original Space #1: Work', 'Original Space #3: Work']);
    spaces.reverse();
    await showArchivedTabsPopup('s', () => spaces);
    assert.deepEqual(labels(), ['Original Space #3: Work', 'Original Space #1: Work']);
    const selected = f.list().children[1].querySelector('button');
    assert.equal(selected.getAttribute('aria-label'), 'Restore <b>Archived</b> to sidebar Space 1: Work');
    f.click(selected); await tick();
    assert.deepEqual(f.requests[0][0], entry('two', 'another-space'));
    assert.equal(f.requests[0][1].bookmarkFolderId, 'another-folder');
    assert.equal(f.list().children[0].dataset.archiveEntryId, 'one');
});


test('Archive copy buttons identify the exact saved address and original Space on keyboard focus', async () => {
    const f = fixture();
    const spaces = [
        { id: 's', bookmarkFolderId: 'folder', name: 'Work' },
        { id: 'another-space', bookmarkFolderId: 'another-folder', name: 'Work' }
    ];
    const address = 'https://same.test/?view=one#draft';
    const otherAddress = 'https://same.test/?view=two#draft';
    f.hooks.entries = [
        { entry: { ...entry('one'), url: address }, bookmarkFolderId: 'folder' },
        { entry: { ...entry('two', 'another-space'), url: address }, bookmarkFolderId: 'another-folder' },
        { entry: { ...entry('three'), url: otherAddress }, bookmarkFolderId: 'folder' },
        { entry: { ...entry('legacy', 'gone'), name: '', url: 'https://legacy.test/' }, bookmarkFolderId: null }
    ];
    const original = structuredClone(f.hooks.entries);
    const snapshot = () => [...f.list().querySelectorAll('.tab-archive-copy')].map(button => [
        button.getAttribute('aria-label'), button.getAttribute('aria-description')
    ]);
    await showArchivedTabsPopup('s', () => spaces);
    assert.deepEqual(snapshot(), [
        ['Copy archived link for <b>Archived</b>. Original Space #1: Work', address],
        ['Copy archived link for <b>Archived</b>. Original Space #2: Work', address],
        ['Copy archived link for <b>Archived</b>. Original Space #1: Work', otherAddress],
        ['Copy archived link for https://legacy.test/. Original Space: unknown', null]
    ]);
    assert.equal(f.list().querySelector('b'), null);
    spaces.reverse();
    await showArchivedTabsPopup('s', () => spaces);
    assert.match(snapshot()[0][0], /#2: Work$/);
    assert.match(snapshot()[1][0], /#1: Work$/);
    assert.deepEqual(f.hooks.entries, original);
    assert.deepEqual(f.requests, []);
});

// Original Space label is presentation only, not part of saved title/URL filtering.
test('known original Space names never alter title/address search or exact restore identity',async()=>{
    const f=fixture();f.hooks.entries=searchRows();const spaces=[{id:'s',bookmarkFolderId:'folder',name:'Research Space'},{id:'another-space',bookmarkFolderId:'another-folder',name:'Travel Space'}];
    await showArchivedTabsPopup('s',()=>spaces);const [one,two,other]=f.list().children;
    assert.equal(two.querySelector('.archive-space-label').textContent,'Original Space: Travel Space');
    search(f,'Travel Space');assert.deepEqual(visibleIds(f),[]);assert.deepEqual(f.requests,[]);
    search(f,'same.test');assert.deepEqual(visibleIds(f),['one','two']);assert.deepEqual([...f.list().children],[one,two,other]);
    search(f,'alpha twin');assert.deepEqual(visibleIds(f),['two']);f.click(two.querySelector('.tab-restore'));await tick();
    assert.equal(f.requests.length,1);assert.equal(f.requests[0][0].entryId,'two');assert.equal(f.requests[0][1].bookmarkFolderId,'another-folder');
    assert.equal(f.list().children[0],one);assert.equal(f.list().children[1],other);
});
