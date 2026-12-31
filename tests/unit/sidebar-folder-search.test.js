import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {folderSearchEntries, revealFolderEntry, mountFolderSearch} from '../../sidebar-folder-search.js';
const item=(id,parentId,title,dateLastUsed=0)=>({id,parentId,title,dateLastUsed,url:'https://qa.invalid/twin'});
const tree={id:'f',title:'Work',children:[item('1','f','Old',10),{id:'n',parentId:'f',title:'Nested',children:[
    item('2','n','Twin',30),item('3','n','Twin',80)]},item('4','f','No visit')]};
function fixture(authorizeReveal){
    const {document,window}=parseHTML('<html><head></head><body><div class="folder collapsed" data-bookmark-id="f"><div class="folder-header"><span class="folder-icon"></span><span class="folder-title">Work</span><button class="folder-toggle"></button></div><div class="folder-content collapsed"><div class="tab" data-bookmark-id="1"></div><div class="folder collapsed" data-bookmark-id="n"><div class="folder-content collapsed"><div class="tab" data-bookmark-id="2"></div><div class="tab" data-bookmark-id="3"></div></div></div><div class="tab" data-bookmark-id="4"></div></div></div></body></html>');
    const folder=document.querySelector('.folder'),expandCalls=[],reports=[];
    folder.querySelector('.folder-header').getBoundingClientRect=()=>({bottom:60});
    const expand=el=>{expandCalls.push(el.dataset.bookmarkId);el.classList.remove('collapsed');el.querySelector(':scope > .folder-content').classList.remove('collapsed');};
    let revision=1;
    const controller=mountFolderSearch({document,guard:()=>revision,expand,authorizeReveal,report:text=>reports.push(text),delay:0});
    controller.register(folder,tree);
    const panel=document.querySelector('.folder-search-panel');
    panel.getBoundingClientRect=()=>({height:90});
    const fire=(el,type,values={})=>{const e=new window.Event(type,{bubbles:true,cancelable:true});Object.assign(e,values);el.dispatchEvent(e);return e;};
    return {folder,expand,expandCalls,panel,fire,reports,document,controller,bump:()=>revision++};
}

test('a closed folder search leaves the sidebar dialog guard free', () => {
    const f = fixture();
    const dialog = () => f.document.querySelector('[role="dialog"]');
    assert.equal(Boolean(dialog()), false);
    f.fire(f.folder.querySelector('.folder-toggle'), 'keydown', { key: 'ArrowDown', altKey: true });
    assert.equal(dialog(), f.panel);
    assert.equal(f.panel.hidden, false);
    assert.equal(dialog().getAttribute('aria-label'), 'Find in Work');
    f.fire(f.panel.querySelector('input'), 'keydown', { key: 'Escape' });
    assert.equal(f.panel.hidden, true);
    assert.equal(Boolean(dialog()), false);
});

test('saved descendants preserve saved order without claiming complete visit history',()=>{
    const rows=folderSearchEntries(tree);
    assert.deepEqual(rows.map(r=>r.id),['1','2','3','4']);
    assert.deepEqual(rows[2].ancestors,['n']);assert.equal(rows[2].path,'Nested');
    assert(rows.every(row=>!Object.hasOwn(row,'used')&&!Object.hasOwn(row,'dateLastUsed')));
    assert.equal(folderSearchEntries({...tree,children:[item('1','wrong','Old')]}),null);
    assert.equal(folderSearchEntries({...tree,children:[...tree.children,item('2','f','collision')]}),null);
    assert(!JSON.stringify(rows).includes('qa.invalid'));
});

test('reveal opens only the exact registered ancestor path and focuses the chosen existing row',()=>{
    const f=fixture(), row=f.folder.querySelector('[data-bookmark-id="3"]');
    let focused=0;row.focus=()=>focused++;
    assert.equal(revealFolderEntry(f.folder,folderSearchEntries(tree).find(entry=>entry.id==='3'),f.expand),true);
    assert.equal(focused,1);assert.deepEqual(f.expandCalls,['f','n']);
});

test('a missing, ambiguous or reparented saved row cannot expand an unrelated folder',()=>{
    for(const change of ['duplicate','moved','gone']){
        const f=fixture(), row=f.folder.querySelector('[data-bookmark-id="3"]');
        if(change==='duplicate')row.after(row.cloneNode(true));
        if(change==='moved')f.folder.querySelector('.folder-content').append(row);
        if(change==='gone')row.remove();
        assert.equal(revealFolderEntry(f.folder,folderSearchEntries(tree).find(entry=>entry.id==='3'),f.expand),false);
        assert.deepEqual(f.expandCalls,[]);
    }
});

test('icon and title hover share one search panel, typing filters descendants, stale reveal fails closed',async()=>{
    for(const target of ['.folder-icon','.folder-title']){
        const f=fixture();
        f.fire(f.folder.querySelector(target),'pointerover');
        await new Promise(r=>setTimeout(r,4));
        assert.equal(f.panel.hidden,false);assert.deepEqual(f.expandCalls,[]);
        const input=f.panel.querySelector('input');input.value='nested';f.fire(input,'input');
        assert.equal(f.panel.querySelectorAll('button').length,2);
        f.bump();f.panel.querySelector('button').click();
        assert.equal(f.panel.hidden,true);assert.deepEqual(f.expandCalls,[]);
    }
});

test('keyboard opens the same filter, Escape and dragstart close it without selecting a result',()=>{
    const f=fixture(),toggle=f.folder.querySelector('.folder-toggle');
    assert.equal(toggle.getAttribute('aria-keyshortcuts'),'Alt+ArrowDown');
    f.fire(toggle,'keydown',{key:'ArrowDown',altKey:true});assert.equal(f.panel.hidden,false);
    f.fire(toggle,'keydown',{key:'Escape'});assert.equal(f.panel.hidden,true);
    f.fire(toggle,'keydown',{key:'ArrowDown',altKey:true});
    f.fire(toggle,'dragstart');assert.equal(f.panel.hidden,true);assert.deepEqual(f.expandCalls,[]);
});


test('pointer exit preserves a focused folder query and keyboard exit dismisses it', async () => {
    const f = fixture();
    const title = f.folder.querySelector('.folder-title');
    const outside = f.folder.querySelector('.folder-toggle');
    const input = f.panel.querySelector('input');
    let focus = outside;
    Object.defineProperty(f.document, 'activeElement', { get: () => focus });
    f.fire(title, 'pointerover');
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.panel.hidden, false);
    f.fire(title, 'pointerout', { relatedTarget: f.document.body });
    focus = input;
    f.fire(input, 'focusin', { relatedTarget: outside });
    input.value = 'nested';
    f.fire(input, 'input');
    f.fire(input, 'pointerout', { relatedTarget: f.document.body });
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.panel.hidden, false);
    assert.equal(input.value, 'nested');
    assert.equal(f.panel.querySelectorAll('button').length, 2);
    focus = outside;
    f.fire(input, 'focusout', { relatedTarget: outside });
    assert.equal(f.panel.hidden, true);
    assert.equal(f.document.activeElement, outside);
    assert.deepEqual(f.expandCalls, []);
});


test('hover rejects malformed or oversized saved subtrees and skips non-web links',()=>{
    assert.equal(folderSearchEntries({...tree,children:'malformed'}),null);
    assert.equal(folderSearchEntries({...tree,children:Array.from({length:10001},(_,i)=>item(String(i),'f','Big'))}),null);
    assert.equal(folderSearchEntries({...tree,children:[{...item('1','f','Invalid'),url:'javascript:alert(1)'}]}).length,0);
    const deep={id:'f',title:'Deep',children:[]};let parent=deep;
    for(let i=0;i<70;i++){const child={id:'n'+i,parentId:parent.id,title:'Nested',children:[]};parent.children.push(child);parent=child;}
    assert.equal(folderSearchEntries(deep),null);
});

test('asynchronous reveal cannot expand after the query changes or bookmark revision changes',async()=>{
    for(const reason of ['query','revision','close']){
        let resolve;
        const f=fixture(()=>new Promise(r=>{resolve=r;}));
        f.fire(f.folder.querySelector('.folder-toggle'),'keydown',{key:'ArrowDown',altKey:true});
        f.panel.querySelectorAll('button')[2].click();
        const row=f.folder.querySelector('[data-bookmark-id="3"]');
        const plan={row,folders:[f.folder,row.closest('.folder')],validate:()=>true,release:()=>{}};
        if(reason==='query'){const input=f.panel.querySelector('input');input.value='Old';f.fire(input,'input');}
        if(reason==='revision')f.bump();
        if(reason==='close')f.fire(f.folder.querySelector('.folder-toggle'),'dragstart');
        resolve(plan);await Promise.resolve();await Promise.resolve();
        assert.deepEqual(f.expandCalls,[]);
    }
});

// The Space and pinned root survive the saved-section repaint. The folder
// element itself is replaced during the dwell triggered by a real entry.
test('a dwell follows only the exact registered replacement under the pointer', async () => {
    for (const mode of ['same', 'sibling', 'outside', 'new-root', 'changed-space', 'new-parent', 'expanded',
        'unregistered', 'blur', 'click', 'scroll', 'escape', 'leave', 'move-out']) {
        const f = fixture(), doc = f.document;
        const space = doc.createElement('div'), pins = doc.createElement('div');
        space.className = 'space active'; space.dataset.spaceId = 's';
        pins.className = 'tabs-container'; pins.dataset.tabType = 'pinned';
        doc.body.append(space); space.append(pins); pins.append(f.folder);
        const item = {...tree, parentId:'space-root'};
        f.controller.register(f.folder,item);
        const oldTarget = f.folder.querySelector('.folder-title');
        f.fire(oldTarget, 'pointerover', {clientX:32, clientY:44});
        const fresh = f.folder.cloneNode(true);
        fresh.querySelector('.folder-header').getBoundingClientRect=()=>({bottom:60});
        f.folder.replaceWith(fresh);
        if (mode === 'new-root') {
            const newPins = pins.cloneNode(false);
            pins.replaceWith(newPins); newPins.append(fresh);
        }
        if (mode === 'changed-space') space.dataset.spaceId='elsewhere';
        if (mode === 'expanded') fresh.classList.remove('collapsed');
        const node = {...item, id:mode === 'sibling' ? 'other' : item.id,
            parentId:mode === 'new-parent' ? 'elsewhere' : item.parentId};
        fresh.dataset.bookmarkId=node.id;
        if (mode !== 'unregistered') f.controller.register(fresh,node);
        const target = fresh.querySelector('.folder-title');
        doc.elementFromPoint = (x,y) => (x===32 && y===44 && mode!=='outside') ? target : doc.body;
        if(mode==='blur') doc.defaultView.dispatchEvent(new doc.defaultView.Event('blur'));
        if(mode==='click') f.fire(target,'pointerdown');
        if(mode==='scroll') f.fire(pins,'scroll');
        if(mode==='escape') f.fire(target,'keydown',{key:'Escape'});
        if(mode==='leave') f.fire(target,'pointerout',{relatedTarget:doc.body});
        if(mode==='move-out') f.fire(doc.body,'pointermove',{clientX:80,clientY:80});
        await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(!f.panel.hidden,mode==='same',mode);
        assert.deepEqual(f.expandCalls,[]);
    }
});


test('a pointer collapse survives stationary header replacement and releases on a real departure', async () => {
    for (const departure of ['outside', 'document', 'keyboard']) {
        const f = fixture(), space = f.document.createElement('div');
        space.className = 'space active'; space.dataset.spaceId = 's';
        f.document.body.append(space); space.append(f.folder);
        const point = {clientX:24, clientY:60, pointerId:1};
        f.controller.onManualCollapse(f.folder, {...point, detail:1});
        const fresh = f.folder.cloneNode(true);
        f.folder.replaceWith(fresh);
        fresh.querySelector('.folder-header').getBoundingClientRect = () => ({bottom:60});
        f.controller.register(fresh, tree);
        const control = fresh.querySelector('.folder-toggle');
        f.fire(control, 'pointerout', {...point, relatedTarget:null});
        f.fire(control, 'pointerover', {...point, relatedTarget:null});
        f.fire(control, 'pointermove', {...point, clientX:25});
        // A geometry-only boundary after a small movement inside the header is still not a departure.
        f.fire(control, 'pointerout', {...point, clientX:25, relatedTarget:null});
        f.fire(control, 'pointerover', {...point, clientX:25, relatedTarget:null});
        f.fire(f.document.body, 'pointermove', {...point, clientY:82, pointerId:2});
        await new Promise(resolve => setTimeout(resolve, 8));
        assert.equal(f.panel.hidden, true);
        if (departure === 'keyboard') {
            f.fire(control, 'keydown', {key:'ArrowDown', altKey:true});
        } else {
            if (departure === 'outside') f.fire(f.document.body, 'pointermove', {...point, clientY:82});
            else f.fire(f.document.documentElement, 'pointerleave', {...point, relatedTarget:null});
            f.fire(control, 'pointerover', {...point, relatedTarget:null});
        }
        await new Promise(resolve => setTimeout(resolve, 8));
        assert.equal(f.panel.hidden, false, departure);
        assert.deepEqual(f.expandCalls, []);
    }
});

test('retained or cleared native last-use metadata cannot change exact saved ordering',()=>{
    const cleared=structuredClone(tree);
    for(const node of [cleared.children[0],...cleared.children[1].children,cleared.children[2]]) {
        delete node.dateLastUsed;
    }
    assert.deepEqual(folderSearchEntries(tree),folderSearchEntries(cleared));
    const f=fixture();
    f.fire(f.folder.querySelector('.folder-toggle'),'keydown',{key:'ArrowDown',altKey:true});
    assert.equal(f.panel.querySelector('[role="status"]').textContent,'Saved order');
    assert.deepEqual([...f.panel.querySelectorAll('button')].map(node=>node.querySelector('span').textContent),['Old','Twin','Twin','No visit']);
    assert.deepEqual([...f.panel.querySelectorAll('button small')].map(node=>node.textContent),['','Nested','Nested','']);
    const input=f.panel.querySelector('input');
    input.value='Twin';f.fire(input,'input');
    assert.equal(f.panel.querySelector('[role="status"]').textContent,'Saved order');
    assert.equal(f.panel.querySelectorAll('button').length,2);
});
