import { canUseSavedPinAddress } from './pinned-return-url.js';

// One cancellable editor for exact live-tab aliases and saved Space bookmarks.
// Values are always text/input values, never HTML. Opening/cancelling writes nothing.
export function requestTabEdit(document, { action, value = '', saved = false, signal }) {
    if (signal?.aborted || document.getElementById('tabEditDialog')) return Promise.resolve(null);
    const previousFocus = document.activeElement;
    const overlay = document.createElement('div'); overlay.id = 'tabEditDialog'; overlay.className = 'today-folder-dialog';
    const form = document.createElement('form'); form.setAttribute('role', 'dialog'); form.setAttribute('aria-modal', 'true'); form.setAttribute('aria-labelledby', 'tabEditHeading'); form.setAttribute('aria-describedby', 'tabEditDescription');
    const heading = document.createElement('h2'); heading.id = 'tabEditHeading'; heading.textContent = action === 'editUrl' ? 'Edit pinned URL' : saved ? 'Rename pin' : 'Rename tab';
    const description = document.createElement('p'); description.id = 'tabEditDescription'; description.textContent = action === 'editUrl'
        ? 'Changes the saved URL for future opens and Back to Pinned URL. Your open tab stays on its current page.'
        : saved ? 'Changes this saved pin’s name in this Space.' : 'Sets an Arcify tab name. Leave blank to use the page title.';
    const label = document.createElement('label'); label.htmlFor = 'tabEditValue'; label.textContent = action === 'editUrl' ? 'Saved URL' : 'Name';
    const input = document.createElement('input'); input.id = 'tabEditValue'; input.type = 'text'; input.value = value; input.autocomplete = 'off'; input.maxLength = action === 'editUrl' ? 16384 : 256;
    input.spellcheck = false;
    const buttons = document.createElement('div'); buttons.className = 'today-folder-buttons';
    const cancel = document.createElement('button'); cancel.id = 'tabEditCancel'; cancel.type = 'button'; cancel.textContent = 'Cancel';
    const save = document.createElement('button'); save.id = 'tabEditSave'; save.type = 'submit'; save.textContent = 'Save';
    const valid = () => input.value.length <= input.maxLength && (!(saved || action === 'editUrl') || Boolean(input.value.trim()));
    save.disabled = !valid(); buttons.append(cancel, save); form.append(heading, description, label, input, buttons); overlay.append(form); document.body.append(overlay);
    return new Promise(resolve => {
        let settled = false;
        const finish = result => {
            if (settled) return; settled = true; signal?.removeEventListener('abort', abort);
            const ownedFocus = overlay.contains(document.activeElement) || document.activeElement === document.body;
            overlay.remove();
            if (ownedFocus && previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
            resolve(result);
        };
        const abort = () => finish(null);
        signal?.addEventListener('abort', abort, { once: true });
        input.addEventListener('input', () => { save.disabled = !valid(); });
        form.addEventListener('submit', event => { event.preventDefault(); if (valid()) finish(input.value); });
        cancel.addEventListener('click', () => finish(null));
        overlay.addEventListener('click', event => { if (event.target === overlay) finish(null); });
        overlay.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(null); }
            if (event.key === 'Tab') {
                const controls = [input, cancel, ...(!save.disabled ? [save] : [])];
                const index = controls.indexOf(document.activeElement);
                event.preventDefault(); controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
            }
        });
        input.focus(); input.select?.();
    });
}

// A cancelled, read-only description may finish much later. Release its
// sidebar gate immediately so the next menu action isn't absorbed. The
// underlying read is not repeated and any late failure remains handled.
function readWhileEditing(signal, read) {
    if (signal.aborted) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
        const cancel = () => resolve(null);
        const detach = () => signal.removeEventListener('abort', cancel);
        signal.addEventListener('abort', cancel, { once: true });
        read().then(result => { detach(); resolve(result); }, error => { detach(); reject(error); });
    });
}

export function createTabMenuActions({ document, getContext, sendRequest, showStatus, begin = () => {}, end = () => {}, refresh = async () => {}, copy = text => navigator.clipboard.writeText(text) }) {
    let pending = false, editController = null;
    function actionsFor(target, { selectionCount = 1, muted = false, validate = () => true, copySavedUrlExpected = null, savedAddress = null } = {}) {
        // A menu's displayed divergence is only a witness, never a fallback
        // clipboard value. The worker must confirm both exact addresses.
        const expectedSavedCopy = selectionCount === 1 && target.bookmarkId && Number.isSafeInteger(target.tabId) && target.tabId > 0 &&
            canUseSavedPinAddress(copySavedUrlExpected?.currentUrl, copySavedUrlExpected?.savedUrl)
            ? Object.freeze({ currentUrl: copySavedUrlExpected.currentUrl, savedUrl: copySavedUrlExpected.savedUrl }) : null;
        const expectedOpen = selectionCount === 1 && target.bookmarkId && Number.isSafeInteger(target.tabId) && target.tabId > 0 &&
            canUseSavedPinAddress(savedAddress?.currentUrl, savedAddress?.savedUrl)
            ? Object.freeze({ currentUrl: savedAddress.currentUrl, savedUrl: savedAddress.savedUrl }) : null;
        const execute = async (action, useCurrent = false) => {
            if (pending || selectionCount > 1) return;
            pending = true; begin(); let attempted = false;
            const editor = ['rename', 'editUrl'].includes(action) && !useCurrent ? new AbortController() : null;
            const origin = editor && document.activeElement;
            if (editor) editController = editor;
            const assertContext = () => {
                const context = getContext();
                if (context.windowId !== target.windowId || context.spaceId !== target.spaceId ||
                    ((action === 'copySavedUrl' || action === 'openSavedAddress') && context.pendingActiveSpaceId)) throw new Error('The active Space changed. Reopen the menu.');
            };
            const request = async (verb, extra = {}) => {
                if (verb === 'moveToNewWindow' && !validate()) throw new Error('This selection changed. Reopen its menu before moving.');
                if (verb === 'openSavedAddress' && !validate()) throw new Error('This pin changed. Reopen its menu before opening the saved URL.');
                assertContext();
                const result = await sendRequest(verb === 'moveToNewWindow' ? { type: 'moveTabToNewWindow', ...target } : { type: 'tabMenuAction', ...target, action: verb, ...extra });
                if (!result?.success) throw new Error(result?.error || 'The action could not be confirmed. Check the row before trying again.');
                return result;
            };
            try {
                if (action === 'copyLink') {
                    const result = await request(action); await copy(result.url); showStatus('Link copied.'); return;
                }
                if (action === 'copySavedUrl') {
                    let result;
                    try {
                        if (!expectedSavedCopy || !validate()) throw new Error();
                        result = await request(action, { expected: expectedSavedCopy });
                        assertContext();
                        if (!validate() || result.url !== expectedSavedCopy.savedUrl) throw new Error();
                    } catch {
                        throw new Error('The saved URL could not be confirmed. Reopen its menu before copying.');
                    }
                    try { await copy(result.url); }
                    catch { throw new Error('The saved URL could not be copied to the clipboard.'); }
                    showStatus('Saved URL copied.');
                    return;
                }
                let extra = action === 'openSavedAddress' ? { expected: expectedOpen } : {};
                if (action === 'rename' || action === 'editUrl') {
                    const current = editor ? await readWhileEditing(editor.signal, () => request('describe')) : await request('describe');
                    if (current === null) return;
                    // A lookup can outlive the row or the user's interest in it. Never
                    // open an old editor on a replacement row or steal newer focus.
                    if (editor && (editor.signal.aborted || document.activeElement !== origin || !validate())) return;
                    const value = useCurrent ? current.currentUrl : await requestTabEdit(document, { action, saved: Boolean(target.bookmarkId), value: action === 'rename' ? current.title : current.url, signal: editor?.signal });
                    if (value === null) return;
                    if (useCurrent && !value) throw new Error('This tab has no current URL.');
                    extra = { value, expected: current.expected };
                } else if (action === 'mute') {
                    const current = await request('describe'); extra = { value: !current.muted };
                }
                // Once Save was submitted, later menus cannot cancel or hide its result.
                if (editController === editor) editController = null;
                attempted = true; await request(action, extra);
                showStatus(({ rename: 'Name saved.', editUrl: 'Pinned URL saved. Your open page is unchanged.', mute: extra.value ? 'Tab muted.' : 'Tab unmuted.', moveToNewWindow: 'Tab moved to a new window. Saved bookmarks and Favorites are kept.', duplicate: 'Tab duplicated in this Space.', openSavedAddress: 'Saved URL opened in a new Today tab. The original pinned tab is still open.', removePin: 'Pin removed. Open tabs stay open.' })[action]);
            } catch (error) { if (!editor?.signal.aborted) showStatus(error.message); }
            finally {
                if (editController === editor) editController = null;
                pending = false; end();
                if (attempted) try { await refresh(); } catch { showStatus('The sidebar could not refresh. Reload it before trying again.'); }
            }
        };
        return { selectionCount, muted, copyLink: () => execute('copyLink'), rename: () => execute('rename'),
            ...(expectedOpen ? { openSavedAddress: () => execute('openSavedAddress') } : {}),
            ...(expectedSavedCopy ? { copySavedUrl: () => execute('copySavedUrl') } : {}),
            ...(target.bookmarkId ? { editUrl: () => execute('editUrl'), removePin: () => execute('removePin'), ...(target.tabId ? { useCurrentUrl: () => execute('editUrl', true) } : {}) } : {}),
            ...(target.tabId ? { ...(selectionCount === 1 ? { moveToNewWindow: () => execute('moveToNewWindow') } : {}), mute: () => execute('mute'), ...(!target.bookmarkId ? { duplicate: () => execute('duplicate') } : {}) } : {}) };
    }
    // Cancel only the unsubmitted editor/description, never an in-flight write.
    actionsFor.cancelEdit = () => editController?.abort();
    document.addEventListener('keydown', event => { if (event.key === 'Escape') actionsFor.cancelEdit(); }, true);
    return actionsFor;
}
