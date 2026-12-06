import { canUseSavedPinAddress } from './pinned-return-url.js';
import { getSpaceBookmarkFolder } from './space-bookmarks.js';
import { hasNativeSplit } from './native-split-safety.js';
import { isStartupLauncherTab } from './startup-launcher-tab.js';
import { isTransientTab, isTransientWindow } from './transient-safety.js';
import { Utils } from './utils.js';

const unavailable = () => new Error('The saved URL could not be confirmed for this pin. Nothing was copied.');
const require = value => { if (!value) throw unavailable(); };

// One brief observation for one selected pin. Scope structural bookmark events
// to its actual ancestor chain, not another pin with an identical saved URL.
function observe(id) {
    const off = [], bookmarks = new Set();
    let invalid = false;
    const add = (event, fn) => {
        require(event?.addListener && event.removeListener);
        event.addListener(fn); off.push(() => event.removeListener(fn));
    };
    const stop = () => { for (const remove of off.splice(0)) remove(); };
    const markTab = target => { if (target === id) invalid = true; };
    const markBookmark = key => {
        if (bookmarks.size >= 256) invalid = true;
        else bookmarks.add(key);
    };
    try {
        for (const event of ['onRemoved','onDetached','onAttached']) add(chrome.tabs[event], markTab);
        add(chrome.tabs.onReplaced, (next, previous) => { markTab(next); markTab(previous); });
        add(chrome.tabs.onUpdated, (target, change) => {
            if (target === id && (Object.hasOwn(change,'url') || Object.hasOwn(change,'pendingUrl') ||
                change.pinned === true || change.discarded === true || Object.hasOwn(change,'status') && change.status !== 'complete' || hasNativeSplit(change))) invalid = true;
        });
        add(chrome.storage.onChanged, (changes, area) => {
            const d = area === 'local' && changes.pinnedTabStatesById;
            if (!d) return;
            const a=d.oldValue?.[id], b=d.newValue?.[id];
            if (a?.bookmarkId !== b?.bookmarkId || a?.pinnedUrl !== b?.pinnedUrl) invalid = true;
        });
        for (const event of ['onMoved','onRemoved','onChanged']) add(chrome.bookmarks[event], markBookmark);
    } catch (error) { stop(); throw error; }
    return { stop, check: path => require(!invalid && !path.some(k => bookmarks.has(k))) };
}

export async function readSavedPinUrl(store, request) {
    const { windowId, tabId, spaceId, bookmarkFolderId, bookmarkId, parentId, expected } = request;
    try {
        require(store.initialized && (!store.favoriteStore || store.favoriteStore.initialized) && tabId && bookmarkId && parentId &&
            expected && typeof expected === 'object' && !Array.isArray(expected) && Object.keys(expected).length === 2 &&
            Object.hasOwn(expected, 'currentUrl') && Object.hasOwn(expected, 'savedUrl') &&
            canUseSavedPinAddress(expected.currentUrl, expected.savedUrl));
        const owner = () => {
            const rows = store.spaces.flatMap(s => ['spaceBookmarks','temporaryTabs'].flatMap(k =>
                (s[k] || []).filter(t => t === tabId).map(() => ({ space:s, section:k }))));
            require(store.initialized && store.active[windowId] === spaceId && rows.length === 1 &&
                rows[0].space.id === spaceId && rows[0].space.bookmarkFolderId === bookmarkFolderId &&
                rows[0].section === 'spaceBookmarks' && !store.isGlobalTab?.(tabId) &&
                !isTransientWindow(store, windowId) && !isTransientTab(store, tabId));
            return rows[0].space;
        };
        const readBookmark = async space => {
            const top = await getSpaceBookmarkFolder(space);
            const [leaf] = await chrome.bookmarks.get(bookmarkId);
            require(top?.id === bookmarkFolderId && leaf?.id === bookmarkId && leaf.parentId === parentId &&
                leaf.url === expected.savedUrl);
            const path = [bookmarkId]; let cursor = parentId;
            while (cursor !== top.id) {
                require(typeof cursor === 'string' && cursor && !path.includes(cursor) && path.length < 256);
                path.push(cursor);
                const [folder] = await chrome.bookmarks.get(cursor);
                require(folder?.id === cursor && !folder.url);
                cursor = folder.parentId;
            }
            path.push(top.id,top.parentId);
            return { path, url:leaf.url };
        };
        const checkTab = tab => require(tab?.id === tabId && tab.windowId === windowId && tab.incognito === false &&
            !tab.pinned && !hasNativeSplit(tab) && !tab.discarded && tab.status === 'complete' && tab.pendingUrl === undefined &&
            tab.url === expected.currentUrl && !isStartupLauncherTab(tab) && !isTransientTab(store,tab) && !store.isGlobalTab?.(tab));
        const bindingMatches = b => require(b?.bookmarkId === bookmarkId && b.pinnedUrl === expected.savedUrl);
        const fence = observe(tabId);
        try {
            const initial = await readBookmark(owner());
            bindingMatches(await Utils.getPinnedTabState(tabId));
            checkTab(await chrome.tabs.get(tabId));
            const latest = await readBookmark(owner());
            const window = await chrome.windows.get(windowId);
            require(window?.id === windowId && window.type === 'normal' && window.incognito === false);
            // Do not hold the shared binding lock while walking bookmark folders.
            // Native and bookmark observers remain live across its final reads.
            const result = await Utils._serializePinnedStateOp(async () => {
                checkTab(await chrome.tabs.get(tabId));
                bindingMatches(await Utils.getPinnedTabState(tabId));
                owner(); fence.check(latest.path);
                require(initial.path.length === latest.path.length && initial.path.every((v,i) => latest.path[i] === v));
                return latest;
            });
            // A real cross-document lock may settle after its callback returned.
            // A native/Bookmark Manager notification in that gap still counts.
            owner(); fence.check(result.path);
            return { url:result.url };
        } finally { fence.stop(); }
    } catch { throw unavailable(); } // Native failures must never expose a URL or identifier.
}
