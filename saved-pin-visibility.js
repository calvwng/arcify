import { hasNativeSplit } from './native-split-safety.js';

// A direct gesture can only come from a displayed row. Explicit bookmark
// commands may also address a saved descendant of a collapsed folder.
export function isVisibleSavedPin(row) {
    if (!row?.isConnected || row.ownerDocument.visibilityState === 'hidden' ||
        row.closest('[hidden], [inert], [aria-hidden="true"], .space-content.hidden, .folder-content.collapsed, .pinned-tabs.collapsed')) return false;
    const collapsed = row.closest('.folder-collapsed-tabs');
    if (collapsed && !collapsed.parentElement?.classList.contains('collapsed')) return false;
    for (let node = row; node; node = node.parentElement) {
        if (node.style?.display === 'none' || node.style?.visibility === 'hidden') return false;
    }
    return true;
}

// This is a display-wake scope only, never authority for a saved row or write.
export function visibleNativePinSourceScope(row, tabId, tab, context) {
    if (!Number.isSafeInteger(tabId) || tabId <= 0 || tab?.id !== tabId ||
        tab.pinned !== true || tab.windowId !== context.windowId || tab.incognito ||
        hasNativeSplit(tab) || context.pendingActiveSpaceId ||
        !row?.matches('.tab[data-tab-id][data-bookmark-id]') ||
        row.matches('.bookmark-only, .favorite-fallback, .split-pin') ||
        row.dataset.tabId !== String(tabId) || !row.dataset.pinnedUrl || !isVisibleSavedPin(row)) return null;
    const bookmarkId = row.dataset.bookmarkId;
    // Conservatively skip unusual IDs instead of interpolating unsafe selectors.
    if (!/^[A-Za-z0-9_-]+$/.test(bookmarkId || '')) return null;
    const space = row.closest('.space');
    const section = row.closest('[data-tab-type]');
    if (!space?.classList.contains('active') || space.parentElement?.id !== 'spacesList' ||
        space.dataset.spaceId !== context.activeSpaceId || space.dataset.bookmarkTreeUnavailable === 'true' ||
        section?.dataset.tabType !== 'pinned' || section.closest('.space') !== space) return null;
    const liveRows = section.querySelectorAll(`.tab[data-tab-id="${tabId}"]`);
    const savedRows = section.querySelectorAll(`.tab[data-bookmark-id="${bookmarkId}"]`);
    if (liveRows.length !== 1 || liveRows[0] !== row || savedRows.length !== 1 || savedRows[0] !== row) return null;
    const owner = context.spaces.find(item => item.id === context.activeSpaceId);
    if (!owner?.bookmarkFolderId || context.spaces.some(item => item !== owner &&
        (item.id === owner.id || item.bookmarkFolderId === owner.bookmarkFolderId))) return null;
    return { spaceId: owner.id, bookmarkFolderId: owner.bookmarkFolderId };
}

// Keep the existing native-pin membership filtering intact. Derive the exact
// occurrence proof from the lengths removed by those same filters, avoiding
// a second scan of every Space's membership arrays. No storage/browser write.
export function detachNativePinMembership(spaces, tabId, scope) {
    let removed = 0, removedFromSource = 0;
    spaces.forEach(space => {
        const oldSaved = space.spaceBookmarks, oldToday = space.temporaryTabs;
        space.spaceBookmarks = oldSaved.filter(id => id !== tabId);
        space.temporaryTabs = oldToday.filter(id => id !== tabId);
        if (scope) {
            const saved = oldSaved.length - space.spaceBookmarks.length;
            removed += saved + oldToday.length - space.temporaryTabs.length;
            if (space.id === scope.spaceId && space.bookmarkFolderId === scope.bookmarkFolderId)
                removedFromSource += saved;
        }
    });
    return Boolean(scope && removed === 1 && removedFromSource === 1);
}
