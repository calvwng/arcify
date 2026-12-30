import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture as bridgeFixture } from './spotlight-action-fixture.js';
import { switchToSpaceSlot } from '../../space-shortcuts.js';

function fixture() {
    const f = bridgeFixture();
    const listeners=new Set();
    Object.assign(chrome.windows,{getLastFocused:async()=>({...f.windows[0]}),onFocusChanged:{
        addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn),
        emit:id=>{for(const fn of listeners)fn(id);}
    }});
    let queued=callback=>callback();
    f.store.run=callback=>queued(callback);
    for(const win of f.windows) Object.assign(win,{incognito:false,focused:win.id===10});
    for(const tab of f.tabs) Object.assign(tab,{incognito:false,pinned:false,groupId:-1});
    for(const i of [2,3]) {
        const id='space-'+i, folder='root-'+i;
        f.nodes.push({id:folder,parentId:'arc',title:'Same name'});
        f.store.spaces.push({id,name:'Same name',bookmarkFolderId:folder,spaceBookmarks:[],temporaryTabs:[i+10],lastTab:i+10});
        f.tabs.push({id:i+10,windowId:10,index:i+4,url:'https://same.test/',active:false,incognito:false,pinned:false,title:'Draft '+i});
    }
    f.local.spaces=structuredClone(f.store.spaces);
    const query=chrome.tabs.query;
    chrome.tabs.query=async q=>(await query(q)).filter(t=>q?.active===undefined||t.active===q.active);
    const activated=[];
    chrome.tabs.update=async(id,opts)=>{
        assert.deepEqual(opts,{active:true}); activated.push(id);
        for(const t of f.tabs) if(t.windowId===10)t.active=t.id===id;
        chrome.tabs.onActivated.emit({windowId:10,tabId:id});
        return {...f.tabs.find(t=>t.id===id)};
    };
    return {...f,activated,listenerCount:()=>listeners.size,
        start:(slot,tab={...f.tabs[0]})=>switchToSpaceSlot(f.store,slot,tab),
        hold:async(slot,change)=>{
            let release,arrive;
            const gate=new Promise(r=>release=r),entered=new Promise(r=>arrive=r);
            queued=async callback=>{arrive();await gate;return callback();};
            const pending=switchToSpaceSlot(f.store,slot,{...f.tabs[0]});
            await entered;await change();release();return pending;
        }};
}

test('direct commands are individually assignable and have no default accelerator',async()=>{
    const manifest=JSON.parse(await readFile(new URL('../../manifest.json',import.meta.url)));
    assert.deepEqual(Object.keys(manifest.commands).filter(k=>k.startsWith('goToSpace')), [1,2,3,4,5].map(i=>'goToSpace'+i));
    for(let i=1;i<=5;i++)assert.deepEqual(Object.keys(manifest.commands['goToSpace'+i]),['description']);
});

test('direct switch selects the ordered Space by ID and focuses its existing tab in the same window',async()=>{
    const f=fixture(), initial=structuredClone(f.store.spaces), tabIds=f.tabs.map(t=>t.id);
    assert.equal((await f.start(3)).spaceId,'space-3');
    assert.deepEqual(f.activated,[13]);assert.equal(f.store.active[10],'space-3');assert.equal(f.store.active[20],'space');
    assert.deepEqual(f.store.spaces,initial);assert.deepEqual(f.tabs.map(t=>t.id),tabIds);
    assert.equal(f.listenerCount(),0);
});

test('empty destination switches only the selected Space and a missing slot does nothing',async()=>{
    const f=fixture();
    f.store.spaces[1].temporaryTabs=[]; f.local.spaces=structuredClone(f.store.spaces);
    await f.start(5);assert.equal(f.writes().length,0);
    assert.equal((await f.start(2)).spaceId,'space-2');assert.deepEqual(f.activated,[]);
});

for (const mode of ['window-away-and-back','active-tab-away-and-back','slot-away-and-back','duplicate-root','new-command'])
    test('stale direct shortcut is dropped before any write: '+mode,async()=>{
        const f=fixture();
        await assert.rejects(f.hold(2,async()=>{
            if(mode==='window-away-and-back'){chrome.windows.onFocusChanged.emit(20);chrome.windows.onFocusChanged.emit(10);}
            if(mode==='active-tab-away-and-back'){chrome.tabs.onActivated.emit({windowId:10,tabId:2});chrome.tabs.onActivated.emit({windowId:10,tabId:1});}
            if(mode==='slot-away-and-back'){
                const normal=f.local.spaces, moved=[normal[0],normal[2],normal[1]];
                chrome.storage.onChanged.emit({spaces:{oldValue:normal,newValue:moved}},'local');
                chrome.storage.onChanged.emit({spaces:{oldValue:moved,newValue:normal}},'local');
            }
            if(mode==='duplicate-root')f.store.spaces[2].bookmarkFolderId=f.store.spaces[1].bookmarkFolderId;
            if(mode==='new-command')await f.start(5);
        }));
        assert.deepEqual(f.activated,[]);assert.equal(f.writes().length,0);assert.equal(f.listenerCount(),0);
    });

for (const mode of ['private','wrong-window','background-tab','unfocused','popup','transient'])
    test('direct command leaves an ineligible context alone: '+mode,async()=>{
        const f=fixture(), tab={...f.tabs[0]};
        if(mode==='private')f.windows[0].incognito=true;
        if(mode==='wrong-window')tab.windowId=20;
        if(mode==='background-tab')tab.active=false;
        if(mode==='unfocused')f.windows[0].focused=false;
        if(mode==='popup')f.windows[0].type='popup';
        if(mode==='transient')f.store.isTransientWindow=()=>true;
        if(mode==='transient')await assert.rejects(f.start(2,tab));
        else await f.start(2,tab);
        assert.deepEqual(f.activated,[]);assert.equal(f.writes().length,0);assert.equal(f.listenerCount(),0);
    });

test('when Chromium omits the command tab, use only the exact active tab in the focused window',async()=>{
    const f=fixture();
    assert.equal((await switchToSpaceSlot(f.store,2)).spaceId,'space-2');
    assert.deepEqual(f.activated,[12]);assert.equal(f.listenerCount(),0);
});

test('focus lost at the persist guard fences the write and never raises another window',async()=>{
    const f=fixture();
    f.hooks.persist=()=>{chrome.windows.onFocusChanged.emit(20);chrome.windows.onFocusChanged.emit(10);};
    await assert.rejects(f.start(2));
    assert.deepEqual(f.store.active,{10:'space',20:'space'});assert.equal(f.writes().length,0);
    assert.deepEqual(f.activated,[]);assert.equal(f.listenerCount(),0);
});

test('a focus change after native activation reports an uncertain switch without replay or focus theft',async()=>{
    const f=fixture(), update=chrome.tabs.update;
    chrome.tabs.update=async(...args)=>{
        const result=await update(...args);
        chrome.windows.onFocusChanged.emit(20);return result;
    };
    await assert.rejects(f.start(2), /may have switched/);
    assert.deepEqual(f.activated,[12]);assert.equal(f.store.active[10],'space-2');
    assert(!f.effects.some(e=>e[0]==='forbidden-focus'));assert.equal(f.listenerCount(),0);
});


for (const field of ['lastAccessed', 'favIconUrl', 'frozen']) {
    test('verified direct switch tolerates delayed browser presentation update: '+field, async()=>{
        const f=fixture(), update=chrome.tabs.update;
        let queries=0;
        chrome.tabs.update=async(...args)=>{
            const result=await update(...args), target=f.tabs.find(t=>t.id===result.id);
            f.hooks.tabAfterQuery=()=>{
                if(++queries!==1)return;
                target[field]=field==='lastAccessed'?1000:field==='frozen'?false:'https://same.test/favicon.ico';
                chrome.tabs.onUpdated.emit(target.id,{[field]:target[field]},{...target});
            };
            return result;
        };
        assert.equal((await f.start(2)).spaceId,'space-2');assert.deepEqual(f.activated,[12]);
        assert.equal(f.store.active[10],'space-2');assert.equal(f.store.active[20],'space');
        assert.equal(f.listenerCount(),0);
    });
}
for (const field of ['url','title','groupId','pinned','status']) {
    test('verified direct switch still rejects delayed identity-affecting update: '+field, async()=>{
        const f=fixture(), update=chrome.tabs.update;
        chrome.tabs.update=async(...args)=>{
            const result=await update(...args);
            f.hooks.bookmarkSearch=()=>chrome.tabs.onUpdated.emit(result.id,{[field]:'changed'},result);
            return result;
        };
        await assert.rejects(f.start(2),/may have switched/);
        assert.deepEqual(f.activated,[12]);assert.equal(f.listenerCount(),0);
    });
}


for (const phase of ['before-native','native-settled','native-not-focused','native-foreign-window','native-foreign-activation']) {
    test('WINDOW_ID_NONE focus sentinel with exact native verification: '+phase, async()=>{
        const f=fixture(), update=chrome.tabs.update;
        if(phase==='before-native') {
            f.hooks.persist=()=>chrome.windows.onFocusChanged.emit(-1);
        } else {
            chrome.tabs.update=async(...args)=>{
                chrome.windows.onFocusChanged.emit(-1);
                const result=await update(...args);
                if(phase==='native-not-focused')f.windows[0].focused=false;
                if(phase==='native-foreign-window') {
                    chrome.windows.onFocusChanged.emit(20);chrome.windows.onFocusChanged.emit(10);
                }
                if(phase==='native-foreign-activation') {
                    chrome.tabs.onActivated.emit({windowId:10,tabId:3});
                    chrome.tabs.onActivated.emit({windowId:10,tabId:result.id});
                }
                return result;
            };
        }
        if(phase==='native-settled') assert.equal((await f.start(2)).spaceId,'space-2');
        else await assert.rejects(f.start(2));
        assert.deepEqual(f.activated,phase==='before-native'?[]:[12]);
        assert.equal(f.store.active[10],phase==='before-native'?'space':'space-2');
        assert.equal(f.store.active[20],'space');assert.equal(f.listenerCount(),0);
    });
}
