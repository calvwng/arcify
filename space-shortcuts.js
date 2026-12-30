import { readSpaceActionContext } from './spotlight-space-actions.js';
import { runSpaceNavigation } from './spotlight-space-navigation.js';

let latestRequest;
const changed = () => new Error('The focused window, active tab or Space order changed. Press the shortcut again.');

function slotIdentity(spaces, index) {
    if (!Array.isArray(spaces)) return null;
    const target = spaces[index];
    if (typeof target?.id !== 'string' || !target.id || typeof target.bookmarkFolderId !== 'string' || !target.bookmarkFolderId ||
        spaces.filter(space => space?.id === target.id).length !== 1 ||
        spaces.filter(space => space?.bookmarkFolderId === target.bookmarkFolderId).length !== 1) return null;
    return { spaceId: target.id, bookmarkFolderId: target.bookmarkFolderId };
}

const sameSlot = (a, b) => a?.spaceId === b?.spaceId && a?.bookmarkFolderId === b?.bookmarkFolderId;

// Capture the requested slot before entering the existing SpaceStore queue.
// A later keyboard command or a change away and back cancels this intent.
export async function switchToSpaceSlot(store, slot, eventTab) {
    if (!Number.isInteger(slot) || slot < 1 || slot > 5) return;
    const index = slot - 1, request = Symbol();
    latestRequest = request;
    let windowId = eventTab?.windowId, activeId = eventTab?.id, stale = false, activationIssued = false;
    const focusChanged = id => {
        // Chromium can momentarily report WINDOW_ID_NONE during the one native
        // tab activation. Only after issuing that final mutation, verify actual
        // window focus instead of treating the sentinel itself as proof that
        // another window received focus. A real other window or any loss before
        // activation is still a sticky cancellation. No mutation is retried.
        if (id === (chrome.windows.WINDOW_ID_NONE ?? -1) && activationIssued) return;
        if (id !== windowId) stale = true;
    };
    const activeChanged = info => {
        if ((windowId === undefined || info.windowId === windowId) && info.tabId !== activeId) stale = true;
    };
    const orderChanged = (changes, area) => {
        if (area === 'local' && changes.spaces &&
            !sameSlot(slotIdentity(changes.spaces.oldValue,index), slotIdentity(changes.spaces.newValue,index))) stale = true;
    };
    const assertCurrent = () => { if (stale || latestRequest !== request) throw changed(); };
    chrome.windows.onFocusChanged.addListener(focusChanged);
    chrome.tabs.onActivated.addListener(activeChanged);
    chrome.storage.onChanged.addListener(orderChanged);
    try {
        const [window, data] = await Promise.all([chrome.windows.getLastFocused(), chrome.storage.local.get('spaces')]);
        if (!window?.focused || window.type !== 'normal' || window.incognito !== false ||
            (eventTab && (eventTab.windowId !== window.id || !eventTab.active || eventTab.incognito !== false))) return;
        windowId = window.id;
        const target = slotIdentity(data.spaces,index);
        if (!target) return;
        const currentTabs = await chrome.tabs.query({active:true,windowId});
        if (currentTabs.length !== 1 || (activeId !== undefined && currentTabs[0].id !== activeId)) throw changed();
        activeId = currentTabs[0].id;
        const sourceUrl = currentTabs[0].url || currentTabs[0].pendingUrl;
        assertCurrent();
        return await store.run(async () => {
            const guard = async () => {
                const focused = await chrome.windows.getLastFocused();
                assertCurrent();
                if (focused?.id !== windowId || !focused.focused || focused.type !== 'normal' || focused.incognito !== false ||
                    store.isTransientWindow?.(windowId) || !sameSlot(target,slotIdentity(store.spaces,index))) throw changed();
            };
            await guard();
            if (store.active[windowId] === target.spaceId) return;
            const context = await readSpaceActionContext(store, {windowId,tabId:activeId}, {beforeReturn:guard});
            return runSpaceNavigation(store, {command:'switchSpace',windowId,sourceUrl,context,destination:target}, {
                beforeMutation:guard,
                activateTab: id => {
                    assertCurrent();
                    activeId = id;
                    activationIssued = true;
                    return chrome.tabs.update(id,{active:true});
                },
                raiseWindow:false
            });
        });
    } finally {
        chrome.windows.onFocusChanged.removeListener(focusChanged);
        chrome.tabs.onActivated.removeListener(activeChanged);
        chrome.storage.onChanged.removeListener(orderChanged);
    }
}
