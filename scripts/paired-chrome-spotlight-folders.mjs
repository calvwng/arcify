/** Import-safe real paired folder acceptance; only the existing hosted runner launches Chrome. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { clickFreshResult, replaceInputText } from './paired-chrome-ui.mjs';
import { finishBookmarkFixture } from './paired-chrome-bookmark-selection.mjs';
export const SPOTLIGHT_FOLDER_CASE_NAME = 'Spotlight nested folders support fuzzy browse and trusted create rename empty-delete cross-Space move';


// Native windows.update resolves after requesting activation, not necessarily
// after every Linux window's focused bit has converged. The observed red was
// specifically the old + restored window both marked focused immediately after
// one request. Admit only that transitional shape, once, then require the exact
// original focused set AND an observed target-focus event, with no replay.
export const FOLDER_FOCUS_SETTLE_MS = 2000;
const validWindowId = value => Number.isSafeInteger(value) && value > 0;
const equalIds = (a,b) => a.length === b.length && a.every((id,i) => id === b[i]);
function validIds(values) {
    return Array.isArray(values) && values.every(validWindowId) && new Set(values).size === values.length;
}
function validateFocusSample(sample, known, requested) {
    assert(validIds(sample?.focused) && validIds(sample?.windows), 'Malformed native focused-window sample.');
    assert(sample.focused.every(id => sample.windows.includes(id) && known.includes(id)), 'Unknown focused window in fixture cleanup.');
    assert.equal(sample.requestCount, requested === null ? 0 : 1);
    assert.equal(sample.target, requested);
    assert.equal(sample.overflow, false, 'Native focus observation overflow.');
    assert(Array.isArray(sample.events) && sample.events.length <= 64, 'Invalid native focus event receipt.');
    let previous = -Infinity;
    for (const event of sample.events) {
        assert(event && (event.id === -1 || validWindowId(event.id)) && Number.isFinite(event.atMs) && event.atMs >= 0 && event.atMs >= previous,
            'Invalid native focus event receipt.');
        previous = event.atMs;
    }
}

// Pure orchestration; the adapters below use only the real native windows API.
export async function restoreFolderFixtureFocus({ expected, known, read, focusOnce, retain = () => {},
    wait = ms => new Promise(resolve => setTimeout(resolve,ms)), now = () => Date.now(), settleMs = FOLDER_FOCUS_SETTLE_MS }) {
    assert(validIds(expected) && expected.length > 0 && validIds(known) && expected.every(id => known.includes(id)));
    const requested = expected[0];
    const receipt = { expected: [...expected], requestCount: 0, prior: null, first: null, last: null, passiveReads: 0, mode: 'not-settled' };
    try {
        const prior = await read();
        receipt.prior = prior; validateFocusSample(prior, known, null);
        receipt.requestCount++; await focusOnce(requested);
        let sample = await read();
        receipt.first = sample; receipt.last = sample; validateFocusSample(sample, known, requested);
        if (equalIds(sample.focused, expected)) { receipt.mode = 'immediate-exact'; return receipt; }
        // Do not normalize zero, wrong, multiple unknown, or already-focused
        // states. Only the precise two-known-window shape from the original
        // failure can enter the passive convergence branch.
        assert.equal(expected.length, 1, 'Folder cleanup did not have a single expected focus.');
        assert(prior.focused.length === 1 && prior.focused[0] !== requested, 'Pre-restore focused window was ambiguous.');
        const previous = prior.focused[0];
        const dual = values => values.length === 2 && values.includes(previous) && values.includes(requested);
        assert(dual(sample.focused), 'Unexpected focused-window mismatch; no retry.');
        const deadline = now() + settleMs, maxReads = 20;
        // Focus-event timestamps are not a stable way to identify a window
        // switch. WINDOW_ID_NONE records no positively focused Chrome window;
        // never count it as a target event. During the unresolved transition
        // accept at most one trailing sentinel, then require two exact native
        // target-only readbacks without a new sentinel or competing target.
        // This proves sampled restoration, not uninterrupted focus.
        let lastEvents = [], targetSeen = false, trailingNone = 0, exactReadbacks = 0;
        receipt.trailingNoneObserved = 0; receipt.exactReadbacks = 0;
        const inspect = current => {
            validateFocusSample(current, known, requested);
            assert(dual(current.focused) || equalIds(current.focused, expected), 'Unexpected focused set during passive convergence.');
            assert(current.events.length >= lastEvents.length && lastEvents.every((e,i) =>
                current.events[i].id === e.id && current.events[i].atMs === e.atMs), 'Native focus event receipt changed.');
            let newNone = false;
            for (const entry of current.events.slice(lastEvents.length)) {
                assert(entry.id === previous || entry.id === -1 || entry.id === requested, 'Unexpected native focus transition.');
                if (entry.id === requested) targetSeen = true;
                else if (entry.id === -1) {
                    // The native events and focused-bit read are not atomic.
                    // A sample carrying a new sentinel cannot count toward
                    // the final stable exact readbacks, even if bits are exact.
                    assert(exactReadbacks === 0, 'Focus became absent after an exact restored readback.');
                    if (targetSeen) {
                        assert(trailingNone === 0, 'Repeated no-window event after requested target.');
                        receipt.trailingNoneObserved = ++trailingNone;
                    }
                    newNone = true;
                } else assert(!targetSeen, 'Focus moved to another window after the requested target was observed.');
            }
            lastEvents = current.events;
            return equalIds(current.focused, expected) && targetSeen && !newNone;
        };
        inspect(sample);
        const timeoutError = () => new Error('Native focused-window set did not settle to the exact restored target with a focus receipt. Nothing was replayed.');
        while (receipt.passiveReads < maxReads && now() < deadline) {
            await wait(100);
            const remaining = deadline - now();
            if (remaining <= 0) break;
            let timer;
            try {
                // A late read cannot certify a transition beyond the bounded
                // passive interval; no native command is attached to it.
                sample = await Promise.race([read(), new Promise((_resolve, reject) => {
                    timer = setTimeout(() => reject(timeoutError()), remaining);
                })]);
            } finally { clearTimeout(timer); }
            receipt.last = sample; receipt.passiveReads++;
            if (now() > deadline) break;
            if (inspect(sample)) {
                receipt.exactReadbacks = ++exactReadbacks;
                if (exactReadbacks === 2) { receipt.mode = 'observed-exact-convergence'; return receipt; }
            } else if (exactReadbacks) {
                throw new Error('Exact restored focus did not remain exact. Nothing was replayed.');
            }
        }
        throw timeoutError();
    } finally { retain(structuredClone(receipt)); }
}

// These functions are evaluated in the existing disposable extension page.
// Keep the listener around the one actual restore request only.
export function installFolderFocusObservation() {
    const key = '__pairedFolderFocusObservation';
    if (globalThis[key] || !chrome.windows.onFocusChanged?.addListener || !chrome.windows.onFocusChanged.removeListener)
        throw new Error('Native focus observation unavailable or already active.');
    const state = { requestCount: 0, target: null, events: [], overflow: false };
    state.listener = id => {
        if (!state.requestCount) return;
        if (state.events.length >= 64) { state.overflow = true; return; }
        state.events.push({ id, atMs: performance.now() });
    };
    chrome.windows.onFocusChanged.addListener(state.listener);
    globalThis[key] = state;
}
export async function readFolderFocusObservation() {
    const state = globalThis.__pairedFolderFocusObservation;
    if (!state) throw new Error('Missing native focus observation.');
    const windows = await chrome.windows.getAll();
    return { windows: windows.map(w=>w.id), focused: windows.filter(w=>w.focused).map(w=>w.id),
        requestCount: state.requestCount, target: state.target, events: state.events.map(e=>({...e})), overflow: state.overflow };
}
export async function requestFolderFixtureFocus(id) {
    const state = globalThis.__pairedFolderFocusObservation;
    if (!state || state.requestCount || !Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid or repeated fixture focus request.');
    state.requestCount++; state.target = id;
    const result = await chrome.windows.update(id, { focused: true });
    if (result?.id !== id) throw new Error('Native focus request returned a different window.');
}
export function stopFolderFocusObservation() {
    const state = globalThis.__pairedFolderFocusObservation;
    if (!state) throw new Error('Missing native focus observation cleanup.');
    chrome.windows.onFocusChanged.removeListener(state.listener);
    delete globalThis.__pairedFolderFocusObservation;
}

/** Read only visible product DOM; never access or change controller pending state. */
export function readFolderPanel() {
    const panel = document.querySelector('.spotlight-folder-panel');
    if (!panel) return null;
    const rect = panel.getBoundingClientRect();
    return { label: panel.getAttribute('aria-label'), heading: panel.querySelector('h3')?.textContent,
        visible: rect.width > 0 && rect.height > 0 && getComputedStyle(panel).visibility !== 'hidden',
        buttons: [...panel.querySelectorAll('button')].map(button => button.textContent),
        alerts: [...panel.querySelectorAll('[role="alert"]')].map(node => node.textContent) };
}
export function folderBrowseReady(panel, title) {
    return Boolean(panel?.visible && panel.label === `Browse ${title}` &&
        (panel.heading === title || panel.heading?.endsWith(` / ${title}`)) && panel.buttons.includes('Back to search'));
}

// Spotlight may replace every result button as asynchronous providers arrive.
// Observe frames before any input; do not click or retry a retained result handle.
async function findStableFolderBrowse({ title, query, pathSuffixes }) {
    const selector = '[data-testid="spotlight-result"]';
    const matches = () => [...document.querySelectorAll(selector)].filter(el =>
        el.querySelector('.arcify-spotlight-result-title')?.textContent === `Browse ${title}`);
    const candidates = matches(), row = candidates.length === 1 ? candidates[0] : null;
    if (!row) return false;
    const measure = (candidate = row) => {
        const current = matches();
        if (document.visibilityState !== 'visible' || !document.hasFocus() || !candidate.isConnected
            || current.length !== 1 || current[0] !== candidate || candidate.tagName !== 'BUTTON' || candidate.disabled
            || !candidate.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || candidate.closest('[inert],[hidden]')
            || candidate.dataset.resultType !== 'bookmark-folder-action'
            || candidate.querySelector('.arcify-spotlight-result-action')?.textContent !== 'Browse folder'
            || document.querySelector('[data-testid="spotlight-input"]')?.value !== query) return null;
        const path = candidate.querySelector('.arcify-spotlight-result-url')?.textContent;
        if (!path || !pathSuffixes.some(suffix => path === suffix || path.endsWith(' / ' + suffix))) return null;
        const { left, top, width, height } = candidate.getBoundingClientRect();
        const x = left + width / 2, y = top + height / 2;
        if (width < 1 || height < 1 || ![x,y,width,height].every(Number.isFinite)
            || !candidate.contains(document.elementFromPoint(x,y))) return null;
        return { x, y, width, height, path };
    };
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const first = measure(); if (!first) return false;
    const same = (a,b) => b && Object.keys(a).every(key => a[key] === b[key]);
    for (let i = 0; i < 2; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (!same(first, measure())) return false;
    }
    // Bind this particular DOM node, not just a title. A replacement during
    // dispatch invalidates the receipt. Before any observer or input, a detached
    // old row can separately prove one fresh unique expected candidate.
    const events = [];
    const observe = event => events.push({
        type: event.type, trusted: event.isTrusted, primary: event.button === 0 && event.pointerType === 'mouse'
            && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
            && (event.type !== 'click' || event.detail === 1),
        exact: Boolean(same(first, measure()) && row.contains(event.target)
            && row.contains(document.elementFromPoint(event.clientX, event.clientY)))
    });
    // Several readiness samples can overlap. Only the retained proof may
    // attach listeners, once, outside waitForFunction's polling callback.
    let armed = false;
    return {
        arm: () => {
            if (armed) return { state: 'invalid' };
            if (!same(first, measure())) {
                const current = matches();
                if (row.isConnected || current.length !== 1 || current[0] === row) return { state: 'invalid' };
                const replacement = measure(current[0]);
                if (!replacement) return { state: 'invalid' };
                return { state: 'unarmed-exact-replacement', oldDisconnected: true,
                    oldPath: first.path, replacementPath: replacement.path };
            }
            for (const type of ['pointerdown','click']) document.addEventListener(type, observe, true);
            armed = true;
            return { state: 'armed', x: first.x, y: first.y };
        },
        finish: () => {
            if (armed) for (const type of ['pointerdown','click']) document.removeEventListener(type, observe, true);
            return events;
        }
    };
}
export async function clickFolderBrowseOnce(page, expected, record = async () => {}, { now = Date.now } = {}) {
    const deadline = now() + 10000;
    for (let attempt = 0; attempt < 2; attempt++) {
        const remaining = deadline - now();
        assert(remaining > 0, 'Exact folder row readiness deadline expired before input.');
        const proof = await page.waitForFunction(findStableFolderBrowse, { timeout: remaining, polling: 50 }, expected);
        let failure, events, armed, mouseClickAttempts = 0;
        try {
            armed = await proof.evaluate(p => p.arm());
            assert(armed?.state === 'armed' || armed?.state === 'unarmed-exact-replacement',
                'Exact folder row changed before the single pointer action.');
            if (armed.state === 'armed') {
                assert(now() < deadline, 'Exact folder row readiness deadline expired before input.');
                mouseClickAttempts++;
                await page.mouse.click(armed.x, armed.y);
            }
        } catch (error) { failure = error; }
        try { events = await proof.evaluate(p => p.finish()); } catch (error) { failure ||= error; }
        try { await proof.dispose(); } catch (error) { failure ||= error; }
        if (failure) throw failure;
        if (armed.state === 'unarmed-exact-replacement') {
            // No pointer or observer was armed for the old row. Only this
            // affirmative retained/current identity proof grants one new
            // passive stable-row lookup, within the original deadline.
            assert.equal(mouseClickAttempts, 0);
            assert.deepEqual(events, []);
            await record({ phase: armed.state, oldDisconnected: armed.oldDisconnected,
                oldPath: armed.oldPath, replacementPath: armed.replacementPath, mouseClickAttempts });
            assert.equal(attempt, 0, 'Exact folder row replaced twice before input.');
            continue;
        }
        assert.deepEqual(events, ['pointerdown','click'].map(type => ({ type, trusted: true, primary: true, exact: true })),
            'One genuine primary pointer activation must reach the same unique folder result.');
        return events;
    }
    throw new Error('Exact folder row readiness ended without input.');
}

export function assertOwnedEmptySpace(space, rootId, closedHelperId) {
    assert.equal(space.bookmarkFolderId, rootId, 'Cleanup requires exact fixture Space root.');
    assert([...space.spaceBookmarks, ...space.temporaryTabs].every(id => id === closedHelperId),
        'Cleanup refuses Space deletion with unowned tab membership.');
}

export function assertOwnedFolderTree(nodes, ownedIds) {
    const allowed = new Set(ownedIds);
    for (const node of nodes) {
        assert(allowed.has(node.id), `Refuse cleanup of unowned bookmark ${node.id}`);
        assert(!node.url, 'This fixture owns folders only, never bookmark leaves.');
        assertOwnedFolderTree(node.children || [], ownedIds);
    }
}

export async function exerciseSpotlightFolders({ apiPage, newTabPage, ui, screenshot, snapshot, poll, fixture, spotlightId, search, record = async () => {} }) {
    const nonce = randomBytes(8).toString('hex'), owned = [], roots = [], windowId = fixture.windowA;
    const initial = await snapshot(windowId);
    const before = await apiPage.evaluate(async () => ({ sync: await chrome.storage.sync.get('syncTabGroups'), tabs: await chrome.tabs.query({}), windows: await chrome.windows.getAll(), active: await chrome.storage.session.get('activeSpaces') }));
    const evidence = { nonce, checkpoints: [], scope: 'Real new-tab UI; no overlay or native restart claim.' };
    let helper, primaryError;
    const local = async message => {
        const reply = await apiPage.evaluate(message => chrome.runtime.sendMessage({ type: 'spaceStore', ...message }), message);
        assert.equal(reply?.success, true, JSON.stringify(reply)); return reply;
    };
    const checkpoint = async phase => {
        const state = await apiPage.evaluate(async () => ({ tree: await chrome.bookmarks.getTree(), tabs: await chrome.tabs.query({}) }));
        evidence.checkpoints.push({ phase, ...state, panel: helper && !helper.page.isClosed() ? await helper.page.evaluate(readFolderPanel) : null, screenshot: helper && !helper.page.isClosed() ? await screenshot(helper.page, `folders-${phase}`, true, { fullPage: false }) : null });
        await record(evidence);
    };
    const option = async value => {
        await ui(apiPage, 'Set isolated folder fixture native group sync', async () => { await apiPage.waitForSelector('#syncTabGroups:not([disabled])'); if (await apiPage.$eval('#syncTabGroups', node => node.checked) !== value) await apiPage.click('label.toggle-label[for="syncTabGroups"]'); });
        await poll(() => apiPage.evaluate(() => chrome.storage.sync.get('syncTabGroups')), state => Boolean(state.syncTabGroups) === value, 'folder group sync setting');
    };
    const children = id => apiPage.evaluate(id => chrome.bookmarks.getChildren(id), id);
    const node = id => apiPage.evaluate(async id => { try { return (await chrome.bookmarks.get(id))[0]; } catch { return null; } }, id);
    const create = async (parentId, title) => { const item = await apiPage.evaluate(fields => chrome.bookmarks.create(fields), { parentId, title }); owned.push(item.id); return item; };
    const button = async label => {
        await helper.page.waitForFunction(label => [...document.querySelectorAll('.spotlight-folder-panel button')].some(b => b.textContent === label && !b.disabled), {}, label);
        await ui(helper.page, label, () => clickFreshResult(async () => {
            const handle = await helper.page.evaluateHandle(label => [...document.querySelectorAll('.spotlight-folder-panel button')].find(b => b.textContent === label && !b.disabled), label);
            assert(handle.asElement(), `Missing folder control ${label}`); return handle.asElement();
        }));
    };
    const waitBrowse = title => poll(() => helper.page.evaluate(readFolderPanel), panel => folderBrowseReady(panel, title), `exact folder browse panel ${title}`);
    const browse = async (title, pathSuffixes, query = `open ${title}`) => {
        await search(helper.page, query);
        const input = await ui(helper.page, `Browse exact folder ${title}`, () =>
            clickFolderBrowseOnce(helper.page, { title, pathSuffixes, query },
                observation => { (evidence.browseReadiness ||= []).push({ title, ...observation }); }));
        (evidence.browseInputs ||= []).push({ title, input });
        await waitBrowse(title);
    };
    const saveName = async title => {
        await helper.page.waitForSelector('input[aria-label="Folder name"]', { visible: true });
        await ui(helper.page, `Enter folder name ${title}`, async () => { const input = await helper.page.$('input[aria-label="Folder name"]'); try { await replaceInputText(helper.page, input, title); } finally { await input.dispose(); } });
        await button('Save');
    };
    try {
        await option(false);
        const root = await apiPage.evaluate(async () => { const roots = (await chrome.bookmarks.search({ title: 'Arcify' })).filter(n => !n.url); if (roots.length !== 1) throw new Error('Require exact unique Arcify root'); return roots[0]; });
        for (const label of ['Source', 'Destination']) { const item = await create(root.id, `Folder ${label} ${nonce}`); roots.push(item.id); }
        const discovered = await local({ action: 'get' });
        const spaces = roots.map(id => { const found = discovered.spaces.filter(s => s.bookmarkFolderId === id); assert.equal(found.length, 1); return found[0]; });
        await local({ action: 'activate', windowId, spaceId: spaces[0].id });
        const parent = await create(roots[0], `Projects ${nonce}`), nested = await create(parent.id, `Areas ${nonce}`);
        helper = await newTabPage(`chrome-extension://${spotlightId}/newtab.html`, windowId);
        const folderPath = location => [root.title, `Folder ${location} ${nonce}`, parent.title, nested.title].join(' / ');
        await browse(nested.title, [folderPath('Source')], `open Ares ${nonce}`);
        assert.match(await helper.page.$eval('.spotlight-folder-panel h3', el => el.textContent), new RegExp(`Projects ${nonce} / Areas ${nonce}$`));
        assert.equal((await apiPage.evaluate(() => chrome.tabs.query({}))).length, before.tabs.length + 1, 'Browsing must not bulk-open child tabs.');
        await checkpoint('fuzzy-nested-browse');
        await button('↑ Parent folder');
        await waitBrowse(parent.title);
        await button('Create subfolder…');
        const childTitle = `Created ${nonce}`;
        await saveName(childTitle);
        const created = await poll(() => children(parent.id), nodes => nodes.some(n => n.title === childTitle), 'created folder native read-back');
        const matching = created.filter(n => n.title === childTitle); assert.equal(matching.length, 1); owned.push(matching[0].id);
        const createdId = matching[0].id;
        await button(`▸ ${childTitle}`);
        // The old parent's Rename remains present during async child lookup.
        // Require the child identity before any management input, never retry a sent click.
        await waitBrowse(childTitle);
        await button('Rename folder…');
        const renamed = `Renamed ${nonce}`; await saveName(renamed);
        await poll(() => node(createdId), n => n?.title === renamed, 'rename preserves exact bookmark identity');
        await waitBrowse(renamed);
        await checkpoint('create-rename');
        await button('Delete empty folder…');
        await helper.page.waitForFunction(() => document.querySelector('.spotlight-folder-panel h3')?.textContent.startsWith('Delete empty folder “'));
        assert.equal(await helper.page.evaluate(() => document.activeElement?.textContent), 'Cancel', 'Deletion must focus Cancel.');
        await button('Cancel');
        await waitBrowse(renamed);
        assert(await node(createdId), 'Cancel must preserve exact folder.');
        await button('Delete empty folder…'); await button('Delete empty folder');
        await poll(() => node(createdId), n => n === null, 'confirmed empty folder deletion');
        await waitBrowse(parent.title);
        await checkpoint('cancel-then-confirm-delete');
        await button('Move folder to another Space…');
        await helper.page.waitForSelector('select[aria-label="Destination Space"]', { visible: true });
        const targetValue = await helper.page.$eval('select[aria-label="Destination Space"]', (select, id) => [...select.options].find(o => o.textContent.endsWith(`(${id})`))?.value, spaces[1].id);
        assert(targetValue, 'Exact destination Space must be available');
        await ui(helper.page, 'Choose exact destination Space', async () => {
            const select = await helper.page.$('select[aria-label="Destination Space"]');
            try { await select.focus(); await select.press('Home'); const count = await select.evaluate(el => el.options.length); for (let i = 0; i < count && await select.evaluate(el => el.value) !== targetValue; i++) await select.press('ArrowDown'); await select.press('Enter'); } finally { await select.dispose(); }
        });
        assert.equal(await helper.page.$eval('select[aria-label="Destination Space"]', el => el.value), targetValue);
        await button('Move folder');
        await poll(() => node(parent.id), n => n?.parentId === roots[1], 'journaled cross-Space folder move');
        assert.equal((await node(nested.id)).parentId, parent.id, 'Nested child identity and parent preserved across Space move.');
        await waitBrowse(parent.title);
        await checkpoint('cross-space-move');
        await button('Back to search');
        // Search can still display the previous source path. Do not wait for
        // the expected destination path to appear: the opened panel must resolve
        // current native ancestry even when the user clicked the older result.
        await browse(nested.title, [folderPath('Source'), folderPath('Destination')]);
        assert.match(await helper.page.$eval('.spotlight-folder-panel h3', el => el.textContent), new RegExp(`Folder Destination ${nonce} / Projects ${nonce} / Areas ${nonce}$`));
        await button('Back to search');
        await checkpoint('refreshed-destination-path');
    } catch (error) { primaryError = error; evidence.error = { message: error.message, stack: error.stack }; await checkpoint('failure-before-cleanup').catch(captureError => { evidence.failureCaptureError = captureError.message; }); await record(evidence).catch(() => {}); throw error; }
    finally {
        await finishBookmarkFixture([
            async () => { if (helper) await apiPage.evaluate(async id => { if ((await chrome.tabs.query({})).some(t => t.id === id)) await chrome.tabs.remove(id); }, helper.tab.id); },
            () => local({ action: 'activate', windowId, spaceId: initial.activeSpaceId }),
            async () => {
                for (const id of roots) {
                    const tree = await apiPage.evaluate(id => chrome.bookmarks.getSubTree(id), id);
                    assertOwnedFolderTree(tree, owned);
                    const discovered = await local({ action: 'get' });
                    const matches = discovered.spaces.filter(space => space.bookmarkFolderId === id);
                    assert(matches.length <= 1, 'Cleanup refuses ambiguous fixture Space ownership.');
                    if (matches.length) {
                        assertOwnedEmptySpace(matches[0], id, helper?.tab.id);
                        // Use the normal writer so its model and registry are removed too.
                        // Deleting only the bookmark tree leaves empty Spaces in snapshots.
                        await local({ action: 'delete', spaceId: matches[0].id });
                    } else {
                        // Partial setup may have made a root before discovery completed.
                        await apiPage.evaluate(id => chrome.bookmarks.removeTree(id), id);
                    }
                }
                const remaining = await local({ action: 'get' });
                assert.deepEqual(remaining.spaces.map(space => space.id).sort(), initial.spaces.map(space => space.id).sort(),
                    'Cleanup must remove fixture Space models, not merely their bookmark roots.');
            },
            () => option(Boolean(before.sync.syncTabGroups)),
            () => apiPage.evaluate(async original => { if (!Object.hasOwn(original, 'syncTabGroups')) await chrome.storage.sync.remove('syncTabGroups'); }, before.sync),
            async () => {
                for (const t of before.tabs.filter(t => t.active)) await apiPage.evaluate(id => chrome.tabs.update(id, { active: true }), t.id);
                for (const [id, spaceId] of Object.entries(before.active.activeSpaces || {})) await local({ action: 'activate', windowId: Number(id), spaceId });
                const expected = before.windows.filter(w => w.focused).map(w => w.id);
                if (!expected.length) return; // preserve the previous no-focus behavior
                await apiPage.evaluate(installFolderFocusObservation);
                try {
                    await restoreFolderFixtureFocus({ expected, known: before.windows.map(w => w.id),
                        read: () => apiPage.evaluate(readFolderFocusObservation),
                        focusOnce: id => apiPage.evaluate(requestFolderFixtureFocus, id),
                        retain: receipt => { evidence.focusRestore = receipt; } });
                } finally { await apiPage.evaluate(stopFolderFocusObservation); }
            },
            async () => { const after = await apiPage.evaluate(async () => ({ tabs: await chrome.tabs.query({}), windows: await chrome.windows.getAll(), sync: await chrome.storage.sync.get('syncTabGroups'), active: await chrome.storage.session.get('activeSpaces') })); assert.deepEqual(after.tabs.map(t => t.id).sort(), before.tabs.map(t => t.id).sort()); for (const tab of before.tabs) { const kept = after.tabs.find(t => t.id === tab.id); for (const key of ['windowId', 'url', 'pinned', 'active', 'incognito']) assert.equal(kept[key], tab[key], `Cleanup preserves original tab ${key}`); } assert.deepEqual(after.windows.filter(w => w.focused).map(w => w.id), before.windows.filter(w => w.focused).map(w => w.id)); assert.deepEqual(after.sync, before.sync); assert.deepEqual(after.active, before.active); for (const id of owned) assert.equal(await node(id), null); await checkpoint('cleanup-verified'); }
        ], primaryError, cleanup => record({ ...evidence, cleanup }));
    }
}
