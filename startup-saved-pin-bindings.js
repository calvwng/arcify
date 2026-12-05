// A startup URL is a compatibility hint for an ALREADY pinned member, never
// independent restore authority. Analyze every bookmark in the Space together:
// tree/query order must not choose between two equally plausible identities.
import { isSplitPinUrl } from './split-pin-identity.js';

export async function startupSavedBookmarks(root, api=chrome) {
    const seen=new Set(), out=[];
    async function walk(folder) {
        if(seen.has(folder.id)) throw Error('Saved bookmark tree changed. No new associations were confirmed.');
        seen.add(folder.id);
        for(const item of folder.children || await api.bookmarks.getChildren(folder.id)) {
            if(item.url) { if(!isSplitPinUrl(item.url)) out.push(item); }
            else await walk(item);
        }
    }
    if(typeof api.bookmarks.getSubTree==='function') {
        const trees=await api.bookmarks.getSubTree(root.id);
        if(trees?.length!==1||trees[0].id!==root.id||trees[0].url||(root.parentId!=null&&trees[0].parentId!==root.parentId))throw Error('Saved bookmark tree changed.');
        await walk(trees[0]);
    } else await walk(root);
    return out;
}

export function planStartupPins({bookmarks,tabs,states,claimed=new Set(),key=url=>url}) {
    const byKey=new Map(), unbound=new Map(), exact=new Map(), retained=new Set(), matches=[];
    const canon=url=>typeof url==='string'&&url ? key?.(url)||url : null;
    const add=(map,k,v)=>{if(k==null)return;const list=map.get(k)||[];list.push(v);map.set(k,list);};
    for(const mark of bookmarks)add(byKey,canon(mark.url),mark);
    for(const tab of tabs) {
        if(claimed.has(tab.id))continue;
        const binding=states[tab.id]?.bookmarkId;
        if(binding)add(exact,binding,tab);
        else for(const k of new Set([canon(tab.url),canon(tab.pendingUrl)]))add(unbound,k,tab);
    }
    for(const mark of bookmarks) {
        const k=canon(mark.url), candidates=unbound.get(k)||[], bound=exact.get(mark.id)||[];
        for(const tab of bound)matches.push({kind:'exact',tab,mark});
        if(!candidates.length)continue;
        // More than one native copy may belong to the very same bookmark.
        // An exact-bound sibling is NOT evidence that the remaining tab must
        // belong to a different bookmark. Consider also exact-bound bookmarks.
        if(candidates.length===1&&canon(candidates[0].url)===k&&byKey.get(k).length===1&&!bound.length
            &&(!candidates[0].pendingUrl||candidates[0].pendingUrl===candidates[0].url)) {
            matches.push({kind:'legacy',tab:candidates[0],mark});
        } else for(const tab of candidates)retained.add(tab.id);
    }
    return {matches,retained};
}

// Native lifetime and bookmark tree events can invalidate an otherwise
// identical before/after snapshot. Observe only for one startup association
// pass; an event refuses further inference rather than turning it into proof.
export function observeStartupPinInputs(windowId,api=chrome) {
    let changed=false;const listeners=[];
    const on=(event,fn)=>{if(event?.addListener&&event.removeListener){event.addListener(fn);listeners.push([event,fn]);}};
    const hit=()=>{changed=true;},inWindow=id=>windowId===null||id===windowId;
    for(const key of ['onCreated','onRemoved','onMoved','onChanged','onChildrenReordered'])on(api.bookmarks?.[key],hit);
    on(api.tabs?.onCreated,t=>{if(inWindow(t?.windowId))hit();});
    on(api.tabs?.onRemoved,(_id,info)=>{if(inWindow(info?.windowId))hit();});
    on(api.tabs?.onReplaced,hit);
    on(api.tabs?.onDetached,(_id,info)=>{if(inWindow(info?.oldWindowId))hit();});
    on(api.tabs?.onAttached,(_id,info)=>{if(inWindow(info?.newWindowId))hit();});
    on(api.tabs?.onUpdated,(_id,delta,t)=>{if(inWindow(t?.windowId)&&['url','pendingUrl','pinned','splitViewId'].some(k=>k in delta))hit();});
    const memberships=rows=>(rows||[]).map(s=>[s.id,s.bookmarkFolderId,s.spaceBookmarks,s.temporaryTabs]);
    on(api.storage?.onChanged,(changes,area)=>{
        if(area==='local'&&changes.spaces
            &&JSON.stringify(memberships(changes.spaces.oldValue))!==JSON.stringify(memberships(changes.spaces.newValue)))hit();
    });
    return {check(){if(changed)throw Error('Saved tab or bookmark changed during recovery.');},
        stop(){for(const [event,fn] of listeners)event.removeListener(fn);}};
}
