import { isVisibleSavedPin } from './saved-pin-visibility.js';

// A saved membership is known, but which bookmark it belongs to is not.
// Deliberately not a .tab and no data-tab-id: no drag, edit, close or pin menu.
export function createUnresolvedSavedPinRow(document, tab, {spaceId,folderId,windowId,api=chrome,isCurrent=()=>true,onError=()=>{}}) {
    const { id:tabId, url } = tab;
    const button=document.createElement('button');
    button.type='button';button.className='unresolved-saved-pin';button.draggable=false;
    const label=tab.title||tab.url||'Open tab';
    button.textContent=label+' · saved pin not identified';
    button.title='Focus this open tab. Arcify kept it in Pinned without guessing which saved bookmark it belongs to.';
    // Presentation identity only; never use for tab actions.
    button.dataset.unresolvedTabId=String(tabId);
    if(tab.active)button.setAttribute('aria-current','true');
    const current=()=>isVisibleSavedPin(button)&&isCurrent()
        &&button.closest('#spacesList > .space.active')?.dataset.spaceId===spaceId;
    const owns = spaces => {
        if (!Array.isArray(spaces) || !spaces.every(s => Array.isArray(s?.spaceBookmarks) && Array.isArray(s.temporaryTabs))) return false;
        const owners = spaces.filter(s => s.id === spaceId || s.bookmarkFolderId === folderId);
        const owner = owners[0];
        return owners.length === 1 && owner.id === spaceId && owner.bookmarkFolderId === folderId &&
            owner.spaceBookmarks.filter(id => id === tabId).length === 1 &&
            !spaces.some(s => s.temporaryTabs.includes(tabId) || (s !== owner && s.spaceBookmarks.includes(tabId)));
    };
    let pending = false;
    button.addEventListener('click', async event => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.isTrusted || pending || !current()) return;
        pending = true;
        button.disabled = true;

        // A tab can leave and return while a storage read is pending. Keep
        // the original render identity and veto stale clicks until dispatch.
        let interrupted = false;
        const invalidate = id => { if (id === tabId) interrupted = true; };
        const { tabs, windows, storage } = api;
        const guards = [
            [tabs.onActivated, info => { if (info.windowId === windowId) interrupted = true; }],
            [tabs.onRemoved, invalidate], [tabs.onDetached, invalidate], [tabs.onAttached, invalidate],
            [tabs.onReplaced, (_newId, oldId) => invalidate(oldId)],
            [tabs.onUpdated, (id, change) => {
                if (change.status === 'loading' || ['url', 'pendingUrl', 'pinned'].some(k => k in change)) invalidate(id);
            }],
            [windows?.onRemoved, id => { if (id === windowId) interrupted = true; }],
            [windows?.onFocusChanged, id => { if (id !== windowId) interrupted = true; }],
            [storage.onChanged, (changes, area) => {
                if (area === 'session' && changes.activeSpaces &&
                    changes.activeSpaces.newValue?.[windowId] !== spaceId) interrupted = true;
                if (area === 'local' && (changes.pinnedTabStatesById?.newValue?.[tabId]?.bookmarkId ||
                    changes.spaces && !owns(changes.spaces.newValue))) interrupted = true;
            }]
        ];
        try {
            for (const [source, fn] of guards) source?.addListener(fn);
            const [local, session] = await Promise.all([
                storage.local.get(['spaces', 'pinnedTabStatesById']), storage.session.get('activeSpaces')
            ]);
            const native = await tabs.get(tabId);
            if (native?.id !== tabId || native.windowId !== windowId || native.incognito !== false || native.pinned !== false ||
                native.url !== url || native.pendingUrl && native.pendingUrl !== native.url ||
                session?.activeSpaces?.[windowId] !== spaceId || !owns(local.spaces) || local.pinnedTabStatesById?.[tabId]?.bookmarkId)
                throw Error('This saved tab changed. Check the sidebar again.');
            if (interrupted || !current()) throw Error('The sidebar view changed. Check the current Space.');
            await tabs.update(tabId, { active:true });
        } catch (error) {
            onError(error.message);
        } finally {
            for (const [source, fn] of guards) source?.removeListener(fn);
            pending = false;
            button.disabled = false;
        }
    });
    return button;
}
