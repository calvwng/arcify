import { isSupportedSavedWebLink } from './saved-folder-copy.js';
import { safeFolderPreviewTitle } from './sidebar-folder-preview.js';

const label = (node, folder = false) => safeFolderPreviewTitle(node.title,
    folder ? 'Untitled folder' : 'Untitled bookmark', node.url, folder ? 'Folder' : 'Saved bookmark');

// Resolve only the saved subtree the user actually requested. Retain native
// bookmark IDs and ancestry even when several descendants have the same title.
export function folderSearchEntries(folder) {
    if (typeof folder?.id !== 'string' || !folder.id || !Array.isArray(folder.children) || folder.children.length > 10000) return null;
    const result = [], ids = new Set([folder.id]);
    let textLength = 0;
    const stack = [...(folder.children || [])].reverse().map(node => ({node, ancestors:[], names:[]}));
    while (stack.length) {
        const {node,ancestors,names} = stack.pop();
        if (typeof node?.id !== 'string' || !node.id || typeof node.title !== 'string' || ids.size >= 10000 || ancestors.length > 64 || ids.has(node.id) || node.parentId !== (ancestors.at(-1) || folder.id)) return null;
        ids.add(node.id);
        if (node.url == null) {
            if (!Array.isArray(node.children) || ids.size + stack.length + node.children.length > 10000) return null;
            const children = [...(node.children || [])].reverse();
            for (const child of children) stack.push({node:child,ancestors:[...ancestors,node.id],names:[...names,label(node,true)]});
        } else {
            if (typeof node.url !== 'string' || node.children?.length) return null;
            if (!isSupportedSavedWebLink(node.url)) continue;
            textLength += node.title.length + node.url.length + names.reduce((sum, name) => sum + name.length, 0);
            if (textLength > 4 * 1024 * 1024) return null;
            const used = Number.isFinite(node.dateLastUsed) && node.dateLastUsed > 0 && node.dateLastUsed < 8.64e15 ? node.dateLastUsed : 0;
            result.push({id:node.id,title:label(node),ancestors,path:names.join(' / '),used});
        }
    }
    return result.sort((a,b)=>b.used-a.used);
}

export function revealFolderEntry(folder, entry, expand) {
    const parents = [folder];
    for (const id of entry.ancestors) {
        const children = [...parents.at(-1).querySelectorAll(':scope > .folder-content > .folder')];
        const match = children.filter(node => node.dataset.bookmarkId === id);
        if (match.length !== 1) return false;
        parents.push(match[0]);
    }
    const rows = [...folder.querySelectorAll('.tab[data-bookmark-id]')].filter(node => node.dataset.bookmarkId === entry.id);
    if (rows.length !== 1 || rows[0].closest('.folder') !== parents.at(-1)) return false;
    for (const parent of parents) if (parent.classList.contains('collapsed')) expand(parent);
    const row = rows[0];
    if (!row.isConnected || row.closest('.folder') !== parents.at(-1) || row.closest('.folder-content.collapsed')) return false;
    row.focus({preventScroll:true});
    row.scrollIntoView?.({block:'nearest'});
    return true;
}

export function mountFolderSearch({document,guard,expand,report,authorizeReveal,delay=240}) {
    const registered = new WeakMap(), view=document.defaultView;
    const panel=document.createElement('div'), input=document.createElement('input'), list=document.createElement('div');
    const status=document.createElement('div');
    panel.className='folder-search-panel';
    input.type='search';input.maxLength=512;input.autocomplete='off';input.spellcheck=false;input.setAttribute('aria-label','Filter saved items');input.placeholder='Filter saved items';
    status.setAttribute('role','status');
    panel.append(input,list,status);panel.hidden=true;
    document.body.append(panel);
    const sheet=document.createElement('style');
    sheet.textContent=`
.folder-search-panel {position:fixed; z-index:100; left:6px; right:6px; padding:8px; border:1px solid var(--sidebar-border-color, #aaa); border-radius:8px; background:var(--sidebar-bg, Canvas); color:var(--sidebar-text-color, CanvasText); box-shadow:0 4px 18px #0003; font:inherit;}
.folder-search-panel[hidden] {display:none;}
.folder-search-panel input {width:100%; box-sizing:border-box; font:inherit;}
.folder-search-panel > div:first-of-type {overflow:auto; max-height:min(32vh, 220px);}
.folder-search-panel button {display:flex; gap:6px; align-items:baseline; justify-content:space-between; text-align:left; width:100%; padding:5px; font:inherit; color:inherit; background:transparent; border:0;}
.folder-search-panel button:is(:hover,:focus-visible) {background:var(--sidebar-secondary-bg, #8882);}
.folder-search-panel small {opacity:.78;}
`;
    document.head.append(sheet);
    let active=null, timer=null, owner=null, pendingHover=null;
    let collapsedHover=null;
    const stopTimer=()=>{clearTimeout(timer);timer=null;pendingHover=null;};
    function close(restore=false) {
        stopTimer();
        const from=owner;
        active=null;owner=null;panel.hidden=true;
        panel.removeAttribute('role');
        list.replaceChildren();input.value='';
        if(restore && from?.isConnected)from.focus({preventScroll:true});
    }
    function current() {
        return active && active.element.isConnected && active.element.classList.contains('collapsed') &&
            registered.get(active.element)===active.item && guard(active.element)===active.revision;
    }
    function render() {
        if(!current()){close();return;}
        const term=input.value.trim().toLocaleLowerCase();
        const hits=active.rows.filter(r=>(r.title+' '+r.path).toLocaleLowerCase().includes(term));
        const fragment=document.createDocumentFragment();
        for(const row of hits.slice(0,40)) {
            const button=document.createElement('button');
            button.type='button';button.setAttribute('aria-label','Reveal '+row.title+(row.path?' in '+row.path:''));
            const name=document.createElement('span');name.textContent=row.title;
            const detail=document.createElement('small');
            detail.textContent=[row.path,row.used?new Date(row.used).toLocaleDateString():null].filter(Boolean).join(' · ');
            button.append(name,detail);
            button.addEventListener('click',async()=>{
                if(!current()){close();return;}
                const request=active, folder=request.element;
                const pending=()=>active===request && current() && list.contains(button);
                if (request.busy || !authorizeReveal) return;
                request.busy=true;
                let plan;
                try {
                    // The display revision only authorizes rendering. Native
                    // bookmark ownership and exact DOM row must be confirmed.
                    plan=await authorizeReveal(folder,request.item,row,pending);
                    if(!pending())return;
                    if(!plan || !plan.validate()){status.textContent='The saved item changed. Open the folder again.';return;}
                    close();
                    for(const parent of plan.folders) if(parent.classList.contains('collapsed'))expand(parent);
                    if(!plan.row.isConnected || plan.row.closest('.folder')!==plan.folders.at(-1) || plan.row.closest('.folder-content.collapsed')){report('The saved item changed. Open the folder again.');return;}
                    plan.row.focus({preventScroll:true});plan.row.scrollIntoView?.({block:'nearest'});
                } catch { if(pending())status.textContent='The saved item changed. Open the folder again.'; }
                finally { plan?.release();request.busy=false; }
            });
            fragment.append(button);
        }
        list.replaceChildren(fragment);
        status.textContent=hits.length>40?'Showing 40 of '+hits.length:!hits.length?'No matching saved items':'';
    }
    function open(element,keyboard) {
        close();
        const item=registered.get(element), revision=guard(element);
        if(!item || revision===null || !element.isConnected || !element.classList.contains('collapsed'))return;
        const rows=folderSearchEntries(item);
        if(!rows)return;
        active={element,item,rows,revision};
        owner=element.querySelector(':scope > .folder-header .folder-toggle');
        // Sidebar keyboard actions use the presence of a dialog to guard page focus.
        panel.setAttribute('role','dialog');
        panel.setAttribute('aria-label','Find in '+label(item,true));
        panel.hidden=false;render();
        const rect=element.querySelector(':scope > .folder-header').getBoundingClientRect();
        const height=panel.getBoundingClientRect().height;
        panel.style.top=Math.max(4,Math.min(rect.bottom+2,view.innerHeight-height-4))+'px';
        if(keyboard)input.focus();
    }
    function header(target) {
        const control=target.closest?.('.folder-icon,.folder-title,.folder-toggle');
        return control?.closest('.folder-header')?.closest('.folder');
    }
    function sameCollapsedHeader(folder) {
        const item=folder && registered.get(folder);
        return item && item.id===collapsedHover.id && item.parentId===collapsedHover.parentId &&
            folder.closest('.space.active')?.dataset.spaceId===collapsedHover.spaceId;
    }
    function samePointer(event) {
        return collapsedHover && (collapsedHover.pointerId==null || event.pointerId==null || event.pointerId===collapsedHover.pointerId);
    }
    document.addEventListener('pointerover',event=>{
        if(panel.contains(event.target)){stopTimer();return;}
        const folder=header(event.target);
        if(samePointer(event) && sameCollapsedHeader(folder))return;
        if(panel.contains(document.activeElement) || !folder?.classList.contains('collapsed')||!registered.has(folder)||guard(folder)===null)return;
        if(active?.element===folder){stopTimer();return;}
        if(header(event.relatedTarget||document.body)===folder)return;
        stopTimer();
        const item=registered.get(folder);
        const root=folder.closest('.tabs-container[data-tab-type="pinned"]');
        const space=root?.closest('.space.active'), spaceId=space?.dataset.spaceId;
        const point={x:event.clientX,y:event.clientY};
        pendingHover=point;
        timer=setTimeout(()=>{
            stopTimer();
            if(folder.isConnected){open(folder,false);return;}
            // A saved-section repaint may replace only the entered header.
            // Resolve the current hit once; never search by title or URL.
            if(!root?.isConnected || !spaceId || root.closest('.space.active')!==space ||
                space.dataset.spaceId!==spaceId || document.visibilityState==='hidden' ||
                !Number.isFinite(point.x) || !Number.isFinite(point.y))return;
            const hit=header(document.elementFromPoint?.(point.x,point.y) || document.body);
            const currentItem=hit && registered.get(hit);
            if(hit?.closest('.tabs-container[data-tab-type="pinned"]')===root && currentItem &&
                typeof item.parentId==='string' && currentItem.parentId===item.parentId &&
                currentItem.id===item.id && hit.dataset.bookmarkId===item.id)open(hit,false);
        },delay);
    });
    document.addEventListener('pointermove',event=>{
        if(samePointer(event) && Number.isFinite(event.clientX) && Number.isFinite(event.clientY) &&
            (event.clientX!==collapsedHover.x || event.clientY!==collapsedHover.y)){
            const folder=event.target.closest?.('.folder-header')?.closest('.folder');
            if(sameCollapsedHeader(folder)){collapsedHover.x=event.clientX;collapsedHover.y=event.clientY;}
            else collapsedHover=null;
        }
        if(pendingHover){pendingHover.x=event.clientX;pendingHover.y=event.clientY;}
    });
    document.documentElement.addEventListener('pointerleave',event=>{
        if(samePointer(event) && !event.relatedTarget)collapsedHover=null;
    });
    panel.addEventListener('focusin',stopTimer);
    panel.addEventListener('focusout',event=>{
        if(active && event.relatedTarget && !panel.contains(event.relatedTarget))close();
    });
    document.addEventListener('pointerout',event=>{
        const from=header(event.target);
        if(!from && !panel.contains(event.target))return;
        const to=event.relatedTarget?.nodeType === 1 ? event.relatedTarget : null;
        if(to && (panel.contains(to)||header(to) === (active?.element||from)))return;
        stopTimer();
        if(!panel.contains(document.activeElement))timer=setTimeout(()=>close(),delay);
    });
    document.addEventListener('keydown',event=>{
        if(event.key==='Escape' && pendingHover)stopTimer();
        if(event.key==='Escape' && active){const owned=panel.contains(document.activeElement);close(owned);if(owned){event.preventDefault();event.stopPropagation();}return;}
        const folder=event.target.closest?.('.folder-toggle')&&header(event.target);
        if(folder && event.key==='ArrowDown' && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
            event.preventDefault();event.stopPropagation();open(folder,true);
        }
    });
    document.addEventListener('pointerdown',event=>{if((pendingHover||active)&&!panel.contains(event.target))close();},true);
    document.addEventListener('dragstart',()=>close(),true);
    document.addEventListener('scroll',event=>{if((pendingHover||active)&&!panel.contains(event.target))close();},true);
    view.addEventListener('blur',()=>close());
    view.addEventListener('pagehide',()=>close());
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')close();});
    input.addEventListener('input',render);
    return {onManualCollapse(element,event){
        const item=registered.get(element),spaceId=element.closest('.space.active')?.dataset.spaceId;
        if(!item || !spaceId || !(event.detail>0) || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY))return;
        close();
        // DOM replacement can dispatch a trusted pointerover at the click point.
        // Keep that header closed until this pointer is observed outside it at a new position.
        collapsedHover={id:item.id,parentId:item.parentId,spaceId,pointerId:event.pointerId,x:event.clientX,y:event.clientY};
    },refresh(){if(active && !current())close();},register(element,item){
        registered.set(element,item);
        const toggle=element.querySelector(':scope > .folder-header .folder-toggle');
        toggle?.setAttribute('aria-keyshortcuts','Alt+ArrowDown');
    }};
}
