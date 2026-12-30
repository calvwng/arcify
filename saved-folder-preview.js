import { createContextMenuSession } from './context-menu-session.js';
import { freezeSavedMoveTree } from './saved-space-move-ui.js';
import { isSupportedSavedWebLink, observeSavedFolderCopy, verifySavedFolderOwner } from './saved-folder-copy.js';

const STALE = 'The saved folder changed or is unavailable. Reopen its menu. No tab was opened.';
const LARGE = 'This folder is too large to search at once. Search a smaller saved folder.';
const MAX_NODES = 10000, MAX_DEPTH = 64, MAX_RESULTS = 100, MAX_TEXT_LENGTH = 4 * 1024 * 1024;
const single = (values, predicate) => { const matches = [...values].filter(predicate); return matches.length === 1 ? matches[0] : null; };
const folderRef = node => Object.freeze({ id: node.id, parentId: node.parentId, title: node.title });
const uniqueSidebarRow = (document, selector, id) => single(document.querySelectorAll('#spacesList ' + selector), row => row.dataset.bookmarkId === id);
function visibleSidebarRow(document, element) {
    if (!element?.isConnected) return false;
    for (let node = element; node && node.id !== 'spacesList'; node = node.parentElement) {
        if (node.hidden || node.classList.contains('hidden') || node.matches('.folder-content.collapsed, .pinned-tabs.collapsed')) return false;
        const style = document.defaultView.getComputedStyle?.(node);
        if (style?.display === 'none' || style?.visibility === 'hidden') return false;
    }
    return !!element.closest('#spacesList');
}


// Exact captured saved tree only. Keep each occurrence and parent path; never
// use a live tab's current URL or collapse same-URL saved links together.
export function collectSavedFolderPreview(tree, inverted) {
    if (!tree || tree.url !== null || typeof inverted !== 'boolean') throw new Error(STALE);
    const entries = [], pending = [{ node: tree, path: [] }]; let nodes = 0, skipped = 0, textLength = 0;
    while (pending.length) {
        const { node, path } = pending.pop();
        if (++nodes > MAX_NODES || path.length > MAX_DEPTH) throw new Error(LARGE);
        if (node.url !== null) {
            if (!isSupportedSavedWebLink(node.url)) { skipped++; continue; }
            textLength += node.title.length + node.url.length + path.reduce((n, folder) => n + folder.title.length, 0);
            if (textLength > MAX_TEXT_LENGTH) throw new Error(LARGE);
            entries.push(Object.freeze({ id: node.id, parentId: node.parentId, title: node.title, url: node.url, path, ordinal: entries.length + 1 }));
            continue;
        }
        if (nodes + pending.length + node.children.length > MAX_NODES) throw new Error(LARGE);
        const nextPath = Object.freeze([...path, folderRef(node)]);
        for (const child of inverted ? node.children : [...node.children].reverse()) pending.push({ node: child, path: nextPath });
    }
    return { entries: Object.freeze(entries), skipped };
}

function titleOf(entry) { return entry.title.trim() || 'Untitled'; }
function pathOf(entry) { return entry.path.map(folder => folder.title.trim() || 'Untitled folder').join(' / '); }
export function filterSavedFolderPreview(entries, query) {
    const terms = String(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter(entry => {
        const haystack = [titleOf(entry), entry.url, pathOf(entry)].join('\n').toLowerCase();
        return terms.every(term => haystack.includes(term));
    });
}

// Register the same strict bookmark/order/lifecycle observation as saved-link
// copy, plus exact Space identity and active-window selection. No private data
// enters logs or a different extension context.
export function observeSavedFolderPreview({ bookmarks, storage, document }) {
    const folderObservation = observeSavedFolderCopy({ bookmarks, storage, document });
    let changed = false;
    const listener = (changes, area) => {
        if (area === 'local' && Object.hasOwn(changes || {}, 'spaces') || area === 'session' && Object.hasOwn(changes || {}, 'activeSpaces')) changed = true;
    };
    try { storage.onChanged.addListener(listener); }
    catch (error) { folderObservation.stop(); try { storage.onChanged.removeListener(listener); } catch {} throw error; }
    return { valid: () => !changed && folderObservation.valid(), stop: () => { try { storage.onChanged.removeListener(listener); } finally { folderObservation.stop(); } } };
}

// Plan all DOM identities before opening any folder, including the actual
// selected row in its current parent (possibly projected in that parent's
// collapsed live-row container). No URL/title matching or synthetic click.
export function planSavedFolderReveal(document, snapshot, entry, origin) {
    if (!origin?.isConnected || !snapshot?.validate() || !entry?.path?.length) return null;
    const space = single(document.querySelectorAll('#spacesList .space[data-space-id]'), row => row.dataset.spaceId === snapshot.spaceId);
    if (!space || !space.classList.contains('active') || space.dataset.bookmarkTreeUnavailable === 'true') return null;
    const pinned = single(space.querySelectorAll('[data-tab-type="pinned"]'), () => true);
    if (!pinned || pinned.classList.contains('collapsed')) return null;
    const root = snapshot.entries[0], path = entry.path;
    if (path[0].id !== root.bookmarkId || path[0].parentId !== root.parentId || path[0].title !== root.title || path.at(-1).id !== entry.parentId) return null;
    const folders = [];
    for (const ref of path) {
        const folder = single(pinned.querySelectorAll('.folder[data-bookmark-id]'), row => row.dataset.bookmarkId === ref.id);
        if (!folder || uniqueSidebarRow(document, '.folder[data-bookmark-id]', ref.id) !== folder || folder.closest('.space') !== space || folder.querySelector(':scope > .folder-header .folder-title')?.textContent !== ref.title
            || (folder.parentElement.closest('.folder')?.dataset.bookmarkId || snapshot.bookmarkFolderId) !== ref.parentId
            || !folder.querySelector(':scope > .folder-content') || !folder.querySelector(':scope > .folder-header .folder-toggle')) return null;
        if (folders.length && folder.parentElement.closest('.folder') !== folders.at(-1)) return null;
        folders.push(folder);
    }
    if (origin.closest('.folder') !== folders[0] || folders[0].querySelector(':scope > .folder-header') !== origin) return null;
    const row = single(pinned.querySelectorAll('.tab[data-bookmark-id]'), row => row.dataset.bookmarkId === entry.id);
    if (!row || uniqueSidebarRow(document, '.tab[data-bookmark-id]', entry.id) !== row || row.closest('.folder') !== folders.at(-1) || row.classList.contains('split-pin') || row.getAttribute('tabindex') !== '0'
        || row.dataset.bookmarkTitle !== entry.title || (row.dataset.pinnedUrl || row.dataset.url) !== entry.url) return null;
    return { folders, row };
}

function matchingStoredSpace(spaces, active, snapshot) {
    if (!Array.isArray(spaces) || active?.[snapshot.windowId] !== snapshot.spaceId) return false;
    const matches = spaces.filter(space => space?.id === snapshot.spaceId || space?.bookmarkFolderId === snapshot.bookmarkFolderId);
    return matches.length === 1 && matches[0].id === snapshot.spaceId && matches[0].bookmarkFolderId === snapshot.bookmarkFolderId;
}

export function createSavedFolderPreviewAction({ document, getContext, readTree, readBookmarks, readRoots, readInverted, readStoredSpaces, readActiveSpaces,
    observe, normalContext, foreground, ready = () => true, openFolder, showStatus = () => {} }) {
    return (snapshot, origin, beginInteraction = () => () => {}) => {
        const root = snapshot?.entries?.[0];
        if (snapshot?.kind !== 'folder' || snapshot.entries.length !== 1 || !root?.tree || !normalContext()) return null;
        let consumed = false;
        return () => {
            if (consumed) return; consumed = true;
            if (!snapshot.validate() || !origin?.isConnected || !foreground() || !ready()) { showStatus(STALE); return; }
            let prepared, observation;
            try { prepared = collectSavedFolderPreview(root.tree, snapshot.inverted); observation = observe(); }
            catch (error) { showStatus(error?.message === LARGE ? LARGE : STALE); return; }
            // Escape clears the sidebar selection before session dismissal.
            // Focus restoration is not action authority; prove the original
            // header independently of that intentional selection invalidation.
            const originalCurrent = () => {
                const context = getContext(), folder = origin.closest('.folder'), space = origin.closest('.space');
                return visibleSidebarRow(document, origin) && foreground() && normalContext() && context?.windowId === snapshot.windowId && context.activeSpaceId === snapshot.spaceId && !context.pendingActiveSpaceId
                    && matchingStoredSpace(context.spaces, { [snapshot.windowId]: context.activeSpaceId }, snapshot)
                    && space?.classList.contains('active') && space.dataset.spaceId === snapshot.spaceId && space.dataset.bookmarkTreeUnavailable !== 'true'
                    && folder?.dataset.bookmarkId === root.bookmarkId && folder.querySelector(':scope > .folder-header') === origin
                    && single(document.querySelectorAll('#spacesList .folder[data-bookmark-id]'), row => row.dataset.bookmarkId === root.bookmarkId) === folder
                    && single(document.querySelectorAll('#spacesList .space[data-space-id]'), row => row.dataset.spaceId === snapshot.spaceId) === space
                    && (folder.parentElement.closest('.folder')?.dataset.bookmarkId || snapshot.bookmarkFolderId) === root.parentId
                    && origin.querySelector('.folder-title')?.textContent === root.title;
            };
            const session = createContextMenuSession(document, { onEscape: () => { if (originalCurrent()) origin.focus(); } });
            session.onClose(() => observation.stop());
            const panel = document.createElement('section'); panel.className = 'space-editor saved-folder-preview';
            panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'false'); panel.setAttribute('aria-label', `Find in saved folder: ${root.title}`);
            const heading = document.createElement('h2'); heading.textContent = `Find in ${root.title || 'saved folder'}`; panel.append(heading);
            const label = document.createElement('label'); label.textContent = 'Find saved title, URL or folder';
            const input = document.createElement('input'); input.type = 'search'; input.maxLength = 512; input.autocomplete = 'off'; input.spellcheck = false;
            label.append(input); panel.append(label);
            const help = document.createElement('p'); help.textContent = 'Choose a result to reveal its saved row. No page opens until you activate that row.'; panel.append(help);
            const status = document.createElement('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); panel.append(status);
            const list = document.createElement('div'); list.className = 'saved-folder-preview-results'; panel.append(list);
            const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Close'; panel.append(cancel);
            let busy = false, interaction = 0, pendingControl = null;
            const valid = () => session.active && panel.isConnected && panel.contains(document.activeElement) && originalCurrent() && snapshot.validate()
                && normalContext() && foreground() && ready() && observation.valid();
            const close = restore => { if (!session.active) return; const ownsFocus = panel.contains(document.activeElement); session.close(); if (restore && ownsFocus && originalCurrent()) origin.focus(); };
            async function reveal(entry, control, event) {
                if (event.isTrusted !== true || !list.contains(control)) return;
                if (busy) { if (control !== pendingControl) interaction++; return; }
                if (!valid()) { if (session.active) status.textContent = STALE; return; }
                const ticket = ++interaction;
                const current = () => interaction === ticket && valid() && list.contains(control);
                busy = true; pendingControl = control; panel.setAttribute('aria-busy', 'true');
                status.textContent = 'Checking the exact saved folder…';
                try {
                    const nodes = await readTree(root.bookmarkId);
                    if (!current() || !Array.isArray(nodes) || nodes.length !== 1) throw new Error(STALE);
                    // Native ownership after the subtree, never inferred from a
                    // title, URL or stale projected row. All reads are read-only.
                    const [spaces, active, inverted] = await Promise.all([readStoredSpaces(), readActiveSpaces(), readInverted(), verifySavedFolderOwner(snapshot, root, { readBookmarks, readRoots })]);
                    if (!current() || inverted !== snapshot.inverted || !matchingStoredSpace(spaces, active, snapshot)
                        || JSON.stringify(freezeSavedMoveTree(nodes[0])) !== JSON.stringify(root.tree)) throw new Error(STALE);
                    const plan = planSavedFolderReveal(document, snapshot, entry, origin);
                    if (!plan || !current()) throw new Error(STALE);
                    // Existing manual expansion only, synchronously, after all
                    // checks. It persists folder visibility, not saved links or
                    // tabs. Never click or activate the selected row.
                    for (const folder of plan.folders) openFolder(folder);
                    if (!plan.row.isConnected || plan.row.closest('.folder') !== plan.folders.at(-1)
                        || plan.row.dataset.bookmarkId !== entry.id || !visibleSidebarRow(document, plan.row)) throw new Error(STALE);
                    session.close(); plan.row.focus();
                    if (document.activeElement === plan.row) plan.row.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
                    else showStatus('Folder revealed, but the saved row could not receive focus. No tab was opened.');
                } catch {
                    if (session.active) { status.textContent = STALE; }
                } finally {
                    busy = false; pendingControl = null; panel.removeAttribute('aria-busy');
                    if (session.active && interaction !== ticket) {
                        // Removing a focused result can strand keyboard focus
                        // on body. Move within this same panel before replacing
                        // rows, then restore the exact still-matching result.
                        const focus = document.activeElement;
                        const focusedId = list.contains(focus) ? focus.dataset.bookmarkId : null;
                        if (focusedId) input.focus();
                        render();
                        if (focusedId && session.active && document.activeElement === input) {
                            const fresh = single(list.querySelectorAll('button[data-bookmark-id]'), row => row.dataset.bookmarkId === focusedId);
                            fresh?.focus();
                        }
                        if (session.active) status.textContent = 'Search or selection changed. Nothing was revealed; choose a result again. ' + status.textContent;
                    }
                }
            }
            function render() {
                if (busy) return;
                list.replaceChildren();
                const matches = filterSavedFolderPreview(prepared.entries, input.value);
                status.textContent = `${matches.length} saved ${matches.length === 1 ? 'link' : 'links'} match.`
                    + (matches.length > MAX_RESULTS ? ` Showing first ${MAX_RESULTS}; narrow your search.` : '')
                    + (prepared.skipped ? ` ${prepared.skipped} unsupported ${prepared.skipped === 1 ? 'item' : 'items'} omitted.` : '');
                for (const entry of matches.slice(0, MAX_RESULTS)) {
                    const control = document.createElement('button'); control.type = 'button'; control.dataset.bookmarkId = entry.id;
                    const title = document.createElement('strong'); title.textContent = titleOf(entry); control.append(title);
                    const path = document.createElement('span'); path.textContent = `${entry.ordinal}. ${pathOf(entry)}`; control.append(path);
                    const url = document.createElement('span'); url.textContent = entry.url; control.append(url);
                    control.setAttribute('aria-label', `Reveal ${titleOf(entry)}, ${pathOf(entry)}, saved link ${entry.ordinal}`);
                    control.addEventListener('click', event => void reveal(entry, control, event)); list.append(control);
                }
            }
            cancel.addEventListener('click', event => { if (event.isTrusted === true) close(true); });
            input.addEventListener('input', () => { interaction++; render(); });
            panel.addEventListener('focusout', event => { if (event.relatedTarget && !panel.contains(event.relatedTarget)) close(false); });
            // A nonmodal search panel closes on Tab beyond its explicit edges,
            // rather than holding keyboard focus in a detached sidebar surface.
            panel.addEventListener('keydown', event => {
                if (event.key === 'Tab' && (event.shiftKey && document.activeElement === input || !event.shiftKey && document.activeElement === cancel)) close(false);
            });
            if (!session.attach(panel)) return;
            session.onClose(beginInteraction()); render(); input.focus();
        };
    };
}
