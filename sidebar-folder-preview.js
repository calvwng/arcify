import { isSplitPinUrl } from './split-pin-identity.js';

const PREVIEW_ITEMS = 3;
const TITLE_LIMIT = 48;
const TITLE_INPUT_LIMIT = 256;

// Only bounded, plain bookmark labels are eligible for this optional hint.
// Never substitute a URL for a missing title or render markup from a bookmark.
export function safeFolderPreviewTitle(value, fallback, url, suppressed = fallback) {
    if (typeof value !== 'string') return fallback;
    const raw = value.slice(0, TITLE_INPUT_LIMIT);
    // Suppress even a known opaque bookmark address embedded in the visible
    // title. Matching a bounded prefix is conservative for very large URLs.
    if (typeof url === 'string' && url.length && raw.includes(url.slice(0, TITLE_LIMIT))) return suppressed;
    const title = raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/gu, ' ').trim();
    if (!title) return fallback;
    // A URI can be opaque and wrapped in punctuation, not just HTTP(S).
    // Require a nonspace character after a generic scheme colon so ordinary
    // titles such as “Topic: follow-up” retain their usual text.
    if (/[a-z][a-z\d+.-]*:\/\/|(?:^|[^\p{L}\p{N}_])[a-z][a-z\d+.-]*:(?=\S)|(?:^|[^\p{L}\p{N}_])(?:www\.|\/\/)|\[[a-f\d:]+(?:%[\w.-]+)?\](?=[:/?#]|$)|\b(?:localhost|[\d.]+\.[\d.]+)(?=[:/?#]|\b)|\b[\p{L}\p{N}.-]+\.[a-z]{2,}(?=[:/?#]|\b)/iu.test(title))
        return suppressed;
    const points = Array.from(title);
    return points.length > TITLE_LIMIT || value.length > TITLE_INPUT_LIMIT
        ? points.slice(0, TITLE_LIMIT - 1).join('') + '…' : title;
}

// The marker check only needs the exact extension host and pathname; a hash
// or query is not an identity assertion. Avoid URL parsing arbitrary large
// ordinary/data URLs or even an oversized marker fragment.
function previewSplitMarker(url, isSplitMarker) {
    if (typeof url !== 'string') return false;
    const prefix = url.slice(0, 128);
    return /^chrome-extension:\/\/[^/?#]{1,64}\/saved-split\.html(?:[?#]|$)/i.test(prefix) && isSplitMarker(prefix);
}

// Called only from the existing bookmark-tree render. Work is bounded to
// three immediate saved rows; nested descendants and live tab projections
// never participate. A saved Split marker represents one saved entry.
export function describeCollapsedFolder(contents, inverted = false, isSplitMarker = isSplitPinUrl) {
    const children = Array.isArray(contents) ? contents : [];
    const count = children.length;
    const labels = [];
    for (let index = 0; index < Math.min(count, PREVIEW_ITEMS); index++) {
        const child = children[inverted ? count - index - 1 : index];
        if (child?.url) labels.push(previewSplitMarker(child.url, isSplitMarker)
            ? 'Saved Split View' : safeFolderPreviewTitle(child.title, 'Untitled bookmark', child.url, 'Saved bookmark'));
        else labels.push(safeFolderPreviewTitle(child?.title, 'Untitled folder', undefined, 'Folder') + ' (folder)');
    }
    if (count > PREVIEW_ITEMS) labels.push(`${count - PREVIEW_ITEMS} more`);
    return `${count} saved item${count === 1 ? '' : 's'}${labels.length ? ': ' + labels.join('; ') : ''}`;
}

// Metadata is owned by the exact rendered folder node, not by DOM placement
// or live tabs; moving or projecting a row does not duplicate the preview.
const previews = new WeakMap();
export function setFolderPreview(folder, { title, contents = [], inverted = false, editing = false, showNativeTooltip = true }) {
    previews.set(folder, { title, summary: describeCollapsedFolder(contents, inverted), editing, showNativeTooltip });
    paintFolderPreview(folder);
}

export function updateFolderPreviewName(folder, title, editing) {
    const state = previews.get(folder);
    if (!state) return;
    state.title = title;
    state.editing = editing;
    paintFolderPreview(folder);
}

export function paintFolderPreview(folder) {
    const state = previews.get(folder);
    if (!state) return;
    const header = folder.querySelector(':scope > .folder-header');
    const button = header.querySelector('.folder-toggle');
    const title = header.querySelector('.folder-title');
    const collapsed = folder.classList.contains('collapsed');
    const name = safeFolderPreviewTitle(state.title, 'Untitled folder', undefined, 'Folder');
    const label = `${collapsed ? 'Expand' : 'Collapse'} folder: ${name}`;
    button.setAttribute('aria-label', label);
    if (collapsed && !state.editing) {
        if (state.showNativeTooltip) {
            title.setAttribute('title', state.summary);
            button.setAttribute('title', state.summary);
        } else {
            title.removeAttribute('title');
            button.removeAttribute('title');
        }
        button.setAttribute('aria-description', state.summary);
    } else {
        title.removeAttribute('title');
        button.setAttribute('title', label);
        button.removeAttribute('aria-description');
    }
}
