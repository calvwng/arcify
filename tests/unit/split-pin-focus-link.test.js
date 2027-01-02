import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { registerSplitPinMessages, runSplitPinAction, validSplitPinState, SPLIT_PINS_KEY, SPLIT_PIN_SESSION_KEY } from '../../split-pins.js';
import { SpaceStore } from '../../space-store.js';
import { registerSelectedRecoveryDiagnostics, SELECTED_RECOVERY_DIAGNOSTIC } from '../../selected-recovery-diagnostics.js';
import { DURABLE_LAYOUT_KEY, sealDurableLayout } from '../../durable-today-layout.js';
import { LAYOUT_GUARD_COUNT_KEYS } from '../../durable-layout-diagnostics.js';
import { FavoriteStore } from '../../favorite-store.js';
import { createFavoriteContinuity } from '../../favorite-continuity.js';
import { createTransientWindowStore } from '../../transient-window-store.js';
import { SPLIT_PIN_FOCUS_LINKS_KEY, sameFocusValue } from '../../split-pin-focus-links.js';
import { SAVED_SPLITS_KEY } from '../../saved-splits.js';
import { splitPinUrl } from '../../split-pin-identity.js';
import { Utils } from '../../utils.js';
const reorder = v => Array.isArray(v) ? v.map(reorder) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k,reorder(v[k])])) : v;
const events = () => ({ callbacks: [], addListener(fn) { this.callbacks.push(fn); }, removeListener(fn) { this.callbacks = this.callbacks.filter(f => f !== fn); } });
function fixture() {
    const effects = [], hooks = {}, data = {}, listeners = [];
    const tabs = [1, 2].map((id, index) => ({ id, windowId: 10, url: `https://page.test/${id}`, title: `Page ${id}`, index, groupId: -1, pinned: false, splitViewId: 70, incognito: false }));
    const copy = x => structuredClone(x);
    const store = { spaces: [{ id: 's', bookmarkFolderId: 'root', temporaryTabs: [1, 2], spaceBookmarks: [] }], active: { 10: 's' },
        run: fn => fn(), isGlobalTab: id => hooks.global === id,
        insertCreatedToday(space, tab) { space.temporaryTabs.push(tab.id); }, rebaseSectionRanks() {},
        async persist(options = {}) { effects.push('persist'); await hooks.persist?.(); await options.beforeWrite?.(); effects.push('persistCommitted'); } };
    globalThis.chrome = {
        runtime: { id: 'test', getURL: p => `chrome-extension://test/${p}`, onMessage: { addListener: fn => listeners.push(fn) } },
        windows: { async get(id) { return { id, type: 'normal', incognito: false, ...hooks.window }; } },
        storage: { local: {
            async get(key) { effects.push(['read', key]); return Object.fromEntries([].concat(key).map(k=>[k,k === 'pinnedTabStatesById' ? hooks.bindings || {} : copy(data[k])])); },
            async set(values) { effects.push('save'); Object.assign(data, copy(values)); await hooks.localSet?.(values); }
        } },
        tabs: {
            async query({ windowId } = {}) { await hooks.query?.(); return copy(tabs.filter(t => windowId === undefined || t.windowId === windowId)); },
            async get(id) { await hooks.get?.(id); return copy(tabs.find(t => t.id === id)); },
            async create(options) { effects.push(['create', options]); await hooks.create?.(); const tab = { ...copy(tabs[0]), id: Math.max(...tabs.map(t => t.id)) + 1, index: tabs.length, url: options.url, splitViewId: -1 }; tabs.push(tab); return copy(tab); },
            async update(id, update) { effects.push(['update', id, update]); await hooks.update?.(); Object.assign(tabs.find(t => t.id === id), update); return copy(tabs.find(t=>t.id===id)); },
            async createSplit(ids) { effects.push(['split', ids]); for (const id of ids) tabs.find(t => t.id === id).splitViewId = 80; return 80; },
            async unsplit() {}, async move() { throw new Error('Unexpected move'); }
        }
    };
    const nodes = [{ id: 'arc', title: 'Arcify', parentId: '0' }, { id: 'root', title: 'Personal', parentId: 'arc' }];
    let next = 100;
    chrome.bookmarks = {
        async get(id) { return nodes.filter(n => [].concat(id).includes(n.id)).map(copy); },
        async getChildren(id) { return nodes.filter(n => n.parentId === id).map(copy); },
        async search(q) { return nodes.filter(n => Object.entries(q).every(([k,v]) => n[k] === v)).map(copy); },
        async create(input) { effects.push(['bookmark', input]); const item = { id: String(next++), ...input }; const siblings = nodes.filter(n => n.parentId === input.parentId); const before = siblings[input.index]; nodes.splice(before ? nodes.indexOf(before) : nodes.length, 0, item); await hooks.bookmarkCreate?.(); return copy(item); }
    };
    for (const key of ['onMoved', 'onRemoved', 'onChanged']) chrome.bookmarks[key] = events();
    chrome.bookmarks.remove = async id => { await hooks.beforeRemove?.(); const at = nodes.findIndex(n => n.id === id); if (at < 0) throw new Error('Missing bookmark'); nodes.splice(at, 1); effects.push(['bookmarkRemove', id]); await hooks.afterRemove?.(); };
    for (const key of ['onCreated','onUpdated','onRemoved','onReplaced','onAttached','onDetached','onMoved']) chrome.tabs[key] = events();
    chrome.windows.onRemoved = events();
    chrome.storage.onChanged = events();
    const session = {};
    chrome.storage.session = { async get(key) { return { [key]: hooks.reorderStorage ? reorder(copy(session[key])) : copy(session[key]) }; }, async set(value) { await hooks.beforeSessionSet?.(value); Object.assign(session, copy(value)); await hooks.afterSessionSet?.(value); } };
    chrome.tabs.remove = async ids => { effects.push(['remove', ids]); for (const id of [].concat(ids)) { const i = tabs.findIndex(t => t.id === id); if (i >= 0) tabs.splice(i, 1); } };
    Utils._pinnedStateChain = Promise.resolve();
    const request = { type: 'savedSplitAction', action: 'save', windowId: 10, spaceId: 's', bookmarkFolderId: 'root', entries: tabs.map(t => ({ tabId: t.id, url: t.url, index: t.index, groupId: t.groupId, pinned: t.pinned, splitViewId: t.splitViewId })) };
    return { nodes, session, tabs, effects, hooks, data, store, request, listeners, run: extra => runSplitPinAction(store, { ...request, type: 'splitPinAction', action: 'pin', ...extra }) };
}


async function ready() { const f=fixture(); const {bookmarkId}=await f.run(); delete f.session[SPLIT_PIN_SESSION_KEY]; f.bookmarkId=bookmarkId; f.action=(action,extra={})=>f.run({action,bookmarkId,...extra}); return f; }
async function link(f) { const c=await f.action('attachCandidates'); assert.equal(c.candidates.length,1); return f.action('attach',{candidateToken:c.candidates[0].candidateToken}); }
const terminalNoOffer="Couldn't confirm focus on this split. No new tabs were opened.";
const noCreates=f=>assert.equal(f.effects.filter(e=>e[0]==='create').length,0);
test('explicit focus link never becomes strong witness or hides Today; worker replacement focuses exact pair',async()=>{
 const f=await ready(); const before=structuredClone(f.data); await link(f);
 assert.deepEqual(f.data,before); assert.equal(f.session[SPLIT_PIN_SESSION_KEY],undefined);
 assert.deepEqual((await f.action('list')).pins[0].tabIds,[]);
 f.store={...f.store}; f.action=(action,extra={})=>runSplitPinAction(f.store,{...f.request,type:'splitPinAction',action,bookmarkId:f.bookmarkId,...extra});
 assert.equal((await f.action('activate')).focusOnly,true); noCreates(f);
 await assert.rejects(f.action('close')); assert.equal(f.tabs.length,2);
});
for (const kind of ['dissolve','navigation','private','loading','binding','global','layout provisional','protected Favorite','pending creation','layout creation','root','pin','space','removed']) test(`stale ${kind} choice is rejected`,async()=>{
 const f=await ready(), c=await f.action('attachCandidates');
 if(kind==='dissolve')f.tabs[1].splitViewId=-1;
 if(kind==='navigation')f.tabs[0].url='https://different.test';
 if(kind==='private')f.tabs[0].incognito=true;
 if(kind==='loading')f.tabs[0].status='loading';
 if(kind==='binding')f.hooks.bindings={1:{bookmarkId:'x'}};
 if(kind==='global')f.hooks.global=1;
 if(kind==='pending creation')f.store.pendingCreations=new Set([1]);
 if(kind==='layout creation')f.store.layoutObservedCreations=new Map([[1,{windowId:10}]]);
 if(kind==='layout provisional')f.store.layoutProvisional=new Set([1]);
 if(kind==='protected Favorite')f.store.favoriteStore={recovery:{protects:t=>t.id===1&&t.windowId===10}};
 if(kind==='root')f.store.spaces[0].bookmarkFolderId='else';
 if(kind==='pin')f.nodes.find(n=>n.id===f.bookmarkId).title='Changed';
 if(kind==='space')f.store.active[10]='other';
 if(kind==='removed')f.tabs.pop();
 await assert.rejects(f.action('attach',{candidateToken:c.candidates[0].candidateToken})); noCreates(f);
});
test('same URL unsplit twin is never chosen or focused',async()=>{
 const f=await ready(); f.tabs.push({...f.tabs[0],id:3,index:2,splitViewId:-1});f.store.spaces[0].temporaryTabs.push(3);
 await link(f); await f.action('activate'); assert.equal(f.tabs[2].active,undefined); noCreates(f);
});
test('stale linked receipt blocks fallback; partial native group after unlink requires explicit Open new',async()=>{
 const f=await ready(); await link(f);f.tabs[1].splitViewId=-1;
 await assert.rejects(f.action('activate'));noCreates(f);
 const c=await f.action('attachCandidates');assert.ok(c.unlinkToken);await f.action('unlinkFocus',{candidateToken:c.unlinkToken});noCreates(f);
 const pending=await f.action('activate');assert.equal(pending.openReview,true);noCreates(f);
 await f.action('openNew',{candidateToken:pending.openNewToken});assert.equal(f.effects.filter(e=>e[0]==='create').length,2);
});
test('old chooser cannot survive worker replacement',async()=>{
 const f=await ready(), c=await f.action('attachCandidates');f.store={...f.store};
 await assert.rejects(runSplitPinAction(f.store,{...f.request,type:'splitPinAction',action:'attach',bookmarkId:f.bookmarkId,candidateToken:c.candidates[0].candidateToken}));noCreates(f);
});
test('pending write acknowledgement and rollback failure leaves no focus or ownership',async()=>{
 const f=await ready(), c=await f.action('attachCandidates');let writes=0;
 f.hooks.beforeSessionSet=()=>{if(++writes>1)throw Error('rollback unavailable');};f.hooks.afterSessionSet=()=>{throw Error('ack lost');};
 await assert.rejects(f.action('attach',{candidateToken:c.candidates[0].candidateToken}));
 assert.equal(f.session[SPLIT_PIN_FOCUS_LINKS_KEY][`10:${f.bookmarkId}`].phase,'pending');
 await assert.rejects(f.action('activate'));assert.equal(f.session[SPLIT_PIN_SESSION_KEY],undefined);noCreates(f);
});
test('linked write acknowledgement plus rollback failure leaves advisory receipt only',async()=>{
 const f=await ready(), c=await f.action('attachCandidates');let writes=0;
 f.hooks.beforeSessionSet=()=>{if(++writes>2)throw Error('rollback unavailable');};f.hooks.afterSessionSet=()=>{if(writes===2)throw Error('ack lost');};
 await assert.rejects(f.action('attach',{candidateToken:c.candidates[0].candidateToken}));
 assert.equal(f.session[SPLIT_PIN_SESSION_KEY],undefined);assert.deepEqual((await f.action('list')).pins[0].tabIds,[]);
 await f.action('activate');noCreates(f);await assert.rejects(f.action('close'));
});
test('inactive focus result is not reported confirmed',async()=>{
 const f=await ready();await link(f);chrome.tabs.update=async()=>({...f.tabs[0],active:false});
 await assert.rejects(f.action('activate'),/could not be confirmed/);noCreates(f);
});
test('late lifecycle event during post-focus reads is not reported confirmed',async()=>{
 const f=await ready();await link(f);f.hooks.update=()=>{f.hooks.query=()=>chrome.tabs.onUpdated.callbacks.forEach(fn=>fn());};
 await assert.rejects(f.action('activate'),/could not be confirmed/);noCreates(f);
});
test('queued same-target submits have one winner and no native mutation',async()=>{
 const f=await ready();f.store.chain=Promise.resolve();f.store.initialized=false;f.store.initialize=async()=>{};f.store.forgetTransientOwnership=()=>{};f.store.run=SpaceStore.prototype.run;
 const c=await f.action('attachCandidates'); const results=await Promise.allSettled([1,2].map(()=>f.action('attach',{candidateToken:c.candidates[0].candidateToken})));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);noCreates(f);
});
test('malformed scoped receipt blocks fallback but permits explicit unlink',async()=>{
 const f=await ready();f.session[SPLIT_PIN_FOCUS_LINKS_KEY]={[`10:${f.bookmarkId}`]:null};await assert.rejects(f.action('activate'));noCreates(f);
 const c=await f.action('attachCandidates');await f.action('unlinkFocus',{candidateToken:c.unlinkToken});assert.deepEqual(f.session[SPLIT_PIN_FOCUS_LINKS_KEY],{});
});
test('duplicate intact same-URL pairs stay distinct explicit choices',async()=>{
 const f=await ready();f.tabs.push(...f.tabs.map(t=>({...t,id:t.id+2,index:t.index+2,splitViewId:71})));f.store.spaces[0].temporaryTabs.push(3,4);
 const c=await f.action('attachCandidates');assert.equal(c.candidates.length,2);await f.action('attach',{candidateToken:c.candidates[1].candidateToken});await f.action('activate');
 assert.equal(f.tabs[2].active,true);assert.equal(f.tabs[0].active,undefined);noCreates(f);
});
test('late strong claim blocks old candidate and cannot be overwritten',async()=>{
 const f=await ready(),c=await f.action('attachCandidates');f.session[SPLIT_PIN_SESSION_KEY]={'10:other':{windowId:10,spaceId:'s',bookmarkId:'other',tabIds:[1,2],splitViewId:70}};
 await assert.rejects(f.action('attach',{candidateToken:c.candidates[0].candidateToken}));assert.ok(f.session[SPLIT_PIN_SESSION_KEY]['10:other']);noCreates(f);
});
test('late advisory claim blocks old candidate without rewriting the newer receipt',async()=>{
 const f=await ready(),c=await f.action('attachCandidates');const claim={unexpected:true};f.session[SPLIT_PIN_FOCUS_LINKS_KEY]={[`10:${f.bookmarkId}`]:claim};
 await assert.rejects(f.action('attach',{candidateToken:c.candidates[0].candidateToken}));assert.deepEqual(f.session[SPLIT_PIN_FOCUS_LINKS_KEY][`10:${f.bookmarkId}`],claim);
});
test('lifecycle event invalidates a chooser even when exact descriptors return',async()=>{
 const f=await ready(),c=await f.action('attachCandidates');chrome.tabs.onUpdated.callbacks.forEach(fn=>fn());await assert.rejects(f.action('attach',{candidateToken:c.candidates[0].candidateToken}));noCreates(f);
});
test('unchanged strong witness activation remains normal',async()=>{
 const f=fixture(),{bookmarkId}=await f.run();assert.equal((await f.run({action:'activate',bookmarkId})).reused,true);assert.equal(f.session[SPLIT_PIN_FOCUS_LINKS_KEY],undefined);
});
function anotherPin(f) {
 const recipe={...structuredClone(f.data[SAVED_SPLITS_KEY][0]),id:'another'};f.data[SAVED_SPLITS_KEY].push(recipe);
 const pin={...f.data[SPLIT_PINS_KEY].pins[0],recipeId:recipe.id,bookmarkId:'another'};f.data[SPLIT_PINS_KEY].pins.push(pin);
 f.nodes.push({...f.nodes.find(n=>n.id===f.bookmarkId),id:'another',url:splitPinUrl(recipe.id)});return 'another';
}
test('active advisory ownership rejects competing pin and malformed claims fail closed',async()=>{
 const f=await ready();await link(f);anotherPin(f);
 assert.equal((await f.action('attachCandidates',{bookmarkId:'another'})).candidates.length,0);
 const original=f.session[SPLIT_PIN_FOCUS_LINKS_KEY][`10:${f.bookmarkId}`];f.session[SPLIT_PIN_FOCUS_LINKS_KEY]={'wrong-key':original};
 assert.equal((await f.action('attachCandidates',{bookmarkId:'another'})).candidates.length,0);noCreates(f);
});
test('deleted original marker allows new explicit link; revival fails closed without record deletion',async()=>{
 const f=await ready();await link(f);anotherPin(f);const node=f.nodes.find(n=>n.id===f.bookmarkId);f.nodes.splice(f.nodes.indexOf(node),1);
 const c=await f.action('attachCandidates',{bookmarkId:'another'});assert.equal(c.candidates.length,1);await f.action('attach',{bookmarkId:'another',candidateToken:c.candidates[0].candidateToken});
 assert.equal(Object.keys(f.session[SPLIT_PIN_FOCUS_LINKS_KEY]).length,2);await f.action('activate',{bookmarkId:'another'});noCreates(f);
 f.nodes.push(node);await assert.rejects(f.action('activate',{bookmarkId:'another'}));await assert.rejects(f.action('activate'));noCreates(f);
});
test('moved-window original IDs permit explicit new link without granting old window authority',async()=>{
 const f=await ready();await link(f);anotherPin(f);f.tabs.forEach(t=>t.windowId=20);f.store.active[20]='s';
 const c=await f.action('attachCandidates',{windowId:20,bookmarkId:'another'});assert.equal(c.candidates.length,1);
 await f.action('attach',{windowId:20,bookmarkId:'another',candidateToken:c.candidates[0].candidateToken});await f.action('activate',{windowId:20,bookmarkId:'another'});
 await assert.rejects(f.action('activate'));noCreates(f);
});
test('same pin links distinct pairs in different windows without cross-window focus',async()=>{
 const f=await ready();await link(f);f.tabs.push(...f.tabs.map(t=>({...t,id:t.id+10,windowId:20})));f.store.spaces[0].temporaryTabs.push(11,12);f.store.active[20]='s';
 const c=await f.action('attachCandidates',{windowId:20});assert.equal(c.candidates.length,1);await f.action('attach',{windowId:20,candidateToken:c.candidates[0].candidateToken});
 await f.action('activate',{windowId:20});assert.equal(f.tabs.find(t=>t.id===11).active,true);assert.equal(f.tabs.find(t=>t.id===1).active,undefined);noCreates(f);
});
test('missing link never auto-associates existing same-URL pair; opening fresh is explicit',async()=>{
 const f=await ready();assert.deepEqual((await f.action('list')).pins[0].tabIds,[]);assert.equal(f.session[SPLIT_PIN_FOCUS_LINKS_KEY],undefined);
 const pending=await f.action('activate');assert.equal(pending.openReview,true);noCreates(f);
 await f.action('openNew',{candidateToken:pending.openNewToken});assert.equal(f.effects.filter(e=>e[0]==='create').length,2);assert.equal(f.session[SPLIT_PIN_FOCUS_LINKS_KEY],undefined);
});
test('semantic equality ignores only object key ordering recursively, not values/presence/array order',()=>{
 const a={windowId:10,entries:[{tabId:1,url:'https://a.test'},{tabId:2,url:'https://b.test'}],target:{space:{id:'s',bookmarkFolderId:'root'}}};
 assert.equal(sameFocusValue(a,reorder(a)),true);
 for(const mutate of [v=>v.entries.reverse(),v=>v.entries[0].url='https://changed.test',v=>v.windowId='10',v=>v.extra=null,v=>delete v.target.space.id]){const b=structuredClone(a);mutate(b);assert.equal(sameFocusValue(a,reorder(b)),false);}
 assert.equal(sameFocusValue({a:undefined},{}),false);assert.equal(sameFocusValue([1,2],{'0':1,'1':2}),false);
});
test('Chrome-style recursively reordered storage readback commits and focuses exact pair',async()=>{
 const f=await ready();f.hooks.reorderStorage=true;await link(f);
 assert.equal(f.session[SPLIT_PIN_FOCUS_LINKS_KEY][`10:${f.bookmarkId}`].phase,'linked');
 assert.equal((await f.action('activate')).focused,true);noCreates(f);assert.equal(f.session[SPLIT_PIN_SESSION_KEY],undefined);
});
for(const mutation of ['url','pane-order','extra-key'])test(`reordered storage still refuses real ${mutation} change without overwriting it`,async()=>{
 const f=await ready();f.hooks.reorderStorage=true;const c=await f.action('attachCandidates');let writes=0;
 f.hooks.afterSessionSet=()=>{if(++writes===1){const r=f.session[SPLIT_PIN_FOCUS_LINKS_KEY][`10:${f.bookmarkId}`];if(mutation==='url')r.entries[0].url='https://changed.test';if(mutation==='pane-order')r.entries.reverse();if(mutation==='extra-key')r.extra=true;}};
 await assert.rejects(f.action('attach',{candidateToken:c.candidates[0].candidateToken}));assert.equal(writes,1);assert.equal(f.session[SPLIT_PIN_FOCUS_LINKS_KEY][`10:${f.bookmarkId}`].phase,'pending');noCreates(f);
});
test('reordered pending receipt with lost acknowledgement is exactly rolled back',async()=>{
 const f=await ready();f.hooks.reorderStorage=true;let writes=0;f.hooks.afterSessionSet=()=>{if(++writes===1)throw Error('lost ack');};
 await assert.rejects(link(f));assert.equal(writes,2);assert.deepEqual(f.session[SPLIT_PIN_FOCUS_LINKS_KEY],{});noCreates(f);
});
test('reordered replacement receipt failure restores exact existing predecessor, not a newer receipt',async()=>{
 const f=await ready();f.hooks.reorderStorage=true;await link(f);const before=structuredClone(f.session[SPLIT_PIN_FOCUS_LINKS_KEY]);const c=await f.action('attachCandidates');let writes=0;
 f.hooks.afterSessionSet=()=>{if(++writes===1)throw Error('lost ack');};
 await assert.rejects(f.action('attach',{candidateToken:c.candidates[0].candidateToken}));assert.deepEqual(f.session[SPLIT_PIN_FOCUS_LINKS_KEY],reorder(before));assert.equal((await f.action('activate')).focused,true);noCreates(f);
});
test('reordered final linked receipt lost acknowledgement is rolled back without ownership',async()=>{
 const f=await ready();f.hooks.reorderStorage=true;let writes=0;f.hooks.afterSessionSet=()=>{if(++writes===2)throw Error('lost final ack');};
 await assert.rejects(link(f));assert.equal(writes,3);assert.deepEqual(f.session[SPLIT_PIN_FOCUS_LINKS_KEY],{});assert.equal(f.session[SPLIT_PIN_SESSION_KEY],undefined);noCreates(f);
});

const emitUpdate = (id, change) => chrome.tabs.onUpdated.callbacks.forEach(fn => fn(id, change));
const focusConfirm=(f,t)=>runSplitPinAction(f.store,{type:'splitPinAction',action:'confirmFocus',windowId:10,spaceId:'s',bookmarkFolderId:'root',bookmarkId:f.bookmarkId,confirmationToken:t.confirmationToken});
async function loadingFixture() {
 const f=await ready();await link(f);f.tabs.forEach(t=>t.status='complete');
 const event=()=>({callbacks:new Set(),addListener(fn){this.callbacks.add(fn);},removeListener(fn){this.callbacks.delete(fn);},fire(...args){for(const fn of this.callbacks)fn(...args);}});
 chrome.tabs.onActivated=event();chrome.windows.onFocusChanged=event();chrome.storage.onChanged=event();
 f.store.chain=Promise.resolve();f.store.initialized=false;f.store.initialize=async()=>{};f.store.forgetTransientOwnership=()=>{};f.store.run=SpaceStore.prototype.run;
 f.hooks.update=()=>{f.tabs[0].status='loading';f.tabs[0].pendingUrl=f.tabs[0].url;};
 f.begin=()=>f.action('activate',{deferFocusConfirmation:true});
 return f;
}
test('same exact pending URL after successful activation without loading needs no deferred proof',async()=>{
 const f=await loadingFixture();
 f.hooks.update=()=>f.tabs.forEach(t=>{t.pendingUrl=t.url;});
 assert.deepEqual(await f.begin(),{focused:true,focusOnly:true,tabIds:[1,2]});noCreates(f);
 assert.deepEqual(f.effects.filter(e=>e[0]==='update'),[['update',1,{active:true}]]);
});
for(const pending of ['same','https://page.test/1#different',null,false,0,{}])test(`preflight refuses pending ${JSON.stringify(pending)}`,async()=>{
 const f=await loadingFixture();f.tabs[0].pendingUrl=pending==='same'?f.tabs[0].url:pending;
 await assert.rejects(f.begin(),e=>!e.message.includes('Focus may have changed'));
 assert.equal(f.effects.filter(e=>e[0]==='update').length,0);noCreates(f);
});
for(const mode of ['window-away','window-aba','unknown-pane','revision-only','unsupported','offered'])test(`worker activation returns truthful lifetime wording for ${mode}`,async()=>{
 const f=await loadingFixture(),before=structuredClone({session:f.session,data:f.data,spaces:f.store.spaces});
 let writes=0;
 f.hooks.beforeSessionSet=()=>{writes++;};
 f.hooks.localSet=()=>{writes++;};
 if(mode==='unsupported')delete chrome.windows.onFocusChanged;
 f.hooks.update=()=>{
  f.tabs[0].status='loading';
  if(mode==='window-away'||mode==='window-aba')chrome.windows.onFocusChanged.fire(11);
  if(mode==='window-aba')chrome.windows.onFocusChanged.fire(10);
  if(mode==='unknown-pane')f.tabs[1].status='unloaded';
  if(mode==='revision-only'){
   emitUpdate(1,{status:'loading'});f.tabs[0].status='complete';emitUpdate(1,{status:'complete'});
  }
 };
 registerSplitPinMessages(f.store);
 const message=(action,extra={})=>new Promise(resolve=>{
  const request={type:'splitPinAction',action,windowId:10,spaceId:'s',bookmarkFolderId:'root',bookmarkId:f.bookmarkId,...extra};
  assert.equal(f.listeners.at(-1)(request,{id:'test',url:'chrome-extension://test/sidebar.html'},resolve),true);
 });
 const reply=await message('activate',{deferFocusConfirmation:true});
 if(mode==='offered'){
  assert.equal(reply.success,true);
  assert.equal(reply.pendingMessage,'Focus verification is pending because page loading changed during activation. The existing link was kept; no second activation or fresh pair was attempted.');
  assert.equal(typeof reply.confirmationToken,'string');
  assert.equal(reply.activeTabId,1);
  f.tabs[0].status='complete';
  assert.deepEqual(await message('confirmFocus',{confirmationToken:reply.confirmationToken}),{success:true,confirmed:true});
 }else{
  assert.deepEqual(reply,{success:false,error:terminalNoOffer});
  assert.equal(chrome.tabs.onActivated.callbacks.size,0);
 }
 assert.equal(writes,0);
 assert.deepEqual({session:f.session,data:f.data,spaces:f.store.spaces},before);
 assert.deepEqual(f.tabs.map(({id,splitViewId})=>[id,splitViewId]),[[1,70],[2,70]]);
 assert.deepEqual(f.effects.filter(e=>e[0]==='update'),[['update',1,{active:true}]]);
 noCreates(f);
});
for(const mode of ['first-pane','second-pane','unlinked-identical','malformed','pending-receipt','stale-identity','loading',
    'pending-url','conflicting-link','strong-witness','global','inactive','two-active'])test(`list paints only the active exact receipt: ${mode}`,async()=>{
 const f=await loadingFixture();
 f.tabs[mode==='second-pane'?1:0].active=true;
 const key=`10:${f.bookmarkId}`, links=f.session[SPLIT_PIN_FOCUS_LINKS_KEY], record=links[key];
 if(mode==='unlinked-identical')delete links[key];
 if(mode==='malformed')links[key]={entries:{some:true}};
 if(mode==='pending-receipt')record.phase='pending';
 if(mode==='stale-identity'){f.tabs[1].id=3;f.store.spaces[0].temporaryTabs=[1,3];}
 if(mode==='loading')f.tabs[1].status='loading';
 if(mode==='pending-url')f.tabs[1].pendingUrl=f.tabs[1].url;
 if(mode==='conflicting-link'){
  links['10:other']={...structuredClone(record),bookmarkId:'other'};
  links['10:other'].target.bookmark.id='other';
  links['10:other'].entries[0].tabId=2;
  links['10:other'].entries[1].tabId=1;
  f.nodes.push({...f.nodes.find(node=>node.id===f.bookmarkId),id:'other'});
 }
 if(mode==='strong-witness')f.session[SPLIT_PIN_SESSION_KEY]={[key]:{bookmarkId:f.bookmarkId,spaceId:'s',windowId:10,tabIds:[1,2],splitViewId:70}};
 if(mode==='global')f.hooks.global=2;
 if(mode==='inactive')f.tabs[0].active=false;
 if(mode==='two-active')f.tabs[1].active=true;
 let writes=0,queries=0;f.hooks.beforeSessionSet=()=>writes++;f.hooks.localSet=()=>writes++;f.hooks.query=()=>queries++;
 const before=structuredClone({session:f.session,data:f.data,spaces:f.store.spaces});
 const result=await f.action('list');
 const eligible=['first-pane','second-pane','inactive','two-active'].includes(mode);
 assert.deepEqual(result.linkedSplitIndicators,eligible?[{bookmarkId:f.bookmarkId,paneIds:[1,2]}]:undefined);
 assert.equal(result.activePaneId,eligible?(mode==='first-pane'?1:mode==='second-pane'?2:null):undefined);
 const pin=result.pins.find(pin=>pin.bookmarkId===f.bookmarkId);
 assert.deepEqual(pin.tabIds,mode==='strong-witness'?[1,2]:[]);
 assert.equal(pin.releaseAllowed,mode==='strong-witness');
 assert.equal(f.effects.filter(e=>e[0]==='update').length,0);
 assert.deepEqual({session:f.session,data:f.data,spaces:f.store.spaces},before);
 assert.equal(writes,0);assert.equal(queries,1);noCreates(f);
});
test('one read-only proof confirms exact settled pair outside real FIFO',async()=>{
 const f=await loadingFixture(),before=structuredClone({session:f.session,data:f.data,spaces:f.store.spaces});
 const ticket=await f.begin();assert.match(ticket.pendingMessage,/verification is pending/);
 assert(!ticket.focused&&ticket.confirmationToken);
 chrome.tabs.onActivated.fire({windowId:10,tabId:1});
 const result=focusConfirm(f,ticket);assert.deepEqual(await focusConfirm(f,ticket),{confirmed:false});
 assert.equal(await f.store.run(()=>{f.tabs[0].status='complete';emitUpdate(1,{status:'complete'});return 'unblocked';}),'unblocked');
 assert.deepEqual(await result,{confirmed:true});
 assert.deepEqual(await focusConfirm(f,ticket),{confirmed:false});
 assert.deepEqual({session:f.session,data:f.data,spaces:f.store.spaces},before);
 assert.deepEqual(f.effects.filter(e=>e[0]==='update'),[['update',1,{active:true}]]);
 assert.equal(chrome.tabs.onActivated.callbacks.size,0);noCreates(f);
});
for(const mode of ['same-receipt-reordered','unrelated-receipt','removed','changed-url','pane-order','extra-key'])test(`deferred focus receipt event: ${mode}`,async()=>{
 const f=await loadingFixture(),ticket=await f.begin();assert(ticket.confirmationToken);
 f.tabs[0].status='complete';
 const key=`10:${f.bookmarkId}`,oldValue=structuredClone(f.session[SPLIT_PIN_FOCUS_LINKS_KEY]);
 const newValue=reorder(oldValue);
 assert.notEqual(JSON.stringify(newValue[key]),JSON.stringify(oldValue[key]));
 if(mode==='unrelated-receipt'){
  const other=structuredClone(newValue[key]);
  other.bookmarkId=other.target.bookmark.id='other';
  other.windowId=99;
  other.entries.forEach((entry,i)=>{entry.tabId=100+i;});
  newValue['99:other']=other;
 }
 if(mode==='removed')delete newValue[key];
 if(mode==='changed-url')newValue[key].entries[0].url='https://changed.test';
 if(mode==='pane-order')newValue[key].entries.reverse();
 if(mode==='extra-key')newValue[key].extra=true;
 const unchanged=['same-receipt-reordered','unrelated-receipt'].includes(mode);
 if(unchanged)f.session[SPLIT_PIN_FOCUS_LINKS_KEY]=newValue;
 // Changed receipts must retire the offer even when a later read matches again.
 const before=structuredClone({session:f.session,data:f.data,spaces:f.store.spaces});
 const pending=focusConfirm(f,ticket);
 chrome.storage.onChanged.fire({splitPinFocusLinksV1:{oldValue,newValue}},'session');
 assert.deepEqual(await pending,{confirmed:unchanged});
 assert.deepEqual(await focusConfirm(f,ticket),{confirmed:false});
 assert.deepEqual({session:f.session,data:f.data,spaces:f.store.spaces},before);
 assert.deepEqual(f.effects.filter(e=>e[0]==='update'),[['update',1,{active:true}]]);
 assert.equal(chrome.tabs.onActivated.callbacks.size,0);noCreates(f);
});
test('newer admitted split intent prevents the original watcher from issuing a later confirmation',async()=>{
 const f=await loadingFixture();let entered,released;
 const started=new Promise(r=>{entered=r;}),gate=new Promise(r=>{released=r;});
 f.hooks.update=async()=>{f.tabs[0].status='loading';entered();await gate;};
 const old=f.begin();await started;
 const newer=f.begin();
 const checked=Promise.all([assert.rejects(old,{message:terminalNoOffer}),assert.rejects(newer,/changed/)]);
 released();await checked;assert.equal(f.effects.filter(e=>e[0]==='update').length,1);noCreates(f);
});
for(const mode of ['tab-aba','window-aba','space-aba','receipt-change','scope','unloaded','late-load-aba','structural','queue','error','hung'])test(`deferred proof refuses ${mode} and never reactivates`,async()=>{
 const f=await loadingFixture(),ticket=await f.begin();assert(ticket.confirmationToken);
 f.tabs[0].status=mode==='unloaded'?'unloaded':'complete';
 if(mode==='scope')assert.deepEqual(await runSplitPinAction(f.store,{type:'splitPinAction',action:'confirmFocus',windowId:10,spaceId:'wrong',bookmarkFolderId:'root',bookmarkId:f.bookmarkId,confirmationToken:ticket.confirmationToken}),{confirmed:false});
 let resume,entered,queries=0;const started=new Promise(r=>{entered=r;});
 if(mode==='scope')f.tabs[0].status='loading';
 f.hooks.query=async()=>{
  if(++queries!==1)return;
  entered();
  if(mode==='late-load-aba'){emitUpdate(1,{status:'loading'});emitUpdate(1,{status:'complete'});}
  if(mode==='structural')emitUpdate(1,{pendingUrl:f.tabs[0].url});
  if(mode==='queue')await f.store.run(()=>null);
  if(mode==='error')throw Error('scripted read error');
  if(mode==='hung')await new Promise(r=>{resume=r;});
 };
 const result=focusConfirm(f,ticket);
 if(mode==='tab-aba'){chrome.tabs.onActivated.fire({windowId:10,tabId:99});chrome.tabs.onActivated.fire({windowId:10,tabId:1});}
 if(mode==='window-aba'){chrome.windows.onFocusChanged.fire(8);chrome.windows.onFocusChanged.fire(10);}
 if(mode==='space-aba'){chrome.storage.onChanged.fire({activeSpaces:{oldValue:{10:'s'},newValue:{10:'other'}}},'session');chrome.storage.onChanged.fire({activeSpaces:{oldValue:{10:'other'},newValue:{10:'s'}}},'session');}
 if(mode==='receipt-change')chrome.storage.onChanged.fire({splitPinFocusLinksV1:{oldValue:f.session[SPLIT_PIN_FOCUS_LINKS_KEY],newValue:{}}},'session');
 if(mode==='hung'){await started;assert.equal(await f.store.run(()=>true),true);}
 assert.deepEqual(await result,{confirmed:false});
 if(mode==='hung'){resume();await new Promise(r=>setImmediate(r));assert.equal(queries,1);}
 assert.deepEqual(await focusConfirm(f,ticket),{confirmed:false});
 assert.equal(chrome.tabs.onActivated.callbacks.size,0);assert.equal(f.effects.filter(e=>e[0]==='update').length,1);noCreates(f);
});


// The admission handoff is allowed to outlive routine FIFO bookkeeping, but
// the exact guard must begin only once and never overlap a changing tail.
const afterFocusTick=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const gateFocusQueue=()=>{let release;return {value:new Promise(resolve=>{release=resolve;}),release:()=>release()};};
test('repeated real SpaceStore queue admissions settle before one guarded focus proof',async()=>{
 const f=await loadingFixture(),ticket=await f.begin();assert(ticket.confirmationToken);
 f.tabs[0].status='complete';
 const before=structuredClone({session:f.session,data:f.data,spaces:f.store.spaces});
 let proofReads=0;f.hooks.query=()=>{proofReads++;};
 const first=gateFocusQueue(),second=gateFocusQueue(),third=gateFocusQueue();
 const a=f.store.run(()=>first.value);
 const proof=focusConfirm(f,ticket);
 await afterFocusTick(340);
 assert.equal(proofReads,0);
 const b=f.store.run(()=>second.value);
 first.release();await a;await afterFocusTick(15);
 assert.equal(proofReads,0);
 const c=f.store.run(()=>third.value);
 second.release();await b;await afterFocusTick(15);
 assert.equal(proofReads,0);
 third.release();await c;
 assert.deepEqual(await proof,{confirmed:true});
 assert.equal(proofReads,2); // The once-only existing guard reads current window and all tabs.
 assert.deepEqual(await focusConfirm(f,ticket),{confirmed:false});
 assert.deepEqual({session:f.session,data:f.data,spaces:f.store.spaces},before);
 assert.deepEqual(f.effects.filter(e=>e[0]==='update'),[['update',1,{active:true}]]);noCreates(f);
});
test('ongoing harmless FIFO churn cannot extend the original ticket or start a proof',async()=>{
 const f=await loadingFixture(), ticket=await f.begin();assert(ticket.confirmationToken);
 f.tabs[0].status='complete';let reads=0;f.hooks.query=()=>{reads++;};
 const initial=gateFocusQueue();let gate=initial, tail=f.store.run(()=>initial.value);
 const churn=setInterval(()=>{
  const old=gate,next=gateFocusQueue();
  gate=next;tail=f.store.run(()=>next.value);old.release();
 },40);
 try{
  assert.deepEqual(await focusConfirm(f,ticket),{confirmed:false});
  assert.equal(reads,0);
 }finally{clearInterval(churn);gate.release();await tail;}
 assert.equal(reads,0);noCreates(f);
 assert.deepEqual(f.effects.filter(e=>e[0]==='update'),[['update',1,{active:true}]]);
});
for(const outcome of ['deadline','newer-native-activation','newer-space-intent','newer-split-intent'])test(`pre-proof recapture remains fail-closed on ${outcome}`,async()=>{
 const f=await loadingFixture(),ticket=await f.begin();assert(ticket.confirmationToken);
 f.tabs[0].status='complete';
 let proofReads=0;f.hooks.query=()=>{proofReads++;};
 const first=gateFocusQueue(),second=gateFocusQueue();
 const a=f.store.run(()=>first.value), proof=focusConfirm(f,ticket);
 await afterFocusTick(340);
 const b=f.store.run(()=>second.value);
 first.release();await a;await afterFocusTick(15);
 assert.equal(proofReads,0);
 if(outcome==='newer-native-activation')chrome.tabs.onActivated.fire({windowId:10,tabId:99});
 if(outcome==='newer-space-intent'){
  f.store.applyAction=async()=>null; // The real SpaceStore dispatch invalidates at ingress.
  void SpaceStore.prototype.dispatch.call(f.store,{action:'activate',windowId:10,spaceId:'other'});
 }
 let newer;
 if(outcome==='newer-split-intent'){
  f.tabs[0].status='loading';
  newer=assert.rejects(f.begin(),/changed/); // Invalidates when admitted, before the queue drains.
 }
 assert.deepEqual(await proof,{confirmed:false});
 assert.equal(proofReads,0);
 second.release();await b;await newer;await afterFocusTick(0);
 if(outcome!=='newer-split-intent')assert.equal(proofReads,0);
 assert.deepEqual(await focusConfirm(f,ticket),{confirmed:false});
 assert.deepEqual(f.effects.filter(e=>e[0]==='update'),[['update',1,{active:true}]]);noCreates(f);
 assert.equal(chrome.tabs.onActivated.callbacks.size,0);
});

for (const id of [1, 999]) for (const change of [{title:'Loaded title'}, {favIconUrl:'https://page.test/icon'}, {title:'',favIconUrl:''}]) test(`focus cosmetic ${id} ${JSON.stringify(change)} keeps exact proof`,async()=>{
 const f=await ready();await link(f);const receipt=structuredClone(f.session);
 f.hooks.update=()=>emitUpdate(id,change);
 assert.equal((await f.action('activate')).focused,true);noCreates(f);
 assert.equal(f.effects.filter(e=>e[0]==='update').length,1);assert.deepEqual(f.session,receipt);
});
for (const change of [{},{title:null},{title:'x',unknown:true},{status:'unknown'},{url:'https://page.test/1'},{splitViewId:70},{pendingUrl:'https://page.test/1'}]) test(`unknown/structural update fails closed ${JSON.stringify(change)}`,async()=>{
 const f=await ready();await link(f);f.hooks.update=()=>emitUpdate(1,change);
 await assert.rejects(f.action('activate'),e=>e.message.startsWith('Focus may have changed, but the result could not be confirmed. No fresh pair was opened.'));noCreates(f);
 assert.equal(f.effects.filter(e=>e[0]==='update').length,1);
});
for(const mode of ['loading','loading-complete','no-event-loading'])test(`post-activation ${mode} stays uncertain without retry`,async()=>{
 const f=await ready();await link(f);const receipt=structuredClone(f.session);
 f.hooks.update=()=>{f.tabs[0].status='loading';if(mode!=='no-event-loading')emitUpdate(1,{status:'loading'});if(mode==='loading-complete'){f.tabs[0].status='complete';emitUpdate(1,{status:'complete',title:'Ready'});}};
 await assert.rejects(f.action('activate'),{message:terminalNoOffer});noCreates(f);
 assert.equal(f.effects.filter(e=>e[0]==='update').length,1);assert.deepEqual(f.session,receipt);
});
for(const mode of ['navigation-aba','split-aba','space','receipt','inactive'])test(`loading never masks ${mode}`,async()=>{
 const f=await ready();await link(f);f.hooks.update=()=>{
  f.tabs[0].status='loading';emitUpdate(1,{status:'loading'});
  if(mode==='navigation-aba')emitUpdate(1,{url:'https://else.test'});
  if(mode==='split-aba')chrome.tabs.onMoved.callbacks.forEach(fn=>fn(1,{}));
  if(mode==='space')f.store.active[10]='else';
  if(mode==='receipt')f.session[SPLIT_PIN_FOCUS_LINKS_KEY][`10:${f.bookmarkId}`].token='replacement';
  if(mode==='inactive')f.hooks.query=()=>{f.tabs[0].active=false;};
 };
 await assert.rejects(f.action('activate'),e=>e.message.startsWith('Focus may have changed, but the result could not be confirmed. No fresh pair was opened.'));noCreates(f);
});
test('cosmetic event still invalidates chooser and strict loading preflight',async()=>{
 const f=await ready(),c=await f.action('attachCandidates');emitUpdate(1,{title:'New'});
 await assert.rejects(f.action('attach',{candidateToken:c.candidates[0].candidateToken}));await link(f);
 f.tabs[0].status='loading';await assert.rejects(f.action('activate'));assert.equal(f.effects.filter(e=>e[0]==='update').length,0);noCreates(f);
});
for(const kind of ['cosmetic','structural','inactive'])test(`late post-focus read ${kind} retains final proof fence`,async()=>{
 const f=await ready();await link(f);
 f.hooks.update=()=>{f.hooks.query=()=>{
  if(kind==='cosmetic')emitUpdate(999,{title:'Unrelated'});
  if(kind==='structural'){emitUpdate(1,{status:'loading'});emitUpdate(1,{unknown:true});}
  if(kind==='inactive'){emitUpdate(1,{status:'loading'});f.tabs[0].active=false;}
 };};
 if(kind==='cosmetic')assert.equal((await f.action('activate')).focused,true);
 else await assert.rejects(f.action('activate'),e=>e.message.startsWith('Focus may have changed, but the result could not be confirmed. No fresh pair was opened.'));
 noCreates(f);assert.equal(f.effects.filter(e=>e[0]==='update').length,1);
});

// Chromium can keep a split ID when a member changes. Start with an actual
// committed pin, then model several possible histories after its last save.
// Only the fixture knows which pre-restart tab occupied each restored slot.
async function splitCheckpoint(twins = false) {
    const f = fixture();
    if (twins) {
        f.tabs[1].url = f.tabs[0].url;
        f.tabs[1].title = f.tabs[0].title;
        f.request.entries[1].url = f.tabs[1].url;
    }
    for (const tab of f.tabs) Object.assign(tab, {
        status: 'complete', discarded: false, active: tab.index === 0
    });
    const { bookmarkId } = await f.run();
    const live = await f.run({ action: 'list' });
    assert.deepEqual(live.pins[0].tabIds, [1, 2]);
    assert.equal(live.pins[0].releaseAllowed, true);
    return structuredClone({ data: f.data, nodes: f.nodes, tabs: f.tabs, bookmarkId });
}

function relaunchSplit(checkpoint, predecessors) {
    // A fresh store, session and browser IDs. Repeat the native split number
    // even for a same-URL replacement. Do not copy any session-only records.
    const f = fixture();
    const { data, nodes, tabs, bookmarkId } = structuredClone(checkpoint);
    Object.assign(f.data, data);
    f.nodes.splice(0, f.nodes.length, ...nodes);
    const prior = new Map(tabs.map(tab => [tab.id, tab]));
    prior.set(3, { ...tabs[0], id: 3 });
    prior.set(4, { ...tabs[1], id: 4 });
    const restored = predecessors.map((id, index) => ({
        ...prior.get(id), id: 101 + index, index, windowId: 20, active: index === 0
    }));
    f.tabs.splice(0, f.tabs.length, ...restored);
    f.store.active = { 20: 's' };
    f.store.spaces[0].temporaryTabs = restored.map(tab => tab.id);
    f.hooks.beforeSessionSet = values => {
        for (const [key, records] of Object.entries(values)) {
            f.effects.push(['session', key, records?.['20:' + bookmarkId]?.phase]);
        }
    };
    chrome.tabs.unsplit = async () => assert.fail('unexpected unsplit');
    f.action = (action, extra = {}) => runSplitPinAction(f.store, {
        type: 'splitPinAction', action, windowId: 20, spaceId: 's',
        bookmarkFolderId: 'root', bookmarkId, ...extra
    });
    return f;
}

for (const twins of [false, true]) {
    test('one restored split number cannot prove both original panes with ' +
        (twins ? 'equal destinations' : 'distinct destinations'), async () => {
        const checkpoint = await splitCheckpoint(twins);
        const histories = [[1, 2], [3, 2], [1, 4], [3, 4]];
        if (twins) histories.push([2, 1]);
        let baseline;
        for (const predecessors of histories) {
            const f = relaunchSplit(checkpoint, predecessors);
            const observed = () => structuredClone([
                f.tabs, f.store.active, f.store.spaces, f.nodes, f.data, f.session
            ]);
            baseline ??= observed();
            assert.deepEqual(observed(), baseline);
            const view = await f.action('list');
            const pin = view.pins[0];
            assert.equal(pin.bookmarkId, checkpoint.bookmarkId);
            assert.deepEqual(pin.tabIds, []);
            assert.equal(pin.focusLinkPresent, false);
            assert.equal(pin.releaseAllowed, false);
            assert.equal(view.linkedSplitIndicators, undefined);
            const review = await f.action('activate');
            assert.equal(review.openReview, true);
            assert.equal(review.unavailable, false);
            assert.deepEqual(review.candidates.map(c => c.entries.map(e => e.tabId)), [[101, 102]]);
            // A review candidate confers no authority to close or unpin.
            const entries = review.candidates[0].entries.map(({ title, ...entry }) => entry);
            await assert.rejects(f.action('close', { entries }), /live pair changed/);
            const { parentId, url, title } = f.nodes.find(n => n.id === pin.bookmarkId);
            await assert.rejects(f.action('release', {
                entries, bookmark: { parentId, url, title },
                today: { expectedCanonicalIds: [101, 102], beforeId: null }
            }), /pin or its Space changed/);
            assert.deepEqual(observed(), baseline);
            assert.ok(f.effects.every(([effect]) => effect === 'read'));
        }
    });
}

for (const deferred of [0, 1]) {
    test('restored split with deferred pane ' + deferred + ' needs fresh explicit review after loading', async () => {
        const checkpoint = await splitCheckpoint();
        const f = relaunchSplit(checkpoint, [1, 2]);
        // A background split can have one deferred pane until selected.
        f.tabs[0].active = false;
        const setup = { ...f.tabs[0], id: 103, index: 2, splitViewId: -1, active: true,
            url: 'chrome://setup/', title: 'Setup' };
        f.tabs.push(setup);
        f.hooks.update = () => { setup.active = false; };
        f.store.spaces[0].temporaryTabs.push(103);
        const tab = f.tabs[deferred];
        Object.assign(tab, { discarded: true, status: 'unloaded' });
        const waiting = await f.action('activate');
        assert.equal(waiting.openReview, true);
        assert.equal(waiting.unavailable, true);
        assert.ok(waiting.openNewToken);
        assert.deepEqual(waiting.candidates, []);
        Object.assign(tab, { discarded: false, status: 'complete' });
        await assert.rejects(f.action('openNew', { candidateToken: waiting.openNewToken }), /changed/);
        const review = await f.action('activate');
        assert.equal(review.candidates.length, 1);
        assert.deepEqual(f.session, {});
        assert.ok(f.effects.every(([effect]) => effect === 'read'));
        const result = await f.action('focusExisting', { candidateToken: review.candidates[0].candidateToken });
        assert.deepEqual(result.tabIds, [101, 102]);
        const linked = await f.action('list');
        assert.deepEqual(linked.linkedSplitIndicators, [{ bookmarkId: checkpoint.bookmarkId, paneIds: [101, 102] }]);
        assert.equal(linked.pins[0].focusLinkPresent, true);
        assert.equal(linked.pins[0].releaseAllowed, false);
        assert.deepEqual(linked.pins[0].tabIds, []);
        assert.deepEqual(f.store.spaces[0].temporaryTabs, [101, 102, 103]);
        assert.deepEqual(f.tabs.filter(t => t.active).map(t => t.id), [101]);
        const entries = review.candidates[0].entries.map(({ title, ...entry }) => entry);
        await assert.rejects(f.action('close', { entries }), /live pair changed/);
        assert.deepEqual(f.data, checkpoint.data);
        assert.deepEqual(f.nodes, checkpoint.nodes);
        assert.deepEqual(f.effects.filter(([op]) => op !== 'read'), [
            ['session', SPLIT_PIN_FOCUS_LINKS_KEY, 'pending'],
            ['session', SPLIT_PIN_FOCUS_LINKS_KEY, 'linked'],
            ['update', 101, { active: true }]
        ]);
        assert.equal(f.session[SPLIT_PIN_SESSION_KEY], undefined);
    });
}

// The first submission consumes both choices. Give each action its own review.
for (const side of [0, 1]) for (const action of ['focusExisting', 'openNew']) {
    test(action + ' rejects a same-URL replacement of restored pane ' + side, async () => {
        const f = relaunchSplit(await splitCheckpoint(), [1, 2]);
        const review = await f.action('activate');
        assert.equal(review.candidates.length, 1);
        const { candidateToken } = review.candidates[0];
        assert.ok(candidateToken && review.openNewToken);
        // No change event is delivered. Recheck the native pair at dispatch.
        f.tabs[side] = { ...f.tabs[side], id: 103 };
        f.store.spaces[0].temporaryTabs[side] = 103;
        const before = structuredClone([f.tabs, f.store.spaces, f.nodes, f.data, f.session]);
        const token = action === 'focusExisting' ? candidateToken : review.openNewToken;
        await assert.rejects(f.action(action, { candidateToken: token }), /changed/);
        const fresh = await f.action('activate');
        assert.deepEqual(fresh.candidates.map(c => c.entries.map(e => e.tabId)), [f.tabs.map(t => t.id)]);
        assert.notEqual(fresh.candidates[0].candidateToken, candidateToken);
        assert.notEqual(fresh.openNewToken, review.openNewToken);
        assert.deepEqual([f.tabs, f.store.spaces, f.nodes, f.data, f.session], before);
        assert.ok(f.effects.every(([op]) => op === 'read'));
    });
}

// Cold restart: the browser gives new tab/window IDs, but Arcify has a durable
// recipe/marker and no session receipt. Equal URLs are only a prompt hint.
async function coldReview(selected=2) {
 const f=await ready(), recipe=f.data[SAVED_SPLITS_KEY][0],url=recipe.pages[0].url;
 recipe.pages.forEach(p=>p.url=url);
 f.tabs.push({...f.tabs[0],id:3,index:2,splitViewId:-1});f.store.spaces[0].temporaryTabs.push(3);
 f.tabs.forEach((t,i)=>Object.assign(t,{id:t.id+100,windowId:20,url,status:'complete',active:i===selected,discarded:false}));
 f.store.spaces[0].temporaryTabs=f.tabs.map(t=>t.id);f.store.active={20:'s'};
 f.action=(action,extra={})=>runSplitPinAction(f.store,{type:'splitPinAction',action,windowId:20,spaceId:'s',bookmarkFolderId:'root',bookmarkId:f.bookmarkId,...extra});
 return f;
}
for(const selected of [0,2])test('ordinary click requests review; explicit focus reuses original pair, not the same-URL decoy: selected '+selected,async()=>{
 const f=await coldReview(selected),saved=structuredClone(f.data),session=structuredClone(f.session);
 const r=await f.action('activate',{deferFocusConfirmation:true});assert.equal(r.openReview,true);assert.equal(r.unavailable,false);assert.equal(r.candidates.length,1);
 assert.deepEqual(r.candidates[0].entries.map(e=>e.tabId),[101,102]);noCreates(f);assert.deepEqual(f.session,session);
 const focused=await f.action('focusExisting',{deferFocusConfirmation:true,candidateToken:r.candidates[0].candidateToken});
 assert.equal(focused.focused,true);assert.deepEqual(focused.tabIds,[101,102]);noCreates(f);
 assert.deepEqual(f.effects.filter(e=>e[0]==='update').map(e=>e[1]),[101]);assert.deepEqual(f.data,saved);
 assert.deepEqual((await f.action('list')).pins[0].tabIds,[]);assert.deepEqual(f.store.spaces[0].temporaryTabs,[101,102,103]);
 await assert.rejects(f.action('openNew',{candidateToken:r.openNewToken}));noCreates(f);
});
test('two distinct native pairs with identical URLs require the explicitly chosen exact ID pair',async()=>{
 const f=await coldReview();f.tabs.push(...f.tabs.slice(0,2).map(t=>({...t,id:t.id+10,index:t.index+3,splitViewId:71})));f.store.spaces[0].temporaryTabs.push(111,112);
 const r=await f.action('activate');assert.equal(r.candidates.length,2);const result=await f.action('focusExisting',{candidateToken:r.candidates[1].candidateToken});assert.deepEqual(result.tabIds,[111,112]);noCreates(f);
});
test('Open new is one-use, never retargets existing tabs, and rejects the sibling focus token',async()=>{
 const f=await coldReview(),r=await f.action('activate');await assert.rejects(f.action('openNew',{candidateToken:r.candidates[0].candidateToken}));
 const result=await f.action('openNew',{candidateToken:r.openNewToken});assert.equal(f.effects.filter(e=>e[0]==='create').length,2);assert.deepEqual(result.tabIds,[104,105]);assert.deepEqual(f.tabs.slice(0,2).map(t=>t.splitViewId),[70,70]);
 for(const [action,token] of [['openNew',r.openNewToken],['focusExisting',r.candidates[0].candidateToken]])await assert.rejects(f.action(action,{candidateToken:token}));
 assert.equal(f.effects.filter(e=>e[0]==='create').length,2);
});
for(const mode of ['loading','unloaded','discarded','pending','missing URL','complete missing URL'])test('uncertain '+mode+' pair cannot silently create or offer unsafe focus',async()=>{
 const f=await coldReview();Object.assign(f.tabs[0],mode==='pending'?{pendingUrl:f.tabs[0].url}:mode==='discarded'?{discarded:true}:mode==='missing URL'?{url:'',status:'loading'}:mode==='complete missing URL'?{url:undefined,status:'complete'}:{status:mode});
 const r=await f.action('activate');assert.equal(r.openReview,true);assert.equal(r.unavailable,true);assert.deepEqual(r.candidates,[]);noCreates(f);
});
for(const action of ['openNew','focusExisting'])for(const change of ['space','pin','candidate','late load','worker'])test(action+' rejects stale '+change+' scope',async()=>{
 const f=await coldReview(),r=await f.action('activate');if(change==='space')f.store.active[20]='other';
 if(change==='pin')f.nodes.find(n=>n.id===f.bookmarkId).title='changed';if(change==='candidate')f.tabs[1].url='https://changed.test/';
 if(change==='late load')f.tabs[1].status='unloaded';if(change==='worker')f.store={...f.store};
 await assert.rejects(f.action(action,{candidateToken:action==='focusExisting'?r.candidates[0].candidateToken:r.openNewToken}));noCreates(f);assert.equal(f.session[SPLIT_PIN_FOCUS_LINKS_KEY],undefined);
});
test('failed activation after an accepted link never opens a fresh pair or claims ownership',async()=>{
 const f=await coldReview(),r=await f.action('activate');chrome.tabs.update=async()=>{throw Error('focus refused');};
 await assert.rejects(f.action('focusExisting',{candidateToken:r.candidates[0].candidateToken}),/focus-only link was saved/);
 assert.equal(f.session[SPLIT_PIN_FOCUS_LINKS_KEY]['20:'+f.bookmarkId].phase,'linked');assert.equal(f.session[SPLIT_PIN_SESSION_KEY],undefined);noCreates(f);
});
test('unrelated split with different URLs does not interrupt ordinary reopen',async()=>{
 const f=await coldReview();f.tabs[1].url='https://unrelated.test/';
 const result=await f.action('activate');assert.deepEqual(result.tabIds,[104,105]);
});
test('pair appearing between empty inspection and first tab creation aborts fresh path',async()=>{
 const f=await coldReview();f.tabs[1].url='https://unrelated.test/';const query=chrome.tabs.query;let afterRead=false;
 chrome.tabs.query=async q=>{const tabs=await query(q);if(!afterRead&&q.windowId===20){f.tabs[1].url=f.tabs[0].url;afterRead=true;}return tabs;};
 await assert.rejects(f.action('activate'));noCreates(f);
});
for(const mode of ['null','empty','nonarray','missing ID','unknown split ID','inconsistent owner'])test('unreadable native observation: '+mode+' never means no match',async()=>{
 const f=await coldReview();
 const original=chrome.tabs.query;
 chrome.tabs.query=async q=>{const result=await original(q);if(q.windowId!==20)return result;
  if(mode==='null')return null;if(mode==='empty')return [];if(mode==='nonarray')return {};
  if(mode==='missing ID')delete result[0].id;if(mode==='unknown split ID')delete result[0].splitViewId;if(mode==='inconsistent owner')result[0].windowId=25;return result;};
 await assert.rejects(f.action('activate'));noCreates(f);
});
test('newer same-route review invalidates older exact token, including its Open new choice',async()=>{
 const f=await coldReview(),old=await f.action('activate'),fresh=await f.action('activate');
 await assert.rejects(f.action('focusExisting',{candidateToken:old.candidates[0].candidateToken}));
 await assert.rejects(f.action('openNew',{candidateToken:old.openNewToken}));noCreates(f);
 assert.deepEqual((await f.action('focusExisting',{candidateToken:fresh.candidates[0].candidateToken})).tabIds,[101,102]);
});

const selectColdReview = (f, review, action) => f.action(action, {
    candidateToken: action === 'focusExisting' ? review.candidates[0].candidateToken : review.openNewToken
});
for (const action of ['focusExisting', 'openNew']) {
    test(`ordinary review: unrelated titles and icons in another window keep ${action} usable`, async () => {
        const f = await coldReview();
        const other = {...f.tabs[2], id: 45, windowId: 21, index: 0, active: true};
        f.tabs.push(other);
        const review = await f.action('activate');
        assert.equal(review.openReview, true);
        for (const change of [{title: 'Other page'}, {favIconUrl: 'https://page.test/favicon.ico'}]) {
            Object.assign(other, change);
            emitUpdate(other.id, change);
        }
        const result = await selectColdReview(f, review, action);
        if (action === 'focusExisting') {
            assert.deepEqual(result.tabIds, [101, 102]);
            noCreates(f);
            assert.deepEqual(f.effects.filter(e => e[0] === 'update').map(e => e[1]), [101]);
            assert.equal(f.session[SPLIT_PIN_SESSION_KEY], undefined);
        } else {
            assert.deepEqual(result.tabIds, [104, 105]);
            assert.equal(f.effects.filter(e => e[0] === 'create').length, 2);
            assert.deepEqual(f.tabs.slice(0, 2).map(t => t.splitViewId), [70, 70]);
        }
    });
    for (const event of ['navigation ABA', 'replacement', 'candidate title', 'mixed status/title', 'malformed cosmetic']) {
        test(`ordinary review: ${event} invalidates ${action} even if final pair looks unchanged`, async () => {
            const f = await coldReview(), review = await f.action('activate');
            if (event === 'navigation ABA') {
                emitUpdate(101, {url: 'https://else.test/'}); emitUpdate(101, {url: f.tabs[0].url});
            } else if (event === 'replacement') {
                chrome.tabs.onReplaced.callbacks.forEach(fn => fn(999, 101));
            } else if (event === 'candidate title') {
                emitUpdate(101, {title: 'Changed row'});
            } else if (event === 'mixed status/title') {
                emitUpdate(45, {title: 'Unrelated', status: 'loading'});
            } else {
                emitUpdate(45, {favIconUrl: null});
            }
            await assert.rejects(selectColdReview(f, review, action), /changed/);
            noCreates(f);
            assert.equal(f.effects.filter(e => e[0] === 'update').length, 0);
            assert.equal(f.session[SPLIT_PIN_FOCUS_LINKS_KEY], undefined);
        });
    }
}
test('explicit Attach still invalidates on unrelated cosmetic updates after ordinary review', async () => {
    const f = await coldReview();
    await f.action('activate');
    const strict = await f.action('attachCandidates');
    emitUpdate(45, {title: 'Other page'});
    await assert.rejects(f.action('attach', {candidateToken: strict.candidates[0].candidateToken}), /changed/);
    noCreates(f);
});

async function shiftedLink() {
    const f = await coldReview(0);
    const review = await f.action('activate');
    await f.action('focusExisting', { candidateToken: review.candidates[0].candidateToken });
    // Additional restored tabs land before both panes after the review.
    f.tabs.forEach(t => t.index++);
    f.tabs.unshift({ ...f.tabs[2], id: 104, index: 0 });
    f.store.spaces[0].temporaryTabs.unshift(104);
    f.store = { ...f.store }; // worker replacement
    f.effects.length = 0;
    return f;
}
test('after explicit cold review, reattach the same shifted pair by session identity with no receipt or Today rewrite', async () => {
    const f = await shiftedLink();
    const before = structuredClone({ data: f.data, session: f.session, spaces: f.store.spaces, tabs: f.tabs });
    const view = await f.action('list');
    assert.deepEqual(view.linkedSplitIndicators, [{ bookmarkId: f.bookmarkId, paneIds: [101, 102] }]);
    assert.equal(view.activePaneId, 101);
    assert.deepEqual(view.pins[0].tabIds, []);
    assert.equal(view.pins[0].releaseAllowed, false);
    assert.deepEqual({ data: f.data, session: f.session, spaces: f.store.spaces, tabs: f.tabs }, before);
    assert.deepEqual((await f.action('activate')).tabIds, [101, 102]);
    assert.deepEqual(f.effects.filter(e => e[0] === 'update'), [['update', 101, { active: true }]]);
    await assert.rejects(f.action('close'));
    assert.deepEqual({ data: f.data, session: f.session, spaces: f.store.spaces, tabs: f.tabs }, before);
    noCreates(f);
});
for (const change of ['swap', 'reverse receipt', 'gap', 'replace', 'group', 'recipe', 'split ID', 'recovery', 'during focus check']) {
    test('a shifted link does not excuse ' + change, async () => {
        const f = await shiftedLink();
        if (change === 'swap') [f.tabs[1].index, f.tabs[2].index] = [2, 1];
        if (change === 'reverse receipt') f.session[SPLIT_PIN_FOCUS_LINKS_KEY]['20:' + f.bookmarkId].entries.reverse();
        if (change === 'gap') f.tabs[2].index = 8;
        if (change === 'replace') { f.tabs[2].id = 108; f.store.spaces[0].temporaryTabs[2] = 108; }
        if (change === 'group') f.tabs[1].groupId = f.tabs[2].groupId = 8;
        if (change === 'recipe') f.data[SAVED_SPLITS_KEY][0].pages.reverse();
        if (change === 'split ID') f.tabs[1].splitViewId = f.tabs[2].splitViewId = 92;
        if (change === 'recovery') f.store.recoveryCandidates = new Set([102]);
        if (change === 'during focus check') {
            let calls = 0;
            f.hooks.query = () => { if (++calls === 3) f.tabs.forEach(tab => tab.index++); };
        } else assert.equal((await f.action('list')).linkedSplitIndicators, undefined);
        await assert.rejects(f.action('activate'));
        assert.equal(f.effects.filter(e => ['create', 'update', 'remove', 'split'].includes(e[0])).length, 0);
    });
}

async function navigatedReceipt(change) {
    const f = fixture();
    const { bookmarkId } = await f.run();
    f.action = (action, extra = {}) => f.run({ action, bookmarkId, ...extra });
    for (const tab of f.tabs) Object.assign(tab, { status: 'complete', url: 'https://navigated.test/' + tab.id });
    if (change === 'reversed') [f.tabs[0].index, f.tabs[1].index] = [1, 0];
    if (change === 'split changed') for (const tab of f.tabs) tab.splitViewId = 71;
    if (change === 'provisional') f.store.provisional = new Set([2]);
    if (change === 'partial') {
        f.tabs.pop();
        f.tabs[0].splitViewId = -1;
        f.store.spaces[0].temporaryTabs = [1];
    }
    if (change === 'other Space') {
        f.store.spaces[0].temporaryTabs = [];
        f.store.spaces.push({ id: 'private', bookmarkFolderId: 'elsewhere', temporaryTabs: [1, 2], spaceBookmarks: [] });
    }
    f.effects.length = 0;
    return f;
}

for (const change of ['reversed', 'split changed', 'provisional', 'partial', 'other Space']) {
    test('navigated session panes require an explicit decision after ' + change, async () => {
        const f = await navigatedReceipt(change);
        const state = () => structuredClone([f.tabs, f.data, f.session, f.store.spaces, f.nodes]);
        const before = state();
        const review = await f.action('activate');
        assert.equal(review.openReview, true);
        assert.equal(review.unavailable, true);
        assert.deepEqual(review.candidates, []);
        assert.ok(review.openNewToken);
        assert.deepEqual(state(), before);
        assert(!f.effects.some(([op]) => ['create', 'split', 'update', 'remove'].includes(op)));
    });
}

test('explicit Open new rechecks stale session pane identity even without native events', async () => {
    const f = await navigatedReceipt('reversed');
    const review = await f.action('activate');
    f.tabs[0].url += '/again';
    await assert.rejects(f.action('openNew', { candidateToken: review.openNewToken }));
    noCreates(f);
});

test('explicit Open new after a stale receipt preserves navigated panes and opens only once', async () => {
    const f = await navigatedReceipt('split changed');
    const review = await f.action('activate');
    const initial = structuredClone(f.tabs);
    const open = () => f.action('openNew', { candidateToken: review.openNewToken });
    const result = await open();
    assert.deepEqual(result.tabIds, [3, 4]);
    await assert.rejects(open());
    assert.equal(f.effects.filter(e => e[0] === 'create').length, 2);
    assert.deepEqual(f.tabs.slice(0, 2), initial);
});

test('an intact navigated session pair still focuses without creating a pair', async () => {
    const f = await navigatedReceipt('intact');
    const result = await f.action('activate');
    assert.equal(result.reused, true);
    assert.deepEqual(result.tabIds, [1, 2]);
    noCreates(f);
});

test('a session receipt missing its Space cannot authorize a fresh pair', async () => {
    const f = await navigatedReceipt('reversed');
    delete Object.values(f.session[SPLIT_PIN_SESSION_KEY])[0].spaceId;
    await assert.rejects(f.action('activate'), /changed/);
    noCreates(f);
});

for (const change of ['loading', 'pending', 'discarded', 'unloaded', 'missing status']) {
    test('cold restore offers no focus or automatic creation for one match and an unsettled ' + change + ' partner', async () => {
        const f = await coldReview();
        const partner = f.tabs[1];
        partner.url = 'https://unrelated.test/';
        if (change === 'pending') partner.pendingUrl = 'https://elsewhere.test/';
        else if (change === 'discarded') partner.discarded = true;
        else if (change === 'missing status') delete partner.status;
        else partner.status = change;
        const before = structuredClone([f.tabs, f.data, f.session, f.store.spaces]);
        const review = await f.action('activate');
        assert.equal(review.openReview, true);
        assert.equal(review.unavailable, true);
        assert.deepEqual(review.candidates, []);
        assert.deepEqual([f.tabs, f.data, f.session, f.store.spaces], before);
        Object.assign(partner, { status: 'complete', discarded: false });
        delete partner.pendingUrl;
        await assert.rejects(f.action('openNew', { candidateToken: review.openNewToken }));
        noCreates(f);
    });
}

test('an entirely unrelated unsettled pair does not trigger a review by native strip position', async () => {
    const f = await coldReview();
    f.tabs[0].url = 'https://unrelated-a.test/';
    f.tabs[1].url = 'https://unrelated-b.test/';
    f.tabs[1].status = 'loading';
    assert.deepEqual((await f.action('activate')).tabIds, [104, 105]);
});


for (const phase of ['pending creation', 'layout creation']) {
    test('cold matching pair with a ' + phase + ' cannot be offered for focus or implicitly reopened', async () => {
        const f = await coldReview();
        if (phase === 'pending creation') f.store.pendingCreations = new Set([102]);
        else f.store.layoutObservedCreations = new Map([[102, { windowId: 20 }]]);
        const result = await f.action('activate');
        assert.equal(result.openReview, true);
        assert.equal(result.unavailable, true);
        assert.deepEqual(result.candidates, []);
        assert(!f.effects.some(([op]) => ['create', 'split', 'update', 'remove'].includes(op)));
    });
}

test('a stale Space in this bookmark’s session receipt cannot silently replace surviving navigated pages', async () => {
    const f = await navigatedReceipt('partial');
    Object.values(f.session[SPLIT_PIN_SESSION_KEY])[0].spaceId = 'previous';
    const review = await f.action('activate');
    assert.equal(review.openReview, true);
    assert.deepEqual(review.candidates, []);
    assert.equal(review.unavailable, true);
    noCreates(f);
});

for (const state of ['other Space', 'duplicate owner', 'logical pin', 'dual membership', 'Favorite',
    'transient', 'native pinned', 'layout partner', 'observed partner', 'protected partner']) {
    test('cold restore guards a matching Today pane with an uncertain ' + state, async () => {
        const f = await coldReview();
        const local = f.store.spaces[0], other = {id:'private',bookmarkFolderId:'another',temporaryTabs:[],spaceBookmarks:[]};
        f.store.spaces.push(other);
        if (state === 'other Space' || state === 'logical pin') local.temporaryTabs.splice(1, 1);
        if (state === 'other Space' || state === 'duplicate owner') other.temporaryTabs.push(102);
        if (state === 'logical pin' || state === 'dual membership') local.spaceBookmarks.push(102);
        if (state === 'Favorite') f.hooks.global = 102;
        if (state === 'transient') f.store.transientWindows = { isTransientTab: id => id === 102 };
        if (state === 'native pinned') f.tabs[1].pinned = true;
        if (state.endsWith(' partner')) f.tabs[1].url = 'https://unrelated.test/';
        if (state === 'layout partner') f.store.layoutProvisional = new Set([102]);
        if (state === 'observed partner') f.store.layoutObservedCreations = new Map([[102, {windowId:20}]]);
        if (state === 'protected partner') f.store.favoriteStore = {recovery:{protects:t => t.id === 102}};
        const before = structuredClone([f.store.spaces, f.tabs, f.session, f.data]);
        const review = await f.action('activate');
        assert.equal(review.openReview, true);
        assert.equal(review.unavailable, true);
        assert.deepEqual(review.candidates, []);
        assert.deepEqual([f.store.spaces, f.tabs, f.session, f.data], before);
        assert(!f.effects.some(([op]) => ['create', 'split', 'update', 'remove'].includes(op)));
    });
}

test('settled ownership after an unavailable review retires the prior Open new choice', async () => {
    const f = await coldReview();
    f.store.pendingCreations = new Set([102]);
    const review = await f.action('activate');
    assert.equal(review.unavailable, true);
    f.store.pendingCreations.clear();
    await assert.rejects(f.action('openNew', {candidateToken:review.openNewToken}));
    noCreates(f);
    const current = await f.action('activate');
    assert.deepEqual(current.candidates[0].entries.map(e => e.tabId), [101, 102]);
});

test('a matching pair wholly in another Space remains private and does not block a distinct saved pin', async () => {
    const f = await coldReview();
    f.store.spaces[0].temporaryTabs = [103];
    f.store.spaces.push({id:'other', bookmarkFolderId:'other-root', temporaryTabs:[101,102], spaceBookmarks:[]});
    const before = structuredClone(f.tabs);
    assert.deepEqual((await f.action('activate')).tabIds, [104,105]);
    assert.deepEqual(f.tabs.slice(0, 3), before);
});

test('a different saved identity cannot claim surviving navigated pages on ordinary reopen', async () => {
    const f = await navigatedReceipt('reversed');
    const session = f.session[SPLIT_PIN_SESSION_KEY], [key] = Object.keys(session);
    session['10:other'] = {...session[key], bookmarkId:'other'};
    delete session[key];
    const before = structuredClone(f.tabs);
    assert.deepEqual((await f.action('activate')).tabIds, [3,4]);
    assert.deepEqual(f.tabs.slice(0,2), before);
});

// Give each worker a fresh queue, lifecycle listeners and storage reads that
// support the multi-key/default queries made by the real startup path.
function restartBrowser() {
    const f = fixture();
    chrome.runtime.getURL = path => 'chrome-extension://fixture/' + path; // Same origin as the sidebar worker.
    chrome.tabs.onActivated = events();
    chrome.tabGroups = { onRemoved: events(), onUpdated: events(), async query() { return []; } };
    chrome.tabs.unsplit = async () => assert.fail('unexpected unsplit');
    const area = state => ({
        async get(keys) {
            const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || state);
            return Object.fromEntries(names.map(key => [key, structuredClone(state[key] ?? keys?.[key])]));
        },
        async set(values) {
            f.effects.push(['write', Object.keys(values)]);
            Object.assign(state, structuredClone(values));
        }
    });
    Object.assign(chrome.storage, { local: area(f.data), session: area(f.session), sync: area({}) });
    return f;
}

function installRestoreStores({ automaticLayoutRestore }) {
    const store = new SpaceStore({ automaticLayoutRestore });
    store.transientWindows = createTransientWindowStore();
    store.install();
    new FavoriteStore(store, { ownershipPersistence: createFavoriteContinuity() }).install();
    return store;
}

function fireNative(event, ...args) {
    for (const callback of [...event.callbacks]) callback(...structuredClone(args));
}

function checkSplitUntouched(f) {
    const splitKeys = [SPLIT_PIN_SESSION_KEY, SPLIT_PIN_FOCUS_LINKS_KEY, SAVED_SPLITS_KEY, SPLIT_PINS_KEY];
    // Ordinary Space checkpoints are expected on initialization and native events.
    assert.deepEqual(f.effects.filter(([op, keys]) => op !== 'write' || keys.some(key => splitKeys.includes(key))), []);
    f.effects.length = 0;
}

async function restartSavedSplit(active, { cold, lateSplit, deferred, automaticLayoutRestore, twoPairs, coldTransform, syncGroups, threePairs, identicalTitles } = {}) {
    const old = restartBrowser();
    old.tabs.push({ ...old.tabs[0], id: 3, index: 2, splitViewId: -1, title: 'Neutral', url: 'https://neutral.test/' });
    if (twoPairs) old.tabs.push(...old.tabs.slice(0,2).map((tab,i)=>({...tab,id:4+i,index:3+i,splitViewId:71,title:identicalTitles?tab.title:'Rival '+(i+1)})));
    if(threePairs)old.tabs.push(...old.tabs.slice(0,2).map((tab,i)=>({...tab,id:6+i,index:5+i,splitViewId:72,url:'https://unrelated.test/'+i,title:tab.title})));
    for (const tab of old.tabs) Object.assign(tab, { active: tab.index === 0, status: 'complete', discarded: false });
    Object.assign(old.data, { spaceModelVersion: 2, tabGroupImportDismissed: true,
        spaces: [{ ...old.store.spaces[0], name: 'Personal', color: 'blue', temporaryTabs: old.tabs.map(t=>t.id) }] });
    Object.assign(old.session, { spaceSession: true, activeSpaces: { 10: 's' } });
    const first = installRestoreStores({ automaticLayoutRestore });
    const route = { type: 'splitPinAction', windowId: 10, spaceId: 's', bookmarkFolderId: 'root' };
    const { bookmarkId } = await runSplitPinAction(first, { ...route, action: 'pin', entries: old.request.entries });
    assert.deepEqual(old.session[SPLIT_PIN_SESSION_KEY]['10:' + bookmarkId].tabIds, [1, 2]);
    // Put another saved row with the same title and destinations first.
    old.bookmarkId = bookmarkId;
    anotherPin(old);
    assert.equal(old.data[SAVED_SPLITS_KEY].length, 2);
    const [original, twin] = old.data[SAVED_SPLITS_KEY];
    assert.notEqual(original.id, twin.id);
    assert.deepEqual(original.pages, twin.pages);
    old.nodes.push(...old.nodes.splice(old.nodes.findIndex(n => n.id === bookmarkId), 1));
    // Record the user's last native selection after saving the split.
    for (const tab of old.tabs) tab.active = tab.index === active;
    fireNative(chrome.tabs.onActivated, { tabId: old.tabs[active].id, windowId: 10 });
    await first.chain;
    assert.equal(old.data.spaces[0].lastTab, old.tabs[active].id);
    const strip = structuredClone(old.tabs);
    if (cold) {
        for (const tab of old.tabs.splice(0)) fireNative(chrome.tabs.onRemoved, tab.id, { windowId: 10, isWindowClosing: true });
        await first.chain;
        // The closing events must reach the old worker before the cold query.
        assert.equal(first.liveTabs.size, 0);
        assert.deepEqual(old.data.spaces[0].temporaryTabs, []);
        assert.equal(old.data[DURABLE_LAYOUT_KEY].cohorts[0].placements.length, strip.length);
        route.windowId = 20;
        for (const tab of strip) {
            tab.id += 100;
            tab.windowId = route.windowId;
            if (lateSplit) tab.splitViewId = -1;
        }
        if (deferred) Object.assign(strip[1], { discarded: true, status: 'unloaded' });
        await coldTransform?.(strip,old);
    }

    const f = restartBrowser();
    f.bookmarkId = bookmarkId;
    f.tabs.splice(0, f.tabs.length, ...structuredClone(strip));
    f.nodes.splice(0, f.nodes.length, ...structuredClone(old.nodes));
    Object.assign(f.data, structuredClone(old.data));
    if (!cold) Object.assign(f.session, structuredClone(old.session));
    if(syncGroups){
        await chrome.storage.sync.set({syncTabGroups:true});
        // The real projector catches native errors. Record attempts rather
        // than relying on unimplemented APIs or a swallowed failure.
        for(const [obj,keys] of [[chrome.tabs,['group','ungroup','move']],[chrome.tabGroups,['update','move']]]){
            for(const key of keys)obj[key]=async(...args)=>{f.effects.push(['native-'+key,args]);throw new Error('Unexpected native projection');};
        }
    }
    f.store = installRestoreStores({ automaticLayoutRestore });
    // Sidebar startup selects the Space with updateTab=false.
    await f.store.dispatch({ action: 'activate', windowId: route.windowId, spaceId: 's' });
    assert.deepEqual(f.tabs, strip);
    assert.deepEqual(f.nodes, old.nodes);
    checkSplitUntouched(f);
    f.action = (action, extra = {}) => runSplitPinAction(f.store, { ...route, action, bookmarkId, ...extra });
    return f;
}

async function renderRestartedSplit(f, splitPinList) {
    const worker = new Worker(new URL('../fixtures/sidebar-pin-initialization.mjs', import.meta.url), {
        workerData: { windowId: f.tabs[0].windowId, tabs: f.tabs, bookmarks: f.nodes,
            local: f.data, session: f.session, splitPinList }
    });
    try {
        const result = await new Promise((resolve, reject) => {
            worker.once('message', resolve);
            worker.once('error', reject);
            worker.once('exit', code => reject(new Error('Sidebar fixture exited before rendering (' + code + ')')));
        });
        assert.deepEqual(result.warnings, []);
        assert.deepEqual(result.bookmarkWrites, []);
        assert.deepEqual(result.patches, []);
        assert.deepEqual(result.actions, [['split', { type: 'splitPinAction', action: 'list',
            windowId: f.tabs[0].windowId, spaceId: 's', bookmarkFolderId: 'root' }]]);
        // Worker data is cloned. Checking only the parent misses direct writes.
        assert.deepEqual(result.local, f.data);
        assert.deepEqual(result.session, f.session);
        assert.deepEqual(result.tabs, f.tabs);
        return result;
    } finally { await worker.terminate(); }
}

// A marker alone can render as a closed row even if the list dropped its pin.
function checkRestartRows(f, view) {
    assert.deepEqual(view.pins.map(p => p.bookmarkId).sort(), [f.bookmarkId, 'another'].sort());
    const saved = view.pins.find(p => p.bookmarkId === f.bookmarkId);
    const twin = view.pins.find(p => p.bookmarkId === 'another');
    assert.equal(twin.name, saved.name);
    assert.deepEqual(twin.tabIds, []);
    assert.deepEqual(twin.entries, []);
    assert.equal(twin.splitViewId, null);
    assert.equal(twin.focusLinkPresent, false);
    assert.equal(twin.releaseAllowed, false);
    return saved;
}

for (const cold of [false, true]) for (const [active, label] of ['left', 'right', 'neutral'].entries()) {
    test((cold ? 'browser' : 'worker') + ' restart with ' + label + ' active preserves native focus and exact split rows', async () => {
        const f = await restartSavedSplit(active, { cold });
        const before = structuredClone([f.tabs, f.nodes, f.data, f.session]);
        const view = await f.action('list');
        const ids = cold ? [101, 102, 103] : [1, 2, 3];
        const pair = ids.slice(0, 2);
        const pin = checkRestartRows(f, view);
        assert.equal(pin.splitViewId, cold ? null : 70);
        assert.deepEqual(pin.tabIds, cold ? [] : pair);
        assert.deepEqual(pin.entries.map(e => e.tabId), cold ? [] : pair);
        assert.equal(pin.releaseAllowed, !cold);
        assert.equal(pin.focusLinkPresent, false);
        assert.deepEqual(view.linkedSplitIndicators, cold ? undefined : [{ bookmarkId: f.bookmarkId, paneIds: pair, live: true }]);
        if (!cold) assert.equal(view.activePaneId, ids[active]);
        const { splitPresentation } = await renderRestartedSplit(f, view);
        assert.deepEqual(splitPresentation.current, !cold && active !== 2
            ? [{ bookmarkId: f.bookmarkId, outlined: true, ariaCurrent: 'true' }] : []);
        assert.deepEqual(splitPresentation.pins.map(p => [p.bookmarkId, p.live, p.closeControl, p.actionHidden]), [
            ['another', 'false', false, true], [f.bookmarkId, String(!cold), !cold, cold]
        ]);
        // Today can have its own display order. Native order is checked independently.
        assert.deepEqual(splitPresentation.today.sort((a, b) => a.tabId - b.tabId),
            (cold ? ids : [3]).map(tabId => ({ tabId, active: tabId === ids[active] })));
        if (cold) {
            // Ordinary same-Space layout proof can clear provisional Today
            // placement, but can never identify the saved split automatically.
            assert.ok(pair.every(id => !f.store.layoutProvisional.has(id)));
            const review = await f.action('activate', { deferFocusConfirmation: true });
            assert.equal(review.openReview, true);
            assert.equal(review.unavailable, false);
            assert.deepEqual(review.candidates.map(c=>c.entries.map(e=>e.tabId)), [pair]);
            assert.deepEqual((await f.action('attachCandidates')).candidates.map(c=>c.entries.map(e=>e.tabId)), [pair]);
        }
        assert.deepEqual(f.tabs.filter(tab => tab.active).map(tab => tab.id), [ids[active]]);
        assert.deepEqual([f.tabs, f.nodes, f.data, f.session], before);
        assert.deepEqual(f.effects, []);
    });
}

async function completeRestoredPane(f, afterChange) {
    const tab = f.tabs.find(t => t.id === 102);
    assert.equal(tab.discarded, true);
    assert.equal(tab.status, 'unloaded');
    for (const change of [{ discarded: false, status: 'loading' }, { status: 'complete' }, { url: tab.url }]) {
        Object.assign(tab, change);
        fireNative(chrome.tabs.onUpdated, tab.id, change, tab);
        await f.store.chain;
        await afterChange?.(tab);
    }
    // The final URL event refreshes the store even when status alone does not.
    const observed = f.store.liveTabs.get(tab.id);
    assert.equal(observed.status, 'complete');
    assert.equal(observed.discarded, false);
}

test('deferred restored pane must settle before complete same-Space recovery', async () => {
    const f = await restartSavedSplit(2, { cold: true, deferred: true });
    assert.deepEqual((await f.action('attachCandidates')).candidates, []);
    const originalOrder=[...f.store.spaces[0].temporaryTabs];
    await completeRestoredPane(f, async tab => {
        const review = await f.action('activate');
        assert.equal(review.openReview, true);
        if(tab.status!=='complete') {
            assert.equal(review.unavailable,true);
            assert.deepEqual(review.candidates,[]);
            assert.equal(f.store.layoutProvisional.has(tab.id),true);
        }
    });
    const review = await f.action('activate');
    assert.equal(review.unavailable,false);
    assert.deepEqual(review.candidates.map(c=>c.entries.map(e=>e.tabId)),[[101,102]]);
    assert.deepEqual([...f.store.layoutProvisional],[]);
    assert.deepEqual(f.store.spaces[0].temporaryTabs,originalOrder);
    assert.deepEqual(f.tabs.filter(t => t.active).map(t => t.id), [103]);
    checkSplitUntouched(f);
});

async function reportRestoredSplit(f, t) {
    // The first observation had no native split. Complete the real delayed
    // checkpoint after both split membership notifications before reviewing.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const membership = () => [101, 102, 103].map(id => f.store.liveTabs.get(id).splitViewId);
    assert.deepEqual(membership(), [-1, -1, -1]);
    for (const id of [101, 102]) {
        const tab = f.tabs.find(t => t.id === id);
        tab.splitViewId = 70;
        fireNative(chrome.tabs.onUpdated, tab.id, { splitViewId: 70 }, tab);
    }
    t.mock.timers.tick(200);
    await f.store.chain;
    // A fresh tabs.query can see membership before the delayed checkpoint.
    assert.deepEqual(membership(), [70, 70, -1]);
    assert.ok(f.effects.some(([op, keys]) => op === 'write' && keys.includes(DURABLE_LAYOUT_KEY)));
    checkSplitUntouched(f);
}

for (const automaticLayoutRestore of [true, false]) {
    test('late native split arrives after ordinary layout recovery, automatic restore ' + automaticLayoutRestore, async t => {
        const f = await restartSavedSplit(2, { cold: true, lateSplit: true, automaticLayoutRestore });
        await reportRestoredSplit(f, t);
        const view = await f.action('list');
        const pin = checkRestartRows(f, view);
        assert.deepEqual(pin.tabIds, []);
        assert.deepEqual(pin.entries, []);
        assert.equal(pin.splitViewId, null);
        assert.equal(pin.focusLinkPresent, false);
        assert.equal(pin.releaseAllowed, false);
        assert.equal(view.linkedSplitIndicators, undefined);
        const review = await f.action('activate');
        assert.equal(review.openReview, true);
        assert.equal(review.unavailable, !automaticLayoutRestore);
        assert.deepEqual(review.candidates.map(c => c.entries.map(e => e.tabId)), automaticLayoutRestore ? [[101, 102]] : []);
        assert.deepEqual(f.tabs.filter(t => t.active).map(t => t.id), [103]);
        assert.deepEqual(f.effects, []);
    });
}

function observeNeutralRow(f, t) {
    chrome.windows.getAll = async () => [await chrome.windows.get(20)];
    chrome.bookmarks.onCreated = events();
    chrome.runtime.onMessage.removeListener = fn => {
        const index = f.listeners.indexOf(fn);
        if (index !== -1) f.listeners.splice(index, 1);
    };
    t.after(registerSelectedRecoveryDiagnostics(f.store));
    const listen = f.listeners.at(-1);
    const neutral = f.tabs.find(tab => tab.id === 103);
    const request = { type: SELECTED_RECOVERY_DIAGNOSTIC, spaceId: 's', bookmarkFolderId: 'root', windowId: 20,
        entries: [{ tabId: neutral.id, url: neutral.url }] };
    return async () => {
        const state = () => [f.tabs, f.nodes, f.data, f.session, f.store.spaces, f.store.active, f.store.layoutProvisional];
        const before = structuredClone(state());
        const result = await new Promise(resolve => {
            assert.equal(listen(request, { id: 'test', url: chrome.runtime.getURL('sidebar.html') }, resolve), true);
        });
        assert.equal(result.success, true);
        assert.equal(result.report.status, 'stable');
        assert.equal(result.report.selectedCount, 1);
        // The selected row and the layout report measure different things.
        assert.equal(result.report.counts.blockedSelected, 0);
        assert.equal(result.report.counts.provisional, 0);
        assert.equal(result.layoutReport.status, 'stable');
        // The observer serializes its reads on the existing Space queue.
        await f.store.chain;
        assert.deepEqual(state(), before);
        assert.deepEqual(f.effects, []);
        return result;
    };
}

for (const lateSplit of [false, true]) for (const disabled of [false, true]) {
    const order = lateSplit ? 'after' : 'before';
    test('neutral Today diagnostic with a split ' + order + ' placement, restore ' + (disabled ? 'disabled' : 'default'), async t => {
        const f = await restartSavedSplit(2, { cold: true, lateSplit, deferred: true,
            automaticLayoutRestore: disabled ? false : undefined });
        if (lateSplit) await reportRestoredSplit(f, t);
        const read = observeNeutralRow(f, t);
        const result = await read();
        const counts = result.layoutReport.counts;
        assert.equal(result.layoutReport.automaticRestore, disabled ? 'disabled' : 'enabled');
        assert.equal(result.layoutReport.nativeGroupSync, 'disabled');
        assert.equal(counts.observedEligibleWindows, 1);
        assert.equal(counts.observedEligibleSlots, 3);
        assert.equal(counts.confirmedWindowLayouts, 1);
        assert.equal(counts.confirmedTodayPlacements, 3);
        const pending = disabled || !lateSplit;
        const provisional = new Set(pending ? [101, 102, 103] : []);
        assert.deepEqual(f.store.layoutProvisional, provisional);
        assert.equal(counts.pendingWindowLayouts, pending ? 1 : 0);
        assert.equal(counts.pendingTodayPlacements, pending ? 3 : 0);
        assert.equal(counts.completeUniqueCandidates, pending ? 1 : 0);
        // A candidate can be blocked by both membership and the restore setting.
        const blockers = LAYOUT_GUARD_COUNT_KEYS.filter(key => counts[key] > 0).sort();
        assert.deepEqual(blockers, disabled ? ['readyBlockedByAutomaticRestore', 'readyBlockedByNativeSplit']
            : pending ? ['readyBlockedByNativeSplit'] : []);
        assert.equal(counts.readyBlockedByNativeSplit, pending ? 1 : 0);
        assert.equal(counts.readyPassingObservedGuards, 0);
        // Compare the same row in the same window after the deferred pane loads.
        await completeRestoredPane(f);
        checkSplitUntouched(f);
        if(!disabled&&!lateSplit) {
            assert.deepEqual(f.store.layoutProvisional,new Set());
            const settled=await read();
            assert.equal(settled.layoutReport.counts.pendingWindowLayouts,0);
            assert.equal(settled.layoutReport.counts.pendingTodayPlacements,0);
            assert.equal(settled.layoutReport.counts.readyBlockedByNativeSplit,0);
        } else {
            assert.deepEqual(f.store.layoutProvisional, provisional);
            const expected=structuredClone(result);
            // Settled coherent pairs would now pass the native-layout guard,
            // but disabled automatic recovery must still leave the hold intact.
            if(disabled)expected.layoutReport.counts.readyBlockedByNativeSplit=0;
            assert.deepEqual(await read(),expected);
            if(disabled)assert.deepEqual((await f.action('attachCandidates')).candidates,[]);
        }
        assert.deepEqual(f.tabs.filter(tab => tab.active).map(tab => tab.id), [103]);
    });
}

test('selecting restored panes and returning to neutral cannot settle a disputed layout', async () => {
    const f = await restartSavedSplit(2, { cold: true, coldTransform:strip=>{
        strip.push(...strip.map(t=>({...t,id:t.id+1000,windowId:30,active:false})));
    } });
    const original = structuredClone([f.tabs, f.nodes]);
    for (const selected of [101, 102, 103]) {
        for (const tab of f.tabs) tab.active = tab.id === selected;
        fireNative(chrome.tabs.onActivated, { tabId: selected, windowId: 20 });
        await f.store.chain;
        assert.equal(f.data.spaces[0].lastTab, selected);
        checkSplitUntouched(f);
        const review = await f.action('activate', { deferFocusConfirmation: true });
        assert.equal(review.unavailable, true);
        assert.deepEqual(review.candidates, []);
        assert.deepEqual((await f.action('attachCandidates')).candidates, []);
        assert.ok([101, 102].every(id => f.store.layoutProvisional.has(id)));
        assert.deepEqual(f.tabs.filter(t => t.active).map(t => t.id), [selected]);
        assert.deepEqual(f.effects, []);
    }
    assert.deepEqual([f.tabs, f.nodes], original);
});

test('cold full single-Space layout with identical-URL native rivals offers both explicit choices; no saved identity',async()=>{
    const f=await restartSavedSplit(0,{cold:true,twoPairs:true});
    const before=structuredClone([f.tabs,f.nodes,f.data,f.session]);
    const view=await f.action('list');
    for(const pin of view.pins){assert.deepEqual(pin.tabIds,[]);assert.equal(pin.focusLinkPresent,false);assert.equal(pin.releaseAllowed,false);}
    assert.equal(view.linkedSplitIndicators,undefined);
    assert.deepEqual([...f.store.layoutProvisional],[]);
    assert.deepEqual((await f.action('attachCandidates')).candidates.map(c=>c.entries.map(e=>e.tabId)),[[101,102],[104,105]]);
    const review=await f.action('activate');
    assert.equal(review.openReview,true);assert.equal(review.unavailable,false);
    assert.deepEqual(review.candidates.map(c=>c.entries.map(e=>e.tabId)),[[101,102],[104,105]]);
    assert.deepEqual([f.tabs,f.nodes,f.data,f.session],before);assert.deepEqual(f.effects,[]);
});
for(const [label,mutate] of [
    ['partial pair',strip=>{strip[1].splitViewId=-1;}],
    ['grouped pair',strip=>{strip[0].groupId=3;strip[1].groupId=3;}],
    ['unsettled member',strip=>{strip[1].status='loading';}],
    ['pending navigation',strip=>{strip[1].pendingUrl='https://else.test/';}],
    ['extra same-window tab',strip=>{strip.push({...strip[2],id:106,index:5,url:'https://unrelated.test/',active:false});}],
    ['rival partial window',strip=>{strip.push({...strip[0],id:200,windowId:30,splitViewId:-1,active:false});}],
    ['missing member',strip=>{strip.splice(1,1);}],
])test('coherent cold split layout refuses '+label,async()=>{
    const f=await restartSavedSplit(0,{cold:true,twoPairs:true,coldTransform:mutate});
    const before=structuredClone([f.tabs,f.nodes,f.data,f.session]);
    assert.ok(f.store.layoutPending.size);
    assert.ok(f.store.layoutProvisional.has(101));
    const view=await f.action('list');assert.ok(view.pins.every(p=>p.tabIds.length===0&&!p.focusLinkPresent&&!p.releaseAllowed));
    assert.deepEqual((await f.action('attachCandidates')).candidates,[]);
    assert.deepEqual([f.tabs,f.nodes,f.data,f.session],before);assert.deepEqual(f.effects,[]);
});

for(const [choice,ids] of [[0,[101,102]],[1,[104,105]]])test('coherent cold layout Focus existing uses only the explicitly selected native pair '+choice,async()=>{
    const f=await restartSavedSplit(2,{cold:true,twoPairs:true});
    const before=structuredClone([f.tabs,f.nodes,f.data,f.store.spaces,f.session[SPLIT_PIN_SESSION_KEY]]);
    const review=await f.action('activate',{deferFocusConfirmation:true});
    assert.equal(review.openReview,true);assert.equal(review.unavailable,false);
    assert.deepEqual(review.candidates[choice].entries.map(e=>e.tabId),ids);
    const update=chrome.tabs.update;
    chrome.tabs.update=async(id,attrs)=>{
        assert.deepEqual(attrs,{active:true});assert.equal(id,ids[0]);
        for(const tab of f.tabs)tab.active=false;
        return update(id,attrs);
    };
    const selected=await f.action('focusExisting',{deferFocusConfirmation:true,candidateToken:review.candidates[choice].candidateToken});
    assert.equal(selected.focused,true);assert.deepEqual(selected.tabIds,ids);
    assert.deepEqual(f.tabs.filter(t=>t.active).map(t=>t.id),[ids[0]]);
    assert.deepEqual(f.tabs.map(t=>({...t,active:undefined})),before[0].map(t=>({...t,active:undefined})));
    assert.deepEqual([f.nodes,f.data,f.store.spaces,f.session[SPLIT_PIN_SESSION_KEY]],before.slice(1));
    const link=f.session[SPLIT_PIN_FOCUS_LINKS_KEY]['20:'+f.bookmarkId];
    assert.equal(link.phase,'linked');assert.deepEqual(link.entries.map(e=>e.tabId),ids);
    assert.deepEqual(f.effects.filter(([op])=>op!=='write'),[['update',ids[0],{active:true}]]);
    assert.ok(f.effects.filter(([op])=>op==='write').every(([,keys])=>keys.length===1&&keys[0]===SPLIT_PIN_FOCUS_LINKS_KEY));
    const view=await f.action('list');assert.deepEqual(view.pins.find(p=>p.bookmarkId===f.bookmarkId).tabIds,[]);
    assert.deepEqual(view.pins.find(p=>p.bookmarkId==='another').tabIds,[]);
});
test('coherent recovery refuses mixed historical Space placement even when native twins look identical',async()=>{
    const f=await restartSavedSplit(0,{cold:true,twoPairs:true,coldTransform:async(_strip,old)=>{
        const ledger=old.data[DURABLE_LAYOUT_KEY],cohorts=structuredClone(ledger.cohorts);
        old.data.spaces.push({id:'other',name:'Other',bookmarkFolderId:'other-root',color:'blue',temporaryTabs:[],spaceBookmarks:[]});
        old.nodes.push({id:'other-root',title:'Other',parentId:'arc'});
        Object.assign(cohorts[0].placements.at(-1),{spaceId:'other',bookmarkFolderId:'other-root'});
        old.data[DURABLE_LAYOUT_KEY]=await sealDurableLayout(ledger.revision,cohorts,ledger.snapshotProof);
    }});
    assert.ok(f.store.layoutPending.size);assert.ok(f.store.layoutProvisional.has(101));
    const before=structuredClone([f.tabs,f.nodes,f.data,f.session]);
    assert.deepEqual((await f.action('attachCandidates')).candidates,[]);
    assert.deepEqual([f.tabs,f.nodes,f.data,f.session],before);
    assert.deepEqual(f.effects,[]);
});

test('coherent cold layout does not group or split native panes when group sync is enabled',async()=>{
    const f=await restartSavedSplit(0,{cold:true,twoPairs:true,syncGroups:true});
    assert.ok(f.tabs.every(t=>t.groupId===-1));
    assert.deepEqual(f.session.spaceGroupSplitDeferrals,[{spaceId:'s',windowId:20,reason:'native-split'}]);
    assert.deepEqual(f.tabs.filter(t=>t.splitViewId>=0).map(t=>[t.id,t.splitViewId]),[[101,70],[102,70],[104,71],[105,71]]);
    assert.deepEqual((await f.action('attachCandidates')).candidates.map(c=>c.entries.map(e=>e.tabId)),[[101,102],[104,105]]);
    assert.deepEqual(f.effects,[]);
});

test('coherent cold same-title same-address rivals remain undecided; manual Attach is not recipe-filtered',async()=>{
    const f=await restartSavedSplit(2,{cold:true,twoPairs:true,threePairs:true,identicalTitles:true});
    const before=structuredClone([f.tabs,f.nodes,f.data,f.session,f.store.spaces]);
    const attach=await f.action('attachCandidates');
    assert.deepEqual(attach.candidates.map(c=>c.entries.map(e=>e.tabId)),[[101,102],[104,105],[106,107]]);
    assert.deepEqual(attach.candidates[0].entries.map(e=>[e.title,e.url]),attach.candidates[1].entries.map(e=>[e.title,e.url]));
    const review=await f.action('activate');
    assert.equal(review.openReview,true);assert.equal(review.unavailable,false);
    assert.deepEqual(review.candidates.map(c=>c.entries.map(e=>e.tabId)),[[101,102],[104,105]]);
    assert.equal(new Set(review.candidates.map(c=>c.candidateToken)).size,2);
    // Cancel/no chosen token: neither review path may mutate native tabs or
    // ownership, write a strong/advisory link, or choose a twin by itself.
    assert.deepEqual([f.tabs,f.nodes,f.data,f.session,f.store.spaces],before);
    assert.deepEqual(f.effects,[]);
});

// A saved split was genuinely pinned, closed natively, then a distinct pair
// explicitly focused. The old strong session receipt can remain even though
// neither of its exact pane IDs is in the browser anymore.
async function closedStrongReceiptWithExplicitLink() {
    const f=fixture(),{bookmarkId}=await f.run();
    f.bookmarkId=bookmarkId; f.action=(action,extra={})=>f.run({action,bookmarkId,...extra});
    const saved=structuredClone(f.session[SPLIT_PIN_SESSION_KEY]);
    const old=structuredClone(f.tabs);
    f.tabs.splice(0,f.tabs.length,
        ...old.map((t,i)=>({...t,id:101+i,index:i,splitViewId:90,status:'complete',discarded:false,active:false})),
        ...old.map((t,i)=>({...t,id:111+i,index:2+i,splitViewId:91,status:'complete',discarded:false,active:i===0})));
    f.store.spaces[0].temporaryTabs=f.tabs.map(t=>t.id);
    const update=chrome.tabs.update;
    chrome.tabs.update=async(id,attrs)=>{if(attrs.active)for(const t of f.tabs)t.active=false;return update(id,attrs)};
    const review=await f.action('activate');assert.equal(review.openReview,true);
    assert.deepEqual(review.candidates.map(c=>c.entries.map(e=>e.tabId)),[[101,102],[111,112]]);
    const result=await f.action('focusExisting',{candidateToken:review.candidates[0].candidateToken});
    assert.equal(result.focused,true);assert.deepEqual(result.tabIds,[101,102]);
    assert.deepEqual(f.session[SPLIT_PIN_SESSION_KEY],saved);
    return {f,old,key:`10:${bookmarkId}`};
}
test('native closed receipt + explicit linked pair: exact global absence permits advisory display only',async()=>{
 const {f}=await closedStrongReceiptWithExplicitLink();
 const before=structuredClone([f.tabs,f.nodes,f.data,f.session,f.store.spaces]);
 const result=await f.action('list');
 assert.deepEqual(result.linkedSplitIndicators,[{bookmarkId:f.bookmarkId,paneIds:[101,102]}]);assert.equal(result.activePaneId,101);assert.equal(result.pins[0].focusLinkPresent,true);
 assert.deepEqual(result.pins[0].tabIds,[]);assert.equal(result.pins[0].releaseAllowed,false);
 assert.deepEqual([f.tabs,f.nodes,f.data,f.session,f.store.spaces],before);noCreates(f);
});
for(const mode of ['one old in other window','both old in other window','one old in current window','legacy','wrong target','wrong Space','wrong key fields','repeated old IDs','nonpositive old ID','other receipt shares old ID','malformed other receipt','old ID in advisory pair','duplicate global ID','missing current tab in global census','global changed current active','global query rejects','global query malformed','unknown global ID'])test('closed receipt indicator refuses '+mode,async()=>{
 const {f,old,key}=await closedStrongReceiptWithExplicitLink();const receipt=f.session[SPLIT_PIN_SESSION_KEY][key];
 if(mode==='one old in other window')f.tabs.push({...old[0],windowId:99});
 if(mode==='both old in other window')f.tabs.push(...old.map(t=>({...t,windowId:99})));
 if(mode==='one old in current window')f.tabs.push({...old[0],index:4});
 if(mode==='legacy'){delete receipt.version;delete receipt.target}
 if(mode==='wrong target')receipt.target={...receipt.target,bookmarkFolderId:'other'};
 if(mode==='wrong Space')receipt.spaceId='other';
 if(mode==='wrong key fields')receipt.bookmarkId='other';
 if(mode==='repeated old IDs')receipt.tabIds=[1,1];
 if(mode==='nonpositive old ID')receipt.tabIds=[-1,2];
 if(mode==='other receipt shares old ID')f.session[SPLIT_PIN_SESSION_KEY]['99:other']={...structuredClone(receipt),bookmarkId:'other',windowId:99};
 if(mode==='malformed other receipt')f.session[SPLIT_PIN_SESSION_KEY]['99:other']={windowId:99};
 if(mode==='old ID in advisory pair')receipt.tabIds=[101,2];
 const query=chrome.tabs.query;chrome.tabs.query=async options=>{
   const r=await query(options);if(options?.windowId!==undefined)return r;
   if(mode==='duplicate global ID')return [...r,{...r[0],windowId:99}];
   if(mode==='missing current tab in global census')return r.slice(1);
   if(mode==='global changed current active')return r.map(t=>({...t,active:t.id===111}));
   if(mode==='global query rejects')throw Error('unavailable native inventory');
   if(mode==='global query malformed')return null;
   if(mode==='unknown global ID')return [...r,{windowId:99}];return r;
 };
 const before=structuredClone([f.tabs,f.nodes,f.data,f.session,f.store.spaces]);
 const result=await f.action('list');assert.equal(result.linkedSplitIndicators,undefined);assert.equal(result.pins[0].releaseAllowed,false);
 assert.deepEqual([f.tabs,f.nodes,f.data,f.session,f.store.spaces],before);noCreates(f);
});
test('closed same-key display proof tolerates unrelated globally visible tab and never adds action authority',async()=>{
 const {f}=await closedStrongReceiptWithExplicitLink();f.tabs.push({...f.tabs[0],id:999,windowId:99,active:true});
 const before=structuredClone([f.tabs,f.nodes,f.data,f.session,f.store.spaces]);
 let count=0;const query=chrome.tabs.query;chrome.tabs.query=async options=>{if(options?.windowId===undefined)count++;return query(options)};
 const view=await f.action('list');assert.equal(count,1);assert.deepEqual(view.linkedSplitIndicators,[{bookmarkId:f.bookmarkId,paneIds:[101,102]}]);
 assert.deepEqual(view.pins[0].tabIds,[]);assert.equal(view.pins[0].releaseAllowed,false);assert.equal(view.activePaneId,101);
 await assert.rejects(f.action('close'));assert.deepEqual([f.tabs,f.nodes,f.data,f.session,f.store.spaces],before);noCreates(f);
});
