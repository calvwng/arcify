import { Utils } from './utils.js';
import { getSpaceBookmarkById } from './space-bookmarks.js';
import { assertNotTransient } from './transient-safety.js';
import { isStartupLauncherTab } from './startup-launcher-tab.js';
import { hasNativeSplit } from './native-split-safety.js';

const integer = value => Number.isSafeInteger(value) && value > 0;
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 16384;
const stale = () => new Error('The selected tabs changed. Select them again before closing.');

// Only an explicit sidebar row close may choose a successor. Never try to
// infer a close from tabs.onActivated: a deliberate Space jump looks the same.
async function selectTodayCloseNeighbor(store, request, source, checkSource) {
    if (!source.active || hasNativeSplit(source)) return;
    const activation = chrome.tabs.onActivated;
    const removal = chrome.tabs.onRemoved;
    const detach = chrome.tabs.onDetached;
    const replacement = chrome.tabs.onReplaced;
    let changed = false, intended = null, created = null, ready = false;
    const observedActive = new Set();
    const emptyUrl = chrome.runtime?.getURL?.('empty-space.html');
    const isEmpty = tab => Boolean(emptyUrl && tab && tab.windowId === request.windowId && !tab.incognito &&
        !tab.pinned && !hasNativeSplit(tab) && (tab.url === emptyUrl || tab.pendingUrl === emptyUrl) &&
        (!tab.url || tab.url === emptyUrl) && (!tab.pendingUrl || tab.pendingUrl === emptyUrl) &&
        !store.spaces.some(s => s.temporaryTabs.includes(tab.id) || s.spaceBookmarks.includes(tab.id)));
    const observeFocus = ({ windowId, tabId }) => {
        if (windowId !== request.windowId) return;
        observedActive.add(tabId);
        if (tabId !== intended) changed = true;
    };
    const observeLoss = id => { if (id === source.id || id === intended) changed = true; };
    const observeReplacement = (_newId, oldId) => observeLoss(oldId);
    const guards = [[activation, observeFocus], [removal, observeLoss], [detach, observeLoss], [replacement, observeReplacement]];
    for (const [event, listener] of guards) event?.addListener(listener);
    try {
        const native = await chrome.tabs.query({ windowId: request.windowId });
        const space = store.spaces.find(s => s.id === request.spaceId);
        const ids = [...(space?.temporaryTabs ?? [])];
        if (request.reverseTodayOrder) ids.reverse();
        const index = ids.indexOf(source.id);
        if (changed || index < 0 || !native.some(t => t.id === source.id && t.active)) throw stale();
        const eligible = tab => tab && tab.windowId === request.windowId && !tab.incognito && !tab.pinned &&
            !hasNativeSplit(tab) && !isStartupLauncherTab(tab) && !store.isGlobalTab?.(tab.id) &&
            !store.isTransientTab?.(tab) && !store.provisional?.has(tab.id) && !store.recoveryCandidates?.has(tab.id) &&
            store.spaces.reduce((n, s) => n + [...s.temporaryTabs, ...s.spaceBookmarks].filter(id => id === tab.id).length, 0) === 1;
        const byId = new Map(native.map(tab => [tab.id, tab]));
        let successor = [...ids.slice(index + 1), ...ids.slice(0, index).reverse()].map(id => byId.get(id)).find(eligible);
        let valid = eligible;
        if (!successor) {
            // Only fill the gap when closing the last live Today tab in this
            // window could select a tab owned by a different Space. Don't
            // move another Space's tab or redefine native tab activations.
            const localTodayRemains = ids.some(id => id !== source.id && byId.has(id));
            const anotherSpaceIsOpen = store.spaces.some(s => s.id !== request.spaceId &&
                [...s.temporaryTabs, ...s.spaceBookmarks].some(id => id !== source.id && byId.has(id)));
            if (localTodayRemains || !anotherSpaceIsOpen || !emptyUrl) return;
            successor = native.find(isEmpty);
            valid = isEmpty;
            if (!successor) {
                const current = await checkSource();
                if (changed || !current.active) throw stale();
                created = await chrome.tabs.create({ windowId: request.windowId, url: emptyUrl, active: false });
                successor = created;
                if (changed || !integer(successor?.id) || successor.id === source.id) throw stale();
            }
        }
        const fresh = await chrome.tabs.get(successor.id);
        const current = await checkSource();
        if (changed || !current.active || fresh.id !== successor.id || !valid(fresh)) throw stale();
        intended = successor.id;
        const selected = await chrome.tabs.update(intended, { active: true });
        if (changed || !selected?.active || selected.id !== intended || !valid(selected)) throw stale();
        await checkSource();
        if (changed) throw stale();
        ready = true;
    } finally {
        // Only clean up our own unused, unchanged background page. Never
        // close a page that was activated or navigated during the operation.
        if (!ready && integer(created?.id) && created.id !== source.id && intended !== created.id) {
            try {
                const unused = await chrome.tabs.get(created.id);
                if (!unused.active && !observedActive.has(unused.id) && isEmpty(unused)) await chrome.tabs.remove(created.id);
            } catch { /* Already gone or no longer ours to discard. */ }
        }
        for (const [event, listener] of guards) event?.removeListener(listener);
    }
}

// Serialize with ownership changes. Native browser operations remain non-atomic;
// never retry a failed remove or substitute a replacement tab identity.
export async function closeSelectedTabs(store, request) {
    const completed = [];
    let attempted = false;
    try { return await store.run(async () => {
        if (!request || !integer(request.windowId) || !text(request.spaceId) || !text(request.bookmarkFolderId) ||
            !Array.isArray(request.entries) || !request.entries.length || request.entries.length > 100 ||
            request.entries.some(e => !e || !integer(e.tabId) || typeof e.url !== 'string' || e.url.length > 16384 ||
                (e.bookmarkId !== undefined && (!text(e.bookmarkId) || !text(e.parentId)))) ||
            new Set(request.entries.map(e => e.tabId)).size !== request.entries.length ||
            (request.keepTodayFocus !== undefined && (request.keepTodayFocus !== true || request.entries.length !== 1 || request.entries[0].bookmarkId ||
                typeof request.reverseTodayOrder !== 'boolean'))) throw new Error('Invalid close selection.');
        const owner = entry => {
            const space = store.spaces.find(s => s.id === request.spaceId);
            const memberships = store.spaces.flatMap(s => ['temporaryTabs', 'spaceBookmarks'].flatMap(section =>
                (s[section] || []).filter(id => id === entry.tabId).map(() => ({ space: s, section }))));
            if (!space || space.bookmarkFolderId !== request.bookmarkFolderId || store.active[request.windowId] !== space.id ||
                memberships.length !== 1 || memberships[0].space !== space ||
                memberships[0].section !== (entry.bookmarkId ? 'spaceBookmarks' : 'temporaryTabs') || store.isGlobalTab?.(entry.tabId)) throw stale();
            assertNotTransient(store, { windowId: request.windowId, tabId: entry.tabId });
            return space;
        };
        async function check(entry) {
            const space = owner(entry);
            const window = await chrome.windows.get(request.windowId);
            if (window.id !== request.windowId || window.type !== 'normal' || window.incognito) throw stale();
            if (entry.bookmarkId) {
                const bookmark = await getSpaceBookmarkById(space, entry.bookmarkId);
                if (!bookmark || bookmark.parentId !== entry.parentId) throw stale();
            }
            const binding = await Utils.getPinnedTabState(entry.tabId);
            if (entry.bookmarkId ? binding?.bookmarkId !== entry.bookmarkId : binding?.bookmarkId) throw stale();
            const tab = await chrome.tabs.get(entry.tabId);
            owner(entry);
            assertNotTransient(store, { windowId: request.windowId, tab });
            if (tab.id !== entry.tabId || tab.windowId !== request.windowId || tab.incognito || tab.pinned ||
                isStartupLauncherTab(tab) || (tab.url || tab.pendingUrl || '') !== entry.url ||
                tab.pendingUrl && tab.pendingUrl !== entry.url) throw stale();
            // Avoid browser-owned split side effects on an unselected peer.
            if (request.entries.length > 1 && hasNativeSplit(tab)) throw new Error('End Split View before closing selected tabs.');
            return tab;
        }
        try {
            // Validate the entire immutable batch before the first removal.
            for (const entry of request.entries) await check(entry);
            for (const entry of request.entries) {
                attempted = false;
                const tab = await check(entry);
                if (request.keepTodayFocus) await selectTodayCloseNeighbor(store, request, tab, () => check(entry));
                attempted = true;
                await chrome.tabs.remove(entry.tabId);
                completed.push(entry.tabId);
                attempted = false;
            }
            return { success: true, completed, uncertain: false };
        } catch (error) {
            return { success: false, completed, uncertain: attempted, error: error.message };
        }
    }); } catch (error) {
        return { success: false, completed, uncertain: attempted, error: error.message };
    }
}

export function registerSelectedTabClose(store) {
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
        if (message?.type !== 'closeSelectedTabs') return;
        if (sender?.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('sidebar.html') ||
            sender.tab && sender.tab.windowId !== message.windowId) {
            respond({ success: false, error: 'Invalid close selection sender.' }); return;
        }
        closeSelectedTabs(store, message).then(respond, error => respond({ success: false, completed: [], uncertain: false, error: error.message }));
        return true;
    });
}

