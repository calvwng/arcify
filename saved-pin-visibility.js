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
