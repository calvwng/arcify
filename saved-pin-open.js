import { getSpaceBookmarkTree } from './space-bookmarks.js';
import { Utils } from './utils.js';
import { observeStartupPinInputs } from './startup-saved-pin-bindings.js';

// The panel and the Spotlight worker can otherwise both observe a closed
// pin before either publishes its new binding. Never wait on a panel while
// holding the worker queue that the panel needs to finish its assignment.
export function withSavedPinOpen(windowId, bookmarkId, operation, locks = globalThis.navigator?.locks, openingSpaces = null) {
    const run = async () => {
        const inputs = observeStartupPinInputs(windowId, chrome, openingSpaces);
        let changed = false;
        const observe = (changes, area) => {
            if (area === 'local' && (changes.pinnedTabStatesById || changes.spaceSavedMoveJournal)) changed = true;
            if (area === 'session' && changes.activeSpaces &&
                changes.activeSpaces.oldValue?.[windowId] !== changes.activeSpaces.newValue?.[windowId]) changed = true;
        };
        const event = chrome.storage.onChanged;
        if (event?.removeListener) event.addListener(observe);
        try {
            return await operation(() => {
                inputs.check();
                if (changed) throw new Error('The saved pin or Space changed. Choose it again in Pinned.');
            });
        } finally {
            inputs.stop();
            event?.removeListener?.(observe);
        }
    };
    if (!locks?.request) return run();
    return locks.request(`arcify-open-pin:${windowId}:${bookmarkId}`, { ifAvailable: true }, lock => {
        if (!lock) throw new Error('This saved pin is already opening.');
        return run();
    });
}

// A selected bookmark is authority to open that saved identity. URL matches
// can veto a duplicate creation, but never identify an existing document.
export async function existingSavedPin({ spaceId, folderId, windowId, bookmark, spaces, tabs, bindings, liveTabId = null }) {
    const changed = () => new Error('The saved pin changed. Check Pinned and choose it again.');
    const owners = spaces.filter(space => space.id === spaceId || space.bookmarkFolderId === folderId);
    const space = owners[0];
    if (!bookmark?.id || !bookmark.url || !folderId || owners.length !== 1 ||
        space.id !== spaceId || space.bookmarkFolderId !== folderId) throw changed();
    const saved = new Set(space.spaceBookmarks);
    const key = Utils.getPinnedUrlKey(bookmark.url);
    const exact = [];
    const rivals = new Set();
    for (const tab of tabs) {
        if (tab.windowId !== windowId) continue;
        const binding = bindings[tab.id];
        if (binding?.bookmarkId === bookmark.id) {
            if (!Number.isSafeInteger(tab.id) || tab.id <= 0 || !saved.has(tab.id) || tab.incognito || tab.pinned ||
                spaces.some(other => other.temporaryTabs.includes(tab.id) ||
                    (other !== space && other.spaceBookmarks.includes(tab.id)))) throw changed();
            exact.push(tab.id);
        } else if (saved.has(tab.id) &&
            [tab.url, tab.pendingUrl, binding?.pinnedUrl].some(url => url && Utils.getPinnedUrlKey(url) === key)) {
            rivals.add(binding?.bookmarkId);
        }
    }
    // A deliberate click on a live row identifies its exact native copy.
    // It cannot become a request to create or focus a different copy.
    if (liveTabId !== null) {
        if (!exact.includes(liveTabId)) throw changed();
        return liveTabId;
    }
    if (exact.length > 1) throw new Error('Several tabs are linked to this saved pin. Choose the open tab you want.');
    if (exact.length) return exact[0];
    // An ID that no longer names a saved bookmark cannot distinguish a
    // competing page. Read the subtree once only when a rival needs proof.
    if (rivals.size && !rivals.has(undefined)) {
        const folders = [await getSpaceBookmarkTree(space)];
        while (folders.length && rivals.size) {
            for (const node of folders.pop().children) {
                if (node.url) rivals.delete(node.id);
                else folders.push(node);
            }
        }
    }
    if (rivals.size) throw new Error('An open saved tab may belong to this pin. Choose the open tab in Pinned to avoid another copy.');
    return null;
}

function observeFocusEvents(events) {
    const active = events.filter(([event]) => event?.addListener && event.removeListener);
    for (const [event, listener] of active) event.addListener(listener);
    return () => {
        for (const [event, listener] of active) event.removeListener(listener);
    };
}

// Observe before the asynchronous lookup identifies its tab. Only an exact
// live focus uses this veto. Creation retains its own, stricter opening rules.
export function observePinIntent(windowId, route = null) {
    let changed = false, intended;
    const activated = info => { if (info.windowId === windowId && info.tabId !== intended) changed = true; };
    const removed = id => { if (id === windowId) changed = true; };
    const focus = id => { if (id !== windowId) changed = true; };
    const stop = observeFocusEvents([[chrome.tabs.onActivated, activated],
        [chrome.windows.onRemoved, removed], [chrome.windows.onFocusChanged, focus]]);
    return {
        allow(tabId) { intended = tabId; },
        current() { return !changed && (!route || route.isCurrent()); },
        stop() { stop(); route?.stop(); }
    };
}

// Once a live ID is known, foreign window activity and unrelated edits
// must not veto its focus. Keep the stricter opening guard for creation.
export function observeLivePinFocus({ windowId, spaceId, folderId, tabId, bookmarkId, path, intent, pinnedUrl = null }) {
    let changed = false, switching = false, activating = false;
    const bound = binding => binding?.bookmarkId === bookmarkId && (pinnedUrl === null || binding.pinnedUrl === pinnedUrl);
    const owns = spaces => {
        if (!Array.isArray(spaces)) return false;
        const owners = spaces.filter(s => s.id === spaceId || s.bookmarkFolderId === folderId);
        return owners.length === 1 && owners[0].id === spaceId && owners[0].bookmarkFolderId === folderId &&
            owners[0].spaceBookmarks?.filter(id => id === tabId).length === 1 &&
            !spaces.some(s => s.temporaryTabs?.includes(tabId) || (s !== owners[0] && s.spaceBookmarks?.includes(tabId)));
    };
    const windowKey = rows => Array.isArray(rows) ? rows.find(pair => pair?.[0] === windowId)?.[1] : undefined;
    const recovery = state => {
        const { spaceRecoveryCandidates, favoriteRestartRecovery, favoriteSession } = state;
        const protects = entries => entries != null && (!Array.isArray(entries) ||
            entries.some(entry => entry?.tabId === tabId && entry.windowId === windowId));
        return (spaceRecoveryCandidates != null && (!Array.isArray(spaceRecoveryCandidates) || spaceRecoveryCandidates.includes(tabId))) ||
            protects(favoriteRestartRecovery?.protectedTabs) || protects(favoriteRestartRecovery?.entries) ||
            protects(favoriteSession?.bindings) || protects(favoriteSession?.attempts);
    };
    let key;
    const lost = id => { if (id === tabId) changed = true; };
    const edited = id => { if (path.has(id)) changed = true; };
    const guards = [
        [chrome.tabs.onRemoved, lost], [chrome.tabs.onDetached, lost],
        [chrome.tabs.onReplaced, (_newId, oldId) => lost(oldId)],
        [chrome.tabs.onUpdated, (id, delta) => {
            if (['url', 'pendingUrl', 'pinned', 'splitViewId'].some(key => key in delta)) lost(id);
        }],
        [chrome.bookmarks.onRemoved, edited], [chrome.bookmarks.onMoved, edited], [chrome.bookmarks.onChanged, edited],
        [chrome.storage.onChanged, (changes, area) => {
            if (area === 'local' && (changes.spaceSavedMoveJournal ||
                changes.spaces && !owns(changes.spaces.newValue) ||
                changes.pinnedTabStatesById && !bound(changes.pinnedTabStatesById.newValue?.[tabId]))) changed = true;
            if (area !== 'session') return;
            const { activeSpaces:active, spaceWindowKeys:keys } = changes;
            if (active && active.oldValue?.[windowId] !== active.newValue?.[windowId] &&
                (!switching || active.newValue?.[windowId] !== spaceId)) changed = true;
            if (changes.spaceSession && changes.spaceSession.newValue !== true ||
                keys && windowKey(keys.oldValue) !== windowKey(keys.newValue) ||
                recovery({ spaceRecoveryCandidates:changes.spaceRecoveryCandidates?.newValue,
                    favoriteRestartRecovery:changes.favoriteRestartRecovery?.newValue,
                    favoriteSession:changes.favoriteSession?.newValue })) changed = true;
        }]
    ];
    const stop = observeFocusEvents(guards);
    return {
        async refreshSession(requireTarget = true) {
            const state = await chrome.storage.session.get(['spaceSession','activeSpaces','spaceWindowKeys',
                'spaceRecoveryCandidates','favoriteRestartRecovery','favoriteSession']);
            const latest = windowKey(state.spaceWindowKeys);
            if (state.spaceSession !== true || requireTarget && state.activeSpaces?.[windowId] !== spaceId ||
                key !== undefined && latest !== key || recovery(state)) changed = true;
            key = latest;
        },
        switching() { switching = true; },
        activating() { activating = true; intent.allow(tabId); },
        valid(tab, binding, spaces) {
            return !changed && intent.current() && tab?.id === tabId && tab.windowId === windowId && !tab.incognito && !tab.pinned &&
                (!activating || tab.active === true) && bound(binding) && owns(spaces);
        },
        stop
    };
}
