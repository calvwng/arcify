import { isVisibleSavedPin } from './saved-pin-visibility.js';

// A saved membership is known, but which bookmark it belongs to is not.
// Deliberately not a .tab and no data-tab-id: no drag, edit, close or pin menu.
export function createUnresolvedSavedPinRow(document, tab, {spaceId,folderId,windowId,api=chrome,isCurrent=()=>true,onError=()=>{}}) {
    const button=document.createElement('button');
    button.type='button';button.className='unresolved-saved-pin';button.draggable=false;
    const label=tab.title||tab.url||'Open tab';
    button.textContent=label+' · saved pin not identified';
    button.title='Focus this open tab. Arcify kept it in Pinned without guessing which saved bookmark it belongs to.';
    // Presentation identity only; never use for tab actions.
    button.dataset.unresolvedTabId=String(tab.id);
    if(tab.active)button.setAttribute('aria-current','true');
    const current=()=>isVisibleSavedPin(button)&&isCurrent()
        &&button.closest('#spacesList > .space.active')?.dataset.spaceId===spaceId;
    let pending=false;
    button.addEventListener('click',async event=>{
        event.preventDefault();event.stopPropagation();
        if(!event.isTrusted||pending||!current())return;
        pending=true;button.disabled=true;
        let interrupted=false;
        const observe=info=>{if(info.windowId===windowId)interrupted=true;};
        try {
            api.tabs.onActivated?.addListener(observe);
            const [native,local,session]=await Promise.all([
                api.tabs.get(tab.id),api.storage.local.get(['spaces','pinnedTabStatesById']),
                api.storage.session.get('activeSpaces')
            ]);
            const owners=(local.spaces||[]).filter(s=>s.spaceBookmarks.includes(tab.id)||s.temporaryTabs.includes(tab.id));
            if(native?.id!==tab.id||native.windowId!==windowId||native.incognito!==false||native.pinned!==false
                ||native.url!==tab.url||native.pendingUrl&&native.pendingUrl!==native.url||owners.length!==1
                ||session?.activeSpaces?.[windowId]!==spaceId
                ||local.spaces.filter(s=>s.id===spaceId||s.bookmarkFolderId===folderId).length!==1
                ||owners[0].id!==spaceId||owners[0].bookmarkFolderId!==folderId||!owners[0].spaceBookmarks.includes(tab.id)
                ||owners[0].temporaryTabs.includes(tab.id)||local.pinnedTabStatesById?.[tab.id]?.bookmarkId)
                throw Error('This saved tab changed. Check the sidebar again.');
            if(interrupted||!current())throw Error('The sidebar view changed. Check the current Space.');
            await api.tabs.update(tab.id,{active:true});
        } catch(error) {onError(error.message);}
        finally {api.tabs.onActivated?.removeListener(observe);pending=false;button.disabled=false;}
    });
    return button;
}
