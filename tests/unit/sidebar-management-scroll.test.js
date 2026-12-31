import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSelectedTabs } from '../../selected-tab-close.js';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';
import { applySpacePatch } from '../../space-store.js';

// The real sidebar, Chrome listeners, close buttons and refresh coordinator are
// exercised together. Only Chrome persistence and DOM layout/focus are fakes.
const { window } = parseHTML(await readFile(new URL('../../sidebar.html', import.meta.url), 'utf8'));
const { document } = window;
const listeners = () => {
    const callbacks = new Set();
    return { addListener(callback) { callbacks.add(callback); }, removeListener(callback) { callbacks.delete(callback); },
        async emit(...args) { await Promise.all([...callbacks].map(callback => callback(...args))); } };
};
const onChanged = listeners(), onMessage = listeners();
let focused = document.body;
Object.defineProperty(document, 'activeElement', { get: () => focused });
window.HTMLElement.prototype.focus = function (options) { focused = this; this.focusOptions = options; };
window.HTMLElement.prototype.blur = function () { if (focused === this) focused = document.body; };
Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
    get() { return this.querySelector('option[selected]')?.value || ''; },
    set(value) { for (const option of this.querySelectorAll('option')) option.toggleAttribute('selected', option.value === value); }
});
function contentRows(content) { return [...(content?.querySelectorAll('.tab') || [])]; }
const scrollWrites = [], scrollWriteObservers = new Set();
Object.defineProperties(window.HTMLElement.prototype, {
    scrollHeight: { get() { return contentRows(this).length * 30; } },
    clientHeight: { get() { return 210; } },
    scrollTop: {
        get() { return Math.min(this._scrollTop || 0, Math.max(0, this.scrollHeight - this.clientHeight)); },
        set(value) {
            const before = this.scrollTop;
            this._scrollTop = Math.max(0, Math.min(value, Math.max(0, this.scrollHeight - this.clientHeight)));
            if (this.matches('.space.active .space-content')) {
                scrollWrites.push(this._scrollTop);
                for (const observe of scrollWriteObservers) observe(this,before,this.scrollTop);
            }
        }
    }
});

window.HTMLElement.prototype.getBoundingClientRect = function () {
    const content = this.closest('.space-content');
    const top = this.classList.contains('tab') ? contentRows(content).indexOf(this) * 30 - content.scrollTop : 0;
    const height = this.classList.contains('space-content') ? 210 : 30;
    return { top, bottom: top + height, left: 0, right: 300, height, width: 300 };
};
const tabs = [
    { id: 1, windowId: 10, active: true, pinned: false, title: 'Active bookmark', url: 'https://bookmark-0.test/' },
    { id: 2, windowId: 10, active: false, pinned: false, title: 'Inactive live bookmark', url: 'https://bookmark-30.test/' },
    { id: 3, windowId: 10, active: false, pinned: false, title: 'Temporary', url: 'https://temporary.test/' }
];
let storedSpaces = [{ id: 'alpha', name: 'Alpha', color: 'blue', icon: null, bookmarkFolderId: 'p', spaceBookmarks: [1, 2], temporaryTabs: [3] }];
const bookmarks = Array.from({ length: 40 }, (_, index) => ({ id: `b${index}`, parentId: 'p', title: `Bookmark ${index}`, url: `https://bookmark-${index}.test/` }));
const folders = [{ id: 'root', title: 'Arcify' }, { id: 'p', title: 'Alpha', parentId: 'root' }];
const local = { spaces: storedSpaces, tabGroupImportDismissed: true,
    pinnedTabStatesById: { 1: { bookmarkId: 'b0', pinnedUrl: tabs[0].url }, 2: { bookmarkId: 'b30', pinnedUrl: tabs[1].url } } };
// Match SpaceStore.persist() for a settled session. A missing recovery list must veto live pin closes.
const session = { spaceSession: true, spaceRecoveryCandidates: [], activeSpaces: { 10: 'alpha' } };
const area = (state, areaName) => ({ async get(keys) {
    if (typeof keys === 'string') return { [keys]: structuredClone(state[keys]) };
    return structuredClone({ ...(Array.isArray(keys) ? {} : keys), ...state });
}, async set(next) {
    const changes = {};
    for (const [key, value] of Object.entries(next)) {
        if (JSON.stringify(state[key]) === JSON.stringify(value)) continue;
        changes[key] = { oldValue: structuredClone(state[key]), newValue: structuredClone(value) };
        state[key] = structuredClone(value);
    }
    if (Object.keys(changes).length) await onChanged.emit(changes, areaName);
}, async remove(key) {
    if (!(key in state)) return;
    const oldValue = structuredClone(state[key]); delete state[key];
    await onChanged.emit({ [key]: { oldValue } }, areaName);
} });
let beforeTree, beforeQuery, beforeRemove, sessionEcho;
const metadataRequests = [];
Object.assign(globalThis, { window, document, Event: window.Event, Node: window.Node,
    localStorage: { getItem() { return null; }, setItem() {} },
    getComputedStyle: () => ({ getPropertyValue() { return ''; } }),
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: window.MutationObserver,
    alert(message) { assert.fail(message); }
});
globalThis.chrome = {
    runtime: { onMessage, getURL: path => `chrome-extension://fixture/${path}`, getManifest: () => ({ version: 'test' }),
        async sendMessage(message) {
            if (message.type === 'closeSelectedTabs') return closeSelectedTabs({
                spaces: storedSpaces, active: session.activeSpaces, run: task => task()
            }, message);
            if (message.type === 'favoriteStore') return { success: true, favorites: [], nativeTabs: [] };
            if (message.type === 'sidebarTour') return { success: true, state: null };
            if (message.type === 'arcifySharedToday') return { success: true, entries: [] };
            assert.equal(message.type, 'spaceStore');
            if (message.action === 'patch') {
                storedSpaces = applySpacePatch(storedSpaces, message.before, message.after);
                await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
            }
            if (message.action === 'metadata') {
                metadataRequests.push(structuredClone(message));
                storedSpaces = storedSpaces.map(space => space.id === message.spaceId ? { ...space, ...message.changes } : space);
                await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
            }
            if (message.action === 'activate') {
                const oldValue=structuredClone(session.activeSpaces);
                session.activeSpaces[message.windowId] = message.spaceId;
                if(sessionEcho)await onChanged.emit({activeSpaces:{oldValue,newValue:structuredClone(session.activeSpaces)}},'session');
            }
            return { success: true, spaces: structuredClone(storedSpaces) };
        } },
    storage: { onChanged, local: area(local, 'local'), sync: area({ invertTabOrder: false }, 'sync'), session: area(session, 'session') },
    windows: { async get(id) { return { id, type: 'normal', incognito: false }; }, getCurrent(_options, callback) { callback?.({ id: 10 }); return Promise.resolve({ id: 10 }); } },
    tabs: { ...Object.fromEntries(['onActivated', 'onCreated', 'onUpdated', 'onRemoved', 'onAttached', 'onDetached', 'onMoved'].map(name => [name, listeners()])),
        async query(query) { if(beforeQuery)await beforeQuery(query); return structuredClone(tabs.filter(tab => (!query.windowId || tab.windowId === query.windowId) && (!query.active || tab.active))); },
        async get(id) { return structuredClone(tabs.find(tab => tab.id === id)); },
        async remove(id) { tabs.splice(tabs.findIndex(tab => tab.id === id), 1); await beforeRemove?.(id); await chrome.tabs.onRemoved.emit(id, { windowId: 10 }); },
        async update(id, properties) { Object.assign(tabs.find(tab => tab.id === id), properties); return this.get(id); }
    },
    bookmarks: {
        ...Object.fromEntries(['onMoved', 'onRemoved', 'onChanged'].map(name => [name, listeners()])),
        async get(id) { return structuredClone([...folders, ...bookmarks].filter(node => node.id === id)); },
        async search({ title }) { return structuredClone(folders.filter(node => node.title === title)); },
        async getChildren(id) { await beforeTree?.(id); return structuredClone([...folders, ...bookmarks].filter(node => node.parentId === id)); },
        async remove(id) {
            const [node] = bookmarks.splice(bookmarks.findIndex(node => node.id === id), 1);
            await chrome.bookmarks.onRemoved.emit(id, { parentId: node.parentId, node });
            await onMessage.emit({ action: 'arcifyBookmarksChanged' });
        }
    },
    tabGroups: { async query() { return []; } }
};
const domReady = [];
const originalAddListener = document.addEventListener.bind(document);
document.addEventListener = (name, callback, ...rest) => {
    if (name === 'DOMContentLoaded') domReady.push(callback);
    else originalAddListener(name, callback, ...rest);
};
await import('../../sidebar.js');
await Promise.all(domReady.map(callback => callback()));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const content = () => document.querySelector('.space.active .space-content');
const row = id => content().querySelector(`[data-bookmark-id="${id}"]`);
const live = id => content().querySelector(`[data-tab-id="${id}"]`);
const close = row => {
    const button = row.querySelector('.tab-close, .tab-remove'); button.focus({ preventScroll: true });
    const event = new window.Event('click', { bubbles: true }); event.button = 0; button.dispatchEvent(event);
};
async function refresh() { await onMessage.emit({ action: 'arcifyBookmarksChanged' }); await wait(240); }
async function activate(id) {
    for (const tab of tabs) tab.active = tab.id === id;
    await chrome.tabs.onActivated.emit({ tabId: id, windowId: 10 }); await wait(30);
}
await wait(240);

test('alias storage updates repaint the exact tab title without revealing the active tab', async () => {
    content().scrollTop = 840;
    row('b30').querySelector('.tab-close').focus({ preventScroll: true });
    const traceStart = scrollWrites.length;
    await chrome.storage.local.set({ tabNameOverridesById: { 3: { name: 'Renamed Today', originalDomain: 'temporary.test' } } });
    await wait(240);
    assert.equal(live(3).querySelector('.tab-title-display').textContent, 'Renamed Today');
    assert.equal(tabs.find(tab => tab.id === 3).title, 'Temporary', 'A displayed alias must not overwrite the browser title');
    await chrome.storage.local.remove('tabNameOverridesById');
    await wait(240);
    assert.equal(live(3).querySelector('.tab-title-display').textContent, 'Temporary');
    assert(scrollWrites.slice(traceStart).every(top => top === 840), 'Alias addition/removal is not navigation');
    assert.equal(document.activeElement, row('b30').querySelector('.tab-close'));
});

test('binding storage updates repaint exact bookmark identity without revealing the active tab', async () => {
    content().scrollTop = 840;
    row('b30').querySelector('.tab-close').focus({ preventScroll: true });
    const traceStart = scrollWrites.length, original = structuredClone(local.pinnedTabStatesById);
    await chrome.storage.local.set({ pinnedTabStatesById: { ...original, 2: { bookmarkId: 'b29', pinnedUrl: bookmarks[29].url } } });
    await wait(240);
    assert.equal(row('b29').dataset.tabId, '2');
    assert.equal(row('b30').classList.contains('bookmark-only'), true);
    await chrome.storage.local.set({ pinnedTabStatesById: original });
    await wait(240);
    assert.equal(row('b30').dataset.tabId, '2');
    assert.equal(row('b29').classList.contains('bookmark-only'), true);
    assert(scrollWrites.slice(traceStart).every(top => top === 840), 'Binding changes are not navigation');
    assert.equal(document.activeElement, row('b30').querySelector('.tab-close'));
});

test('closing an inactive live bookmark preserves viewport, binding and focused close control across refresh', async () => {
    content().scrollTop = 840;
    const anchorTop = row('b28').getBoundingClientRect().top;
    const traceStart = scrollWrites.length;
    close(row('b30'));
    await wait(240);
    await refresh();
    assert.equal(tabs.some(tab => tab.id === 2), false);
    assert.equal(bookmarks.some(node => node.id === 'b30'), true, 'Closing its live instance must retain the saved bookmark');
    assert.equal(row('b30').classList.contains('bookmark-only'), true);
    assert(scrollWrites.slice(traceStart).every(top => top === 840), 'Binding cleanup must never transiently reveal the offscreen active tab');
    assert.equal(row('b28').getBoundingClientRect().top, anchorTop);
    assert.equal(content().scrollTop, 840);
    assert(document.activeElement === row('b30').querySelector('.tab-close, .tab-remove'), 'Expected focus to stay on the management control');
    assert.deepEqual(document.activeElement.focusOptions, { preventScroll: true });
    assert.equal(live(1).classList.contains('active'), true);
    assert(live(1).getBoundingClientRect().bottom < 0, 'Current active tab remains offscreen');
});

test('removing a closed saved bookmark preserves anchor and focuses the following management control', async () => {
    content().scrollTop = 840;
    const offset = row('b28').getBoundingClientRect().top;
    close(row('b30'));
    await wait(260);
    assert.equal(row('b30'), null);
    assert.equal(bookmarks.some(node => node.id === 'b30'), false);
    assert.equal(row('b28').getBoundingClientRect().top, offset);
    assert(document.activeElement === row('b31').querySelector('.tab-close, .tab-remove'), 'Expected focus to stay on the management control');
    assert.equal(content().scrollTop, 840);
});

test('repeated near-bottom removals clamp naturally without revealing the current tab', async () => {
    for (const id of ['b39', 'b38', 'b37']) {
        content().scrollTop = content().scrollHeight;
        close(row(id));
        await wait(260);
        assert.equal(row(id), null);
        assert.equal(content().scrollTop, content().scrollHeight - content().clientHeight);
        assert(content().scrollTop > 600);
        assert(document.activeElement === live(3).querySelector('.tab-close, .tab-remove'), 'Expected focus to stay on the management control');
    }
});

test('closing an inactive temporary tab preserves the visible bookmark anchor', async () => {
    content().scrollTop = 810;
    const offset = row('b28').getBoundingClientRect().top;
    close(live(3));
    await wait(240);
    await refresh();
    assert.equal(live(3), null);
    assert.equal(row('b28').getBoundingClientRect().top, offset);
});

test('loading and duplicate activation notifications cannot pull the list back to the active tab', async () => {
    content().scrollTop = 780;
    await chrome.tabs.onUpdated.emit(1, { status: 'loading' }, structuredClone(tabs[0]));
    await chrome.tabs.onUpdated.emit(1, { status: 'complete' }, structuredClone(tabs[0]));
    await activate(1);
    await wait(140);
    assert.equal(content().scrollTop, 780);
});

test('a refresh awaiting bookmark data preserves the user’s newer scroll and focus', async () => {
    let release, started;
    const ready = new Promise(resolve => { started = resolve; });
    beforeTree = async () => { beforeTree = null; started(); await new Promise(resolve => { release = resolve; }); };
    await onMessage.emit({ action: 'arcifyBookmarksChanged' });
    await ready;
    content().scrollTop = 660;
    row('b24').querySelector('.tab-close, .tab-remove').focus({ preventScroll: true });
    release(); await wait(160);
    assert.equal(content().scrollTop, 660);
    assert(document.activeElement === row('b24').querySelector('.tab-close, .tab-remove'), 'Expected focus to stay on the management control');
});

test('genuine active-tab changes still reveal and update the highlight after management', async () => {
    tabs.push({ id: 4, windowId: 10, active: false, pinned: false, title: 'New tab', url: 'https://new.test/' });
    storedSpaces[0].temporaryTabs.push(4);
    await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
    await wait(240);
    await activate(4);
    assert.equal(live(4).classList.contains('active'), true);
    content().scrollTop = 700;
    await activate(1);
    assert.equal(content().scrollTop, 0);
    assert.equal(live(1).classList.contains('active'), true);
    // A later incidental refresh must not retain a consumed reveal intent.
    content().scrollTop = 700;
    await refresh();
    assert.equal(content().scrollTop, 700);
});

test('activation before the new row exists still reveals after membership adoption', async () => {
    tabs.push({ id: 5, windowId: 10, active: false, pinned: false, title: 'Late tab', url: 'https://late.test/' });
    content().scrollTop = 0;
    await activate(5);
    assert.equal(live(5), null);
    storedSpaces[0].temporaryTabs.push(5);
    await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
    // Membership repaint and its queued reveal are separate tasks. Wait for
    // the actual invariant rather than racing a fixed sleep under full-suite
    // CPU load; a missing reveal still fails at the same assertions below.
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
        const row = live(5), rect = row?.getBoundingClientRect();
        if (rect && rect.top >= 0 && rect.bottom <= content().clientHeight && content().scrollTop > 700) break;
        await wait(10);
    }
    const rect = live(5).getBoundingClientRect();
    assert(rect.top >= 0 && rect.bottom <= content().clientHeight);
    assert(content().scrollTop > 700);
});


test('background membership arriving before onRemoved retains the closed bookmark’s own focus', async () => {
    const tab = { id: 6, windowId: 10, active: false, pinned: false, title: 'Storage first', url: 'https://bookmark-25.test/' };
    tabs.push(tab);
    storedSpaces[0].spaceBookmarks.push(6);
    local.pinnedTabStatesById[6] = { bookmarkId: 'b25', pinnedUrl: tab.url };
    await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
    await wait(240);
    content().scrollTop = 660;
    const offset = row('b24').getBoundingClientRect().top;
    beforeRemove = async id => {
        beforeRemove = null;
        storedSpaces[0].spaceBookmarks = storedSpaces[0].spaceBookmarks.filter(tabId => tabId !== id);
        await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
        // Model the worker event winning while the sidebar awaits tab cleanup.
        await wait(160);
    };
    close(row('b25'));
    await wait(400);
    assert(row('b25').classList.contains('bookmark-only'));
    assert.equal(row('b24').getBoundingClientRect().top, offset);
    assert(document.activeElement === row('b25').querySelector('.tab-remove'), 'Storage-first close retains the bookmark’s own management action');
});

for (const cause of ['foreign-tab-created', 'local-tab-url-updated', 'local-tab-group-updated']) test(`passive ${cause} refresh does not reveal the still-active offscreen tab`,async()=>{
    const diagnostic=cause==='foreign-tab-created';
    const trace=[], checkpoints={}, callbackReceipts=[];
    let phase='activation', reveal;
    const started=performance.now();
    const observe=(viewport,before,after)=>{
        const target=viewport.querySelector('.tab[data-tab-id="1"]');
        const stack=new Error().stack.split('\n').filter(line=>line.includes('sidebar-viewport.js:'));
        trace.push({phase,at:performance.now()-started,before,after,
            active:target?.classList.contains('active')===true,source:stack[0]?.trim()||'test/other'});
    };
    const snapshot=()=>({at:performance.now()-started,scrollTop:content().scrollTop,
        active:live(1)?.classList.contains('active')===true,callbackCount:callbackReceipts.length,
        callbackSettled:callbackReceipts.every(receipt=>receipt.settled),writes:trace.length});
    try {
        if(diagnostic){
            // The previous sequential case leaves a different genuine active tab
            // and the exact target offscreen. Do not manufacture a new baseline.
            assert.notEqual(tabs.find(tab=>tab.windowId===10&&tab.active)?.id,1,'Expected a genuine tab change before the passive arm');
            assert(live(1).getBoundingClientRect().bottom<content().getBoundingClientRect().top,'Expected tab 1 offscreen before genuine activation');
            reveal=watchExactReveal('alpha',1);
            scrollWriteObservers.add(observe);
            // Chrome's callback API does not await an async listener. Observe the
            // exact handler promise without returning/awaiting it in the mock.
            const originalGetCurrent=chrome.windows.getCurrent;
            chrome.windows.getCurrent=function(options,callback){
                if(typeof callback!=='function'||!new Error().stack.includes('handleTabActivated'))
                    return originalGetCurrent.call(this,options,callback);
                return originalGetCurrent.call(this,options,(...args)=>{
                    const outcome=callback(...args),receipt={settled:false};
                    receipt.promise=Promise.resolve(outcome).then(
                        ()=>{receipt.settled=true;receipt.ok=true;},
                        error=>{receipt.settled=true;receipt.ok=false;receipt.error=String(error);});
                    callbackReceipts.push(receipt);
                    return outcome;
                });
            };
            let dispatched;
            try {dispatched=activate(1);}
            finally {chrome.windows.getCurrent=originalGetCurrent;}
            await dispatched; // Original activate helper's fixed 30ms checkpoint.
            checkpoints.original30ms=snapshot();
            assert.equal(callbackReceipts.length,1,'Expected the exact activation handler callback');
            // Bound both independent receipts together; no new activation or
            // manual scroll until the legitimate earlier reveal has finished.
            const [,receipt]=await milestone(Promise.all([
                callbackReceipts[0].promise,reveal.promise
            ]),'exact activation callback and offscreen-to-visible reveal');
            assert.equal(callbackReceipts[0].ok,true,callbackReceipts[0].error);
            assert.deepEqual({spaceId:receipt.spaceId,tabId:receipt.tabId,after:receipt.after},{spaceId:'alpha',tabId:1,after:0});
            assert(trace.some(write=>write.phase==='activation'&&write.before>0&&write.after===0&&
                write.source.includes('sidebar-viewport.js:86:')),'Expected actual preceding navigation reveal source');
            assert.equal(live(1).classList.contains('active'),true);
            assert.equal(content().scrollTop,0);
            checkpoints.genuineSettled=snapshot();
        }else await activate(1);
        phase='manual';
        content().scrollTop=720;
        const offset=row('b25').getBoundingClientRect().top;
        scrollWrites.length=0;
        phase='passive';
        if(cause==='foreign-tab-created'){
            const remote={id:99,windowId:20,active:true,pinned:false,title:'Unrelated window',url:'https://remote.test/'};
            tabs.push(remote);
            try{await chrome.tabs.onCreated.emit(remote);await wait(240);}
            finally{tabs.splice(tabs.indexOf(remote),1);beforeTree=null;}
        }else{
            const localTab=tabs.find(t=>t.id===1);
            const change=cause==='local-tab-url-updated' ? {url:'https://updated-local.test/'} : {groupId:81};
            const original={...localTab};
            Object.assign(localTab,change);
            try {await chrome.tabs.onUpdated.emit(localTab.id,change,localTab);await wait(240);}
            finally {delete localTab.groupId;Object.assign(localTab,original);}
        }
        if(diagnostic)checkpoints.originalPassive240ms=snapshot();
        assert(scrollWrites.length > 0,'Ordinary anchored repaint must still happen');
        assert.equal(live(1).classList.contains('active'),true);
        assert.equal(content().scrollTop,720);
        assert.equal(row('b25').getBoundingClientRect().top,offset);
        if(diagnostic){
            const passive=trace.filter(write=>write.phase==='passive');
            assert(passive.some(write=>write.source.includes('sidebar-viewport.js:60:')),'Expected actual anchored passive repaint source');
            assert(passive.every(write=>write.before===720&&write.after===720&&!write.source.includes('sidebar-viewport.js:86:')),
                'Passive refresh must never transiently reveal the active tab');
        }
    }finally{
        if(diagnostic){
            scrollWriteObservers.delete(observe);
            reveal?.stop();
            console.log('[passive-scroll-readiness]',JSON.stringify({checkpoints,trace,callbacks:callbackReceipts.map(({settled,ok,error})=>({settled,ok,error}))}));
        }
    }
});

test('coalesced external A→unknown B→A does not turn unchanged visible Space into navigation',async()=>{
    await activate(1);
    content().scrollTop=720;
    const offset=row('b25').getBoundingClientRect().top;
    await onChanged.emit({activeSpaces:{oldValue:{10:'alpha'},newValue:{10:'unavailable'}}},'session');
    await onChanged.emit({activeSpaces:{oldValue:{10:'unavailable'},newValue:{10:'alpha'}}},'session');
    await wait(240);
    assert.equal(document.querySelector('.space.active').dataset.spaceId,'alpha');
    assert.equal(content().scrollTop,720);
    assert.equal(row('b25').getBoundingClientRect().top,offset);
});

for(const mode of ['delayed','absent-authority','known-owner-mismatch'])
test(`external route admission ${mode} only reveals with current authority and owner at commit`,async()=>{
    await activate(1);
    const prior=structuredClone(storedSpaces),savedBinding=local.pinnedTabStatesById[1];
    const beta={id:'beta',name:'Beta',color:'blue',bookmarkFolderId:'q',spaceBookmarks:[],temporaryTabs:[]};
    const extras=Array.from({length:24},(_,i)=>({id:200+i,windowId:10,active:false,pinned:false,title:'Beta fixture '+i,url:'https://beta.test/'+i}));
    folders.push({id:'q',title:'Beta',parentId:'root'});tabs.push(...extras);
    try{
        if(mode==='known-owner-mismatch'){
            beta.temporaryTabs=extras.map(tab=>tab.id);
            storedSpaces.push(beta);
            await onChanged.emit({spaces:{newValue:structuredClone(storedSpaces)}},'local');
            await wait(240);
        }
        await onChanged.emit({activeSpaces:{oldValue:{10:'alpha'},newValue:{10:'beta'}}},'session');
        await wait(240);
        assert.equal(document.querySelector('.space.active').dataset.spaceId,mode==='known-owner-mismatch'?'beta':'alpha');
        if(mode==='absent-authority'){
            await onChanged.emit({activeSpaces:{oldValue:{10:'beta'},newValue:{}}},'session');
        }
        delete local.pinnedTabStatesById[1];
        storedSpaces[0].spaceBookmarks=storedSpaces[0].spaceBookmarks.filter(id=>id!==1);
        beta.temporaryTabs=[...extras.map(tab=>tab.id),1];
        if(mode!=='known-owner-mismatch')storedSpaces.push(beta);
        await onChanged.emit({spaces:{newValue:structuredClone(storedSpaces)}},'local');
        const until=Date.now()+2500;
        while((document.querySelector('.space.active').dataset.spaceId!=='beta'||!live(1)||(mode==='delayed'&&content().scrollTop<500))&&Date.now()<until)await wait(10);
        if(mode!=='delayed'){
            await wait(120);
            assert.equal(content().scrollTop,0,'passive ownership arriving after the route commitment or authority removal must not reveal');
            assert(live(1).getBoundingClientRect().top>content().clientHeight);
            return;
        }
        assert.equal(document.querySelector('.space.active').dataset.spaceId,'beta');
        assert(content().scrollTop>=500,'tab beyond viewport was revealed once');
        assert(live(1).getBoundingClientRect().bottom<=content().clientHeight);
        content().scrollTop=240;
        await chrome.tabs.onMoved.emit(200,{windowId:10,fromIndex:1,toIndex:2});await wait(240);
        assert.equal(content().scrollTop,240,'later passive repaint cannot reuse the route');
    }finally{
        storedSpaces=prior;
        local.pinnedTabStatesById[1]=savedBinding;
        tabs.splice(tabs.length-extras.length,extras.length);
        folders.pop();
        await onChanged.emit({activeSpaces:{oldValue:{10:'beta'},newValue:{10:'alpha'}}},'session');
        await onChanged.emit({spaces:{newValue:structuredClone(storedSpaces)}},'local');
        await wait(240);
    }
});
// Observe consequences of the real route rather than assume a fixed sleep
// is enough to finish the asynchronous bookmark read, fragment commit and
// zero-delay active-row reveal. Deadlines below report missing evidence.
const signal = () => { let resolve; const promise=new Promise(r=>{resolve=r;});return {promise,resolve}; };
async function milestone(work,label) {
    let timer;
    try {
        return await Promise.race([work,new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(new Error('Did not observe '+label)),3500);
        })]);
    } finally { clearTimeout(timer); }
}
function watchDom(predicate) {
    const seen=signal(),check=()=>{if(predicate())seen.resolve();};
    const observer=new window.MutationObserver(check);
    observer.observe(document.body,{childList:true,subtree:true,attributes:true,characterData:true});
    check();
    return {promise:seen.promise,stop:()=>observer.disconnect()};
}
function watchExactReveal(spaceId,tabId) {
    const seen=signal(),receipts=[];
    const observe=(viewport,before,after)=>{
        if(viewport.closest('.space')?.dataset.spaceId!==spaceId || before===after)return;
        const target=viewport.querySelector(`.tab[data-tab-id="${tabId}"].active`);
        if(!target)return;
        const delta=after-before,rect=target.getBoundingClientRect(),view=viewport.getBoundingClientRect();
        const wasOutside=rect.top+delta<view.top || rect.bottom+delta>view.bottom;
        // A scroll write is not itself a reveal: the exact active row must
        // move from outside to fully inside this destination viewport.
        if(wasOutside && rect.top>=view.top && rect.bottom<=view.bottom){
            const receipt={spaceId,tabId,before,after};receipts.push(receipt);seen.resolve(receipt);
        }
    };
    scrollWriteObservers.add(observe);
    return {promise:seen.promise,receipts,stop:()=>scrollWriteObservers.delete(observe)};
}
const taskTurn=()=>new Promise(resolve=>setTimeout(resolve,0));

for(const mode of ['latest known B after revoke','direct Space click with session echo','latest known B after revoke with a held destination read'])
test(`${mode} reveals the exact B-owned offscreen row once`,async()=>{
    await activate(1);
    const prior=structuredClone(storedSpaces),binding=local.pinnedTabStatesById[1],oldSelection=structuredClone(session.activeSpaces);
    const extras=Array.from({length:24},(_,i)=>({id:300+i,windowId:10,active:false,pinned:false,title:'Beta '+i,url:'https://beta.test/'+i}));
    const reveal=watchExactReveal('beta',1);
    const cleanups=[reveal.stop]; let releaseTree,releaseQuery;
    folders.push({id:'q',title:'Beta',parentId:'root'}); tabs.push(...extras);
    try {
        // Negative observer control: reveal the old Alpha-owned row by a
        // manual scroll; a successful observation must name Beta instead.
        const alpha=content(),previousScroll=alpha.scrollTop,oldRow=live(1);
        assert(oldRow?.classList.contains('active'));
        alpha.scrollTop=700;
        assert(oldRow.getBoundingClientRect().bottom<alpha.getBoundingClientRect().top);
        alpha.scrollTop=0;
        assert(oldRow.getBoundingClientRect().top>=alpha.getBoundingClientRect().top &&
            oldRow.getBoundingClientRect().bottom<=alpha.getBoundingClientRect().bottom);
        assert.equal(reveal.receipts.length,0);
        alpha.scrollTop=previousScroll;

        delete local.pinnedTabStatesById[1];
        storedSpaces[0].spaceBookmarks=storedSpaces[0].spaceBookmarks.filter(id=>id!==1);
        storedSpaces.push({id:'beta',name:'Beta',color:'blue',bookmarkFolderId:'q',lastTab:1,spaceBookmarks:[],temporaryTabs:[...extras.map(t=>t.id),1]});
        const prepared=watchDom(()=>document.querySelector('.space.active')?.dataset.spaceId==='alpha' &&
            document.querySelector('#spaceSwitcher button[data-space-id="beta"]') && !live(1));
        cleanups.push(prepared.stop);
        await onChanged.emit({spaces:{newValue:structuredClone(storedSpaces)}},'local');
        await milestone(prepared.promise,'the exact Alpha membership change and Beta chip');
        prepared.stop();
        assert.equal(document.querySelector('.space.active').dataset.spaceId,'alpha');

        let heldRead;
        if(mode.includes('held destination')){
            heldRead=signal();releaseTree=signal();
            beforeTree=async id=>{
                if(id!=='q')return;
                beforeTree=null;heldRead.resolve();await releaseTree.promise;
            };
        }
        if(mode.startsWith('latest known B after revoke')){
            await onChanged.emit({activeSpaces:{oldValue:{10:'alpha'},newValue:{10:'beta'}}},'session');
            await onChanged.emit({activeSpaces:{oldValue:{10:'beta'},newValue:{}}},'session');
            await onChanged.emit({activeSpaces:{oldValue:{},newValue:{10:'beta'}}},'session');
            assert.equal(document.querySelector('.space.active').dataset.spaceId,'alpha');
        }else{
            sessionEcho=true;
            const chip=document.querySelector('#spaceSwitcher button[data-space-id="beta"]');
            assert(chip);chip.dispatchEvent(new window.Event('click',{bubbles:true}));
        }
        if(heldRead){
            await milestone(heldRead.promise,'the exact destination bookmark-tree read');
            assert.equal(reveal.receipts.length,0,'a pending read or logical selection is not a reveal');
            releaseTree.resolve();
        }
        const observed=await milestone(reveal.promise,'the exact offscreen Beta-owned row becoming visible');
        assert.equal(observed.tabId,1);assert.equal(observed.spaceId,'beta');
        assert.equal(reveal.receipts.length,1);
        assert.equal(document.querySelector('.space.active').dataset.spaceId,'beta');
        assert(live(1), 'the final exactly owned active row is mounted');
        assert(live(1).getBoundingClientRect().bottom <= content().clientHeight, 'genuine navigation reveals the offscreen active tab');

        content().scrollTop=120;
        assert(live(1).getBoundingClientRect().top>content().clientHeight);
        const trace=scrollWrites.length,passiveTitle='Observed passive Beta repaint';
        // Make the passive onMoved repaint itself observable by changing what
        // the next native read returns. No title event or activation is sent.
        extras[0].title=passiveTitle;
        const afterPaint=signal();releaseQuery=signal();
        beforeQuery=async query=>{
            if(query?.active && query.currentWindow && live(extras[0].id)?.querySelector('.tab-title-display')?.textContent===passiveTitle){
                beforeQuery=null;afterPaint.resolve();await releaseQuery.promise;
            }
        };
        const unchangedRoute={oldValue:{10:'beta',20:'other-A'},newValue:{10:'beta',20:'other-B'}};
        await onChanged.emit({activeSpaces:unchangedRoute},'session');
        await chrome.tabs.onMoved.emit(300,{windowId:10,fromIndex:1,toIndex:2});
        await milestone(afterPaint.promise,'the passive repaint and its post-fragment native active query');
        assert.equal(content().scrollTop,120);
        releaseQuery.resolve();
        // Complete the already observed render and its scheduled reveal-task
        // boundary, not an arbitrary duration for a repaint that may not run.
        await taskTurn();await taskTurn();
        assert.equal(content().scrollTop,120,'unrelated storage and a later passive repaint may not reuse a consumed reveal');
        assert(live(1).getBoundingClientRect().top>content().clientHeight);
        assert.equal(reveal.receipts.length,1,'the route produces exactly one visible reveal');
        assert(scrollWrites.slice(trace).every(top=>top===120),'no transient passive scroll jump');
    } finally{
        beforeTree=null;beforeQuery=null;releaseTree?.resolve();releaseQuery?.resolve();
        cleanups.forEach(stop=>stop());
        sessionEcho=false;session.activeSpaces=oldSelection;
        storedSpaces=prior;
        local.pinnedTabStatesById[1]=binding;
        tabs.splice(tabs.length-extras.length,extras.length);
        folders.pop();
        const restored=watchDom(()=>document.querySelector('.space.active')?.dataset.spaceId==='alpha' &&
            !document.querySelector('#spaceSwitcher button[data-space-id="beta"]') && live(1)?.classList.contains('active'));
        try{
            await onChanged.emit({activeSpaces:{oldValue:{10:'beta'},newValue:{10:'alpha'}}},'session');
            await onChanged.emit({spaces:{newValue:structuredClone(storedSpaces)}},'local');
            await milestone(restored.promise,'the original Alpha state after cleanup');
            await taskTurn();await taskTurn();
        }finally{restored.stop();}
    }
});

for (const metadata of [{ name: 'Renamed Alpha' }, { icon: 'work' }]) {
    const label = Object.keys(metadata)[0];
    test(`passive Space ${label} keeps the long sidebar at the same management anchor`, async () => {
        const before = structuredClone(storedSpaces);
        try {
            await activate(1);
            const shell = document.querySelector('.space.active');
            const viewport = content();
            viewport.scrollTop = 783;
            const anchor = row('b27');
            assert(anchor);
            const offset = anchor.getBoundingClientRect().top;
            const link = anchor.querySelector('.tab-close, .tab-remove');
            link.focus({ preventScroll: true });
            const newTab = document.getElementById('newTabBtn');
            const start = scrollWrites.length;

            storedSpaces = before.map(space => space.id === 'alpha' ? { ...space, ...metadata } : space);
            await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
            await wait(240);

            assert.equal(content().scrollTop, 783, 'passive metadata edits must not jump to the top');
            assert.equal(row('b27').getBoundingClientRect().top, offset);
            assert(scrollWrites.slice(start).every(top => top === 783), 'no temporary jump');
            assert.equal(document.querySelector('.space.active'), shell);
            assert.equal(document.activeElement, row('b27').querySelector('.tab-close, .tab-remove'));
            assert.equal(newTab.closest('.space'), shell);
            assert.equal(document.getElementById('newTabBtn'), newTab);
            assert.equal(live(1).classList.contains('active'), true);
            assert(live(1).getBoundingClientRect().bottom < 0, 'active tab is still deliberately offscreen');
            assert.equal(shell.querySelector('.space-name').value, metadata.name || before[0].name);
            const icon = shell.querySelector('.space-icon');
            assert.equal(icon.textContent, metadata.icon ? '💼' : '');
            assert.equal(icon.hidden, !metadata.icon);
        } finally {
            storedSpaces = before;
            await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
            await wait(240);
        }
    });
}

test('metadata adoption and concurrent insertion keep the same visible bookmark rather than a fixed pixel', async () => {
    const before = structuredClone(storedSpaces);
    const head = { id: 'newHead', parentId: 'p', title: 'New first bookmark', url: 'https://head.test/' };
    try {
        await activate(1);
        const viewport = content();
        viewport.scrollTop = 783;
        const offset = row('b27').getBoundingClientRect().top;
        bookmarks.unshift(head);
        storedSpaces = before.map(space => space.id === 'alpha' ? { ...space, name: 'Updated alongside new bookmark' } : space);
        const repaint = onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
        await Promise.all([repaint, onMessage.emit({ action: 'arcifyBookmarksChanged' })]);
        await wait(240);
        assert(row('newHead'));
        assert.equal(content().scrollTop, 813);
        assert.equal(row('b27').getBoundingClientRect().top, offset);
    } finally {
        storedSpaces = before;
        const i = bookmarks.indexOf(head); if (i >= 0) bookmarks.splice(i, 1);
        await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
        await refresh();
    }
});

test('committing a Space name in the actual header keeps the current scroll container', async () => {
    const before = structuredClone(storedSpaces);
    try {
        await activate(1);
        const viewport = content(), shell = viewport.closest('.space'), name = shell.querySelector('.space-name');
        viewport.scrollTop = 783;
        const trace = scrollWrites.length, writes = metadataRequests.length;
        name.focus({ preventScroll: true });
        name.dispatchEvent(new window.Event('focus'));
        name.value = 'Renamed from sidebar';
        name.dispatchEvent(new window.Event('change'));
        name.dispatchEvent(new window.Event('blur'));
        // After editing, the user has already moved keyboard focus. Both the
        // save response and its echoed storage event must respect that action.
        row('b27').querySelector('.tab-close, .tab-remove').focus({ preventScroll: true });
        await wait(240);
        assert.deepEqual(metadataRequests.slice(writes), [{
            type: 'spaceStore', action: 'metadata', spaceId: 'alpha', changes: { name: 'Renamed from sidebar' }
        }]);
        assert.equal(content().scrollTop, 783);
        assert(scrollWrites.slice(trace).every(top => top === 783), 'neither save response nor storage echo resets scroll');
        assert(shell.querySelector('.space-name') === name);
        assert(content() === viewport, 'The same mounted Space keeps its viewport');
        assert.equal(document.activeElement, row('b27').querySelector('.tab-close, .tab-remove'));
        assert(live(1).getBoundingClientRect().bottom < 0, 'the browser tab remains marked active but is not revealed');
        assert.equal(name.value, 'Renamed from sidebar');
        assert.equal(document.querySelector('#spaceSwitcher [data-space-id="alpha"]').getAttribute('aria-label'), 'Switch to space Renamed from sidebar');
    } finally {
        storedSpaces = before;
        await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
        await wait(240);
    }
});

test('external icon update does not overwrite a live Space name edit or force a reveal', async () => {
    const before = structuredClone(storedSpaces);
    await activate(1);
    const viewport = content(), shell = viewport.closest('.space'), name = shell.querySelector('.space-name');
    viewport.scrollTop = 783;
    name.dispatchEvent(new window.Event('focus'));
    name.value = 'Unsubmitted local draft';
    try {
        storedSpaces = before.map(space => space.id === 'alpha' ? { ...space, icon: 'work' } : space);
        await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
        await wait(240);
        assert.equal(name.value, 'Unsubmitted local draft');
        assert.equal(shell.querySelector('.space-icon').hidden, true);
        assert.equal(content().scrollTop, 783);
        name.value = before.find(space => space.id === 'alpha').name;
        name.dispatchEvent(new window.Event('blur'));
        await wait(240);
        assert.equal(shell.querySelector('.space-icon').textContent, '💼');
        assert.equal(content().scrollTop, 783);
    } finally {
        name.dispatchEvent(new window.Event('blur'));
        storedSpaces = before;
        await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
        await wait(240);
    }
});

test('a simultaneous rename and bookmark-root replacement cannot reuse the old scroll container', async () => {
    const before = structuredClone(storedSpaces);
    const alternate = { id: 'alternate', title: 'New root', parentId: 'root' };
    const first = { id: 'fresh', parentId: alternate.id, title: 'New saved page', url: 'https://fresh.test/' };
    try {
        const prior = content();
        prior.scrollTop = 783;
        folders.push(alternate);
        bookmarks.push(first);
        storedSpaces = before.map(space => space.id === 'alpha' ? {
            ...space, name: 'Different root', bookmarkFolderId: alternate.id, spaceBookmarks: []
        } : space);
        await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
        await wait(240);
        assert.notEqual(content(), prior);
        assert.equal(prior.isConnected, false);
        assert.equal(content().scrollTop, 0);
        assert(row(first.id));
        assert.equal(row('b27'), null);
    } finally {
        storedSpaces = before;
        folders.splice(folders.indexOf(alternate), 1);
        bookmarks.splice(bookmarks.indexOf(first), 1);
        await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
        await wait(240);
    }
});

test('a passive Today repaint does not detach an unchanged live pin from its collapsed folder', async () => {
    const pin = bookmarks.find(bookmark => bookmark.id === 'b0');
    const originalParent = pin.parentId;
    const folder = { id: 'collapse-focus', parentId: 'p', title: 'Long Folder' };
    const temporary = { id: 777, windowId: 10, active: false, pinned: false, title: 'Passive Today', url: 'https://today-fixture.test/' };
    const until = async predicate => {
        const deadline = Date.now() + 2200;
        while (!predicate() && Date.now() < deadline) await wait(10);
        assert(predicate(), 'Timed out waiting for the actual projection to commit');
    };
    let observer;
    folders.push(folder);
    pin.parentId = folder.id;
    try {
        await activate(1);
        await onMessage.emit({ action: 'arcifyBookmarksChanged' });
        const projection = () => row(folder.id)?.querySelector(':scope > .folder-collapsed-tabs');
        await until(() => projection()?.contains(live(1)));
        const original = live(1), focused = original.querySelector('.tab-close');
        focused.focus({ preventScroll: true });
        const detached = [];
        observer = new window.MutationObserver(records => {
            for (const record of records) if ([...record.removedNodes].includes(original)) detached.push(record);
        });
        observer.observe(projection(), { childList: true });
        const oldValue = structuredClone(storedSpaces);
        tabs.push(temporary);
        storedSpaces[0].temporaryTabs.push(temporary.id);
        await onChanged.emit({ spaces: { oldValue, newValue: structuredClone(storedSpaces) },
            spaceDurableTodayLayout: { oldValue: {}, newValue: { generation: 2 } },
            spaceExplicitTodayCheckpoint: { oldValue: {}, newValue: { generation: 2 } } }, 'local');
        await until(() => live(temporary.id));
        await wait(0); // The observer and the refresh's post-render projection both settle.
        assert.equal(live(1), original, 'The committed saved section must have reused the same live pin');
        assert.equal(detached.length, 0, 'Detaching and reattaching that exact projected row blurs its real Chromium control');
        assert.equal(document.activeElement, focused);
    } finally {
        observer?.disconnect();
        pin.parentId = originalParent;
        folders.splice(folders.indexOf(folder), 1);
        storedSpaces[0].temporaryTabs = storedSpaces[0].temporaryTabs.filter(id => id !== temporary.id);
        const index = tabs.indexOf(temporary);
        if (index >= 0) tabs.splice(index, 1);
        await onChanged.emit({ spaces: { newValue: structuredClone(storedSpaces) } }, 'local');
        await refresh();
    }
});
