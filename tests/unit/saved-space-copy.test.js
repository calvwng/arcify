import test from 'node:test';
import assert from 'node:assert/strict';
import { freezeSavedMoveTree } from '../../saved-space-move-ui.js';
import { createSavedCopyLock, createSavedFolderCopyAction } from '../../saved-folder-copy.js';
import { collectSavedSpaceMarkdown, createSavedSpaceCopyAction } from '../../saved-space-copy.js';

const leaf=(id,parentId,title,url)=>({id,parentId,title,url});
const folder=(id,parentId,title,children=[])=>({id,parentId,title,children});
const a='https://saved-space.invalid/path(one)?q=keep&copy;=literal';
const b='https://saved-space.invalid/other';
const name='Same [name]';
const data=()=>folder('target','root',name,[
    leaf('a','target','A [saved]',a),
    folder('nested','target','Nested # folder',[leaf('b','nested','第二個',b),leaf('repeat','nested','Repeat *title*',a),leaf('unsupported','nested','Internal','chrome://history')]),
    folder('empty','target','Empty')
]);
const header=String.raw`# Same \[name\]`;
const first=String.raw`- [A \[saved\]](<https://saved-space.invalid/path(one)?q=keep\&copy;=literal>)`;
const nested=String.raw`- Nested \# folder`;
const second='  - [第二個](<https://saved-space.invalid/other>)';
const repeat=String.raw`  - [Repeat \*title\*](<https://saved-space.invalid/path(one)?q=keep\&copy;=literal>)`;
const empty='- Empty';
const expected=[header,'',first,nested,second,repeat,empty].join('\n');
const reversed=[header,'',empty,nested,repeat,second,first].join('\n');
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const tick=()=>new Promise(r=>setImmediate(r));

test('Space Markdown retains the selected name, nesting, empty folders, duplicates and order, with literal escaped labels',()=>{
    const tree=freezeSavedMoveTree(data());
    assert.deepEqual(collectSavedSpaceMarkdown(tree,false),{text:expected,links:3,folders:2,skipped:1});
    assert.deepEqual(collectSavedSpaceMarkdown(tree,true),{text:reversed,links:3,folders:2,skipped:1});
    const odd=freezeSavedMoveTree(folder('target','root',' Space\n#name ',[folder('blank','target',' \u2028 '),leaf('untitled','target','\t',b)]));
    assert.equal(collectSavedSpaceMarkdown(odd,false).text,String.raw`# Space \#name

- Untitled folder
- [Untitled](<https://saved-space.invalid/other>)`);
});

function fixture({inverted=false,tree=data(),copyLock,readTree,copy,observe}={}){
    const rows=[{id:'active',name:'Other',bookmarkFolderId:'other'},{id:'selected',name,bookmarkFolderId:'target'},{id:'same',name,bookmarkFolderId:'same-root'}];
    const state={context:{windowId:7,activeSpaceId:'active',pendingActiveSpaceId:null,spaces:structuredClone(rows)},
        stored:structuredClone(rows),roots:[{id:'root',title:'Arcify',parentId:'2'}],tree:structuredClone(tree),inverted,ready:true,normal:true,visible:true,origin:true,observed:true};
    const reads=[],writes=[],notices=[],observers=[];
    const make=createSavedSpaceCopyAction({
        getContext:()=>state.context,ready:()=>state.ready,normalContext:()=>state.normal,foreground:()=>state.visible,
        readStoredSpaces:async()=>{reads.push('spaces');return structuredClone(state.stored);},
        readRoots:async()=>{reads.push('roots');return structuredClone(state.roots);},
        readTree:async id=>{reads.push(['tree',id]);return readTree?readTree(id,reads.filter(r=>Array.isArray(r)).length):structuredClone([state.tree]);},
        readInverted:async()=>{reads.push('order');return state.inverted;},
        observe:()=>{observers.push('start');if(observe)return observe();return {valid:()=>state.observed,stop:()=>observers.push('stop')};},
        copyLock,copy:async text=>{writes.push(text);await copy?.(text);},showStatus:text=>notices.push(text)
    });
    return {state,reads,writes,notices,observers,make,action:()=>make('selected',()=>state.origin)};
}

test('exact inactive or active selected folder ID, not duplicate name, is read twice only on explicit command; one write and no replay',async()=>{
    for(const active of [false,true])for(const inverted of [false,true]){
        const f=fixture({inverted});if(active)f.state.context.activeSpaceId='selected';
        const cmd=f.action();assert(cmd);assert.deepEqual(f.reads,[]);
        await cmd();await cmd();
        assert.deepEqual(f.reads,[['tree','target'],'spaces','roots','order',['tree','target'],'spaces','roots','order']);
        assert.deepEqual(f.writes,[inverted?reversed:expected]);assert.deepEqual(f.observers,['start','stop']);
        assert.equal(f.notices.at(-1),'Copied 3 saved web links and 2 folders as Markdown. Skipped 1 unsupported saved item.');
        assert.equal(f.state.context.activeSpaceId,active?'selected':'active');
    }
});

for(const [label,mutate] of [
    ['selected ID duplicated',f=>f.state.context.spaces.push({...f.state.context.spaces[1]})],
    ['folder ownership duplicated',f=>f.state.context.spaces[2].bookmarkFolderId='target'],
    ['selected renamed',f=>f.state.context.spaces[1].name='Changed'],
    ['active Space changed',f=>f.state.context.activeSpaceId='same'],
    ['switch pending',f=>f.state.context.pendingActiveSpaceId='same'],
    ['window changed',f=>f.state.context.windowId=8],
    ['origin detached',f=>f.state.origin=false],['not focused',f=>f.state.visible=false],
    ['incognito',f=>f.state.normal=false],['not ready',f=>f.state.ready=false]
])test(`Space copy refuses ${label} before native reads`,async()=>{
    const f=fixture(),cmd=f.action();mutate(f);await cmd();
    assert.deepEqual(f.reads,[]);assert.deepEqual(f.writes,[]);assert.deepEqual(f.observers,[]);assert.match(f.notices.at(-1),/Nothing was copied/);
});

for(const [label,mutate] of [
    ['stored identity changed',f=>f.state.stored[1].bookmarkFolderId='other-root'],
    ['stored folder duplicated',f=>f.state.stored[2].bookmarkFolderId='target'],
    ['stored title changed',f=>f.state.stored[1].name='Renamed'],
    ['Arcify name inexact',f=>f.state.roots[0].title='Not Arcify'],
    ['Arcify root duplicate',f=>f.state.roots.push({id:'duplicate',title:'Arcify'})],
    ['target moved outside',f=>f.state.tree.parentId='elsewhere'],
    ['root title mismatched',f=>f.state.tree.title='Different'],
    ['wrong native target',f=>f.state.tree.id='same-root'],
    ['malformed subtree',f=>f.state.tree.children[0].parentId='other']
])test(`Space copy refuses ${label} after observed reads`,async()=>{
    const f=fixture(),cmd=f.action();mutate(f);await cmd();
    assert.deepEqual(f.writes,[]);assert.deepEqual(f.observers,['start','stop']);assert.match(f.notices.at(-1),/Nothing was copied/);
});

test('failed second exact read, observed away/back or order change invalidates the prepared Space outline',async()=>{
    for(const mode of ['tree','order','root','stored','observed','focus','origin']){
        let f;f=fixture({readTree:async (_id,n)=>{
            if(n===2){
                if(mode==='tree')f.state.tree.children[0].title='New';
                if(mode==='order')f.state.inverted=true;
                if(mode==='root'){f.state.roots[0].id='replacement';f.state.tree.parentId='replacement';}
                if(mode==='stored')f.state.stored[1].name='Changed';
                if(mode==='observed')f.state.observed=false;
                if(mode==='focus')f.state.visible=false;
                if(mode==='origin')f.state.origin=false;
            }
            return structuredClone([f.state.tree]);
        }});
        await f.action()();assert.deepEqual(f.writes,[],mode);assert.match(f.notices.at(-1),/Nothing was copied/,mode);
    }
});

test('unsupported-only or empty Space leaves clipboard unchanged; empty folders alone remain useful; oversized or deep outlines refuse',async()=>{
    for(const tree of [folder('target','root',name),folder('target','root',name,[leaf('bad','target','Unsupported','chrome://settings')]),
        folder('target','root',name,[leaf('huge','target','*'.repeat(600000),b)])]){
        const f=fixture({tree});await f.action()();assert.deepEqual(f.writes,[]);assert.match(f.notices.at(-1),/No saved|No supported|too large/);
    }
    const emptyTree=folder('target','root',name,[folder('empty','target','Empty')]);
    const f=fixture({tree:emptyTree});await f.action()();assert.deepEqual(f.writes,[header+'\n\n- Empty']);assert.match(f.notices.at(-1),/0 saved web links and 1 folder/);
    let tree=folder('target','root',name),node=tree;for(let i=0;i<34;i++){const child=folder('d'+i,node.id,'Deep');node.children.push(child);node=child;}
    const deep=fixture({tree});await deep.action()();assert.deepEqual(deep.writes,[]);assert.match(deep.notices.at(-1),/too large/);
});

test('shared copy lock refuses concurrent gesture and unknown clipboard receipt is not replayed',async()=>{
    const lock=createSavedCopyLock(),gate=deferred(),f=fixture({copyLock:lock,copy:()=>gate.promise.then(()=>{throw Error('private failure');})});
    const first=f.action(),second=f.action();const run=first();await tick();
    assert.equal(f.writes.length,1);await second();assert.match(f.notices.at(-1),/still in progress/);
    gate.resolve();await run;await first();await second();
    assert.equal(f.writes.length,1);assert.match(f.notices.at(-1),/Could not confirm.*Nothing was retried/);assert(!f.notices.join('').includes('private failure'));
    const release=lock.acquire();assert(release);release();release();const later=lock.acquire();assert(later);later();
});

test('ambiguous metadata and private context hide the command before reads',()=>{
    for(const mode of ['id','folder','normal','pending']){
        const f=fixture();
        if(mode==='id')f.state.context.spaces.push({...f.state.context.spaces[1]});
        if(mode==='folder')f.state.context.spaces[2].bookmarkFolderId='target';
        if(mode==='normal')f.state.normal=false;if(mode==='pending')f.state.context.pendingActiveSpaceId='same';
        assert.equal(f.action(),null);assert.deepEqual(f.reads,[]);
    }
});

test('failed actual Space observer registration authorizes no native read and releases the shared lock',async()=>{
    const lock=createSavedCopyLock(),f=fixture({copyLock:lock,observe:()=>{throw Error('unavailable');}});await f.action()();
    assert.deepEqual(f.reads,[]);assert.deepEqual(f.writes,[]);assert.match(f.notices.at(-1),/Nothing was copied/);
    const release=lock.acquire();assert(release);release();
});

test('Space and existing folder commands enforce the exact same in-flight clipboard lock',async()=>{
    const lock=createSavedCopyLock(),gate=deferred(),f=fixture({copyLock:lock,copy:()=>gate.promise});
    const folderWrites=[],folderNotices=[],folderReads=[];
    const makeFolder=createSavedFolderCopyAction({copyLock:lock,normalContext:()=>true,foreground:()=>true,
        readTree:async id=>{folderReads.push(id);return [];},readBookmarks:async()=>[],readRoots:async()=>[],readInverted:async()=>false,
        observe:()=>({valid:()=>true,stop:()=>{}}),copy:async text=>folderWrites.push(text),showStatus:text=>folderNotices.push(text)});
    const tree=freezeSavedMoveTree(folder('nested','target','Nested',[leaf('x','nested','X',b)]));
    const command=makeFolder({kind:'folder',entries:[{bookmarkId:'nested',parentId:'target',tree}],inverted:false,validate:()=>true});
    const running=f.action()();await tick();assert.equal(f.writes.length,1);
    await command();assert.deepEqual(folderReads,[]);assert.deepEqual(folderWrites,[]);assert.match(folderNotices.at(-1),/still in progress/);
    gate.resolve();await running;await command();assert.deepEqual(folderReads,[]);assert.deepEqual(folderWrites,[]);
});


test('opening a focused inline editor captures identity but never reads or writes until fully ready',async()=>{
    const f=fixture();f.state.ready=false;
    const stillBusy=f.action();assert(stillBusy);assert.deepEqual(f.reads,[]);
    await stillBusy();assert.deepEqual(f.reads,[]);assert.deepEqual(f.writes,[]);assert.match(f.notices.at(-1),/Nothing was copied/);
    const afterBlur=f.action();assert(afterBlur);f.state.ready=true;
    await afterBlur();assert.deepEqual(f.writes,[expected]);
    f.state.ready=false;const changed=f.action();assert(changed);f.state.ready=true;f.state.context.spaces[1].name='Different';
    await changed();assert.deepEqual(f.writes,[expected]);assert.match(f.notices.at(-1),/Nothing was copied/);
});

test('readiness becoming false during the exact reread still forbids clipboard writes',async()=>{
    let f;f=fixture({readTree:async(id,n)=>{if(n===2)f.state.ready=false;return [structuredClone(f.state.tree)];}});
    const cmd=f.action();await cmd();assert.deepEqual(f.writes,[]);assert.match(f.notices.at(-1),/Nothing was copied/);
});
