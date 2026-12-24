import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSelectedTabs, registerSelectedTabClose } from '../../selected-tab-close.js';
import { createSelectedTabClose, installSelectionCloseKeys } from '../../selected-tab-close-ui.js';
import { Utils } from '../../utils.js';
import { parseHTML } from 'linkedom';
function fixture() {
 const removed=[], hooks={}, bindings={2:{bookmarkId:'pin'}};
 const tabs=new Map([1,2,3].map(id=>[id,{id,windowId:10,url:`https://a.test/${id}`} ]));
 const store={spaces:[{id:'s',bookmarkFolderId:'root',temporaryTabs:[1,3],spaceBookmarks:[2]}],active:{10:'s'},run:fn=>fn(),isGlobalTab:id=>hooks.global===id,isTransientTab:id=>hooks.transient !== undefined && hooks.transient===(id?.id||id)};
 const nodes=[{id:'root',parentId:'arc'},{id:'pin',parentId:'root',url:'https://pin.test/'}];
 globalThis.chrome={windows:{get:async id=>({id,type:'normal'})},bookmarks:{get:async id=>nodes.filter(n=>n.id===id),search:async()=>[{id:'arc'}],getChildren:async id=>nodes.filter(n=>n.parentId===id)},tabs:{get:async id=>{await hooks.get?.(id);if(!tabs.has(id))throw Error('Missing');return {...tabs.get(id)};},remove:async id=>{removed.push(id);await hooks.remove?.(id);tabs.delete(id);}}};
 Utils.getPinnedTabState=async id=>{await hooks.binding?.(id);return bindings[id]};
 const request={windowId:10,spaceId:'s',bookmarkFolderId:'root',entries:[{tabId:1,url:tabs.get(1).url},{tabId:2,url:tabs.get(2).url,bookmarkId:'pin',parentId:'root'}]};
 return {removed,hooks,bindings,tabs,store,nodes,request,run:()=>closeSelectedTabs(store,request)};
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
