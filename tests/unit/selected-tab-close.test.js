import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { closeSelectedTabs, registerSelectedTabClose } from '../../selected-tab-close.js';
import { createSelectedTabClose, createPinnedRowClose, installSelectionCloseKeys } from '../../selected-tab-close-ui.js';
import { Utils } from '../../utils.js';
import { SpaceStore } from '../../space-store.js';
import { parseHTML } from 'linkedom';
function fixture() {
 const removed=[], hooks={}, bindings={2:{bookmarkId:'pin'}};
 const tabs=new Map([1,2,3].map(id=>[id,{id,windowId:10,url:`https://a.test/${id}`} ]));
 const store={spaces:[{id:'s',bookmarkFolderId:'root',temporaryTabs:[1,3],spaceBookmarks:[2]}],active:{10:'s'},run:fn=>fn(),isGlobalTab:id=>hooks.global===id,isTransientTab:id=>hooks.transient !== undefined && hooks.transient===(id?.id||id)};
 const nodes=[{id:'root',parentId:'arc'},{id:'pin',parentId:'root',url:'https://pin.test/'}];
 globalThis.chrome={windows:{get:async id=>({id,type:'normal'})},bookmarks:{get:async id=>nodes.filter(n=>n.id===id),search:async()=>[{id:'arc'}],getChildren:async id=>nodes.filter(n=>n.parentId===id)},tabs:{get:async id=>{await hooks.get?.(id);if(!tabs.has(id))throw Error('Missing');return {...tabs.get(id)};},remove:async id=>{removed.push(id);await hooks.remove?.(id);tabs.delete(id);}}};
 const session={spaceSession:true, activeSpaces:{10:'s'}, spaceRecoveryCandidates:[]};
 chrome.storage={session:{get:async()=>structuredClone(session)}};
 Utils.getPinnedTabState=async id=>{await hooks.binding?.(id);return bindings[id]};
 const request={windowId:10,spaceId:'s',bookmarkFolderId:'root',entries:[{tabId:1,url:tabs.get(1).url},{tabId:2,url:tabs.get(2).url,bookmarkId:'pin',parentId:'root'}]};
 return {removed,hooks,bindings,tabs,store,session,nodes,request,run:()=>closeSelectedTabs(store,request)};
}
test('closes exact Today and pin live IDs, leaves saved records and unrelated tab',async()=>{const f=fixture();const r=await f.run();assert.equal(r.success,true);assert.deepEqual(f.removed,[1,2]);assert(f.tabs.has(3));assert.equal(f.nodes.length,2);assert.equal(f.bindings[2].bookmarkId,'pin')});
for(const reason of ['removed','replaced','moved','url','owner','duplicate','global','transient','binding','pin-parent','active','split','native-pin'])test(`rejects whole batch before remove: ${reason}`,async()=>{
 const f=fixture();if(reason==='removed'||reason==='replaced')f.tabs.delete(2);
 if(reason==='replaced')f.tabs.set(20,{id:20,windowId:10,url:f.request.entries[1].url});
 if(reason==='moved')f.tabs.get(2).windowId=11;
 if(reason==='url')f.tabs.get(2).url='https://different.test/';
 if(reason==='owner')f.store.spaces[0].spaceBookmarks=[];
 if(reason==='duplicate')f.store.spaces[0].temporaryTabs.push(2);
 if(reason==='global')f.hooks.global=2;
 if(reason==='transient')f.hooks.transient=2;
 if(reason==='binding')f.bindings[2].bookmarkId='other';
 if(reason==='pin-parent')f.nodes[1].parentId='elsewhere';
 if(reason==='active')f.store.active[10]='other';
 if(reason==='split')f.tabs.get(2).splitViewId=4;
 if(reason==='native-pin')f.tabs.get(2).pinned=true;
 assert.equal((await f.run()).success,false);assert.deepEqual(f.removed,[]);
});
test('fresh ownership and window reads stop after first removal',async()=>{const f=fixture();f.hooks.remove=id=>{if(id===1)f.tabs.get(2).windowId=11};const r=await f.run();assert.deepEqual(r.completed,[1]);assert.equal(r.uncertain,false);assert.deepEqual(f.removed,[1])});

for (const tabId of [1, 2]) for (const boundary of ['preflight', 'before-remove']) test(`pending navigation rejects ${tabId === 1 ? 'Today' : 'saved'} close at ${boundary}`, async () => {
 const f=fixture();let reads=0;
 const navigate=()=>Object.assign(f.tabs.get(tabId),{pendingUrl:'https://different.test/',status:'loading'});
 if(boundary==='preflight')navigate();
 else f.hooks.get=id=>{if(id===tabId && ++reads===2)navigate()};
 const result=await f.run();
 assert.equal(result.success,false);assert.equal(result.uncertain,false);
 const completed=boundary==='before-remove' && tabId===2 ? [1] : [];
 assert.deepEqual(result.completed,completed);assert.deepEqual(f.removed,completed);assert(f.tabs.has(tabId));
});

test('navigation beginning during first removal preserves the second tab and confirmed progress', async () => {
 const f=fixture();f.hooks.remove=id=>{if(id===1)Object.assign(f.tabs.get(2),{pendingUrl:'https://different.test/',status:'loading'})};
 const result=await f.run();
 assert.equal(result.success,false);assert.equal(result.uncertain,false);
 assert.deepEqual(result.completed,[1]);assert.deepEqual(f.removed,[1]);assert(f.tabs.has(2));
});

test('same selected pending destination remains eligible', async () => {
 const f=fixture();for(const tab of f.tabs.values())tab.pendingUrl=tab.url;
 assert.equal((await f.run()).success,true);assert.deepEqual(f.removed,[1,2]);
});
test('remove rejection is uncertain and never retried',async()=>{const f=fixture();f.hooks.remove=id=>{if(id===2)throw Error('API failure')};const r=await f.run();assert.deepEqual(r.completed,[1]);assert.equal(r.uncertain,true);assert.deepEqual(f.removed,[1,2])});
test('ownership change during last tab read aborts',async()=>{const f=fixture();f.hooks.get=id=>{if(id===1)f.store.active[10]='other'};assert.equal((await f.run()).success,false);assert.deepEqual(f.removed,[])});
test('duplicate IDs are rejected',async()=>{const f=fixture();f.request.entries.push(f.request.entries[0]);assert.equal((await f.run()).success,false);assert.deepEqual(f.removed,[])});

function todayRowClose() {
    const f = fixture(), effects = [];
    f.request.entries = [f.request.entries[0]];
    Object.assign(f.request, { keepTodayFocus: true, reverseTodayOrder: false });
    f.tabs.get(1).active = true;
    f.tabs.set(4, { id: 4, windowId: 10, url: 'https://other.test/' });
    f.store.spaces.push({ id: 'other', bookmarkFolderId: 'other-root', temporaryTabs: [4], spaceBookmarks: [] });
    const events = new Set();
    chrome.tabs.onActivated = { addListener(fn) { events.add(fn); }, removeListener(fn) { events.delete(fn); } };
    const activate = (tabId, windowId = 10) => {
        for (const t of f.tabs.values()) if (t.windowId === windowId) t.active = t.id === tabId;
        for (const fn of events) fn({ tabId, windowId });
    };
    chrome.tabs.query = async ({windowId}) => [...f.tabs.values()].filter(t => t.windowId === windowId).map(t => ({...t}));
    chrome.tabs.update = async (id, change) => {
        effects.push(['select', id]); assert.deepEqual(change, {active:true});
        activate(id); await f.hooks.afterSelect?.(); return {...f.tabs.get(id)};
    };
    f.hooks.remove = id => {
        effects.push(['close', id]);
        if (f.tabs.get(id).active) activate(4); // Model a native successor in the other Space.
    };
    return {...f, effects, events, activate};
}

test('the explicit active Today row close selects its in-Space neighbor before remove', async () => {
    const f = todayRowClose(); assert.equal((await f.run()).success, true);
    assert.deepEqual(f.effects, [['select', 3], ['close', 1]]);
    assert.equal(f.tabs.get(3).active, true); assert.equal(f.events.size, 0);
});

test('the explicit row close uses displayed next then previous Today rows', async () => {
    for (const reverse of [false, true]) {
        const f = todayRowClose(); f.request.reverseTodayOrder = reverse;
        f.tabs.set(5, {id:5,windowId:10,url:'https://a.test/5'});
        f.store.spaces[0].temporaryTabs = [5, 1, 3];
        assert.equal((await f.run()).success, true);
        assert.deepEqual(f.effects, [['select', reverse ? 5 : 3], ['close', 1]]);
    }
});

for (const kind of ['inactive source', 'other window sibling', 'saved split sibling', 'no Today sibling', 'recovered sibling']) {
    test('leaves native successor untouched for '+kind, async () => {
        const f = todayRowClose();
        if (kind === 'inactive source') f.activate(4);
        if (kind === 'other window sibling') f.tabs.get(3).windowId=20;
        if (kind === 'saved split sibling') f.tabs.get(3).splitViewId=77;
        if (kind === 'no Today sibling') f.store.spaces[0].temporaryTabs=[1];
        if (kind === 'recovered sibling') f.store.recoveryCandidates=new Set([3]);
        assert.equal((await f.run()).success, true);
        assert.deepEqual(f.effects, [['close', 1]]);
        assert.equal(f.events.size, 0);
    });
}

function lastTodayRow() {
    const f = todayRowClose(), url = 'chrome-extension://test/empty-space.html';
    f.store.spaces[0].temporaryTabs = [1];
    f.tabs.delete(3);
    chrome.runtime = { getURL: () => url };
    chrome.tabs.create = async params => {
        assert.deepEqual(params, {windowId:10, active:false, url});
        f.effects.push(['create', 5]);
        const tab = {id:5,windowId:10,active:false,url};
        f.tabs.set(5,tab);
        await f.hooks.afterCreate?.(tab);
        return {...tab};
    };
    return {...f,url};
}

test('last Today close shows an unowned empty page instead of a different Space', async () => {
    const f = lastTodayRow();
    assert.equal((await f.run()).success, true);
    assert.deepEqual(f.effects,[['create',5],['select',5],['close',1]]);
    assert.equal(f.tabs.get(5).active,true);
    assert.equal(f.store.active[10],'s');
    assert.equal(f.store.spaces.some(s => s.temporaryTabs.includes(5)),false);
    assert(f.tabs.has(4));
});

test('last Today close reuses the exact local empty page, not a same-origin lookalike', async () => {
    const f = lastTodayRow();
    f.tabs.set(6,{id:6,windowId:10,url:f.url+'?lookalike'});
    f.tabs.set(7,{id:7,windowId:20,url:f.url});
    f.tabs.set(8,{id:8,windowId:10,url:f.url});
    assert.equal((await f.run()).success,true);
    assert.deepEqual(f.effects,[['select',8],['close',1]]);
});

test('last Today close without other-Space tabs in the window does not open a helper', async () => {
    const f=lastTodayRow();
    f.tabs.get(4).windowId=20;
    assert.equal((await f.run()).success,true);
    assert.deepEqual(f.effects,[['close',1]]);
});

test('failed empty page creation leaves the original tab open', async () => {
    const f=lastTodayRow();
    chrome.tabs.create=async()=>{throw Error('No empty page')};
    assert.equal((await f.run()).success,false);
    assert.deepEqual(f.effects,[]);
    assert(f.tabs.has(1));
});

for (const navigate of [false,true]) test('new activation during empty page creation wins, cleanup respects navigation: '+navigate, async () => {
    const f=lastTodayRow();
    f.hooks.afterCreate=tab=>{
        if(navigate)tab.url='https://elsewhere.test/';
        f.activate(4);
    };
    f.hooks.remove=id=>f.effects.push(['close',id]);
    assert.equal((await f.run()).success,false);
    assert.deepEqual(f.effects,navigate?[['create',5]]:[['create',5],['close',5]]);
    assert(f.tabs.has(1));
    assert.equal(f.tabs.get(4).active,true);
});

test('a deliberate switch during validation wins and no tab closes', async () => {
    const f = todayRowClose();
    f.hooks.get = id => { if (id === 3) f.activate(4); };
    assert.equal((await f.run()).success, false);
    assert.deepEqual(f.effects, []); assert.equal(f.tabs.get(4).active, true); assert.equal(f.events.size, 0);
});

test('a newer activation during the successor request is not overridden or retried', async () => {
    const f = todayRowClose(); f.hooks.afterSelect = () => f.activate(4);
    assert.equal((await f.run()).success, false);
    assert.deepEqual(f.effects, [['select', 3]]); assert(f.tabs.has(1));
    assert.equal(f.tabs.get(4).active, true); assert.equal(f.events.size, 0);
});

test('the new focus policy cannot be requested for a batch or a saved pin', async () => {
    const f = todayRowClose(); f.request.entries.push({tabId:2,url:f.tabs.get(2).url,bookmarkId:'pin',parentId:'root'});
    assert.equal((await f.run()).success, false);
    f.request.entries.shift(); assert.equal((await f.run()).success, false);
    assert.deepEqual(f.effects, []);
});

test('sender must be exact sidebar',()=>{let handler;globalThis.chrome={runtime:{id:'x',getURL:p=>`chrome-extension://x/${p}`,onMessage:{addListener:fn=>handler=fn}}};registerSelectedTabClose({});let result;handler({type:'closeSelectedTabs'},{id:'x',url:'https://untrusted.test/'},r=>result=r);assert.equal(result.success,false)});
test('mixed closed/live pin selection sends only frozen live IDs; clears selection',async()=>{let sent,cleared=0;const statuses=[];const selection={validate:()=>true,clear:()=>cleared++};const close=createSelectedTabClose({sendRequest:async r=>(sent=r,{success:true,completed:[2],uncertain:false}),showStatus:s=>statuses.push(s)});const action=close({windowId:10,spaceId:'s',bookmarkFolderId:'root',entries:[{tabId:null,bookmarkId:'closed'},{tabId:2,url:'https://a.test/2',bookmarkId:'pin',parentId:'root'}]},selection);assert.equal(action.count,1);await action.close();assert.equal(sent.entries.length,1);assert.equal(cleared,1);assert.match(statuses[0],/Saved pins and Favorites are kept/)});
test('stale UI snapshots do not send',async()=>{let sent=false;const action=createSelectedTabClose({sendRequest:()=>sent=true,showStatus:()=>{}})({entries:[{tabId:1,url:''}]},{validate:()=>false});await action.close();assert.equal(sent,false)});
test('shortcut handles exact rows, ignores editors/repeats/modifiers',()=>{const {document,window}=parseHTML('<html><body><div id="spacesList"><div class="tab"><input></div></div></body></html>');let closed=0;installSelectionCloseKeys(document,()=>({close:()=>closed++}));const fire=(target,props)=>{const e=new window.Event('keydown',{bubbles:true,cancelable:true});Object.assign(e,{key:'Delete',...props});target.dispatchEvent(e);return e};const row=document.querySelector('.tab');assert.equal(fire(row).defaultPrevented,true);fire(row,{key:'w',ctrlKey:true});fire(row.querySelector('input'));fire(row,{repeat:true});fire(row,{shiftKey:true});fire(row,{isComposing:true});assert.equal(closed,1)});

test('store finalizer failure retains committed progress',async()=>{const f=fixture();f.store.run=async fn=>{await fn();throw Error('flush failed')};const r=await f.run();assert.equal(r.success,false);assert.deepEqual(r.completed,[1,2]);assert.equal(r.uncertain,false)});


test('Ctrl+W and Cmd+W remain untouched by the selection close listener',()=>{
 const {document,window}=parseHTML('<html><body><div id="spacesList"><div class="tab"></div></div></body></html>');
 let captures=0;installSelectionCloseKeys(document,()=>{captures++;return {close(){throw Error('must not close')}}});
 for(const modifiers of [{ctrlKey:true},{metaKey:true}]){const e=new window.Event('keydown',{bubbles:true,cancelable:true});Object.assign(e,{key:'w',...modifiers});document.querySelector('.tab').dispatchEvent(e);assert.equal(e.defaultPrevented,false)}
 assert.equal(captures,0);
});

function pinnedRowClose() {
    const f = todayRowClose();
    f.request.entries = [{ tabId: 2, url: f.tabs.get(2).url, bookmarkId: 'pin', parentId: 'root' }];
    delete f.request.keepTodayFocus;
    delete f.request.reverseTodayOrder;
    f.activate(2);
    return f;
}

test('single pinned menu close uses a same-Space successor instead of the native foreign tab', async () => {
    const f = pinnedRowClose(), requests = [], messages = [];
    const close = createSelectedTabClose({ sendRequest: request => {
        requests.push(request); return closeSelectedTabs(f.store, request);
    }, showStatus: m => messages.push(m) });
    await close(f.request, { validate: () => true, clear() {} }).close();
    assert.deepEqual(f.effects, [['select', 1], ['close', 2]]);
    assert.equal(requests[0].keepPinnedFocus, true);
    assert.equal(f.tabs.get(1).active, true);
    assert.equal(f.store.active[10], 's');
    assert.equal(f.nodes[1].id, 'pin');
    assert.equal(f.bindings[2].bookmarkId, 'pin');
    assert.match(messages[0], /Saved pins and Favorites are kept/);
    assert.equal(f.events.size, 0);
});

test('active pin uses a same-Space live pin when no Today tab can be used', async () => {
    const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
    f.tabs.get(1).windowId = 20; f.tabs.delete(3); f.store.spaces[0].temporaryTabs = [1];
    f.tabs.set(6, { id: 6, windowId: 10, url: 'https://same-space-pin.test/' });
    f.nodes.push({ id: 'pin-sibling', parentId: 'root', url: 'https://same-space-pin.test/' });
    f.bindings[6] = {bookmarkId: 'pin-sibling'};
    f.store.spaces[0].spaceBookmarks.push(6);
    assert.equal((await f.run()).success, true);
    assert.deepEqual(f.effects, [['select', 6], ['close', 2]]);
    assert(f.tabs.has(4)); assert(f.tabs.has(6)); assert(f.tabs.has(1));
    assert.deepEqual(f.nodes.map(n => n.id), ['root', 'pin', 'pin-sibling']);
});

test('last live active pin keeps the Space with a verified quiet page', async () => {
    const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
    f.tabs.get(1).windowId = 20; f.tabs.delete(3); f.store.spaces[0].temporaryTabs = [1];
    const url = 'chrome-extension://test/empty-space.html';
    chrome.runtime = { getURL: name => 'chrome-extension://test/' + name };
    chrome.tabs.create = async params => {
        assert.deepEqual(params, { windowId: 10, url, active: false });
        f.effects.push(['create', 5]);
        f.tabs.set(5, {id:5, windowId:10, url, active:false});
        return { ...f.tabs.get(5) };
    };
    assert.equal((await f.run()).success, true);
    assert.deepEqual(f.effects, [['create', 5], ['select', 5], ['close', 2]]);
    assert.equal(f.tabs.get(5).active, true); assert(f.tabs.has(4));
    assert.equal(f.store.active[10], 's'); assert.equal(f.nodes[1].id, 'pin');
});

for (const role of ['inactive pin', 'foreign tab is in another window']) test('pinned row close leaves native focus alone if ' + role, async () => {
    const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
    if (role === 'inactive pin') f.activate(4);
    else { f.tabs.get(4).windowId = 20; f.tabs.get(1).windowId = 20; f.tabs.get(3).windowId = 20; }
    assert.equal((await f.run()).success, true);
    assert.deepEqual(f.effects, [['close', 2]]);
    assert.equal(f.nodes[1].id, 'pin');
});

test('later deliberate activation cancels active-pin close and is never overridden', async () => {
    const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
    f.hooks.get = id => { if (id === 1) f.activate(4); };
    assert.equal((await f.run()).success, false);
    assert.deepEqual(f.effects, []); assert.equal(f.tabs.get(4).active, true);
    assert(f.tabs.has(2)); assert.equal(f.nodes[1].id, 'pin'); assert.equal(f.events.size, 0);
});

test('pin successor that changed Space during validation cannot be activated', async () => {
    const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
    f.hooks.get = id => { if (id === 1) {
        f.store.spaces[0].temporaryTabs = [3];
        f.store.spaces[1].temporaryTabs.push(1);
    }};
    assert.equal((await f.run()).success, false);
    assert.deepEqual(f.effects, []); assert(f.tabs.has(2));
});

test('the singleton pin close policy rejects Today, mixed policies, and batch', async () => {
    for (const kind of ['today','mixed','batch']) {
        const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
        const today = { tabId:1,url:f.tabs.get(1).url };
        if(kind==='today') f.request.entries = [today];
        if(kind==='mixed') Object.assign(f.request,{ keepTodayFocus: true, reverseTodayOrder: false });
        if(kind==='batch') f.request.entries.push(today);
        assert.equal((await f.run()).success, false); assert.deepEqual(f.effects, []);
    }
});


for (const lost of [false, true]) test('real sidebar pinned minus event stays guarded, lost identity ' + lost, async () => {
    const f = pinnedRowClose();
    const { document, window } = parseHTML('<html><body><div id="spacesList"><div class="space active" data-space-id="s"><div data-tab-type="pinned"><div class="folder" data-bookmark-id="nested"><div><div class="tab" data-tab-id="2" data-bookmark-id="pin" data-url="https://a.test/2"><button type="button" class="tab-close">-</button></div></div></div></div></div></div></body></html>');
    f.nodes[1].parentId = 'nested';
    f.nodes.push({ id:'nested', parentId:'root' });
    const row = document.querySelector('.tab'), button = row.querySelector('button'), sends = [], reports = [];
    const selectedTabClose = createSelectedTabClose({
        sendRequest: message => { sends.push(message); return closeSelectedTabs(f.store, message); },
        showStatus: text => reports.push(text)
    });
    const closePinnedRow = createPinnedRowClose({
        getContext: () => ({windowId:10,activeSpaceId:'s',spaces:f.store.spaces}), selectedTabClose,
        showStatus: text => reports.push(text)
    });
    const source = readFileSync(new URL('../../sidebar.js', import.meta.url), 'utf8').replaceAll('\r','');
    const actionStart = source.indexOf("    actionButton.addEventListener('click', async (e) => {");
    const actionEnd = source.indexOf('    // --- Function to update display based on overrides ---', actionStart);
    const closeStart = source.indexOf('async function closeTab(tabElement,');
    const closeEnd = source.indexOf('async function createTabElement(', closeStart);
    assert(actionStart >= 0 && actionEnd > actionStart && closeStart >= 0 && closeEnd > closeStart);
    const init = new Function('actionButton','tabElement','tab','isPinned','isBookmarkOnly','spaces','activeSpaceId','Logger','isSplitPinUrl','closePinnedRow',
        source.slice(closeStart,closeEnd) + source.slice(actionStart,actionEnd));
    const add = button.addEventListener.bind(button);
    let closePromise;
    button.addEventListener = (name, handler) => add(name, event => { closePromise = handler(event); });
    init(button,row,{...f.tabs.get(2)},true,false,f.store.spaces,'s',{log(){}},() => false,closePinnedRow);
    if (lost) {
        delete row.dataset.bookmarkId;
        f.store.spaces[0].spaceBookmarks = [];
    }
    button.dispatchEvent(new window.Event('click',{bubbles:true,cancelable:true}));
    await closePromise;
    if (lost) {
        assert.deepEqual(sends, []);
        assert.deepEqual(f.effects, []);
        assert(f.tabs.has(2));
        return;
    }
    assert.equal(sends.length, 1);
    assert.deepEqual(sends[0].entries,[{tabId:2,url:'https://a.test/2',bookmarkId:'pin',parentId:'nested'}]);
    assert.equal(sends[0].keepPinnedFocus,true);
    assert.deepEqual(f.effects,[['select',1],['close',2]]);
    assert.deepEqual(f.nodes.map(n => n.id),['root','pin','nested']);
    assert(f.tabs.has(4)); assert.equal(f.tabs.get(4).active,false);
    assert.match(reports.join(' '),/Saved pins and Favorites are kept/);
});

test('pinned minus refuses a stale or detached row instead of direct native remove', async () => {
    const f = pinnedRowClose();
    const { document } = parseHTML('<html><body><div class="space" data-space-id="s"><div data-tab-type="pinned"><div class="tab" data-tab-id="7" data-bookmark-id="pin" data-url="https://a.test/2"></div></div></div></body></html>');
    const messages = [];
    const closePinnedRow = createPinnedRowClose({
        getContext: () => ({windowId:10,activeSpaceId:'s',spaces:f.store.spaces}),
        selectedTabClose: () => { throw Error('must not send'); }, showStatus: m => messages.push(m)
    });
    const row = document.querySelector('.tab');
    await closePinnedRow(row,2);
    row.dataset.tabId='2'; row.hidden = true;
    await closePinnedRow(row,2);
    row.hidden = false; row.remove();
    await closePinnedRow(row,2);
    assert.equal(messages.length,3); assert.deepEqual(f.effects,[]);
});

for (const scope of ['inactive', 'hidden', 'collapsed', 'inert', 'aria-hidden', 'offscreen Space']) {
    test('minus requires a visible live row in the current Space for ' + scope, async () => {
        const f = pinnedRowClose();
        const { document } = parseHTML('<main id="spacesList"><div class="space active" data-space-id="s"><div data-tab-type="pinned"><div class="tab" data-tab-id="2" data-bookmark-id="pin" data-url="https://a.test/2"></div></div></div></main>');
        const row = document.querySelector('.tab'), space = row.closest('.space');
        if (scope === 'inactive') space.classList.remove('active');
        if (scope === 'hidden') row.hidden = true;
        if (scope === 'collapsed') row.parentElement.className = 'pinned-tabs collapsed';
        if (scope === 'inert') space.setAttribute('inert','');
        if (scope === 'aria-hidden') row.setAttribute('aria-hidden','true');
        if (scope === 'offscreen Space') space.style.display = 'none';
        const minus = createPinnedRowClose({
            getContext: () => ({ windowId:10, activeSpaceId:'s', spaces:f.store.spaces }),
            selectedTabClose: () => assert.fail('hidden row requested close'), showStatus: () => {}
        });
        await minus(row, 2);
        assert.deepEqual(f.effects, []);
    });
}

for (const mode of ['provisional', 'recovery', 'inactive split', 'duplicate root', 'activation before queue', 'activation during preflight', 'source rebound', 'successor rebound']) {
    test('active-pin close refuses ' + mode + ' without removing a tab', async () => {
        const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
        if (mode === 'provisional') f.store.provisional = new Set([2]);
        if (mode === 'recovery') f.store.recoveryCandidates = new Set([2]);
        if (mode === 'inactive split') { f.tabs.get(2).splitViewId = 7; f.activate(1); }
        if (mode === 'duplicate root') f.store.spaces[1].bookmarkFolderId = 'root';
        if (mode === 'activation before queue') f.store.run = fn => { f.activate(4); return fn(); };
        if (mode === 'activation during preflight') f.hooks.get = id => { if (id === 2) f.activate(4); };
        if (mode === 'source rebound') {
            let reads = 0;
            f.hooks.get = id => { if (id === 2 && ++reads === 4) f.bindings[2].bookmarkId = 'new'; };
        }
        if (mode === 'successor rebound') {
            f.store.spaces[0].temporaryTabs = [];
            f.store.spaces[0].spaceBookmarks.push(6);
            f.tabs.set(6, { ...f.tabs.get(2), id:6, active:false });
            f.nodes.push({ id:'twin', parentId:'root', url:f.nodes[1].url });
            f.bindings[6] = { bookmarkId:'twin' };
            f.hooks.get = id => { if (id === 6) f.bindings[6].bookmarkId = 'new'; };
        }
        assert.equal((await f.run()).success, false);
        assert.deepEqual(f.removed, []);
        if (mode !== 'source rebound') assert.deepEqual(f.effects, []);
        assert(f.tabs.has(2));
        assert.equal(f.events.size, 0);
    });
}

test('an activation in another window does not invalidate an exact same-URL source close', async () => {
    const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
    f.tabs.get(1).url = f.tabs.get(2).url;
    f.hooks.get = () => f.activate(77, 99);
    assert.equal((await f.run()).success, true);
    assert.deepEqual(f.effects, [['select',1],['close',2]]);
    assert(f.tabs.has(1)); assert.equal(f.nodes[1].id, 'pin');
});

for (const mode of ['navigate', 'loading', 'detach', 'split', 'replaced', 'inactive detach', 'inactive split', 'inactive replaced', 'bookmark removed', 'bookmark moved',
    'ancestor moved', 'successor split', 'successor gone', 'successor bookmark', 'successor rebound',
    'unrelated tab', 'unrelated bookmark', 'unrelated binding', 'favicon']) {
    test('late active-pin close observation during final binding read: ' + mode, async () => {
        const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
        const attached = new Set();
        function event() {
            const listeners = new Set();
            return {
                addListener(fn) { listeners.add(fn); attached.add(fn); },
                removeListener(fn) { listeners.delete(fn); attached.delete(fn); },
                emit(...args) { for (const fn of listeners) fn(...args); }
            };
        }
        Object.assign(chrome.tabs, { onUpdated:event(), onRemoved:event(), onReplaced:event(), onDetached:event() });
        Object.assign(chrome.bookmarks, { onRemoved:event(), onMoved:event(), onChanged:event() });
        chrome.storage.onChanged = event();
        f.nodes.push({ id:'sub', parentId:'root' }, { id:'folder', parentId:'sub' });
        f.nodes[1].parentId = f.request.entries[0].parentId = 'folder';
        f.store.spaces[0].temporaryTabs = [];
        f.store.spaces[0].spaceBookmarks.push(6);
        f.tabs.set(6, { ...f.tabs.get(2), id:6, active:false });
        f.nodes.push({ id:'twin', parentId:'root', url:f.nodes[1].url });
        f.bindings[6] = { bookmarkId:'twin' };
        const inactive = mode.startsWith('inactive ');
        if (inactive) f.activate(1);
        let selected = false, afterNativeRead = false, fired = false, reads = 0;
        f.hooks.afterSelect = () => { selected = true; };
        f.hooks.get = id => { if (id === 2 && (selected || (inactive && ++reads === 2))) afterNativeRead = true; };
        f.hooks.binding = id => {
            if (!afterNativeRead || id !== 2 || fired) return;
            fired = true;
            const { tabs, bookmarks, storage } = chrome;
            const change = (tabId, delta) => tabs.onUpdated.emit(tabId, delta, Object.assign(f.tabs.get(tabId), delta));
            if (mode === 'navigate') change(2, { url:'https://unsaved.test/' });
            if (mode === 'loading') change(2, { status:'loading' });
            if (mode.endsWith('detach')) { f.tabs.get(2).windowId = 20; tabs.onDetached.emit(2, { oldWindowId:10 }); }
            if (mode === 'split' || mode === 'inactive split') change(2, { splitViewId:9 });
            if (mode.endsWith('replaced')) tabs.onReplaced.emit(22, 2);
            if (mode === 'bookmark removed') { f.nodes.splice(1, 1); bookmarks.onRemoved.emit('pin', { parentId:'folder' }); }
            if (mode === 'bookmark moved') { f.nodes[1].parentId = 'archive'; bookmarks.onMoved.emit('pin', { parentId:'archive' }); }
            if (mode === 'ancestor moved') { f.nodes[2].parentId = 'archive'; bookmarks.onMoved.emit('sub', { parentId:'archive' }); }
            if (mode === 'successor split') change(6, { splitViewId:9 });
            if (mode === 'successor gone') { f.tabs.delete(6); tabs.onRemoved.emit(6, { windowId:10 }); }
            if (mode === 'successor bookmark') { f.nodes.pop(); bookmarks.onRemoved.emit('twin', { parentId:'root' }); }
            if (mode === 'successor rebound' || mode === 'unrelated binding') {
                const target = mode === 'successor rebound' ? 6 : 4;
                const oldValue = { ...f.bindings };
                f.bindings[target] = { bookmarkId:'other' };
                storage.onChanged.emit({ pinnedTabStatesById:{ oldValue, newValue:f.bindings } }, 'local');
            }
            if (mode === 'unrelated tab') change(4, { url:'https://unsaved.test/' });
            if (mode === 'unrelated bookmark') bookmarks.onRemoved.emit('other', { parentId:'root' });
            if (mode === 'favicon') change(2, { favIconUrl:'https://example.test/icon.png' });
        };
        const result = await f.run();
        assert(fired);
        const ok = mode.startsWith('unrelated') || mode === 'favicon';
        assert.deepEqual(f.removed, ok ? [2] : []);
        assert.equal(result.success, ok);
        assert.deepEqual(f.effects.filter(([operation]) => operation === 'select'), inactive ? [] : [['select', 6]]);
        assert.equal(f.events.size, 0);
        assert.equal(attached.size, 0);
    });
}

for (const mode of ['load', 'navigate', 'split', 'reassigned']) {
    test('a new quiet successor must still belong to this close at dispatch: ' + mode, async () => {
        const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
        f.tabs.get(1).windowId = 20; f.tabs.delete(3);
        const events = new Set();
        chrome.tabs.onUpdated = { addListener:fn => events.add(fn), removeListener:fn => events.delete(fn) };
        chrome.runtime = { getURL:name => 'chrome-extension://test/' + name };
        chrome.tabs.create = async options => {
            f.tabs.set(5, { id:5, ...options });
            return { ...f.tabs.get(5) };
        };
        f.hooks.afterSelect = () => {
            f.hooks.binding = () => {
                delete f.hooks.binding;
                if (mode === 'reassigned') { f.store.spaces[1].temporaryTabs.push(5); return; }
                const change = mode === 'navigate' ? { url:'https://unsaved.test/' } :
                    mode === 'split' ? { splitViewId:7 } : { status:'loading', url:chrome.runtime.getURL('empty-space.html') };
                const tab = Object.assign(f.tabs.get(5), change);
                for (const fn of events) fn(5, change, tab);
            };
        };
        const result = await f.run();
        assert.deepEqual(f.removed, mode === 'load' ? [2] : []);
        assert.equal(result.success, mode === 'load');
        assert.equal(events.size, 0);
    });
}

for (const active of [true, false]) {
    for (const [reason, mutate] of Object.entries({
        'stale persisted Space': f => f.session.activeSpaces[10] = 'other',
        'unavailable session': f => f.session.spaceSession = false,
        'persisted recovery': f => f.session.spaceRecoveryCandidates.push(2),
        'pending layout recovery': f => f.store.layoutProvisional = new Set([2]),
        'protected Favorite recovery': f => f.store.favoriteStore = { recovery: { protects: t => t.id === 2 && t.windowId === 10 } }
    })) test((active ? 'active' : 'inactive') + ' pin close rejects ' + reason + ' before choosing a successor', async () => {
        const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
        if (!active) f.activate(1);
        mutate(f);
        assert.equal((await f.run()).success, false);
        assert.deepEqual(f.effects, []);
    });
    for (const [reason, mutate, allowed] of [
        ['recursive Arcify removal', f => {
            // Recursive folder removal sends only the ancestor notification.
            f.nodes.splice(0); chrome.bookmarks.onRemoved.emit('arc', { parentId:'places' });
        }],
        ['same-window active Space ABA', () => {
            chrome.storage.onChanged.emit({ activeSpaces: { oldValue: {10:'s'}, newValue:{10:'other'} } }, 'session');
            chrome.storage.onChanged.emit({ activeSpaces: { oldValue: {10:'other'}, newValue:{10:'s'} } }, 'session');
        }],
        ['pending session recovery', () => chrome.storage.onChanged.emit({
            spaceRecoveryCandidates: { oldValue: [], newValue: [2] }
        }, 'session')],
        ['window removal', () => chrome.windows.onRemoved.emit(10)],
        ['another window closing', () => chrome.windows.onRemoved.emit(11), true],
        ['other-window selection', () => chrome.storage.onChanged.emit({
            activeSpaces: { oldValue: {10:'s',11:'s'}, newValue:{10:'s',11:'another'} }
        }, 'session'), true],
        ['unrelated recovery', () => chrome.storage.onChanged.emit({
            spaceRecoveryCandidates: { oldValue: [], newValue: [4] }
        }, 'session'), true],
        ['unchanged bookmark identity', () => chrome.storage.onChanged.emit({
            pinnedTabStatesById: { oldValue: {2:{bookmarkId:'pin', pinnedUrl:'https://old.test/'}},
                newValue: {2:{bookmarkId:'pin', pinnedUrl:'https://pin.test/'}} }
        }, 'local'), true]
    ]) test((active ? 'active' : 'inactive') + ' pin close during final binding read, ' + reason, async () => {
        const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
        if (!active) f.activate(1);
        const listeners = new Set();
        const event = () => {
            const handlers = new Set();
            return {
                addListener(fn) { listeners.add(fn); handlers.add(fn); },
                removeListener(fn) { listeners.delete(fn); handlers.delete(fn); },
                emit(...args) { for (const fn of handlers) fn(...args); }
            };
        };
        chrome.windows.onRemoved = event();
        chrome.bookmarks.onRemoved = event();
        chrome.storage.onChanged = event();
        let reads = 0, selected = false, afterRead = false, fired = false;
        f.hooks.afterSelect = () => { selected = true; };
        f.hooks.get = id => { if (id === 2 && (selected || (!active && ++reads === 2))) afterRead = true; };
        f.hooks.binding = id => {
            if (id === 2 && afterRead && !fired) { fired = true; mutate(f); }
        };
        const result = await f.run();
        assert.equal(fired, true);
        assert.equal(result.success, Boolean(allowed));
        assert.deepEqual(f.removed, allowed ? [2] : []);
        assert.equal(listeners.size, 0);
    });
}
for (const mode of ['layout', 'protected']) test('pin close skips a successor in ' + mode + ' recovery', async () => {
    const f = pinnedRowClose(); f.request.keepPinnedFocus = true;
    if (mode === 'layout') f.store.layoutProvisional = new Set([1]);
    else f.store.favoriteStore = { recovery: { protects: tab => tab.id === 1 } };
    assert.equal((await f.run()).success, true);
    assert.deepEqual(f.effects, [['select', 3], ['close', 2]]);
});

// Keep the real queue, dispatch and activation handlers. A queued switch
// cannot update activeSpaces until after close releases the same queue.
function queuedPinClose(active) {
    const f = pinnedRowClose();
    f.request.keepPinnedFocus = true;
    if (!active) f.activate(1);
    chrome.storage.local = { get: async () => ({}) };
    const store = Object.assign(new SpaceStore(), {
        spaces: f.store.spaces, active: f.store.active, initialize: async () => {},
        persist: async () => { f.session.activeSpaces = { ...store.active }; }
    });
    const queued = [];
    const activateSpace = (spaceId, windowId = 10) => {
        queued.push(store.dispatch({ action:'activate', windowId, spaceId }));
    };
    return { ...f, queued, activateSpace, run: () => closeSelectedTabs(store, f.request) };
}

for (const active of [true, false]) for (const stage of ['before queue', 'preflight', 'late switch', 'away and back', 'other window', 'same Space']) {
    test((active ? 'active' : 'inactive') + ' pin minus observes a queued Space activation at ' + stage, async () => {
        const f = queuedPinClose(active);
        const allowed = stage === 'other window' || stage === 'same Space';
        let sourceReads = 0, selected = false;
        f.hooks.afterSelect = () => { selected = true; };
        f.hooks.get = id => { if (id === 2) sourceReads++; };
        f.hooks.binding = id => {
            if (id !== 2 || f.queued.length) return;
            if (stage !== 'preflight' && !(active ? selected : sourceReads === 2)) return;
            f.activateSpace(stage === 'same Space' ? 's' : 'other', stage === 'other window' ? 11 : 10);
            if (stage === 'away and back') f.activateSpace('s');
        };
        const closing = f.run();
        if (stage === 'before queue') f.activateSpace('other');
        const result = await closing;
        assert(f.queued.length);
        await Promise.all(f.queued);
        assert.equal(f.session.activeSpaces[10], allowed || stage === 'away and back' ? 's' : 'other');
        assert.equal(result.success, allowed);
        assert.equal(result.uncertain, false);
        assert.deepEqual(result.completed, allowed ? [2] : []);
        assert.deepEqual(f.removed, result.completed);
        assert.equal(f.tabs.has(2), !allowed);
        assert.equal(selected, active && !['before queue', 'preflight'].includes(stage));
        assert.deepEqual(f.effects, [...(selected ? [['select', 1]] : []), ...(allowed ? [['close', 2]] : [])]);
        assert.equal(f.nodes[1].id, 'pin');
        assert.equal(f.events.size, 0);
    });
}

for (const windowId of [10, 11]) test('queued Space activation in window ' + windowId + ' during pin quiet page creation', async () => {
    const f = queuedPinClose(true);
    f.tabs.delete(1); f.tabs.delete(3);
    chrome.runtime = { getURL: name => 'chrome-extension://test/' + name };
    chrome.tabs.create = async options => {
        f.effects.push(['create', 5]);
        f.tabs.set(5, { id:5, ...options });
        f.activateSpace('other', windowId);
        return { ...f.tabs.get(5) };
    };
    const result = await f.run();
    await Promise.all(f.queued);
    assert.equal(result.success, windowId !== 10);
    assert.deepEqual(f.effects, windowId === 10 ? [['create', 5], ['close', 5]] : [['create', 5], ['select', 5], ['close', 2]]);
    assert.equal(f.tabs.has(2), windowId === 10);
    assert.equal(f.tabs.has(5), windowId !== 10);
    assert.equal(f.events.size, 0);
});

for (const split of [false, true]) {
    test(`selection with a closed bookmark and one active live pin observes the live pin close policy (split=${split})`, async () => {
        const f = pinnedRowClose();
        const snapshot = { ...f.request, entries: [
            { bookmarkId: 'closed', parentId: 'root', tabId: null, url: 'https://closed.test/' },
            ...f.request.entries
        ] };
        if (split) {
            f.tabs.get(2).splitViewId = 0;
            f.tabs.get(3).splitViewId = 0;
        }
        let result;
        const action = createSelectedTabClose({
            sendRequest: async request => (result = await closeSelectedTabs(f.store, request)),
            showStatus() {}
        })(snapshot, { validate: () => true, clear() {} });
        assert.equal(action.count, 1);
        await action.close();
        assert.equal(result.success, !split);
        assert.deepEqual(f.effects, split ? [] : [['select', 1], ['close', 2]]);
        assert(f.tabs.has(3));
        assert.equal(f.nodes[1].id, 'pin');
    });
}

test('singleton bookmarked close requests from older panels preserve both native split peers', async () => {
    const f = pinnedRowClose();
    f.tabs.get(2).splitViewId = 0;
    f.tabs.get(3).splitViewId = 0;
    const result = await f.run();
    assert.equal(result.success, false);
    assert.deepEqual(result.completed, []);
    assert.deepEqual(f.effects, []);
    assert(f.tabs.has(2));
    assert(f.tabs.has(3));
});
