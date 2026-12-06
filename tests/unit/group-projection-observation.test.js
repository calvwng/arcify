import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './today-recovery-fixture.js';
import { syncSpaceGroups } from '../../tab-group-sync.js';
import { beginGroupObservation, registerGroupObservation } from '../../group-projection-observation.js';

const event = () => { const callbacks = new Set(); return {addListener:f=>callbacks.add(f),removeListener:f=>callbacks.delete(f),emit:(...args)=>{for(const f of callbacks) f(...args);}}; };
const url = 'chrome-extension://test/options.html';
const message = { type:'arcifyWindowGroupingStatus' };
const nativeSource = (windowId=10) => ({ id:windowId+200,windowId,incognito:false,url });
const sender = (windowId=10) => ({ id:'test',frameId:0,documentLifecycle:'active',origin:'chrome-extension://test',url,tab:nativeSource(windowId) });
function setup() {
    const f=fixture({syncGroups:true});
    for(const t of f.tabs)t.incognito=false;
    const api=globalThis.chrome, sources=new Map([10,20,30].map(id=>[id,nativeSource(id)]));
    api.storage.onChanged=event();api.windows.onRemoved=event();
    api.runtime.onMessage.removeListener=()=>{};
    api.tabs.get=async id=>structuredClone([...sources.values()].find(t=>t.id===id));
    const dispose=registerGroupObservation(f.store,api), listen=f.listeners.at(-1);
    const read=(s=sender(),m=message)=>new Promise(resolve=>{if(listen(m,s,resolve)!==true)resolve({status:'ignored'});});
    const project=(deferred=[],opt={})=>syncSpaceGroups(f.store.spaces,f.store.active,[],{
        isProjectionDeferredWindow:id=>deferred.includes(id),onLayoutPass:beginGroupObservation(f.store),...opt
    });
    return {...f,api,read,project,dispose,sources};
}
test('records a completed, enabled layout skip, only for the normal window actually held',async()=>{
    const f=setup();assert.deepEqual(await f.read(),{status:'unknown'});await f.project([10]);
    assert.deepEqual(await f.read(),{status:'deferred'});assert.deepEqual(await f.read(sender(20)),{status:'not-deferred'});
    assert.deepEqual(await f.read(sender(30)),{status:'unknown'});
    assert(!f.effects.some(([kind,arg])=>kind==='group'&&arg.createProperties?.windowId===10));
    assert(f.effects.some(([kind,arg])=>kind==='group'&&arg.createProperties?.windowId===20));
    const before=structuredClone([f.local,f.session,f.sync,f.tabs,f.groups,f.effects]);
    f.store.run=()=>assert.fail('status must never run or initialize the store');
    f.store.persist=()=>assert.fail('status must not retry grouping');
    await f.read();assert.deepEqual([f.local,f.session,f.sync,f.tabs,f.groups,f.effects],before);
    await f.project();assert.deepEqual(await f.read(),{status:'not-deferred'});
});
test('deferral describes Space projection only: normal global Favorite detachment is unchanged',async()=>{
    const f=setup(), favorite=f.tabs.find(t=>t.id===3);
    favorite.groupId=71; f.groups.push({id:71,windowId:10,collapsed:false});
    f.api.tabs.ungroup=async ids=>{f.effects.push(['ungroup',[...ids]]);for(const t of f.tabs)if(ids.includes(t.id))t.groupId=-1;};
    await syncSpaceGroups(f.store.spaces,f.store.active,[3],{
        isProjectionDeferredWindow:id=>id===10,onLayoutPass:beginGroupObservation(f.store)
    });
    assert.deepEqual(f.effects[0],['ungroup',[3]]);
    assert.equal(favorite.groupId,-1);
    assert.deepEqual(await f.read(),{status:'deferred'});
    assert.deepEqual(await f.read(sender(20)),{status:'not-deferred'});
    assert(!f.effects.some(([kind,value])=>kind==='group'&&value.createProperties?.windowId===10));
});
test('no inference from group absence, split-only, unowned, transient or private candidates',async()=>{
    for(const kind of ['split','unowned','excluded-tab','excluded-window','private','pinned']){
        const f=setup(), a=f.tabs.filter(t=>t.windowId===10);
        if(kind==='split')for(const t of a)t.splitViewId=17;
        if(kind==='private')for(const t of a)t.incognito=true;
        if(kind==='pinned')for(const t of a)t.pinned=true;
        if(kind==='unowned')for(const s of f.store.spaces)for(const k of ['temporaryTabs','spaceBookmarks'])s[k]=s[k].filter(id=>!a.some(t=>t.id===id));
        await f.project([10],{isExcludedTab:t=>kind==='excluded-tab'&&t.windowId===10,isExcludedWindow:id=>kind==='excluded-window'&&id===10});
        assert.deepEqual(await f.read(),{status:'unknown'},kind);
    }
});
test('disabled, failed, superseded, closed or reinitialized passes cannot leak an old receipt',async()=>{
    const f=setup();await f.project([10]);f.sync.syncTabGroups=false;
    assert.deepEqual(await f.read(),{status:'off'});f.api.storage.onChanged.emit({syncTabGroups:{oldValue:true,newValue:false}},'sync');
    f.sync.syncTabGroups=true;assert.deepEqual(await f.read(),{status:'unknown'});
    const late=beginGroupObservation(f.store);f.api.storage.onChanged.emit({syncTabGroups:{}},'sync');
    late(new Map([[10,true]]));assert.deepEqual(await f.read(),{status:'unknown'});
    await f.project([10]);f.api.windows.onRemoved.emit(10);assert.deepEqual(await f.read(),{status:'unknown'});
    assert.deepEqual(await f.read(sender(20)),{status:'not-deferred'});
    const inFlight=beginGroupObservation(f.store);f.api.windows.onRemoved.emit(10);
    inFlight(new Map([[10,true],[20,false]]));assert.deepEqual(await f.read(),{status:'unknown'});
    await f.project([10]);f.hooks.beforeSet=()=>{throw new Error('failed checkpoint');};
    await assert.rejects(f.project([10]),/failed checkpoint/);assert.deepEqual(await f.read(),{status:'unknown'});
    f.hooks.beforeSet=null;await f.project([10]);f.store.initialized=false;assert.deepEqual(await f.read(),{status:'unknown'});
});
test('reader accepts exact own normal Options tab only and never accepts a caller-chosen window',async()=>{
    const f=setup();await f.project([10]);for(const s of [
        {...sender(),id:'other'}, {...sender(),frameId:2},{...sender(),url:url+'#other'},
        {...sender(),documentLifecycle:'prerender'}, {...sender(),origin:'null'}, {...sender(),origin:'https://fixture.test'},
        {...sender(),tab:undefined}, {...sender(),tab:{...nativeSource(),incognito:true}}
    ]) assert.deepEqual(await f.read(s),{status:'unavailable'});
    assert.deepEqual(await f.read(sender(),{...message,windowId:20}),{status:'unavailable'});
    f.hooks.windowAttrs={type:'popup'};assert.deepEqual(await f.read(),{status:'unavailable'});
    f.hooks.windowAttrs={incognito:true};assert.deepEqual(await f.read(),{status:'unavailable'});
    f.hooks.windowAttrs={};f.store.isTransientWindow=id=>id===10;assert.deepEqual(await f.read(),{status:'unavailable'});
    f.store.isTransientWindow=()=>false;f.sources.set(10,{...nativeSource(),windowId:20});assert.deepEqual(await f.read(),{status:'unavailable'});
    f.sources.set(10,{...nativeSource(),pendingUrl:'https://elsewhere.test/'});assert.deepEqual(await f.read(),{status:'unavailable'});
});
