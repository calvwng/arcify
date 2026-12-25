import { isVisibleSavedPin } from './saved-pin-visibility.js';

export function createSelectedTabClose({ sendRequest, showStatus, begin = () => {}, end = () => {}, refresh = async () => {} }) {
    let pending = false;
    return (snapshot, selection) => {
        if (!snapshot || snapshot.error) return null;
        const entries = snapshot.entries.filter(e => Number.isSafeInteger(e.tabId) && e.tabId > 0)
            .map(({ tabId, url, bookmarkId, parentId }) => ({ tabId, url, ...(bookmarkId ? { bookmarkId, parentId } : {}) }));
        if (!entries.length) return null;
        return { count: entries.length, async close() {
            if (pending) return;
            if (!selection.validate(snapshot)) { showStatus('The selection changed. Reopen its menu.'); return; }
            pending = true; begin(); selection.clear();
            try {
                const result = await sendRequest({ type: 'closeSelectedTabs', windowId: snapshot.windowId,
                    spaceId: snapshot.spaceId, bookmarkFolderId: snapshot.bookmarkFolderId, entries,
                    ...(snapshot.entries.length === 1 && entries[0].bookmarkId ? { keepPinnedFocus: true } : {}) });
                const valid = typeof result?.success === 'boolean' && typeof result?.uncertain === 'boolean' && Array.isArray(result?.completed) && new Set(result.completed).size === result.completed.length &&
                    result.completed.every(id => entries.some(e => e.tabId === id));
                if (!valid) throw new Error('The close result could not be confirmed. Check the tabs before trying again.');
                showStatus(result.success && result.completed.length === entries.length && !result.uncertain
                    ? `Closed ${entries.length} tab${entries.length === 1 ? '' : 's'}. Saved pins and Favorites are kept.`
                    : `${result.completed.length} of ${entries.length} tabs confirmed closed. ${result.error || ''} ${result.uncertain ? 'The last close result is uncertain. ' : ''}Check the tabs before trying again.`);
            } catch (error) { showStatus(`${error.message} Nothing was retried.`); }
            finally { pending = false; end(); try { await refresh(); } catch { showStatus('Reload the sidebar to check the close result.'); } }
        } };
    };
}

// The minus button acts on its own live pin, not on a multi-selection.
// Freeze the rendered row identity and let the worker recheck the bookmark,
// its binding, and current native tab/Space ownership before changing focus.
export function createPinnedRowClose({ getContext, selectedTabClose, showStatus }) {
    const read = (row, tabId) => {
        const { windowId, activeSpaceId, spaces, blocked } = getContext();
        const space = spaces.find(item => item.id === activeSpaceId);
        if (blocked || !row.isConnected || !Number.isSafeInteger(windowId) || windowId <= 0 ||
            !space?.bookmarkFolderId || !row.closest('[data-tab-type="pinned"]') || !isVisibleSavedPin(row) ||
            row.classList.contains('bookmark-only') ||
            row.closest('#spacesList > .space.active')?.dataset.spaceId !== space.id || !Number.isSafeInteger(tabId) || tabId <= 0 ||
            row.dataset.tabId !== String(tabId) || !row.dataset.bookmarkId || typeof row.dataset.url !== 'string') return null;
        return { windowId, spaceId: space.id, bookmarkFolderId: space.bookmarkFolderId, entries: [{
            tabId, url: row.dataset.url, bookmarkId: row.dataset.bookmarkId,
            parentId: row.parentElement?.closest('.folder')?.dataset.bookmarkId || space.bookmarkFolderId
        }] };
    };
    return async (row, tabId) => {
        const snapshot = read(row, tabId);
        if (!snapshot) { showStatus('This pinned tab changed. Reopen the sidebar before closing it.'); return; }
        const same = current => current && ['windowId','spaceId','bookmarkFolderId'].every(k => current[k] === snapshot[k]) &&
            ['tabId','url','bookmarkId','parentId'].every(k => current.entries[0][k] === snapshot.entries[0][k]);
        const action = selectedTabClose(snapshot, { validate: () => same(read(row, tabId)), clear() {} });
        await action?.close();
    };
}

// Only handle shortcuts delivered to an exact row, never editors or page focus.
// Native browser close shortcuts remain browser-owned.
export function installSelectionCloseKeys(document, actionForRow) {
    document.addEventListener('keydown', event => {
        const row = event.target;
        if (!row?.matches?.('#spacesList .tab') || event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey) return;
        const fallback = !event.ctrlKey && !event.metaKey && event.key === 'Delete';
        if (!fallback) return;
        const action = actionForRow(row);
        if (!action) return;
        event.preventDefault(); event.stopImmediatePropagation(); void action.close();
    }, true);
}

// Unlike an explicit context-menu click, keyboard focus can move without a
// selection gesture (Tab navigation or focus restoration after row removal).
// Never replace a still-visible selection with a different focused row.
export function createSelectionCloseKeyAction({ bookmarkSelection, todaySelection, selectedTabClose, showStatus, isBlocked = () => false }) {
    return row => {
        if (isBlocked()) return null;
        const selection = row.dataset.bookmarkId ? bookmarkSelection : todaySelection;
        const other = selection === bookmarkSelection ? todaySelection : bookmarkSelection;
        if (other.hasSelection() || (selection.hasSelection() && !selection.isSelected(row))) {
            return { close: () => showStatus('Focus a selected row to close the selection, or press Escape to clear it.') };
        }
        const snapshot = selection.freeze(row);
        return selectedTabClose(snapshot, selection);
    };
}
