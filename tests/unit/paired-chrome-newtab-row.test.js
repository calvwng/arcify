import test from 'node:test';
import assert from 'node:assert/strict';
import { readSourceText } from '../source-text.js';
import { stableFixtureChipPoint, clickFixtureChipOnce, restoreNewTabFixtureSpace, assertTodayNewTabRow, assertRowDraftPreserved, assertOrdinaryRowFallback, cleanupNewTabFixtureSpace, recordNewTabRowEvidence, assertNonemptyDraftSelection, assertFrozenTodayRowOrder } from '../../scripts/paired-chrome-newtab-row.mjs';
const id = 'a'.repeat(32);
const row = () => ({ count: 1, buttons: 1, obsolete: 0, activeSpaceId: 'space', rowSpaceId: 'space', tag: 'BUTTON', text: '+ New Tab',
    visible: true, disabled: false, insideSortable: false, draggable: false, immediatelyAfterHeader: true, immediatelyBeforeList: true,
    inverted: 'false', footerNotices: true, row: { x: 10, y: 100, width: 280, height: 28, bottom: 128 },
    header: { y: 80, bottom: 100 }, list: { y: 128 }, viewport: { width: 300, height: 700 }, todayIds: [], visibleTodayIds: [] });
const expected = { spaceId: 'space', inverted: false, empty: true };
test('native geometry requires one usable unsortable row immediately beneath Today even when empty', () => assertTodayNewTabRow(row(), expected));
for (const [name, change] of [
    ['duplicate ID', s => { s.count = 2; }], ['duplicate control', s => { s.buttons = 2; }], ['old Spotlight control', s => { s.obsolete = 1; }],
    ['inactive Space row', s => { s.rowSpaceId = 'other'; }], ['nonbutton', s => { s.tag = 'DIV'; }], ['disabled', s => { s.disabled = true; }],
    ['inside sortable', s => { s.insideSortable = true; }], ['draggable', s => { s.draggable = true; }],
    ['wrong DOM order', s => { s.immediatelyAfterHeader = false; }], ['tabs before row', s => { s.list.y = 50; }],
    ['row above divider', s => { s.row.y = 10; }], ['offscreen', s => { s.row.bottom = 800; }],
    ['wrong order setting', s => { s.inverted = 'true'; }], ['hidden', s => { s.visible = false; }],
    ['tiny hit target', s => { s.row.height = 2; }], ['nonempty', s => { s.todayIds = [8]; }], ['removed notices', s => { s.footerNotices = false; }]
]) test(`row evidence rejects ${name}`, () => { const state = row(); change(state); assert.throws(() => assertTodayNewTabRow(state, expected)); });
test('frozen inverted representation keeps the New Tab row outside Today items', () => {
    const state = row(); state.inverted = 'true'; state.todayIds = [9, 8];
    assertTodayNewTabRow(state, { spaceId: 'space', inverted: true });
});
const draft = () => ({ url: `chrome-extension://${id}/newtab.html`, timeOrigin: 10,
    tab: { id: 1, windowId: 2, url: 'chrome://newtab/', incognito: false, pinned: false, active: true, status: 'complete' },
    input: { value: 'real draft', start: 2, end: 5, direction: 'forward', focused: true }, documentFocused: true,
    selected: [{ type: 'search-query', title: 'real draft' }] });
test('native row reuse permits deliberate focus transfer while conserving document and full draft', () => {
    const after = draft(); after.documentFocused = false; after.input.focused = false;
    assertRowDraftPreserved(draft(), after, [1, 2], [2, 1], id);
});
for (const [name, change] of [
    ['reload', s => { s.timeOrigin++; }], ['new tab', s => { s.tab.id = 4; }], ['wrong window', s => { s.tab.windowId = 4; }],
    ['cleared draft', s => { s.input.value = ''; }], ['caret lost', s => { s.input.end = 2; }],
    ['selected result lost', s => { s.selected = []; }], ['navigation', s => { s.tab.pendingUrl = 'https://example.test/'; }]
]) test(`draft evidence rejects ${name}`, () => { const after = draft(); change(after); assert.throws(() => assertRowDraftPreserved(draft(), after, [1], [1], id)); });
test('row reuse rejects duplicate tabs even when original draft survives', () => assert.throws(() => assertRowDraftPreserved(draft(), draft(), [1], [1, 2], id)));
const before = () => ({ tabs: [{ id: 1, windowId: 2, url: 'https://example.test/', active: true, pinned: false, incognito: false },
    { id: 3, windowId: 4, url: 'https://elsewhere.test/', active: true, pinned: false, incognito: false }],
    activeSpaces: { 2: 'space', 4: 'other' }, spaces: [{ id: 'space', temporaryTabs: [1], spaceBookmarks: [] }] });
const after = () => { const s = before(); s.tabs[0].active = false; s.tabs.push({ id: 5, windowId: 2, url: 'chrome://newtab/', active: true, pinned: false, incognito: false }); s.spaces[0].temporaryTabs.push(5); return s; };
const context = { windowId: 2, spaceId: 'space' };
test('ordinary fallback proves one canonically owned native alias and preserves current Space', () => {
    assert.deepEqual(assertOrdinaryRowFallback(before(), after(), context), { tabId: 5, windowId: 2, spaceId: 'space', browserUrl: 'chrome://newtab/', owners: ['space'] });
});
for (const [name, change] of [
    ['two new tabs', s => { s.tabs.push({ ...s.tabs[2], id: 6 }); }], ['wrong window', s => { s.tabs[2].windowId = 4; }],
    ['hardcoded helper', s => { s.tabs[2].url = `chrome-extension://${id}/newtab.html`; }], ['changed current Space', s => { s.activeSpaces[2] = 'other'; }],
    ['other-window activation', s => { s.tabs[1].active = false; }], ['removed source', s => { s.tabs.shift(); }],
    ['unassigned fallback', s => { s.spaces[0].temporaryTabs = [1]; }],
    ['wrong owner', s => { s.spaces.push({ id: 'other', temporaryTabs: [5], spaceBookmarks: [] }); }], ['duplicate owner', s => { s.spaces[0].temporaryTabs.push(5); s.spaces.push({ id: 'other', temporaryTabs: [5], spaceBookmarks: [] }); }]
]) test(`fallback evidence rejects ${name}`, () => { const s = after(); change(s); assert.throws(() => assertOrdinaryRowFallback(before(), s, context)); });

test('real row scenarios remain mandatory inside existing full-suite cases and retain security boundaries', () => {
    const runner = readSourceText(new URL('../../scripts/paired-chrome-smoke.mjs', import.meta.url));
    const source = readSourceText(new URL('../../scripts/paired-chrome-newtab-row.mjs', import.meta.url));
    const workflow = readSourceText(new URL('../../.github/workflows/paired-extension-smoke.yml', import.meta.url));
    assert.equal((runner.match(/exerciseNativeNewTabRow\(/g) || []).length, 1);
    const case14 = runner.slice(runner.indexOf('await step(stepNames[14]'), runner.indexOf('await step(stepNames[15]'));
    assert.match(case14, /captureNativeSidebar/); assert.match(case14, /assertSidebarHelperUnchanged/);
    assert.match(case14, /resolveNativeSidebarTarget/); assert.match(case14, /exerciseNativeNewTabRow/);
    assert.match(runner, /await clickUI\(sidebar.page, '#newTabBtn'\)/); assert.doesNotMatch(runner, /#spotlightBtn/);
    assert(runner.includes("await sidebar.page.waitForSelector('.space.active .temporary-tabs > #newTabBtn:not([disabled])')"), 'Case 8 must observe the initialized enabled row before its one real click.');
    for (const label of ['saved-normal', 'saved-inverted', 'empty-saved-inverted', 'empty-saved-normal', 'compact-saved-inverted', 'empty-after-metadata-repaint']) assert(source.includes(`layout('${label}'`));
    assert.match(source, /page\.click\('#newTabBtn', \{ count: 2 \}\)/);
    assert.match(source, /trace\.filter\(event => event.type === 'click'\)\.length, 2/);
    assert.match(source, /tabToSelector\(page, '#newTabBtn'\)/);
    assert.match(source, /page.keyboard.press\('Enter'\)/);
    assert.match(source, /trace.every\(event => event.trusted\)/);
    assert.match(source, /apiPage.click\('#bridgeDisconnect'\)/); assert.match(source, /apiPage.click\('#bridgeSave'\)/);
    assert.match(source, /chrome.runtime.getContexts\(\{ contextTypes: \['TAB'\] \}\)/);
    assert.doesNotMatch(source, /setViewport|dispatchEvent|chrome\.developerPrivate|chrome\.management|setTimeout|puppeteer\.launch/);
    assert(source.includes('A later successful launch cannot add a stale fallback.'));
    for (const path of ['scripts/paired-chrome-newtab-row.mjs', 'tests/unit/paired-chrome-newtab-row.test.js']) assert(workflow.includes(`- '${path}'`));
});

test('native New Tab success waits for both an idle button and cleared launch feedback', () => {
    const source = readSourceText(new URL('../../scripts/paired-chrome-newtab-row.mjs', import.meta.url));
    assert.match(source, /const settled = \(\) => page\.waitForFunction\(\(\) => document\.querySelector\('#newTabBtn'\)\?\.getAttribute\('aria-busy'\) === 'false' &&\s*document\.querySelector\('#spotlightStatus'\)\?\.textContent === ''/);
    assert.doesNotMatch(source, /Spotlight opened\.|Opened a new tab\. Spotlight is unavailable\./);
    assert.equal((source.match(/await settled\(\);/g) || []).length, 4);
});


const cleanupFixture = () => ({ folder: { spaceId: 'fixture', folderId: 'folder-9' },
    spaces: [{ id: 'original', bookmarkFolderId: 'folder-1', spaceBookmarks: [], temporaryTabs: [1] },
        { id: 'fixture', bookmarkFolderId: 'folder-9', spaceBookmarks: [], temporaryTabs: [] }] });
async function runCleanupProbe({ alter = () => {}, deleteError = null, converge = true } = {}) {
    const fixture = cleanupFixture(), calls = [], observations = [];
    alter(fixture); const oldChrome = globalThis.chrome;
    globalThis.chrome = { tabs: { query: async () => [{ id: 1 }] }, runtime: { sendMessage: async message => {
        calls.push(message);
        return message.action === 'get' ? { success: true, spaces: fixture.spaces } : deleteError ? { success: false, error: deleteError } : { success: true };
    } } };
    let result, error, reads = 0;
    try {
        result = await cleanupNewTabFixtureSpace({ folder: fixture.folder,
            apiPage: { evaluate: (callback, argument) => callback(argument) },
            snapshot: async () => ({ spaces: ++reads > 1 && converge ? fixture.spaces.filter(space => space.id !== 'fixture') : fixture.spaces }),
            poll: async (read, accept, label) => {
                assert.match(label, /authoritative removal/);
                for (let attempt = 0; attempt < 3; attempt++) {
                    const state = await read(); observations.push(state);
                    if (accept(state)) return state;
                }
                throw new Error('cleanup never converged');
            } });
    } catch (caught) { error = caught; }
    finally { globalThis.chrome = oldChrome; }
    return { result, error, calls, observations };
}
test('fixture cleanup uses exact canonical deletion once and waits through stale authoritative snapshots', async () => {
    const probe = await runCleanupProbe(); assert.equal(probe.error, undefined);
    assert.deepEqual(probe.calls, [{ type: 'spaceStore', action: 'get' }, { type: 'spaceStore', action: 'delete', spaceId: 'fixture' }]);
    assert.equal(probe.observations.length, 2, 'API completion alone must not release the global isolation gate.');
    assert.deepEqual(probe.result, { spaceId: 'fixture', folderId: 'folder-9', authoritativeSpaceIds: ['original'] });
});
for (const [name, alter] of [
    ['wrong folder', state => { state.spaces[1].bookmarkFolderId = 'other-folder'; }],
    ['missing canonical Space', state => { state.spaces.pop(); }],
    ['duplicate canonical Space', state => { state.spaces.push(structuredClone(state.spaces[1])); }],
    ['live owned tab', state => { state.spaces[1].temporaryTabs.push(1); }]
]) test(`cleanup refuses ${name} before any deletion`, async () => {
    const probe = await runCleanupProbe({ alter }); assert.match(probe.error?.message, /Refusing cleanup/);
    assert.deepEqual(probe.calls, [{ type: 'spaceStore', action: 'get' }]); assert.deepEqual(probe.observations, []);
});
test('cleanup errors and nonconvergence fail without retrying the mutation', async () => {
    for (const options of [{ deleteError: 'delete failed' }, { converge: false }]) {
        const probe = await runCleanupProbe(options); assert(probe.error);
        assert.equal(probe.calls.filter(call => call.action === 'delete').length, 1);
    }
});
test('cleanup input checkpoints retain full New Tab evidence and are kept separately', () => {
    const report = {}, full = { nativePanel: true, layouts: [{ label: 'normal' }], reuse: [{ method: 'double-click' }], fallback: { tabId: 9 } };
    recordNewTabRowEvidence(report, full);
    recordNewTabRowEvidence(report, { phase: 'native-new-tab-input', label: 'Restore initial Space after row proof' });
    assert.deepEqual(report.nativeNewTabRow, full);
    const completed = { ...full, cleanup: { spaceId: 'fixture', authoritativeSpaceIds: ['original'] } };
    recordNewTabRowEvidence(report, completed);
    recordNewTabRowEvidence(report, { phase: 'native-new-tab-input', label: 'later observation' });
    assert.deepEqual(report.nativeNewTabRow, completed);
    assert.equal(report.nativeNewTabRowActions.length, 2);
    completed.layouts.push({ label: 'not recorded' });
    assert.equal(report.nativeNewTabRow.layouts.length, 1, 'Saved evidence must not alias mutable live objects.');
});
test('actual runner retains evidence and keeps strict window-B comparison after authoritative cleanup', () => {
    const runner = readSourceText(new URL('../../scripts/paired-chrome-smoke.mjs', import.meta.url));
    const source = readSourceText(new URL('../../scripts/paired-chrome-newtab-row.mjs', import.meta.url));
    assert.match(runner, /recordNewTabRowEvidence\(report, observation\); await saveReport\(\)/);
    assert.doesNotMatch(runner, /report\.nativeNewTabRow = observation/);
    assert.match(runner, /assert\.deepEqual\(await windowBState\(\), fixture\.windowBBaseline/);
    assert.match(source, /evidence\.cleanup = await cleanupNewTabFixtureSpace\(\{ apiPage, folder, snapshot, poll \}\)/);
    assert.doesNotMatch(source, /chrome\.bookmarks\.removeTree|windowBBaseline/);
    assert.match(source, /if \(errors.length\) evidence.cleanupErrors = errors;\n        try \{ await record\(structuredClone\(evidence\)\)/);
});


test('fallback screenshot readiness requires the exact visible Today row as well as row geometry', () => {
    const state = row(); state.todayIds = [9]; state.visibleTodayIds = [9];
    assertTodayNewTabRow(state, { spaceId: 'space', inverted: false, requiredTabId: 9 });
    for (const [ids, visible] of [[[], []], [[8], [8]], [[9], []], [[9, 9], [9]]]) {
        assert.throws(() => assertTodayNewTabRow({ ...state, todayIds: ids, visibleTodayIds: visible }, { spaceId: 'space', inverted: false, requiredTabId: 9 }));
    }
});
test('reuse evidence cannot call an unchanged collapsed caret a preserved selection', () => {
    assertNonemptyDraftSelection(draft());
    for (const [start, end] of [[9, 9], [-1, 2], [4, 2], [0, 500]]) {
        const state = draft(); state.input.start = start; state.input.end = end;
        assert.throws(() => assertNonemptyDraftSelection(state), /nonempty/);
        assert.throws(() => assertRowDraftPreserved(state, structuredClone(state), [1], [1], id), /nonempty/);
    }
});
test('real selection and fallback rendering readiness precede their measured actions and capture', () => {
    const source = readSourceText(new URL('../../scripts/paired-chrome-newtab-row.mjs', import.meta.url));
    assert.match(source, /field.press\('ArrowLeft'\); await field.press\('ArrowLeft'\)/);
    assert.doesNotMatch(source, /field.press\('Home'\)|setSelectionRange/);
    assert(source.indexOf('assertNonemptyDraftSelection(before);') < source.indexOf('await input(`Activate native New Tab'));
    assert.match(source, /layout\('fallback-complete', folder.spaceId, inverted, false, fallback.tabId\)/);
});

for (const inverted of [false, true]) test(`saved-order toggles cannot change frozen Today order (${inverted})`, () => {
    const state = { inverted: String(inverted), todayIds: [5, 8, 3] };
    assertFrozenTodayRowOrder(state, structuredClone(state), inverted);
    assert.throws(() => assertFrozenTodayRowOrder(state, { ...state, todayIds: [3, 8, 5] }, inverted));
    assert.throws(() => assertFrozenTodayRowOrder(state, { ...state, inverted: String(!inverted) }, inverted));
});


test('row cleanup observes already restored Space without clicking a repainting chip', async () => {
    let inputs = 0, reads = 0;
    const snapshot = async () => { reads++; return { activeSpaceId: 'original' }; };
    const result = await restoreNewTabFixtureSpace({ snapshot, spaceId: 'original',
        select: async () => { inputs++; throw new Error('Node is either not clickable or not an Element'); },
        poll: async (read, accept) => { const state = await read(); assert(accept(state)); return state; } });
    assert.equal(inputs, 0); assert.equal(reads, 2);
    assert.deepEqual(result, { spaceId: 'original', alreadyActive: true, activeSpaceId: 'original' });
});
test('row cleanup selects a different Space once and verifies authoritative restoration', async () => {
    let activeSpaceId = 'fixture', inputs = 0;
    const result = await restoreNewTabFixtureSpace({ snapshot: async () => ({ activeSpaceId }), spaceId: 'original',
        select: async () => { inputs++; activeSpaceId = 'original'; },
        poll: async (read, accept) => { const state = await read(); assert(accept(state)); return state; } });
    assert.equal(inputs, 1); assert.equal(result.alreadyActive, false); assert.equal(result.activeSpaceId, 'original');
});
test('row cleanup never retries uncertain input or hides final authoritative mismatch', async () => {
    let inputs = 0, polled = false;
    await assert.rejects(restoreNewTabFixtureSpace({ snapshot: async () => ({ activeSpaceId: 'fixture' }), spaceId: 'original',
        select: async () => { inputs++; throw new Error('uncertain click'); }, poll: async () => { polled = true; } }), /uncertain click/);
    assert.equal(inputs, 1); assert.equal(polled, false);
    await assert.rejects(restoreNewTabFixtureSpace({ snapshot: async () => ({ activeSpaceId: 'original' }), spaceId: 'original',
        select: async () => assert.fail('no input for already restored Space'),
        poll: async (_read, accept) => { assert.equal(accept({ activeSpaceId: 'other' }), false); throw new Error('restoration changed'); } }), /restoration changed/);
});
test('row cleanup reports which stage failed without weakening native visibility or final removal', () => {
    const source = readSourceText(new URL('../../scripts/paired-chrome-newtab-row.mjs', import.meta.url));
    assert.match(source, /errors.push\(`\$\{label\}: \$\{error.message\}`\)/);
    assert.match(source, /await page.waitForSelector\(selector, \{ visible: true \}\)/);
    assert.match(source, /await input\('Restore initial Space after row proof'/);
    assert.match(source, /evidence.cleanup = await cleanupNewTabFixtureSpace/);
});

// Pure mocked scheduling/receipt tests. Native trusted input is verified separately by the hosted pair.
async function withChipFixture(config, operation) {
    const beforeDocument = globalThis.document, beforeFrame = globalThis.requestAnimationFrame;
    const make = () => ({ dataset: { spaceId: 'fixture' }, isConnected: true, disabled: false, scrollIntoView() {},
        getBoundingClientRect: () => ({ x: 20, y: 10, width: 40, height: 20 }), contains(hit) { return hit === this; },
        closest() { return this; } });
    let chip = make(), hit = chip, frame = 0, listener, input = 0, evalCount = 0, disposed = 0;
    globalThis.document = { querySelectorAll: () => config.duplicate ? [chip, chip] : [chip], elementFromPoint: () => hit,
        addEventListener: (_name, fn) => { assert(!listener); listener = fn; },
        removeEventListener: (_name, fn) => { assert.equal(fn, listener); listener = null; } };
    globalThis.requestAnimationFrame = cb => { if (++frame === 1 && config.replaced) { chip = make(); hit = chip; } queueMicrotask(cb); };
    const page = { waitForFunction: async (fn, options, id) => {
        assert.equal(options.timeout, 10000); const point = await fn(id); if (!point) throw Error('not stable');
        return { jsonValue: async () => point, dispose: async () => { disposed++; } };
    }, evaluate: async (fn, arg) => { if (++evalCount === 1 && config.preInputLost) hit = null; return fn(arg); },
    mouse: { click: async (x, y) => {
        assert.deepEqual([x, y], [40, 20]); input++;
        const event = { target: config.wrong ? { closest: () => ({ dataset: { spaceId: 'other' } }) } : chip,
            isTrusted: !config.untrusted, button: 0, detail: 1 };
        listener(event); if (config.twice) listener(event); if (config.uncertain) throw config.uncertain;
    } } };
    try {
        await operation({ page, state: () => ({ input, listener: !!listener, disposed }) });
    } finally {
        if (beforeDocument === undefined) delete globalThis.document; else globalThis.document = beforeDocument;
        if (beforeFrame === undefined) delete globalThis.requestAnimationFrame; else globalThis.requestAnimationFrame = beforeFrame;
        delete globalThis.__newTabFixtureChipReceipt;
    }
}
test('native Space fixture waits for one stable node and hit target before issuing a single trusted primary click', async () => {
    for (const config of [{ replaced: true }, { duplicate: true }]) await withChipFixture(config, async f => {
        assert.equal(await stableFixtureChipPoint('fixture'), false); assert.equal(f.state().input, 0);
    });
    await withChipFixture({}, async f => {
        assert.deepEqual(await clickFixtureChipOnce(f.page, 'fixture'), { spaceId: 'fixture', trusted: true, button: 0, detail: 1 });
        assert.deepEqual(f.state(), { input: 1, listener: false, disposed: 1 });
    });
});
test('native Space fixture refuses a changed pre-input target without dispatching or arming a listener', async () => {
    await withChipFixture({ preInputLost: true }, async f => {
        await assert.rejects(clickFixtureChipOnce(f.page, 'fixture'), /before pointer dispatch/);
        assert.deepEqual(f.state(), { input: 0, listener: false, disposed: 1 });
    });
});
test('native Space fixture rejects wrong, duplicate or synthetic deliveries and never replays uncertain input', async () => {
    for (const config of [{ wrong: true }, { twice: true }, { untrusted: true }, { uncertain: Error('uncertain original click') }]) {
        await withChipFixture(config, async f => {
            await assert.rejects(clickFixtureChipOnce(f.page, 'fixture'), e => config.uncertain ? e === config.uncertain : /One trusted primary click/.test(e.message));
            assert.deepEqual(f.state(), { input: 1, listener: false, disposed: 1 });
        });
    }
});
