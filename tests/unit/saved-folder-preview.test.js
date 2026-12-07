import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { collectSavedFolderPreview, filterSavedFolderPreview, planSavedFolderReveal, createSavedFolderPreviewAction, observeSavedFolderPreview } from '../../saved-folder-preview.js';
import { freezeSavedMoveTree, openSavedFolderContextMenu } from '../../saved-space-move-ui.js';

const one='https://saved-preview.invalid/same',two='https://saved-preview.invalid/other';
const tree=()=>({id:'root',parentId:'space-root',title:'Projects',children:[
    {id:'one',parentId:'root',title:'Same',url:one},
    {id:'nested',parentId:'root',title:'Research',children:[{id:'two',parentId:'nested',title:'Same',url:one},{id:'three',parentId:'nested',title:'Other',url:two},{id:'internal',parentId:'nested',title:'Native',url:'chrome://settings/'}]},
    {id:'sibling',parentId:'root',title:'Unchanged',children:[]}
]});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

test('preview retains exact duplicate occurrences, nested paths and prospective displayed order, filters locally and omits unsupported URLs',()=>{
    const frozen=freezeSavedMoveTree(tree()),forward=collectSavedFolderPreview(frozen,false),backward=collectSavedFolderPreview(frozen,true);
    assert.deepEqual(forward.entries.map(e=>e.id),['one','two','three']);assert.deepEqual(backward.entries.map(e=>e.id),['three','two','one']);assert.equal(forward.skipped,1);
    assert.deepEqual(forward.entries.map(e=>e.path.map(p=>p.id)),[['root'],['root','nested'],['root','nested']]);
    assert.deepEqual(filterSavedFolderPreview(forward.entries,'SAME research').map(e=>e.id),['two']);
    assert.deepEqual(filterSavedFolderPreview(forward.entries,'  PREVIEW.INVALID/same ').map(e=>e.id),['one','two']);
    assert.deepEqual(filterSavedFolderPreview(forward.entries,'unrelated'),[]);
    const huge=tree();huge.children[0].title='x'.repeat(4*1024*1024+1);assert.throws(()=>collectSavedFolderPreview(freezeSavedMoveTree(huge),false),/too large/);
});

function fixture({readGate}={}) {
    const {document,window}=parseHTML(`<html><body><div id="spacesList"><div class="space active" data-space-id="s"><div data-tab-type="pinned">
        <div class="folder collapsed" data-bookmark-id="root"><div class="folder-header" tabindex="0"><span class="folder-title">Projects</span><span class="folder-toggle"></span></div><div class="folder-content collapsed">
            <div class="tab bookmark-only" tabindex="0" data-bookmark-id="one" data-bookmark-title="Same" data-url="${one}"></div>
            <div class="folder collapsed" data-bookmark-id="nested"><div class="folder-header"><span class="folder-title">Research</span><span class="folder-toggle"></span></div><div class="folder-content collapsed">
                <div class="tab bookmark-only" tabindex="0" data-bookmark-id="three" data-bookmark-title="Other" data-url="${two}"></div></div><div class="folder-collapsed-tabs">
                <div class="tab" tabindex="0" data-bookmark-id="two" data-bookmark-title="Same" data-url="https://live.invalid/" data-pinned-url="${one}"></div></div></div>
            <div class="folder collapsed" data-bookmark-id="sibling"><div class="folder-header"><span class="folder-title">Unchanged</span><span class="folder-toggle"></span></div><div class="folder-content collapsed"></div></div>
        </div></div></div></div><div class="space" data-space-id="other"><div data-tab-type="pinned"></div></div></div><button id="outside">Outside</button></body></html>`);
    let focused=document.body;Object.defineProperty(document,'activeElement',{get:()=>focused});window.HTMLElement.prototype.focus=function(){focused=this;};
    window.HTMLElement.prototype.getBoundingClientRect=()=>({left:0,top:0,bottom:10,width:20,height:20});window.innerWidth=360;window.innerHeight=800;
    const read=[],expanded=[],scroll=[],messages=[],observations=[];let clicks=0,held=0;
    window.HTMLElement.prototype.scrollIntoView=function(options){scroll.push([this.dataset.bookmarkId,options]);};
    const row=id=>document.querySelector(`#spacesList .tab[data-bookmark-id="${id}"]`),folder=id=>document.querySelector(`#spacesList .folder[data-bookmark-id="${id}"]`),origin=folder('root').querySelector('.folder-header');
    for(const node of document.querySelectorAll('#spacesList .tab')){node.tabIndex=0;node.addEventListener('click',()=>clicks++);}
    const state={valid:true,ready:true,normal:true,visible:true,observed:true,spaces:[{id:'s',bookmarkFolderId:'space-root'},{id:'other',bookmarkFolderId:'other-root'}],active:{7:'s'},tree:tree(),inverted:false,roots:[{id:'arcify',title:'Arcify'}]};
    const frozen=freezeSavedMoveTree(state.tree);
    const snapshot={kind:'folder',windowId:7,spaceId:'s',bookmarkFolderId:'space-root',inverted:false,entries:[{bookmarkId:'root',parentId:'space-root',title:'Projects',tree:frozen}],validate:()=>state.valid&&origin.isConnected};
    const make=createSavedFolderPreviewAction({document,getContext:()=>({windowId:7,activeSpaceId:'s',spaces:[{id:'s',bookmarkFolderId:'space-root'},{id:'other',bookmarkFolderId:'other-root'}]}),readTree:async id=>{read.push(['tree',id]);await readGate?.promise;return [structuredClone(state.tree)];},
        readBookmarks:async ids=>{read.push(['ancestor',...ids]);return [{id:'space-root',parentId:'arcify',title:'S'}];},readRoots:async()=>{read.push('root');return state.roots;},readInverted:async()=>{read.push('order');return state.inverted;},
        readStoredSpaces:async()=>{read.push('spaces');return state.spaces;},readActiveSpaces:async()=>{read.push('active');return state.active;},
        observe:()=>{observations.push('start');return {valid:()=>state.observed,stop:()=>observations.push('stop')};},normalContext:()=>state.normal,foreground:()=>state.visible,ready:()=>state.ready,
        openFolder:node=>{if(!node.classList.contains('collapsed'))return;expanded.push(node.dataset.bookmarkId);node.classList.remove('collapsed');const content=node.querySelector(':scope > .folder-content');content.classList.remove('collapsed');const collapsed=node.querySelector(':scope > .folder-collapsed-tabs');for(const child of [...(collapsed?.children||[])])content.append(child);},showStatus:text=>messages.push(text)});
    const event=(target,type,props={})=>{const e=new window.Event(type,{bubbles:true,cancelable:true});Object.assign(e,{isTrusted:true,clientX:10,clientY:10,...props});target.dispatchEvent(e);return e;};
    const panel=()=>document.querySelector('.saved-folder-preview'),result=id=>panel()?.querySelector(`[data-bookmark-id="${id}"]`),input=()=>panel()?.querySelector('input'),status=()=>panel()?.querySelector('[role="status"]')?.textContent;
    const open=()=>{origin.focus();const action=make(snapshot,origin,()=>{held++;return()=>held--;});assert(action);action();return panel();};
    const click=id=>{const button=result(id);assert(button);button.focus();event(button,'click');};
    const menu=async trusted=>{
        origin.focus();const e=new window.Event('contextmenu',{bubbles:true});Object.assign(e,{isTrusted:trusted,clientX:10,clientY:10});
        await openSavedFolderContextMenu({document,element:folder('root'),event:e,prepareMove:async()=>snapshot,createMoveAction:()=>null,createPreviewAction:make,beginInteraction:()=>{held++;return()=>held--;}});
        return document.querySelector('[data-action="findInSavedFolder"]');
    };
    return {document,window,row,folder,origin,state,snapshot,read,expanded,scroll,messages,observations,open,panel,result,input,status,event,click,menu,held:()=>held,clicks:()=>clicks};
}

test('real folder-menu trusted action opens search without reads or expansion; trusted exact result reveals only existing path and focuses live saved identity, never clicks or opens it',async()=>{
    const f=fixture();assert.equal(!!(await f.menu(false)),false);
    const menuitem=await f.menu(true);assert(menuitem);assert.equal(menuitem.getAttribute('role'),'menuitem');
    f.event(menuitem,'click',{isTrusted:false});assert.equal(!!f.panel(),false);
    f.event(menuitem,'keydown',{key:'Enter',isTrusted:true});await tick();assert(f.panel());assert.equal(f.document.activeElement===f.input(),true);assert.deepEqual(f.read,[]);assert.deepEqual(f.expanded,[]);assert.equal(f.held(),1);
    f.input().value='Same Research';f.event(f.input(),'input');assert.equal(!!f.result('one'),false);assert(f.result('two'));
    f.event(f.result('two'),'click',{isTrusted:false});assert.deepEqual(f.read,[]);
    f.click('two');await tick();assert.equal(!!f.panel(),false,JSON.stringify({status:f.status(),reads:f.read,expanded:f.expanded}));assert.deepEqual(f.expanded,['root','nested']);assert(f.folder('sibling').classList.contains('collapsed'));
    assert.equal(f.document.activeElement===f.row('two'),true);assert.equal(f.row('two').dataset.url,'https://live.invalid/');assert.equal(f.row('two').dataset.pinnedUrl,one);
    assert.deepEqual(f.scroll,[['two',{block:'nearest',inline:'nearest'}]]);assert.equal(f.clicks(),0);assert.equal(f.held(),0);assert.deepEqual(f.observations,['start','stop']);
    assert.deepEqual([...f.read].sort((a,b)=>String(a).localeCompare(String(b))),['active',['ancestor','space-root'],'order','root','spaces',['tree','root']]);
});

for(const [name,change] of [
    ['duplicate saved row',f=>f.row('two').parentNode.append(f.row('two').cloneNode(true))],['duplicate row in inactive Space',f=>f.document.querySelector('.space[data-space-id="other"] [data-tab-type="pinned"]').append(f.row('two').cloneNode(true))],['wrong projected parent',f=>f.folder('sibling').querySelector('.folder-content').append(f.row('two'))],
    ['changed saved canonical URL',f=>f.row('two').dataset.pinnedUrl=two],['changed saved title',f=>f.row('two').dataset.bookmarkTitle='Different'],
    ['duplicate folder',f=>f.folder('root').querySelector('.folder-content').append(f.folder('nested').cloneNode(true))],['wrong active Space',f=>f.folder('root').closest('.space').classList.remove('active')],
    ['detached target',f=>f.origin.remove()],['unavailable bookmark tree',f=>f.folder('root').closest('.space').dataset.bookmarkTreeUnavailable='true']
])test(`exact DOM reveal planning rejects ${name} before any folder expansion`,()=>{
    const f=fixture(),entry=collectSavedFolderPreview(f.snapshot.entries[0].tree,false).entries.find(e=>e.id==='two');assert(planSavedFolderReveal(f.document,f.snapshot,entry,f.origin));change(f);
    assert.equal(planSavedFolderReveal(f.document,f.snapshot,entry,f.origin),null);assert.deepEqual(f.expanded,[]);assert.equal(f.clicks(),0);
});

for(const [name,change] of [
    ['stored Space root changed',f=>f.state.spaces[0].bookmarkFolderId='wrong'],['stored active changed',f=>f.state.active[7]='other'],['stored root ambiguous',f=>f.state.spaces[1].bookmarkFolderId='space-root'],
    ['native tree changed',f=>f.state.tree.children[1].children[0].title='Changed'],['root ownership ambiguous',f=>f.state.roots.push({id:'duplicate',title:'Arcify'})],['saved order changed',f=>f.state.inverted=true],
    ['observer invalidated',f=>f.state.observed=false],['sidebar no longer ready',f=>f.state.ready=false],['normal context gone',f=>f.state.normal=false],['foreground gone',f=>f.state.visible=false]
])test(`preview refuses ${name} after native read without revealing another row or mutating folder state`,async()=>{
    const gate=deferred(),f=fixture({readGate:gate});f.open();f.click('two');change(f);gate.resolve();await tick();assert.deepEqual(f.expanded,[]);assert.equal(f.clicks(),0);assert.match(f.status(),/No tab was opened/);
});

for(const reason of ['Escape','outside','new session','focus left','query changed','second result'])test(`dismissal or superseded intent ${reason} prevents late reveal`,async()=>{
    const gate=deferred(),f=fixture({readGate:gate});f.open();f.click('two');let expectedFocus;
    const outside=f.document.getElementById('outside');
    if(reason==='Escape'){f.state.valid=false;f.event(f.document,'keydown',{key:'Escape'});expectedFocus=f.origin;}
    if(reason==='outside'){f.event(outside,'pointerdown');outside.focus();expectedFocus=outside;}
    if(reason==='focus left'){outside.focus();expectedFocus=outside;}
    if(reason==='new session'){await f.menu(true);expectedFocus=f.document.activeElement;}
    if(reason==='query changed'){f.input().focus();f.input().value='Other';f.event(f.input(),'input');expectedFocus=f.input();}
    if(reason==='second result'){f.result('three').focus();f.event(f.result('three'),'click');expectedFocus=f.result('three');}
    gate.resolve();await tick();assert.deepEqual(f.expanded,[]);assert.equal(f.clicks(),0);
    if(reason==='second result'){assert.equal(f.document.activeElement===f.result('three'),true);assert.notEqual(f.result('three')===expectedFocus,true);assert.match(f.status(),/Nothing was revealed; choose a result again/);}
    else assert.equal(f.document.activeElement===expectedFocus,true);
    if(reason==='query changed'){assert(f.result('three')&&!f.result('two'));assert.match(f.status(),/Nothing was revealed; choose a result again/);}
});

function emitter(){const listeners=new Set();return {addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn),emit:(...args)=>listeners.forEach(fn=>fn(...args)),listeners};}
test('preview observes sticky Space identity, active selection, bookmark changes and order, then unregisters all handlers',()=>{
    for(const [key,area] of [['spaces','local'],['activeSpaces','session'],['invertTabOrder','sync']]){
        const f=fixture(),bookmarks=Object.fromEntries(['onCreated','onRemoved','onMoved','onChanged','onChildrenReordered'].map(name=>[name,emitter()])),storage={onChanged:emitter()};
        const observation=observeSavedFolderPreview({bookmarks,storage,document:f.document});assert(observation.valid());storage.onChanged.emit({unrelated:{}},'local');assert(observation.valid());
        storage.onChanged.emit({[key]:{oldValue:'a',newValue:'b'}},area);storage.onChanged.emit({[key]:{oldValue:'b',newValue:'a'}},area);assert.equal(observation.valid(),false);
        observation.stop();assert.equal(storage.onChanged.listeners.size,0);assert(Object.values(bookmarks).every(e=>e.listeners.size===0));
    }
});


test('duplicate activation of the exact pending result makes one read and one focus reveal, without cancelling or replaying',async()=>{
    const gate=deferred(),f=fixture({readGate:gate});f.open();f.click('two');f.click('two');assert.deepEqual(f.read,[['tree','root']]);
    gate.resolve();await tick();assert.equal(!!f.panel(),false);assert.deepEqual(f.expanded,['root','nested']);assert.equal(f.document.activeElement===f.row('two'),true);assert.equal(f.clicks(),0);
});
