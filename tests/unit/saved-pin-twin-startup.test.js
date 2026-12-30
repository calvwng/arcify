import test from 'node:test';
import assert from 'node:assert/strict';
import {BookmarkUtils} from '../../bookmark-utils.js';
import {reconcileWindowPinOrder} from '../../sidebar-tabs.js';
import {Utils} from '../../utils.js';

const url='https://synthetic.invalid/item';
function setup({order=[11,22],marks=[{id:'a',title:'A',url},{id:'b',title:'B',url}],bindings={},others=[],urls={}}={}) {
    const spaces=[{id:'home',spaceBookmarks:[...order],temporaryTabs:[33]}], made=[], names=[];
    const tabs=[11,22,33,...others].map(n=>typeof n==='object'?n:{id:n,windowId:1,url:urls[n]||url,title:'Native '+n,incognito:false,pinned:false});
    const tree={root:marks}, saved=structuredClone(bindings), hooks={};
    const tabEvents={addListener(){},removeListener(){}};
    globalThis.chrome={storage:{sync:{get:async()=>({debugLogging:false})},onChanged:tabEvents, local:{get:async()=>({spaces,pinnedTabStatesById:saved})}},
        tabs:{query:async()=>structuredClone(tabs),get:async id=>structuredClone(tabs.find(t=>t.id===id))},
        bookmarks:{getChildren:async id=>structuredClone(tree[id]||[])}};
    return {spaces,tabs,tree,saved,made,names,hooks, async run() {
        return BookmarkUtils.matchTabsWithBookmarks({id:'root'},'home', async(id,_url,name,opt)=>{
            await opt?.beforeWrite?.();names.push([id,name]);
        },async(id,state,opt)=>{
            await hooks.beforeBinding?.(id,state);await opt?.beforeWrite?.();
            if(opt?.onlyIfUnboundOrMatching&&saved[id]?.bookmarkId&&saved[id].bookmarkId!==state.bookmarkId)throw Error('binding changed');
            made.push([id,state.bookmarkId]);saved[id]={...state};
        },null,Utils.getPinnedUrlKey,1);
    }};
}
test('ambiguous duplicates across siblings or nested folders preserve exact native memberships without writing an alias or bookmark',async()=>{
    for(const order of [[11,22],[22,11]])for(const nested of [true,false]){
        const f=setup({order});if(nested){f.tree.root=[{id:'folder-a'},{id:'folder-b'}];f.tree['folder-a']=[{id:'a',title:'A',url}];f.tree['folder-b']=[{id:'b',title:'B',url}];}
        const kept=await f.run();
        assert.deepEqual(f.made,[]);assert.deepEqual(f.names,[]);
        assert.deepEqual(reconcileWindowPinOrder(order,kept,new Set([11,22,33])),order);
        assert(!kept.includes(33),'Today tabs cannot be adopted');
    }
});
test('many tabs for one bookmark, one tab for many bookmarks, and normalized URL collisions all stay unassigned',async()=>{
    for(const opts of [{marks:[{id:'a',title:'A',url}]},{order:[11]},
        {order:[11],marks:[{id:'a',url:url+'?user=one'},{id:'b',url:url+'?user=two'}],urls:{11:url+'?user=one'}}]){
        const f=setup(opts),kept=await f.run();assert.deepEqual(f.made,[]);assert.deepEqual(f.names,[]);assert.deepEqual([...kept].sort(),[...f.spaces[0].spaceBookmarks].sort());
    }
});
test('exact bindings survive navigation and take precedence, but do not prove their unbound URL twins by elimination',async()=>{
    const f=setup({bindings:{11:{bookmarkId:'b',pinnedUrl:url}},urls:{11:url+'/navigated'}});
    const kept=await f.run();assert.deepEqual(f.made,[]);assert.equal(f.saved[11].bookmarkId,'b');assert.deepEqual(f.names,[[11,'B']]);assert.deepEqual(new Set(kept),new Set([11,22]));
});
test('unique ordinary in-window legacy match still works; foreign, native-pinned, and private tabs are never adopted',async()=>{
    const f=setup({order:[11,44,55,66],marks:[{id:'a',title:'A',url}],others:[
        {id:44,windowId:2,url,title:'Foreign',incognito:false,pinned:false},
        {id:55,windowId:1,url,title:'Private',incognito:true,pinned:false},
        {id:66,windowId:1,url,title:'Native pin',incognito:false,pinned:true}
    ]});
    assert.deepEqual(await f.run(),[11]);assert.deepEqual(f.made,[[11,'a']]);assert.deepEqual(f.names,[[11,'A']]);
});
test('new ambiguity or an exact rebind during waits refuses the originally unique fallback before writing either metadata field',async()=>{
    for(const kind of ['tab','bookmark','binding']){
        const f=setup({order:[11],marks:[{id:'a',title:'A',url}]});
        f.hooks.beforeBinding=()=>{if(kind==='tab')f.spaces[0].spaceBookmarks.push(22);
            if(kind==='bookmark')f.tree.root.push({id:'new',title:'New',url});
            if(kind==='binding')f.saved[11]={bookmarkId:'other',pinnedUrl:url};};
        await assert.rejects(f.run(),/changed|ambiguous|no longer/i);assert.deepEqual(f.made,[]);assert.deepEqual(f.names,[]);
    }
});

test('focus-only unresolved row checks exact current window and membership; cannot mutate or focus a rebound/private tab',async()=>{
    const {parseHTML}=await import('linkedom');
    const {createUnresolvedSavedPinRow}=await import('../../unresolved-saved-pin-row.js');
    const {document}=parseHTML('<div id="spacesList"><div class="space active" data-space-id="s"><main></main></div></div>');let listener;
    const create=document.createElement.bind(document);
    document.createElement=(name)=>{const e=create(name);e.addEventListener=(type,fn)=>{if(type==='click')listener=fn;};return e;};
    const wanted={id:11,windowId:5,incognito:false,pinned:false,url,title:'<b>native only</b>'}, f={t:{...wanted},binding:null},
        actions=[],errors=[],space={id:'s',bookmarkFolderId:'r',spaceBookmarks:[11],temporaryTabs:[]};
    const api={tabs:{get:async()=>f.t,update:async(id,args)=>actions.push([id,args])},
        storage:{session:{get:async()=>({activeSpaces:{5:'s'}})},local:{get:async()=>({spaces:[space],pinnedTabStatesById:f.binding?{11:f.binding}:{}})}}};
    const button=createUnresolvedSavedPinRow(document,wanted,{spaceId:'s',folderId:'r',windowId:5,api,onError:e=>errors.push(e)});
    document.querySelector('main').appendChild(button);
    assert.equal(button.type,'button');assert.equal(button.draggable,false);assert.equal(button.querySelector('b'),null);assert(!button.matches('.tab'));
    const click=trusted=>listener({isTrusted:trusted,preventDefault(){},stopPropagation(){}});
    await click(false);assert.deepEqual(actions,[]);await click(true);assert.deepEqual(actions,[[11,{active:true}]]);
    for(const [k,v] of [['windowId',7],['incognito',true],['pinned',true],['url',url+'?changed'],['pendingUrl',url+'/else']]){
        f.t={...wanted,[k]:v};await click(true);
    }
    f.t={...wanted};f.binding={bookmarkId:'new'};await click(true);f.binding=null;space.temporaryTabs=[11];await click(true);
    assert.equal(errors.length,7);assert.equal(actions.length,1);
});

test('currently exact pins do not regain lost membership or a revoked bookmark ID while a delayed write resumes',async()=>{
    for(const kind of ['unbound','other','moved','dual','today','foreign-space','renamed']){
        const f=setup({order:[11],marks:[{id:'a',title:'A',url}],bindings:{11:{bookmarkId:'a',pinnedUrl:url+'/old'}}});
        f.hooks.beforeBinding=()=>{switch(kind){
            case 'unbound':delete f.saved[11];break;
            case 'other':f.saved[11]={bookmarkId:'other',pinnedUrl:url};break;
            case 'moved':f.tabs[0].windowId=2;break;
            case 'dual':f.spaces[0].temporaryTabs.push(11);break;
            case 'today':f.spaces[0].spaceBookmarks=[];f.spaces[0].temporaryTabs.push(11);break;
            case 'foreign-space':f.spaces.push({id:'other',spaceBookmarks:[11],temporaryTabs:[]});break;
            case 'renamed':f.tree.root[0].title='Changed during wait';break;
        }};
        await assert.rejects(f.run(),/changed|ambiguous/i);assert.deepEqual(f.made,[]);assert.deepEqual(f.names,[]);
    }
});
test('an independently moved bookmark root is refused; exact association cannot survive merely because the folder id was reused',async()=>{
    const f=setup({order:[11],marks:[{id:'a',parentId:'root',title:'A',url}],bindings:{11:{bookmarkId:'a',pinnedUrl:url+'/old'}}});
    f.spaces[0].bookmarkFolderId='root';let parent='arc-root';
    chrome.bookmarks.get=async id=>id==='root'?[{id:'root',title:'Home',parentId:parent}]:[];
    chrome.bookmarks.search=async()=>[{id:'arc-root',title:'Arcify'}];
    chrome.bookmarks.getSubTree=async()=>[{id:'root',parentId:parent,children:f.tree.root}];
    f.hooks.beforeBinding=()=>{parent='outside';};
    await assert.rejects(f.run(),/Arcify folder|changed/);assert.deepEqual(f.made,[]);assert.deepEqual(f.names,[]);
});
test('an earlier native removal/replacement invalidates an otherwise indistinguishable saved-pin snapshot',async()=>{
    const f=setup({order:[11],marks:[{id:'a',title:'A',url}]});
    const listeners=new Set();chrome.tabs.onReplaced={addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)};
    f.hooks.beforeBinding=()=>{for(const fn of listeners)fn(11,11);};
    await assert.rejects(f.run(),/changed/);assert.equal(listeners.size,0);assert.deepEqual(f.made,[]);assert.deepEqual(f.names,[]);
});
test('an already settled exact pin does not reevaluate the whole subtree per tab',async()=>{
    const f=setup();f.spaces[0].spaceBookmarks=[];f.tabs.length=0;f.tree.root=[];
    const aliases={};for(let i=1;i<=320;i++){const id=1000+i,b='b'+i,title='Mark '+i;
        f.spaces[0].spaceBookmarks.push(id);f.tabs.push({id,windowId:1,incognito:false,pinned:false,title:'Live',url});
        f.tree.root.push({id:b,title,url});f.saved[id]={bookmarkId:b,pinnedUrl:url};aliases[id]={name:title,originalDomain:'synthetic.invalid'};}
    const get=chrome.storage.local.get;chrome.storage.local.get=async()=>({...await get(),tabNameOverridesById:aliases});
    let subtrees=0;chrome.bookmarks.getSubTree=async()=>{subtrees++;return [{id:'root',children:structuredClone(f.tree.root)}];};
    const kept=await f.run();assert.equal(kept.length,320);assert.equal(subtrees,1);assert.deepEqual(f.made,[]);assert.deepEqual(f.names,[]);
});
test('a write-time loss of exact identity rolls back only the generated display alias, never replacing a newer alias',async()=>{
    for(const newName of [null,'Newer']) {
        const aliases={11:{name:'Original',originalDomain:'synthetic.invalid'}},state={once:true};
        globalThis.chrome={tabs:{get:async()=>({id:11,incognito:false})},storage:{local:{
            get:async()=>({tabNameOverridesById:structuredClone(aliases)}),
            set:async update=>{for(const k of Object.keys(aliases))delete aliases[k];Object.assign(aliases,structuredClone(update.tabNameOverridesById));if(state.once){
                state.once=false;if(newName)aliases[11]={name:newName,originalDomain:'synthetic.invalid'};
            }}
        }}};
        await assert.rejects(Utils.setTabNameOverride(11,url,'Would be wrong',{beforeWrite:async()=>{if(!state.once)throw Error('owner changed');}}),/changed/);
        assert.equal(aliases[11].name,newName||'Original');
    }
});

test('a pending rival or an uncommitted pending-only member never supplies a unique URL match',async()=>{
    for(const opts of [
        {committed:url+'/other',pending:url},
        {committed:url+'?person=other',pending:url+'?person=A'},
        {committed:undefined,pending:url}
    ]) {
        const f=setup({marks:[{id:'a',title:'A',url}]});
        const rival=f.tabs.find(t=>t.id===22);rival.url=opts.committed;rival.pendingUrl=opts.pending;
        const kept=await f.run();assert.deepEqual(new Set(kept),new Set([11,22]));assert.deepEqual(f.names,[]);assert.deepEqual(f.made,[]);
        f.spaces[0].spaceBookmarks=[22];rival.url=undefined;
        assert.deepEqual(await f.run(),[22]);assert.deepEqual(f.made,[]);
    }
});
test('a real canonical Space change during validation cannot be snapshotted as a fresh pin',async()=>{
    const f=setup({order:[11],marks:[{id:'a',title:'A',url}]});
    let count=0;chrome.bookmarks.getSubTree=async()=>{
        if(++count===2)f.spaces[0].temporaryTabs.push(11);
        return [{id:'root',children:structuredClone(f.tree.root)}];
    };
    await assert.rejects(f.run(),/changed|ambiguous/);assert.deepEqual(f.names,[]);assert.deepEqual(f.made,[]);
});


test('a pending-only exact saved member with a cached name does not abort its entire Space',async()=>{
    const f=setup({order:[11,22],bindings:{11:{bookmarkId:'a',pinnedUrl:url},22:{bookmarkId:'b',pinnedUrl:url}}});
    const loading=f.tabs.find(t=>t.id===11);delete loading.url;loading.pendingUrl=url;
    const get=chrome.storage.local.get;chrome.storage.local.get=async()=>({...await get(),tabNameOverridesById:{11:{name:'A',originalDomain:'synthetic.invalid'}}});
    assert.deepEqual(new Set(await f.run()),new Set([11,22]));
    assert.deepEqual(f.names,[[22,'B']],'do not write a title for an uncommitted native URL; process the other exact pin');
    assert.deepEqual(f.made,[],'the exact bindings were already correct');
});

test('a previous saved URL without a bookmark ID can veto a false unique recovery but cannot choose a new bookmark', async () => {
    const other = 'https://working.invalid/current';
    const f = setup({ marks: [{ id: 'a', title: 'A', url }, { id: 'b', title: 'B', url: other }],
        urls: { 22: other }, bindings: { 22: { pinnedUrl: url } } });
    assert.deepEqual(new Set(await f.run()), new Set([11, 22]));
    assert.deepEqual(f.made, []);
    assert.deepEqual(f.names, []);
    assert.deepEqual(f.saved, { 22: { pinnedUrl: url } });
});

test('a conflicting prior saved URL arriving during the legacy write cancels inference', async () => {
    const f = setup({ order: [11], marks: [{ id: 'a', title: 'A', url }] });
    f.hooks.beforeBinding = () => { f.saved[11] = { pinnedUrl: 'https://different.invalid/' }; };
    await assert.rejects(f.run(), /changed|ambiguous/);
    assert.deepEqual(f.made, []);
    assert.deepEqual(f.names, []);
});

test('a rival prior URL arriving at the last storage read cannot be overlooked', async () => {
    const f = setup({ marks: [{ id: 'a', title: 'A', url }], urls: { 22: 'https://working.invalid/current' } });
    const get = chrome.storage.local.get;
    chrome.storage.local.get = async keys => {
        if (keys.length === 2) f.saved[22] = { pinnedUrl: url };
        return structuredClone(await get(keys));
    };
    await assert.rejects(f.run(), /changed|ambiguous/);
    assert.deepEqual(f.made, []);
    assert.deepEqual(f.names, []);
});

for (const identity of ['live', 'stale']) for (const field of ['url', 'pendingUrl', 'pinnedUrl']) {
    test(`legacy recovery does not bind an unbound URL twin by eliminating a ${identity} ID with competing ${field}`, async () => {
        const other = 'https://synthetic.invalid/other';
        const marks = [{ id: 'a', title: 'A', url: url + '?doc=1' }];
        if (identity === 'live') marks.push({ id: 'b', title: 'B', url: other });
        const f = setup({ marks, urls: { 11: url + '?doc=2', 22: other },
            bindings: { 22: { bookmarkId: 'b', pinnedUrl: other } } });
        const rival = f.tabs.find(tab => tab.id === 22);
        if (field === 'pinnedUrl') f.saved[22].pinnedUrl = url + '?doc=3';
        else rival[field] = url + '?doc=3';
        const before = structuredClone(f.tabs);
        const kept = await f.run();
        assert.equal(f.saved[11], undefined);
        assert.equal(f.saved[22].bookmarkId, 'b');
        assert.deepEqual(f.names.filter(([id]) => id === 11), []);
        assert.deepEqual(f.made.filter(([id]) => id === 11), []);
        assert.deepEqual(new Set(kept), new Set(identity === 'live' ? [11, 22] : [11]));
        assert.deepEqual(f.tabs, before);
    });
}

test('an unrelated exact sibling permits ordinary unique legacy query changes', async () => {
    const other = 'https://synthetic.invalid/other';
    const f = setup({
        marks: [{ id: 'a', title: 'A', url: url + '?original' }, { id: 'b', title: 'B', url: other }],
        urls: { 11: url + '?current', 22: other }, bindings: { 22: { bookmarkId: 'b', pinnedUrl: other } }
    });
    assert.deepEqual(new Set(await f.run()), new Set([11, 22]));
    assert.deepEqual(f.made, [[11, 'a']]);
    assert.equal(f.saved[22].bookmarkId, 'b');
});

test('a pending rival with an exact different ID arriving during a legacy write cancels inference', async () => {
    const other = 'https://synthetic.invalid/other';
    const f = setup({ marks: [{ id: 'a', title: 'A', url }, { id: 'b', title: 'B', url: other }],
        urls: { 22: other }, bindings: { 22: { bookmarkId: 'b', pinnedUrl: other } } });
    f.hooks.beforeBinding = () => { f.tabs.find(tab => tab.id === 22).pendingUrl = url + '?rival'; };
    await assert.rejects(f.run(), /changed|ambiguous/);
    assert.deepEqual(f.made, []); assert.deepEqual(f.names, []);
});

for (const windowId of [1, 2]) {
    test('an unresolved replacement in window ' + windowId + ' only vetoes local legacy inference', async () => {
        const f = setup({ order:[11], marks:[{ id:'a', url }] });
        chrome.storage.session = { get:async () => ({
            spaceSession:true,
            spaceUnconfirmedPinReplacements:[{tabId:22, windowId, spaceId:'home', bookmarkId:'a'}]
        }) };
        assert.deepEqual(await f.run(), [11]);
        assert.deepEqual(f.made, windowId === 1 ? [] : [[11, 'a']]);
    });
}

test('a replacement veto arriving during legacy confirmation cancels the write', async () => {
    const f = setup({ order:[11], marks:[{ id:'a', url }] });
    const listeners = new Set();
    chrome.storage.onChanged = { addListener:fn=>listeners.add(fn), removeListener:fn=>listeners.delete(fn) };
    f.hooks.beforeBinding = () => {
        for (const listener of listeners) listener({spaceUnconfirmedPinReplacements:{newValue:[
            {tabId:11, windowId:1, spaceId:'home', bookmarkId:'other'}
        ]}}, 'session');
    };
    await assert.rejects(f.run(), /changed/);
    assert.deepEqual(f.made, []);
    assert.deepEqual(f.names, []);
    assert.equal(listeners.size, 0);
});
