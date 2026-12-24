import { freezeSavedMoveTree } from './saved-space-move-ui.js';

const MAX_NODES = 10000, MAX_TEXT_LENGTH = 1024 * 1024, MAX_ANCESTORS = 128;
const STALE = 'The saved folder could not be confirmed. Reopen its menu. Nothing was copied.';
const TOO_LARGE = 'This folder is too large to copy at once. Copy a subfolder instead.';
const isFolder = node => node && typeof node.id === 'string' && node.id && (node.url === undefined || node.url === null);
export const isSupportedSavedWebLink = value => {
    if (typeof value !== 'string' || value.length > 16384 || !/^https?:\/\//i.test(value) || /[\s\u0000-\u0020\u007f\\]/.test(value)) return false;
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password;
    } catch { return false; }
};

// CommonMark inline links: escape ASCII punctuation in a literal label;
// use an angle-delimited destination so parentheses remain part of the URL.
// Escape destination entities and delimiter characters without changing its
// saved spelling. Keep each item on one line; blank titles have an explicit
// placeholder, not a fabricated page title.
export function escapeSavedMarkdownLabel(title, fallback = 'Untitled', sizeError = TOO_LARGE) {
    const display = title.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ').trim() || fallback;
    if (display.length > MAX_TEXT_LENGTH) throw new Error(sizeError);
    return display.replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/g, '\\$&');
}

export function formatSavedMarkdownLink(title, url, sizeError = TOO_LARGE) {
    const label = escapeSavedMarkdownLabel(title, 'Untitled', sizeError);
    const destination = url.replace(/[&<>]/g, '\\$&');
    return `- [${label}](<${destination}>)`;
}

// Input is an already normalized exact bookmark subtree, not the DOM, live
// tab URLs, or split recipes. Reversal is per parent, as the sidebar renders.
export function collectSavedFolderLinks(tree, inverted, format = 'urls') {
    if (format !== 'urls' && format !== 'markdown') throw new Error(STALE);
    const lines = [], pending = [tree];
    let nodes = 0, length = 0, skipped = 0;
    while (pending.length) {
        const node = pending.pop();
        if (++nodes > MAX_NODES) throw new Error(TOO_LARGE);
        if (node.url !== null) {
            if (!isSupportedSavedWebLink(node.url)) { skipped++; continue; }
            const line = format === 'markdown' ? formatSavedMarkdownLink(node.title, node.url) : node.url;
            length += line.length + (lines.length ? 1 : 0);
            if (length > MAX_TEXT_LENGTH) throw new Error(TOO_LARGE);
            lines.push(line); // Preserve repeats and exact saved spelling.
        } else {
            if (pending.length + node.children.length + nodes > MAX_NODES) throw new Error(TOO_LARGE);
            // Stack is LIFO. Canonical parent order, optionally reversed, is
            // the same displayed order the saved sidebar uses at every level.
            for (const child of inverted ? node.children : [...node.children].reverse()) pending.push(child);
        }
    }
    return { text: lines.join('\n'), count: lines.length, skipped };
}

export function isSavedFolderCopyForeground(document) {
    return document.visibilityState === 'visible' && !document.hidden && document.hasFocus?.() === true;
}

// Keep the observed fence through every asynchronous native read and the
// final pre-clipboard check. Changes are conservative, not guessed by URLs.
export function observeSavedFolderCopy({ bookmarks, storage, document, includeSpaceIdentity = false }) {
    let invalidated = false;
    const cleanups = [];
    const invalidate = () => { invalidated = true; };
    const stop = () => { for (const cleanup of cleanups.splice(0)) try { cleanup(); } catch { /* Keep remaining cleanup going. */ } };
    const native = (event, callback) => {
        if (typeof event?.addListener !== 'function' || typeof event?.removeListener !== 'function') throw new Error(STALE);
        // Register cleanup first in case the native registration throws.
        cleanups.push(() => event.removeListener(callback));
        event.addListener(callback);
    };
    const listen = (target, type, callback) => {
        target.addEventListener(type, callback);
        cleanups.push(() => target.removeEventListener(type, callback));
    };
    try {
        for (const event of [bookmarks.onCreated, bookmarks.onRemoved, bookmarks.onMoved, bookmarks.onChanged, bookmarks.onChildrenReordered]) native(event, invalidate);
        native(storage.onChanged, (changes, area) => {
            if (area === 'sync' && Object.hasOwn(changes || {}, 'invertTabOrder')
                || includeSpaceIdentity && (area === 'local' && Object.hasOwn(changes || {}, 'spaces')
                    || area === 'session' && Object.hasOwn(changes || {}, 'activeSpaces'))) invalidate();
        });
        listen(document, 'visibilitychange', () => { if (document.visibilityState !== 'visible') invalidate(); });
        listen(document.defaultView, 'blur', invalidate);
        listen(document.defaultView, 'pagehide', invalidate);
    } catch (error) { stop(); throw error; }
    return { valid: () => !invalidated, stop };
}

// Walk only the exact folder's ancestors. Never search another Space for a
// matching URL or title; the selected Space root must still be unique under Arcify.
export async function verifySavedFolderOwner(snapshot, entry, { readBookmarks, readRoots }) {
    const roots = await readRoots();
    if (!Array.isArray(roots)) throw new Error(STALE);
    const exact = roots.filter(node => isFolder(node) && node.title === 'Arcify');
    if (exact.length !== 1) throw new Error(STALE);
    const seen = new Set([entry.bookmarkId]);
    let id = entry.parentId;
    for (let depth = 0; depth < MAX_ANCESTORS; depth++) {
        if (typeof id !== 'string' || !id || seen.has(id) || id === exact[0].id) throw new Error(STALE);
        seen.add(id);
        const nodes = await readBookmarks([id]);
        if (!Array.isArray(nodes) || nodes.length !== 1 || !isFolder(nodes[0]) || nodes[0].id !== id) throw new Error(STALE);
        const parent = nodes[0].parentId;
        if (id === snapshot.bookmarkFolderId) {
            if (parent !== exact[0].id) throw new Error(STALE);
            return;
        }
        id = parent;
    }
    throw new Error(STALE);
}

// One in-flight local clipboard request per sidebar, shared by folder and
// Space copy commands. A competing gesture does not queue or replay.
export function createSavedCopyLock() {
    let held = false;
    return { acquire() {
        if (held) return null;
        held = true; let released = false;
        return () => { if (!released) { released = true; held = false; } };
    } };
}

export function createSavedFolderCopyAction({ readTree, readBookmarks, readRoots, readInverted, observe,
    foreground, normalContext, copyLock = createSavedCopyLock(), copy = text => navigator.clipboard.writeText(text), showStatus = () => {} }) {
    return (snapshot, format = 'urls') => {
        if (format !== 'urls' && format !== 'markdown') return null;
        if (!snapshot || snapshot.kind !== 'folder' || snapshot.entries?.length !== 1 || !snapshot.entries[0]?.tree) return null;
        const entry = snapshot.entries[0];
        let consumed = false;
        return async () => {
            if (consumed) return;
            consumed = true;
            const release = copyLock.acquire();
            if (!release) { showStatus('Another saved-link copy is still in progress. Reopen the menu to try again.'); return; }
            let observation;
            try {
                const valid = () => normalContext() && foreground() && snapshot.validate() && (!observation || observation.valid());
                if (!valid()) throw new Error(STALE);
                observation = observe();
                const [nodes, inverted] = await Promise.all([readTree(entry.bookmarkId), readInverted(), verifySavedFolderOwner(snapshot, entry, { readBookmarks, readRoots })]);
                if (!valid() || inverted !== snapshot.inverted || !Array.isArray(nodes) || nodes.length !== 1) throw new Error(STALE);
                const fresh = freezeSavedMoveTree(nodes[0]);
                if (fresh.id !== entry.bookmarkId || fresh.url !== null || JSON.stringify(fresh) !== JSON.stringify(entry.tree)) throw new Error(STALE);
                const result = collectSavedFolderLinks(fresh, inverted, format);
                if (!valid()) throw new Error(STALE);
                if (!result.count) {
                    showStatus(result.skipped ? `No supported web links in this folder. Skipped ${result.skipped} unsupported saved ${result.skipped === 1 ? 'item' : 'items'}.` : 'No saved links in this folder.');
                    return;
                }
                // One local clipboard write, only after the exact saved tree,
                // ancestry, ordering and origin were freshly confirmed.
                try { await copy(result.text); }
                catch { showStatus('Could not confirm the clipboard copy. Nothing was retried.'); return; }
                showStatus(`Copied ${result.count} web ${result.count === 1 ? 'link' : 'links'}${format === 'markdown' ? ' as Markdown' : ''}.` +
                    (result.skipped ? ` Skipped ${result.skipped} unsupported saved ${result.skipped === 1 ? 'item' : 'items'}.` : ''));
            } catch (error) { showStatus(error?.message === TOO_LARGE ? TOO_LARGE : STALE); }
            finally { try { observation?.stop(); } finally { release(); } }
        };
    };
}
