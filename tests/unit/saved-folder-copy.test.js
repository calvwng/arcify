import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { freezeSavedMoveTree } from '../../saved-space-move-ui.js';
import { collectSavedFolderLinks, createSavedFolderCopyAction, observeSavedFolderCopy, isSavedFolderCopyForeground } from '../../saved-folder-copy.js';

const leaf = (id, parentId, url) => ({ id, parentId, title: id, url });
const folder = (id, parentId, children = []) => ({ id, parentId, title: id, children });
const data = () => folder('folder', 'ancestor', [
    leaf('one', 'folder', 'https://one.example.invalid/a?q=keep#frag'),
    folder('nested', 'folder', [leaf('two', 'nested', 'https://two.example.invalid/'),
        leaf('repeat', 'nested', 'https://one.example.invalid/a?q=keep#frag'), leaf('internal', 'nested', 'chrome://settings')]),
    leaf('three', 'folder', 'http://three.example.invalid/'),
    leaf('split', 'folder', 'chrome-extension://test/split.html'),
    folder('empty', 'folder'), leaf('userinfo', 'folder', 'https://user:pw@example.invalid/')
]);
const expected = ['https://one.example.invalid/a?q=keep#frag','https://two.example.invalid/','https://one.example.invalid/a?q=keep#frag','http://three.example.invalid/'];
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve=yes; }); return { promise, resolve }; };
const tick = () => new Promise(r => setImmediate(r));

test('recursive exact saved-copy order reverses at every level, retains repeats, skips unsupported web links', () => {
    const tree = freezeSavedMoveTree(data());
    assert.deepEqual(collectSavedFolderLinks(tree, false), { text: expected.join('\n'), count: 4, skipped: 3 });
    assert.deepEqual(collectSavedFolderLinks(tree, true), { text: [...expected].reverse().join('\n'), count: 4, skipped: 3 });
    const bad = ['https://example.invalid/raw whitespace','file:///private','https://x.example.invalid/\\escape','https://','chrome://history'];
    assert.deepEqual(collectSavedFolderLinks(freezeSavedMoveTree(folder('bad','root',bad.map((url,i)=>leaf(String(i),'bad',url)))), false),
        { text:'',count:0,skipped:bad.length });
});

function fixture({ inverted = false, tree = data(), copy, readTree, normal = true, visible = true } = {}) {
    const normalized = freezeSavedMoveTree(tree);
    const state = { tree: structuredClone(tree), inverted, normal, visible, valid:true, observed:true,
        roots:[{id:'arcify',parentId:'2',title:'Arcify'}], nodes:{ancestor:{id:'ancestor',parentId:'root',title:'Ancestor'},root:{id:'root',parentId:'arcify',title:'Space'}} };
    const reads=[], writes=[], notices=[], observers=[];
    const snapshot = { kind:'folder',windowId:7,spaceId:'space',bookmarkFolderId:'root',inverted,validate:()=>state.valid,
        entries:[{bookmarkId:normalized.id,parentId:normalized.parentId,title:normalized.title,tree:normalized}] };
    const action = createSavedFolderCopyAction({
        readTree: async id => { reads.push(['tree',id]); return readTree ? readTree() : structuredClone([state.tree]); },
        readBookmarks: async ids => { reads.push(['ancestors',...ids]); return ids.map(id=>state.nodes[id]).filter(Boolean); },
        readRoots: async () => { reads.push(['roots']); return state.roots; }, readInverted: async () => state.inverted,
        observe: () => { observers.push('start'); return { valid:()=>state.observed, stop:()=>observers.push('stop') }; },
        normalContext:()=>state.normal,foreground:()=>state.visible,
        copy:async text => { writes.push(text); await copy?.(text); },showStatus:text=>notices.push(text)
    });
    return { state,snapshot,action,reads,writes,notices,observers };
}

test('fresh exact current subtree and native ancestors lead to one clipboard write; no extra live-tab reads', async () => {
    for (const inverted of [false,true]) {
        const f=fixture({inverted}); const command=f.action(f.snapshot);
        await command(); await command();
        assert.deepEqual(f.writes,[(inverted?[...expected].reverse():expected).join('\n')]);
        assert.deepEqual(f.reads,[['tree','folder'],['roots'],['ancestors','ancestor'],['ancestors','root']]);
        assert.deepEqual(f.observers,['start','stop']);
        assert.equal(f.notices.at(-1),'Copied 4 web links. Skipped 3 unsupported saved items.');
        assert.deepEqual(f.state.tree,data());
    }
});

for (const [name, mutate] of [
    ['descendant URL',f=>f.state.tree.children[1].children[0].url='https://changed.invalid/'],
    ['descendant order',f=>f.state.tree.children.reverse()], ['descendant omitted',f=>f.state.tree.children.pop()],
    ['selected parent',f=>f.state.tree.parentId='different'], ['selected title',f=>f.state.tree.title='new'],
    ['ancestor moved out',f=>f.state.nodes.ancestor.parentId='different'], ['root moved',f=>f.state.nodes.root.parentId='different'],
    ['duplicate Arcify root',f=>f.state.roots.push({id:'duplicate',title:'Arcify'})],
    ['cyclic ancestor',f=>f.state.nodes.ancestor.parentId='ancestor'], ['wrong preference',f=>f.state.inverted=true]
]) test(`changed ${name} refuses the entire clipboard action`,async()=>{
    const f=fixture(); mutate(f);await f.action(f.snapshot)();
    assert.deepEqual(f.writes,[]);assert.match(f.notices.at(-1),/Nothing was copied/);assert.deepEqual(f.observers,['start','stop']);
});

for (const key of ['normal','visible','valid']) test(`invalid ${key} before action performs no native read`,async()=>{
    const f=fixture();f.state[key]=false;await f.action(f.snapshot)();
    assert.deepEqual(f.reads,[]);assert.deepEqual(f.writes,[]);assert.deepEqual(f.observers,[]);
});

for (const key of ['normal','visible','valid','observed']) test(`invalid ${key} during fresh native read cannot write clipboard`,async()=>{
    const gate=deferred(),f=fixture({readTree:()=>gate.promise});const run=f.action(f.snapshot)();await tick();
    f.state[key]=false;gate.resolve([data()]);await run;
    assert.deepEqual(f.writes,[]);assert.match(f.notices.at(-1),/Nothing was copied/);assert.deepEqual(f.observers,['start','stop']);
});

test('clipboard rejection is uncertain, never retried; concurrent command is not queued',async()=>{
    const gate=deferred(),f=fixture({copy:()=>gate.promise.then(()=>{throw Error('private clipboard failure')})});
    const first=f.action(f.snapshot),second=f.action(f.snapshot);const run=first();await tick();
    await second();assert.match(f.notices.at(-1),/still in progress/);gate.resolve();await run;await first();await second();
    assert.equal(f.writes.length,1);assert.match(f.notices.at(-1),/Could not confirm.*Nothing was retried/);assert(!f.notices.join('').includes('private clipboard'));
});

test('empty, unsupported-only and oversized folders leave clipboard alone',async()=>{
    for(const tree of [folder('folder','ancestor'),folder('folder','ancestor',[leaf('bad','folder','chrome://history')]),
        folder('folder','ancestor',Array.from({length:10001},(_,i)=>leaf(String(i),'folder','https://a.invalid/'))),
        folder('folder','ancestor',Array.from({length:100},(_,i)=>leaf(String(i),'folder','https://a.invalid/'+ 'x'.repeat(12000))))]) {
        const f=fixture({tree});await f.action(f.snapshot)();assert.deepEqual(f.writes,[]);
        assert.match(f.notices.at(-1),/No saved links|No supported web links|too large/);
    }
});

function eventSource(fail=false) {
    const listeners=new Set();return {listeners,addListener:fn=>{listeners.add(fn);if(fail)throw Error('unavailable')},removeListener:fn=>listeners.delete(fn),emit:(...args)=>{for(const fn of listeners)fn(...args)}};
}
function nativeObservation({fail=false}={}){
    const {document,window}=parseHTML('<html><body></body></html>');
    Object.defineProperty(document,'visibilityState',{value:'visible',configurable:true});
    const bookmarks=Object.fromEntries(['onCreated','onRemoved','onMoved','onChanged','onChildrenReordered'].map(key=>[key,eventSource(fail&&key==='onMoved')]));
    const storage={onChanged:eventSource()};return {document,window,bookmarks,storage};
}
test('continuous bookmark, order and foreground observation rejects away/back and cleans every listener',()=>{
    for(const mode of ['bookmark','order','visibility','blur','pagehide']){
        const f=nativeObservation(),obs=observeSavedFolderCopy(f);assert(obs.valid());
        f.storage.onChanged.emit({unrelated:{}},'sync');assert(obs.valid());
        if(mode==='bookmark'){f.bookmarks.onMoved.emit('child',{});f.bookmarks.onMoved.emit('child',{});}
        if(mode==='order'){f.storage.onChanged.emit({invertTabOrder:{}},'sync');f.storage.onChanged.emit({invertTabOrder:{}},'sync');}
        if(mode==='visibility'){Object.defineProperty(f.document,'visibilityState',{value:'hidden',configurable:true});f.document.dispatchEvent(new f.window.Event('visibilitychange'));Object.defineProperty(f.document,'visibilityState',{value:'visible',configurable:true});}
        if(mode==='blur'||mode==='pagehide')f.window.dispatchEvent(new f.window.Event(mode));
        assert(!obs.valid());obs.stop();obs.stop();assert([...Object.values(f.bookmarks),f.storage.onChanged].every(e=>e.listeners.size===0));
    }
    const bad=nativeObservation({fail:true});assert.throws(()=>observeSavedFolderCopy(bad));assert([...Object.values(bad.bookmarks),bad.storage.onChanged].every(e=>e.listeners.size===0));
});


test('clipboard foreground adapter requires actual document focus, not visible-but-unfocused sidebar bits', () => {
    const document = { visibilityState:'visible', hidden:false, hasFocus:()=>true };
    assert(isSavedFolderCopyForeground(document));
    assert(!isSavedFolderCopyForeground({...document,hasFocus:()=>false}));
    assert(!isSavedFolderCopyForeground({...document,hidden:true}));
    assert(!isSavedFolderCopyForeground({...document,visibilityState:'hidden'}));
    assert(!isSavedFolderCopyForeground({...document,hasFocus:undefined}));
});
