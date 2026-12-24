import { freezeSavedMoveTree } from './saved-space-move-ui.js';
import { createSavedCopyLock, escapeSavedMarkdownLabel, formatSavedMarkdownLink, isSupportedSavedWebLink } from './saved-folder-copy.js';

const STALE = 'The saved Space could not be confirmed. Reopen its menu. Nothing was copied.';
const TOO_LARGE = 'This Space is too large to copy at once. Copy a saved subfolder instead.';
const MAX_NODES = 10000, MAX_TEXT_LENGTH = 1024 * 1024, MAX_DEPTH = 32;
const validId = value => typeof value === 'string' && value.length > 0;

function uniqueSpace(spaces, id, folderId) {
    if (!Array.isArray(spaces) || !validId(id) || !validId(folderId)) return null;
    const matches = spaces.filter(space => space && (space.id === id || space.bookmarkFolderId === folderId));
    const space = matches.length === 1 ? matches[0] : null;
    return space?.id === id && space.bookmarkFolderId === folderId && typeof space.name === 'string' && space.name.trim() ? space : null;
}
function descriptor(context, spaceId) {
    if (!context || !Number.isInteger(context.windowId) || !validId(context.activeSpaceId) || context.pendingActiveSpaceId || !Array.isArray(context.spaces)) return null;
    const matches = context.spaces.filter(space => space?.id === spaceId);
    const space = matches.length === 1 ? uniqueSpace(context.spaces, spaceId, matches[0].bookmarkFolderId) : null;
    if (!space) return null;
    return Object.freeze({ windowId: context.windowId, activeSpaceId: context.activeSpaceId, spaceId, folderId: space.bookmarkFolderId, name: space.name });
}
const sameDescriptor = (a, b) => !!a && !!b && ['windowId', 'activeSpaceId', 'spaceId', 'folderId', 'name'].every(key => a[key] === b[key]);

// A title-bearing outline of the exact native saved bookmark tree only. No
// live tabs, Favorite bindings or Split marker recipes. Empty folders remain
// visible; this is readable Markdown, not a restorable Space/profile format.
export function collectSavedSpaceMarkdown(tree, inverted) {
    if (!tree || tree.url !== null || typeof inverted !== 'boolean') throw new Error(STALE);
    const lines = [], pending = [];
    let nodes = 1, length = 0, links = 0, folders = 0, skipped = 0;
    function line(value) {
        length += value.length + (lines.length ? 1 : 0);
        if (length > MAX_TEXT_LENGTH) throw new Error(TOO_LARGE);
        lines.push(value);
    }
    function pushChildren(node, depth) {
        if (pending.length + node.children.length + nodes > MAX_NODES) throw new Error(TOO_LARGE);
        for (const child of inverted ? node.children : [...node.children].reverse()) pending.push({ node: child, depth });
    }
    line('# ' + escapeSavedMarkdownLabel(tree.title, 'Untitled Space', TOO_LARGE));
    line(''); pushChildren(tree, 0);
    while (pending.length) {
        const { node, depth } = pending.pop();
        if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new Error(TOO_LARGE);
        const indent = '  '.repeat(depth);
        if (node.url !== null) {
            if (!isSupportedSavedWebLink(node.url)) { skipped++; continue; }
            line(indent + formatSavedMarkdownLink(node.title, node.url, TOO_LARGE)); links++;
        } else {
            line(indent + '- ' + escapeSavedMarkdownLabel(node.title, 'Untitled folder', TOO_LARGE)); folders++;
            pushChildren(node, depth + 1);
        }
    }
    return { text: links || folders ? lines.join('\n') : '', links, folders, skipped };
}

export function createSavedSpaceCopyAction({ getContext, readStoredSpaces, readRoots, readTree, readInverted, observe,
    foreground, normalContext, ready = () => true, copyLock = createSavedCopyLock(),
    copy = text => navigator.clipboard.writeText(text), showStatus = () => {} }) {
    return (spaceId, originCurrent = () => true) => {
        const snapshot = descriptor(getContext(), spaceId);
        // A header right-click or keyboard invocation focuses its inline name
        // editor until the menu takes focus. Capture identity here, but require
        // full readiness at the explicit command and every pre-write check.
        if (!snapshot || !normalContext()) return null;
        let consumed = false;
        return async () => {
            if (consumed) return;
            consumed = true;
            let observation;
            const valid = () => normalContext() && ready() && foreground() && originCurrent()
                && sameDescriptor(snapshot, descriptor(getContext(), spaceId)) && (!observation || observation.valid());
            if (!valid()) { showStatus(STALE); return; }
            const release = copyLock.acquire();
            if (!release) { showStatus('Another saved-link copy is still in progress. Reopen the menu to try again.'); return; }
            try {
                observation = observe();
                // Only explicit copy reads the target Space's saved tree. Read
                // current stored metadata and exact unique Arcify root too.
                const readExact = async () => {
                    const nodes = await readTree(snapshot.folderId);
                    if (!valid()) throw new Error(STALE);
                    // Read metadata and ownership after the subtree, not a
                    // potentially earlier parallel identity snapshot.
                    const [spaces, roots, inverted] = await Promise.all([readStoredSpaces(), readRoots(), readInverted()]);
                    if (!valid() || uniqueSpace(spaces, snapshot.spaceId, snapshot.folderId)?.name !== snapshot.name
                        || !Array.isArray(roots) || !Array.isArray(nodes) || nodes.length !== 1 || typeof inverted !== 'boolean') throw new Error(STALE);
                    const exact = roots.filter(root => root && validId(root.id) && (root.url === undefined || root.url === null) && root.title === 'Arcify');
                    if (exact.length !== 1) throw new Error(STALE);
                    const tree = freezeSavedMoveTree(nodes[0]);
                    if (tree.id !== snapshot.folderId || tree.parentId !== exact[0].id || tree.url !== null || tree.title !== snapshot.name) throw new Error(STALE);
                    return { rootId: exact[0].id, tree, inverted };
                };
                const first = await readExact();
                const result = collectSavedSpaceMarkdown(first.tree, first.inverted);
                // The menu did not preview a tree. Bind the gesture to its
                // exact current snapshot, then confirm it again before copy.
                const last = await readExact();
                if (!valid() || last.rootId !== first.rootId || last.inverted !== first.inverted
                    || JSON.stringify(last.tree) !== JSON.stringify(first.tree)) throw new Error(STALE);
                if (!result.links && !result.folders) {
                    showStatus(result.skipped ? `No supported saved links or folders in this Space. Skipped ${result.skipped} unsupported saved ${result.skipped === 1 ? 'item' : 'items'}.` : 'No saved links or folders in this Space.');
                    return;
                }
                try { await copy(result.text); }
                catch { showStatus('Could not confirm the clipboard copy. Nothing was retried.'); return; }
                showStatus(`Copied ${result.links} saved web ${result.links === 1 ? 'link' : 'links'} and ${result.folders} ${result.folders === 1 ? 'folder' : 'folders'} as Markdown.`
                    + (result.skipped ? ` Skipped ${result.skipped} unsupported saved ${result.skipped === 1 ? 'item' : 'items'}.` : ''));
            } catch (error) { showStatus(error?.message === TOO_LARGE ? TOO_LARGE : STALE); }
            finally { try { observation?.stop(); } finally { release(); } }
        };
    };
}
