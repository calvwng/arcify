#!/usr/bin/env node
// Branch-only 21-case runner; canonical 49-case runner and byte guards are unchanged.
import { exerciseSpotlightFolders, SPOTLIGHT_FOLDER_CASE_NAME } from './paired-chrome-spotlight-folders.mjs';
import { exerciseSpotlightSplit, serveSpotlightSplitFixture, SPOTLIGHT_SPLIT_CASE_NAME } from './paired-chrome-spotlight-split.mjs';
import { exerciseNativeTodaySplit, serveNativeSplitFixture, NATIVE_SPLIT_CASE_NAME } from './paired-chrome-native-split.mjs';
import { captureNativeSplitWindow } from './paired-chrome-native-split-capture.mjs';
import { makeEarlyTimeline } from './paired-chrome-early-authority-driver.mjs';
import { exerciseManagementScroll } from './paired-chrome-management-scroll.mjs';
import { exerciseTodayCreationOrder, serveTodayOrderFixture, observeTodayOrderGroupConsole } from './paired-chrome-today-order.mjs';
import { exerciseTodayMove, serveTodayMoveFixture } from './paired-chrome-today-move.mjs';
import { exerciseSavedMove, serveSavedMoveFixture } from './paired-chrome-saved-move.mjs';
import { exerciseNativeNewTabRow, recordNewTabRowEvidence } from './paired-chrome-newtab-row.mjs';
import { exerciseTodaySelection } from './paired-chrome-today-selection.mjs';
import { exerciseSpaceContextBasics } from './paired-chrome-space-context.mjs';
import { exerciseBookmarkFallback } from './paired-chrome-bookmark-fallback.mjs';
import { exerciseMoveToNewWindow } from './paired-chrome-move-window.mjs';
import { exerciseTabMenuActions, serveTabMenuFixture } from './paired-chrome-tab-menu.mjs';
import { exerciseOrdinaryFavorites, serveOrdinaryFavoriteFixture, summarizeFavoriteOwnership, seedFocusedReloadSpacePins } from './paired-chrome-ordinary-favorites.mjs';
import { recreateFixtureHelpers } from './paired-chrome-helper-isolation.mjs';
import { normalizeReloadControlWindow } from './paired-chrome-control-window.mjs';
import { readReloadOnboardingState, readReloadOnboardingDocument, waitForExpectedReloadOnboarding } from './paired-chrome-reload-onboarding.mjs';
import { GLOBAL_FAVORITES_FEATURE } from '../spotlight-bridge-protocol.js';
import { exerciseOverlayRecovery, overlayRecoveryFixtureResponse } from './paired-chrome-overlay-recovery.mjs';
import { exerciseSpotlightActions, serveSpotlightActionFixture, SPOTLIGHT_ACTION_CASE_NAME } from './paired-chrome-spotlight-actions.mjs';
import { exerciseSpotlightNavigation, serveSpotlightNavigationFixture, SPOTLIGHT_NAVIGATION_CASE_NAME } from './paired-chrome-spotlight-navigation.mjs';
import { exerciseSpotlightTabCommands, serveSpotlightTabFixture, SPOTLIGHT_TAB_CASE_NAME } from './paired-chrome-spotlight-tabs.mjs';
import { exerciseSpotlightArchiveOpen, exerciseSpotlightArchiveReopen, serveSpotlightArchiveFixture, SPOTLIGHT_ARCHIVE_OPEN_CASE_NAME, SPOTLIGHT_ARCHIVE_REOPEN_CASE_NAME } from './paired-chrome-spotlight-archive.mjs';
import { exerciseLittleArc, serveLittleArcFixture, LITTLE_ARC_CASE_NAME } from './paired-chrome-little-arc.mjs';
import { readLittleArcAcceptanceContext } from './paired-chrome-little-arc-context.mjs';
import {readLittleArcUxContext} from './paired-chrome-little-arc-ux-context.mjs';
import { randomBytes } from 'node:crypto';
import { exerciseSpaceTheme } from './paired-chrome-space-theme.mjs';
import { exerciseSpotlightOptionsAppearance } from './paired-chrome-spotlight-appearance.mjs';
import { exerciseSidebarAppearance } from './paired-chrome-sidebar-appearance.mjs';
import { exerciseBookmarkMultiSelection, assertNativeDragSourceStable } from './paired-chrome-bookmark-selection.mjs';
/**
 * GitHub-hosted, real-Chrome paired-extension fixture. No mocked Chrome APIs.
 * Do not invoke locally. Syntax checks (node --check) do not launch a browser.
 * Chrome uses its normal sandbox. A launch denial is a failed check, never a
 * reason to change runner policy or disable Chrome security.
 */
import assert from 'node:assert/strict';
import { createPairedChromeRunReport, beginPairedChromeCase, assertPairedChromeRunPassed } from './paired-chrome-early-authority-plan.mjs';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from './paired-chrome-runtime/index.mjs';
import { assertNativeSidebarEvidence, assertSidebarHelperUnchanged, readNativeSidebarRender, nativeSidebarRenderReady, nativeSidebarRenderIdentity, createNativeSidebarReadiness, assertNativeSidebarScreenshot, revealNativeSidebarSpace, readSpotlightRows, assertMatchedActionFirst, evaluateWithoutGesture } from './paired-chrome-sidebar.mjs';
import { performVisibleAction, performVisibleClick, replaceInputText, captureVisibleFailurePage, clickFreshResult, selectResultWithKeyboard, assertNoPageErrors, locateFreshDragGeometry, attachCreatedFixtureTab } from './paired-chrome-ui.mjs';
import { readNewTabReuseState, assertActiveNewTabReused, isSpotlightNewTabTarget } from './paired-chrome-newtab.mjs';
import { locateRemainingNewTabResult } from './paired-chrome-newtab-result-readiness.mjs';
import { KEYBOARD_CSP, KEYBOARD_HTML, KEYBOARD_SCRIPT, spotlightSurface, assertHostKeyboardIsolated } from './paired-chrome-keyboard.mjs';
import { exercisePersistentFavorites } from './paired-chrome-persistent-favorites.mjs';
import { exerciseSavedFavoriteMarker } from './paired-chrome-favorites-marker.mjs';
import { serveFavoriteIconFixture } from './paired-chrome-favorite-icons.mjs';
import { snapshotChromeLaunchOptions } from './paired-chrome-browser-restart.mjs';
import { exerciseFavoritesBrowserRestart } from './paired-chrome-favorites-restart.mjs';
import { exerciseFavoriteSearch } from './paired-chrome-favorite-search.mjs';
import { assertSavedBookmarkFavorite } from './paired-chrome-favorites.mjs';
import { readSpaceDropMarker, assertSpaceDropMarker, readMarkerScreenshotPixels, assertMarkerScreenshotPixels, installSpaceDragObservation, readSpaceDragObservation, recordSpaceDragObservation, assertAcceptedSpaceDragover } from './paired-chrome-space-marker.mjs';
import { readDeveloperModeDomState, developerModeStateReady, enableDeveloperModeViaUi, findInstalledExtension, waitForEnabledExtension } from './paired-chrome-extensions.mjs';
import { waitForExtensionWorkerIdentity, assertNoWorkerExceptions, findExactWorkerTarget, terminateObservedWorker, requestObservedExtensionReload, reloadObservedExtension, observeTargetDiagnostics, assertNoTargetCrashes } from './paired-chrome-worker.mjs';
import { installColdSetupObserver, readColdSetupObserver, stopColdSetupObserver, waitForColdSetupQuiescence } from './paired-chrome-cold-setup.mjs';
import { CHROME_EXECUTABLE, inspectInstalledChromeRuntime, inspectChromeProcessRuntime,
    validateChromeLaunchArguments, validateNamespaceLaunchEnvironment, validateChromeNamespaceSandboxStatus } from './paired-chrome-sandbox.mjs';

// BEGIN passive Today-order console adapter
async function observeTodayOrderConsole() {
    const matches = browser.targets().filter(target => target.type() === 'service_worker' && target.url() === `chrome-extension://${arcifyId}/background.js`);
    // Only reuse the exact existing network-observation session. No new target,
    // debugger attachment, worker wake/replacement or network policy change.
    const target = matches.length === 1 ? matches[0] : null;
    const observer = await observeTodayOrderGroupConsole(target ? networkTargets.get(target) : null);
    return { close: observer.close, snapshot: () => {
        const current = browser.targets().filter(item => item.type() === 'service_worker' && item.url() === `chrome-extension://${arcifyId}/background.js`);
        return { ...observer.snapshot(), initialMatchingWorkers: matches.length, finalMatchingWorkers: current.length,
            workerChangeGap: !target || current.length !== 1 || current[0] !== target };
    } };
}
// END passive Today-order console adapter

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.CI !== 'true') {
    throw new Error('This browser fixture is restricted to its dedicated GitHub Actions job. Do not run it locally.');
}
if (process.getuid?.() === 0) throw new Error('Run as the ordinary runner user; this fixture will not disable the Chrome sandbox for root.');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COMPANION = resolve(process.argv[2] || resolve(ROOT, '../arcify-spotlight'));
const PINNED_SPOTLIGHT = 'c3e4e4d374136e608d447716c0321b32b2aa8cfb';
// Every scope qualifies the same reconciled companion; retain scope-specific provenance checks.
const PINNED_LITTLE_ARC_SPOTLIGHT = 'c3e4e4d374136e608d447716c0321b32b2aa8cfb';
const stepNames = [
    'Sandboxed Chrome startup and exact extension identities',
    'Unpaired rejection and options-UI pairing',
    'Real bookmark/tab fixtures and window-scoped snapshots',
    'Spotlight overlay search selects the exact live tab',
    'Duplicate bookmark identities remain separate through UI selection',
    'Overlay current-tab URL navigation preserves identity',
    'Empty-space helper selection and new-tab URL opening',
    'Chrome new-tab override renders Spotlight',
    'Today New Tab row launches Spotlight and reuses its helper',
    'Group sync on/off preserves authoritative spaces',
    'Real malformed and wrong-window requests are rejected',
    'MV3 worker stop/wake preserves duplicate-request journal',
    'Extension reload reconnects without changing space identities',
    'Command registration is present (no OS shortcut assertion)',
    'Startup sidebar suggestion and trusted Enter open the native panel',
    'Trusted Enter opens the sidebar with a genuinely cold Arcify worker',
    'Ordinary overlay sidebar command opens the native panel',
    'Sidebar command rejects non-gesture, malformed and revoked-peer requests',
    'Startup suggestion preserves typing and manual selection',
    'Fuzzy action ranking retains web search in new-tab and overlay UI',
    'Live New Tab identities refresh without stale or self-helper suggestions',
    'Logical Arcify updates refresh Spotlight without native tab events',
    'Unsupported generic extension URLs are hidden while live extension tabs still switch',
    'Controlled Spotlight launches reuse the active browser New Tab alias without losing input',
    'Overlay typing stays isolated from pre-existing host shortcuts under strict CSP',
    'Sidebar drag anchors match saved tab and folder destinations',
    'Saved bookmark drops create and reuse native Favorites without changing the source',
    'Space drag and keyboard reordering persist without switching workspaces',
    'Persistent Favorites close, reopen, share and explicitly remove without losing source bookmarks',
    'Spotlight finds closed Favorites and preserves saved identity through live closure',
    'Saved Favorites real-mouse destination markers match durable reordering without tab or bookmark changes',
    'Visible bookmark multi-selection batches exact Favorites without altering source bookmarks',
    'Full same-profile browser restart preserves saved Favorites without guessing restored bindings',
    'Sidebar appearance persists compact fixed Favorites and usable Space headers through real options input',
    'Native sidebar management preserves offscreen-active scroll and focus while deliberate activation still reveals',
    'Today multi-selection saves an explicitly named folder without closing tabs and refreshes paired search',
    'Ordinary Favorites close with one native Ctrl+W, remain global and retain witnessed reload identity',
    'Space menus edit exact inactive names, colors, icons and folders with safe Delete cancellation',
    'Tab menus preserve exact aliases and saved-pin identities through real editing, copy, mute, duplicate and removal',
    'Today real drag and keyboard create native Split View pairs without replacing pages',
    'Today Move preserves exact single and multiple native tabs with group sync off',
    'Today Move preserves active native tabs and inverted order with group sync on',
    'Today creation has independent prospective top and opener order with group sync off',
    'Today creation preserves manual order and native projection with group sync on',
    'Saved pin and nested folder Move preserves all linked windows and exact identities with group sync off',
    'Saved pin and nested folder Move preserves inverted order and all-window native projection with group sync on',
    'Native Space custom tint and appearance retain real named groups, readable controls and exact identities',
    'Spotlight options appearance follows System and explicit modes through real controls and first paint',
    'Native Spotlight command recovers dormant and orphaned overlays and wakes a cold worker without losing the source',
    'Initial Spotlight actions preserve exact live and saved identities through overlay and browser New Tab input',
    'Spotlight Space navigation uses genuine destination pickers and preserves exact Today/native identities',
    'Spotlight tab commands preserve exact live and saved identities through trusted input',
    'Spotlight Open Archive requires trusted input and the existing popup in the native Side Panel',
    'Spotlight Archive reopens exact same-address entries in their original Space and source window without replay',
    'Spotlight Split and End Split keep exact left and right source panes and original documents',
    'Little Arc trusted launch and same-tab transfer preserve documents with missing-controller reload fallback',
    'Spotlight nested folders support fuzzy browse and trusted create rename empty-delete cross-Space move'
];
assert.equal(stepNames[49], SPOTLIGHT_ACTION_CASE_NAME, 'Initial Spotlight action case must retain its reviewed identity.');
assert.equal(stepNames[56], SPOTLIGHT_FOLDER_CASE_NAME);
assert.equal(stepNames[50], SPOTLIGHT_NAVIGATION_CASE_NAME, 'Spotlight navigation case must retain its reviewed identity.');
assert.equal(stepNames[51], SPOTLIGHT_TAB_CASE_NAME, 'Spotlight tab-command case must retain its reviewed identity.');
assert.equal(stepNames[52], SPOTLIGHT_ARCHIVE_OPEN_CASE_NAME, 'Spotlight Archive opening case must retain its identity.');
assert.equal(stepNames[54], SPOTLIGHT_SPLIT_CASE_NAME, 'Spotlight Split case retains its mandatory source-pane identity.');
assert.equal(stepNames[53], SPOTLIGHT_ARCHIVE_REOPEN_CASE_NAME, 'Spotlight Archive reopen case must retain its identity.');
assert.equal(stepNames[55], LITTLE_ARC_CASE_NAME, 'Little Arc case explicitly names its missing-controller reload boundary.');
const report = {
    ...createPairedChromeRunReport(stepNames, process.env.ARCIFY_PAIRED_RUN_MODE),
    schemaVersion: 1, startedAt: new Date().toISOString(), status: 'running',
    verification: 'Real Chrome with both production extension builds; no mocked Chrome APIs or transport.',
    environment: { githubActions: true, chromeMode: 'headed Chrome under Xvfb virtual display', runnerOS: process.env.RUNNER_OS, node: process.version,
        workflowSha: process.env.GITHUB_SHA, workflowFileSha: process.env.GITHUB_WORKFLOW_SHA,
        workflowRef: process.env.GITHUB_WORKFLOW_REF, requestedArcifyHead: process.env.ARCIFY_TEST_HEAD,
        pullRequestHead: process.env.ARCIFY_PR_HEAD || null, githubRunId: process.env.GITHUB_RUN_ID,
        imageOS: process.env.ImageOS, imageVersion: process.env.ImageVersion, runnerUid: process.getuid?.() },
    screenshots: [], diagnostics: [], targetLifecycle: [],
    limits: [
        'Little Arc supplemental coverage proves only its selected extension-reload scenario; it is not full-browser restart, missing-marker recovery, Helium or full-suite acceptance.',
        'Space theme and Spotlight options require real hosted input, screenshots and passive first-paint evidence. System preference changes use Chrome rendering-media emulation; native OS color picker, physical OS appearance changes and Helium remain manual.',
        'Space emoji proof uses trusted Chrome text input and genuine Ctrl+V from the disposable fixture clipboard; OS emoji picker, IME candidate windows/composition, physical typing and Helium remain manual. Icon-only names retain native title and accessibility labels with real hover/focus; browser-chrome tooltip painting is not captured by page screenshots.',
        'Tab and saved-folder outside-focus menu checks use the native SIDE_PANEL; Space-menu checks use a regular sidebar.html tab. A separate disposable localhost window receives trusted mouse/key input. Passive lifecycle evidence distinguishes visible-window blur from hidden-document dismissal; Helium remains manual.',
        'General workspace rendering regressions use sidebar.html in a regular tab. Command, Today Move, Space theme and unified New Tab row checks separately require native SIDE_PANEL contexts, onOpened events and rendered panel content; browser-chrome docking and Helium behavior remain manual.',
        'Startup suggestion delivery is exercised with an authenticated offer to an existing new-tab page. Full browser onStartup scheduling/session restore and initial omnibox focus are not exercised; Enter tests explicitly focus Spotlight.',
        'Case 13 reads command registration only. Case 48 separately requires one guarded native XTEST Alt+T per recovery scenario, real browser command dispatch, reload invalidation and cold-worker target ordering. Physical keyboard hardware and Helium shortcut dispatch remain untested.',
        'The ordinary-Favorite close case separately sends one native XTEST Ctrl+W to the verified Chrome window under CI Xvfb and requires exact tab/target destruction. It does not claim physical keyboard hardware or Helium shortcut acceptance.',
        'Independent overlay cases wait for the previous close animation to remove its host. Rapid close/reopen stress is not exercised.',
        'The runner uses its installed stable Chrome and existing AppArmor policy, with actual Namespace/PID/network/seccomp sandbox evidence required. No privileged helper is manually selected, repaired or modified. The native-split job may first update the installed stable package from the exact official Google HTTPS package URL when the image is older than 155, with verified TLS and an explicit non-signature provenance receipt; other jobs keep the image version. Package/runtime evidence is recorded for each run.',
        'A disposable CI profile is used. The final Favorites case performs one graceful full-process restart with the same profile; arbitrary crash/session restoration, store-installed builds, existing user profiles and manual extension-install UI remain untested.',
        'Favorites rendering uses a regular sidebar.html tab with real mouse input, marker screenshot pixels and decoded retained favicon pixels. Native panel layout, physical close shortcuts and physical Escape during native dragging remain manual. Favorites cancellation uses documented Input.cancelDragging with trusted dragend/no-drop evidence; DOM Escape handling is covered separately by unit tests. Favicon pages and their PNG response are served by the real localhost fixture; Chrome may resize or re-encode the local cache.',
        'Optional external HTTPS autocomplete is blocked with DevTools Network request blocking; no fake suggestion responses are supplied.',
        "Worker termination uses Chrome's documented Puppeteer WebWorker.close API; real raw target destruction and a distinct restarted worker are required. This is not a full browser restart."
    ]
};
const earlyMode=report.runMode==='early-authority';
assert(earlyMode,'This branch-only entry cannot run as a full/production acceptance suite.');
const OUTPUT = resolve(ROOT, earlyMode ? 'test-results/paired-chrome-early-authority' : report.runMode === 'folder-actions' ? 'test-results/paired-chrome-folder-actions' : report.runMode === 'move-drag' ? 'test-results/paired-chrome-move-drag' : report.runMode === 'little-arc' ? 'test-results/paired-chrome-little-arc' : report.runMode === 'archive-reopen' ? 'test-results/paired-chrome-archive-reopen' : report.runMode === 'archive-actions' ? 'test-results/paired-chrome-archive-actions' : report.runMode === 'extended-actions' ? 'test-results/paired-chrome-extended-actions' : report.runMode === 'recovery-actions' ? 'test-results/paired-chrome-recovery-actions' : report.runMode === 'appearance-actions' ? 'test-results/paired-chrome-appearance-actions' : report.runMode === 'native-split' ? 'test-results/paired-chrome-native-split' : report.runMode === 'full' ? 'test-results/paired-chrome' : 'test-results/paired-chrome-favorite-lifecycle');
let launchOptions, persistentFixture, ordinaryFixture;
let browser, server, profile, arcifyId, spotlightId, arcifyOptions, spotlightOptions, fixture, sourcePage, sidebarFixture;
const earlyTimeline=earlyMode?makeEarlyTimeline(OUTPUT,()=>({page:arcifyOptions,id:arcifyId,fixture,checks:report.checks,head:report.environment.arcifyHead,peerHead:report.environment.spotlightHead})):null;
const observedPages = new Set();
const networkTargets = new WeakMap();
const networkSessions = [];
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const head = path => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path, encoding: 'utf8' }).trim();
const slug = value => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
async function saveReport() { await writeFile(resolve(OUTPUT, 'report.json'), JSON.stringify(report, null, 2)); }
async function recordUi(checkpoint) {
    report.uiActions ||= [];
    report.uiActions.push(checkpoint);
    await saveReport();
}
async function ui(page, label, action) {
    return performVisibleAction(page, label, action, recordUi);
}
async function clickUI(page, selector, readySelector) { return performVisibleClick(page, selector, recordUi, readySelector); }
async function typeUI(page, selector, text) { return ui(page, `Type ${selector}`, () => page.type(selector, text)); }
async function poll(read, accept, label, timeout = 20_000) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
        last = await read();
        if (accept(last)) return last;
        await sleep(100);
    }
    throw new Error(`Timed out waiting for ${label}; last observation: ${JSON.stringify(last)}`);
}
async function screenshot(page, label, required = true, { fullPage = true } = {}) {
    if (!page || page.isClosed()) {
        if (required) throw new Error(`Required screenshot has no open page: ${label}`);
        return;
    }
    const filename = `${String(report.screenshots.length + 1).padStart(2, '0')}-${slug(label)}.png`;
    try {
        await page.screenshot({ path: resolve(OUTPUT, filename), fullPage, ...(fullPage ? {} : { captureBeyondViewport: false }) });
        const captured = { filename, label, url: page.url(), capturedAt: new Date().toISOString() };
        report.screenshots.push(captured);
        return captured;
    } catch (error) {
        report.diagnostics.push({ type: 'screenshot-error', label, message: error.message });
        if (required) throw new Error(`Required screenshot failed (${label}): ${error.message}`);
    }
}
async function blockExternalHttps(target) {
    if (!['page', 'service_worker'].includes(target.type())) return;
    if (networkTargets.has(target)) return networkTargets.get(target);
    // Share the actual in-flight setup, including rejection. A targetcreated
    // observer must not make a later required setup falsely appear successful.
    const pending = (async () => {
        const session = await target.createCDPSession();
        observeTargetDiagnostics(session, `network:${target.type()}:${target.url()}`, event => report.targetLifecycle.push(event));
        try {
            await session.send('Network.enable');
            await session.send('Network.setBlockedURLs', { urls: ['https://*'] });
            networkSessions.push(session);
            return session;
        } catch (error) {
            await session.detach().catch(() => {});
            throw error;
        }
    })();
    networkTargets.set(target, pending);
    return pending;
}
async function observePage(page) {
    if (!observedPages.has(page)) {
        observedPages.add(page);
        page.setDefaultTimeout(20_000);
        page.on('pageerror', error => report.diagnostics.push({ type: 'pageerror', url: page.url(), message: error.message, stack: error.stack, observedAt: new Date().toISOString() }));
        page.on('console', message => {
            if (['error', 'warn'].includes(message.type())) report.diagnostics.push({ type: `console-${message.type()}`, url: page.url(), message: message.text().slice(0, 3000) });
        });
    }
    await blockExternalHttps(page.target());
    return page;
}
async function step(name, operation, { windowIsolation = true } = {}) {
    const check = beginPairedChromeCase(report, name);
    check.status = 'running'; check.startedAt = new Date().toISOString();
    await saveReport();
    try {
        if(earlyTimeline)await earlyTimeline.before(check.caseIndex);
        const detail = await operation();
        // Preserve completed state evidence even if a later isolation/error gate fails.
        if (detail !== undefined) check.details = detail;
        if (windowIsolation && fixture?.windowBBaseline) {
            assert.deepEqual(await windowBState(), fixture.windowBBaseline, 'An operation in window A changed window B tabs or memberships.');
            check.windowBUnchanged = true;
        }
        if (!windowIsolation) check.windowIsolationLimit = 'Final full-process restart deliberately invalidates prior browser-session window/tab IDs; preservation is checked against fresh postrestart identities.';
        assertNoTargetCrashes(report.targetLifecycle);
        assertNoPageErrors(report.diagnostics);
        assert(!detail?.skipped, 'A selected paired-Chrome case must pass without skipping its assertions.');
        check.status = 'passed';
        console.log(`${check.status.toUpperCase()}: ${name}`);
    } catch (error) {
        check.status = 'failed'; check.error = { message: error.message, stack: error.stack };
        throw error;
    } finally { check.finishedAt = new Date().toISOString(); await saveReport(); if(earlyTimeline)await earlyTimeline.after(check.caseIndex); }
}
async function internal(page, message) {
    return page.evaluate(message => chrome.runtime.sendMessage(message), message);
}
async function external(page, peerId, command, payload, requestId = `ci-${crypto.randomUUID()}`) {
    return page.evaluate(({ peerId, message }) => chrome.runtime.sendMessage(peerId, message), {
        peerId, message: { type: 'arcify-bridge', version: 1, requestId, command, ...payload }
    });
}
async function bridge(command, payload = {}, requestId) {
    const response = await external(spotlightOptions, arcifyId, command, { windowId: fixture.windowA, supportedFeatures:[GLOBAL_FAVORITES_FEATURE], ...payload }, requestId);
    assert.equal(response?.ok, true, JSON.stringify(response));
    assert.equal(response.type, 'arcify-bridge'); assert.equal(response.version, 1); assert.equal(response.role, 'arcify');
    return response;
}
async function snapshot(windowId = fixture.windowA) { return (await bridge('snapshot', { windowId })).snapshot; }
async function windowBState() {
    const state = await snapshot(fixture.windowB);
    return { activeSpaceId: state.activeSpaceId,
        tabs: state.tabs.map(({ id, url, active, pinned, spaceId }) => ({ id, url, active, pinned, spaceId })).sort((a, b) => a.id - b.id),
        spaces: state.spaces.map(({ id, tabIds, pinnedTabIds, temporaryTabIds }) => ({ id, tabIds, pinnedTabIds, temporaryTabIds })) };
}
async function tab(id) { return arcifyOptions.evaluate(id => chrome.tabs.get(id), id); }
async function tabsIn(windowId) { return arcifyOptions.evaluate(windowId => chrome.tabs.query({ windowId }), windowId); }
async function activate(id) { await arcifyOptions.evaluate(async id => { const tab = await chrome.tabs.update(id, { active: true }); await chrome.windows.update(tab.windowId, { focused: true }); }, id); }
async function pageForUrl(url) {
    const target = await browser.waitForTarget(target => target.type() === 'page' && target.url() === url, { timeout: 20_000 });
    return observePage(await target.page());
}
// Fixture-only attachment to one fresh saved page. Equal URLs never select an older target.
async function openSavedMovePage({ windowId, spaceId, bookmarkId, url }) {
    const beforeTargets = new Set(browser.targets());
    const beforeTabs = new Set((await arcifyOptions.evaluate(() => chrome.tabs.query({}))).map(tab => tab.id));
    const opened = await bridge('openBookmark', { windowId, spaceId, bookmarkId });
    assert(Number.isSafeInteger(opened.tabId) && !beforeTabs.has(opened.tabId), 'Fixture requires one newly opened exact saved identity.');
    return attachCreatedFixtureTab({ id: opened.tabId }, async () => {
        const created = await poll(() => arcifyOptions.evaluate(id => chrome.tabs.get(id), opened.tabId),
            tab => tab.status === 'complete' && tab.url === url && !tab.pendingUrl, 'exact saved page navigation completed');
        assert.equal(created.windowId, windowId);
        const newIds = (await arcifyOptions.evaluate(() => chrome.tabs.query({}))).filter(tab => !beforeTabs.has(tab.id)).map(tab => tab.id);
        assert.deepEqual(newIds, [opened.tabId], 'Exactly one native page was created by this saved open.');
        const target = await poll(async () => {
            const fresh = browser.targets().filter(target => target.type() === 'page' && !beforeTargets.has(target));
            assert(fresh.length <= 1, 'Ambiguous fresh targets must fail instead of guessing by duplicate URL.');
            return fresh.length === 1 && fresh[0].url() === url ? fresh[0] : null;
        }, Boolean, `one fresh target for exact saved tab ${opened.tabId}`);
        return { tab: created, page: await observePage(await target.page()) };
    }, id => arcifyOptions.evaluate(id => chrome.tabs.remove(id), id));
}

async function newTabPage(url, windowId = fixture.windowA) {
    const before = new Set(browser.targets());
    const created = await arcifyOptions.evaluate(options => chrome.tabs.create(options), { windowId, url, active: true });
    return attachCreatedFixtureTab(created, async () => {
        const target = await poll(async () => {
            for (const candidate of browser.targets()) {
                if (candidate.type() !== 'page' || before.has(candidate)) continue;
                const matchesUrl = candidate.url() === url || (url === 'chrome://newtab/' && candidate.url() === `chrome-extension://${spotlightId}/newtab.html`);
                if (!matchesUrl) continue;
                try {
                    const page = await candidate.page();
                    // Every caller creates an extension page or its new-tab override.
                    // Read Chrome's real tab ID rather than guessing by page order.
                    if (await page.evaluate(async () => (await chrome.tabs.getCurrent())?.id) === created.id) return candidate;
                } catch { /* Navigation can briefly replace the execution context. */ }
            }
            return null;
        }, Boolean, `the exact newly created tab ${created.id} (${url})`);
        report.tabTargets ||= [];
        report.tabTargets.push({ chromeTabId: created.id, requestedUrl: url, observedTargetUrl: target.url() });
        return { tab: created, page: await observePage(await target.page()) };
    }, id => arcifyOptions.evaluate(async id => {
        const live = await chrome.tabs.query({});
        if (live.some(tab => tab.id === id)) await chrome.tabs.remove(id);
    }, id)).catch(error => {
        report.tabAttachmentFailures ||= [];
        report.tabAttachmentFailures.push({ tabId: created.id, requestedUrl: url, message: error.message,
            ...(error.fixtureTabCleanup ? { cleanup: error.fixtureTabCleanup } : {}) });
        throw error;
    });
}
async function search(page, query) {
    return ui(page, 'Type Spotlight query', async () => {
        const surface = await spotlightSurface(page);
        await surface.waitForFunction(() => {
            const input = document.querySelector('[data-testid="spotlight-input"]');
            return input && input.getBoundingClientRect().width > 0;
        });
        const handle = await (await spotlightSurface(page)).evaluateHandle(() => document.querySelector('[data-testid="spotlight-input"]'));
        const input = handle.asElement(); assert(input);
        await replaceInputText(page, input, query);
        assert.equal(page.isClosed(), false, 'Typing a search query must leave its page open.');
        const field = await input.evaluate(element => ({ value: element.value, focused: element.getRootNode().activeElement === element }));
        assert.deepEqual(field, { value: query, focused: true }, 'Search typing must reach the exact focused input.');
        await handle.dispose();
    });
}
async function clickResult(page, title) {
    return ui(page, `Select ${title}`, () => clickFreshResult(async timeout => {
        const surface = await spotlightSurface(page);
        await surface.waitForFunction(title => {
            const root = document;
            return [...root.querySelectorAll('[data-testid="spotlight-result"]')].some(item => item.querySelector('.arcify-spotlight-result-title')?.textContent === title);
        }, { timeout }, title);
        const result = await surface.evaluateHandle(title => {
            const root = document;
            const matches = [...root.querySelectorAll('[data-testid="spotlight-result"]')].filter(item => item.querySelector('.arcify-spotlight-result-title')?.textContent === title);
            if (matches.length !== 1) throw new Error(`Expected one exact result for ${title}, found ${matches.length}.`);
            return matches[0];
        }, title);
        const element = result.asElement();
        if (!element) { await result.dispose(); throw new Error('Requested result disappeared before click.'); }
        return element;
    }, async observation => {
        report.resultClicks ||= [];
        report.resultClicks.push({ title, ...observation, observedAt:new Date().toISOString() });
        await saveReport();
    }));
}
async function assertSidebarSpace(spaceId) {
    assert(sidebarFixture?.page && !sidebarFixture.page.isClosed(), 'Rendered sidebar fixture must remain open.');
    await sidebarFixture.page.waitForFunction(spaceId => {
        const visible = [...document.querySelectorAll('#spacesList > .space')].filter(space => getComputedStyle(space).display !== 'none');
        const selected = [...document.querySelectorAll('#spaceSwitcher > button.active')];
        return visible.length === 1 && visible[0].dataset.spaceId === spaceId && visible[0].classList.contains('active') &&
            selected.length === 1 && selected[0].dataset.spaceId === spaceId;
    }, { polling: 50 }, spaceId);
    return sidebarFixture.page.evaluate(() => ({
        visibleSpaceIds: [...document.querySelectorAll('#spacesList > .space')].filter(space => getComputedStyle(space).display !== 'none').map(space => space.dataset.spaceId),
        selectedSpaceIds: [...document.querySelectorAll('#spaceSwitcher > button.active')].map(button => button.dataset.spaceId)
    }));
}
async function enterUrl(page, url) {
    await search(page, url);
    await page.waitForFunction(url => {
        const root = document.getElementById('arcify-spotlight-host')?.shadowRoot?.querySelector('[data-testid="spotlight-frame"]')?.contentDocument || document.getElementById('arcify-spotlight-host')?.shadowRoot || document;
        return root.querySelector('[data-testid="spotlight-result"]')?.textContent.includes(new URL(url).pathname);
    }, {}, url);
    const input = await sidebarInput(page);
    await ui(page, 'Open typed URL', () => input.asElement().press('Enter')); await input.dispose();
}
async function launchOverlay(mode = 'new-tab') {
    // Distinct test cases begin after the previous overlay's close animation.
    // This is not a claim that rapid close/reopen races have been tested.
    await sourcePage.waitForFunction(() => !document.getElementById('arcify-spotlight-host'), { polling: 50 });
    await activate(fixture.sourceA);
    const response = await external(arcifyOptions, spotlightId, 'launch', { windowId: fixture.windowA, mode });
    assert.equal(response?.ok, true, JSON.stringify(response));
    await sourcePage.waitForFunction(() => document.getElementById('arcify-spotlight-host')?.shadowRoot?.querySelector('dialog')?.open);
    return sourcePage;
}

async function restartFavoriteWorker(favoriteId, tabId) {
    const beforeSnapshot = await snapshot();
    const readOwnership = async () => summarizeFavoriteOwnership(await arcifyOptions.evaluate(async () => {
        const session = await chrome.storage.session.get(['favoriteSession', 'favoriteContinuityReceipt']);
        const local = await chrome.storage.local.get('favoriteContinuity');
        return { session: session.favoriteSession, receipt: session.favoriteContinuityReceipt, continuity: local.favoriteContinuity };
    }));
    report.favoriteWorkerOwnership = { beforeTermination: await readOwnership() }; await saveReport();
    const url = `chrome-extension://${arcifyId}/background.js`;
    const oldTarget = await browser.waitForTarget(target => target.type() === 'service_worker' && target.url() === url);
    const worker = await oldTarget.worker();
    const cdp = await browser.target().createCDPSession();
    const readTargets = async () => (await cdp.send('Target.getTargets')).targetInfos;
    const observations = [];
    report.favoriteWorkerRestart = observations;
    try {
        const old = await terminateObservedWorker({worker,url,readTargets,
            releaseNetwork: async () => {
                const network = await networkTargets.get(oldTarget); assert(network);
                const id = network.id(); await network.detach(); networkTargets.delete(oldTarget); return id;
            },record:async observation => { observations.push(observation); await saveReport(); }});
        report.favoriteWorkerOwnership.afterTermination = await readOwnership(); await saveReport();
        const afterSnapshot = await snapshot();
        report.favoriteWorkerOwnership.afterWake = await readOwnership(); await saveReport();
        assert.deepEqual(afterSnapshot.favorites,beforeSnapshot.favorites,'Worker restart must preserve every saved record and exact binding.');
        assert.equal(afterSnapshot.favorites.find(item => item.id === favoriteId)?.tabId,tabId);
        assert.deepEqual(afterSnapshot.tabs.map(item=>item.id).sort((a,b)=>a-b),beforeSnapshot.tabs.map(item=>item.id).sort((a,b)=>a-b),'Read-only worker wake cannot duplicate a Favorite.');
        const raw = await poll(readTargets,targets => targets.some(target => target.type === 'service_worker' && target.url === url && target.targetId !== old.targetId),'distinct Favorite worker replacement');
        const replacement = findExactWorkerTarget(raw,url);
        const target = await browser.waitForTarget(target => target !== oldTarget && target.type() === 'service_worker' && target.url() === url);
        await blockExternalHttps(target);
        const identity = await waitForExtensionWorkerIdentity(await target.worker(),arcifyId);
        observations.push({phase:'restarted',target:replacement,identity});
        return {oldTargetId:old.targetId,restartedTargetId:replacement.targetId,identity,beforeSnapshot,afterSnapshot};
    } finally { await cdp.detach(); }
}

const sidebarSelector = '[data-result-type="arcify-sidebar-command"]';
async function sidebarInput(page) {
    const handle = await (await spotlightSurface(page)).evaluateHandle(() => document.querySelector('[data-testid="spotlight-input"]'));
    assert(handle.asElement(), 'Spotlight input must exist.');
    return handle;
}
async function waitSidebarCommand(page) {
    await page.waitForFunction(() => (document.getElementById('arcify-spotlight-host')?.shadowRoot?.querySelector('[data-testid="spotlight-frame"]')?.contentDocument || document.getElementById('arcify-spotlight-host')?.shadowRoot || document).querySelector('[data-result-type="arcify-sidebar-command"]'), { polling: 50 });
}
async function waitStartupResults(page) {
    // Action rows may render before loadInitialResults completes. This fixture
    // owns live tabs, so require an ordinary tab result before its one-shot offer.
    // Readiness is passive; an unaccepted offer is never retried.
    await page.waitForSelector('[data-testid="spotlight-result"][data-result-type="open-tab"]', { visible: true });
}
async function waitSidebarSuccess(page) {
    await page.waitForFunction(() => (document.getElementById('arcify-spotlight-host')?.shadowRoot?.querySelector('[data-testid="spotlight-frame"]')?.contentDocument || document.getElementById('arcify-spotlight-host')?.shadowRoot || document).querySelector('.arcify-bridge-status')?.textContent.includes('Arcify sidebar opened.'), { polling: 50 });
}
async function nativePanelState() {
    return arcifyOptions.evaluate(async () => ({
        contexts: await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] }),
        events: globalThis.__pairedSidebarEvents || []
    }));
}
// Theme cleanup reloads the API Options realm and retires its old observers.
// Install in the current fresh realm immediately before recovery in every mode.
// Never reset existing observations or manufacture an onOpened/onClosed receipt.
async function prepareRecoverySidebarObservation() {
    await arcifyOptions.evaluate(() => {
        if (globalThis.__pairedSidebarEvents !== undefined) throw new Error('Recovery Sidebar observation must start exactly once in a fresh options realm.');
        globalThis.__pairedSidebarEvents = [];
        chrome.sidePanel.onOpened.addListener(info => globalThis.__pairedSidebarEvents.push({ type: 'opened', ...info }));
        chrome.sidePanel.onClosed.addListener(info => globalThis.__pairedSidebarEvents.push({ type: 'closed', ...info }));
    });
}
async function resolveNativeSidebarTarget() {
    return poll(async () => {
        const candidates = browser.targets().filter(target => target.url() === `chrome-extension://${arcifyId}/sidebar.html`);
        const matching = [];
        for (const target of candidates) {
            const page = await target.asPage();
            const hosting = await page.evaluate(async () => ({ tab: await chrome.tabs.getCurrent() || null, windowId: (await chrome.windows.getCurrent()).id }));
            if (hosting.tab === null && hosting.windowId === fixture.windowA) matching.push({ target, page, hosting });
        }
        assert(matching.length <= 1, 'Native sidebar renderer must be unique for the verified source window.');
        return matching[0] || null;
    }, Boolean, 'unique native sidebar renderer with no ordinary tab and exact source window');
}

async function captureNativeSidebar(afterEvent, label) {
    const state = await poll(nativePanelState, state => state.events.slice(afterEvent).some(event => event.type === 'opened' && event.windowId === fixture.windowA), 'a native sidePanel.onOpened event');
    const populated = await poll(nativePanelState, state => state.contexts.some(context => context.contextType === 'SIDE_PANEL' && context.documentUrl === `chrome-extension://${arcifyId}/sidebar.html`), 'a native SIDE_PANEL context');
    const context = assertNativeSidebarEvidence(populated.contexts, populated.events, { extensionId: arcifyId, windowId: fixture.windowA, afterEvent });
    const ordinary = await arcifyOptions.evaluate(() => chrome.tabs.query({}));
    assert(!ordinary.some(tab => tab.url === `chrome-extension://${arcifyId}/sidebar.html`), 'No ordinary sidebar tab may substitute for native rendering evidence.');
    const { target, page: nativePage, hosting } = await resolveNativeSidebarTarget();
    const page = await observePage(nativePage);
    assert.equal(hosting.tab, null, 'The selected rendering target must not be a normal tab.');
    assert.equal(hosting.windowId, fixture.windowA, 'The native rendering target must belong to the source window.');
    // Native mounting and active-space rendering are asynchronous. Wait only by
    // observing the actual target; never focus or resize it to manufacture proof.
    const rendered = await poll(() => page.evaluate(readNativeSidebarRender),
        createNativeSidebarReadiness(arcifyId), 'stable native sidebar viewport and active-space rendering');
    const beforeCapture = await page.evaluate(readNativeSidebarRender);
    assert(nativeSidebarRenderReady(beforeCapture, arcifyId), 'Native panel must be rendered immediately before capture.');
    assert.deepEqual(nativeSidebarRenderIdentity(beforeCapture), nativeSidebarRenderIdentity(rendered), 'Native content must remain stable before capture.');
    const captured = await screenshot(page, label, true, { fullPage: false });
    const screenshotDimensions = assertNativeSidebarScreenshot(await readFile(resolve(OUTPUT, captured.filename)), rendered, arcifyId);
    const afterCapture = await page.evaluate(readNativeSidebarRender);
    assert(nativeSidebarRenderReady(afterCapture, arcifyId), 'Native panel must remain rendered after the required capture.');
    assert.deepEqual(nativeSidebarRenderIdentity(afterCapture), nativeSidebarRenderIdentity(rendered), 'Capture must not change the native viewport or selection.');
    const evidence = { context, windowProofSource: 'sidePanel.onOpened', openedEvents: populated.events.slice(afterEvent),
        targetType: target.type(), hosting, rendered, beforeCapture, screenshotDimensions, afterCapture };
    (report.nativePanels ||= []).push({ label, ...evidence });
    await saveReport();
    return evidence;
}
async function closeNativeSidebar() {
    const before = (await nativePanelState()).events.length;
    await arcifyOptions.evaluate(windowId => chrome.sidePanel.close({ windowId }), fixture.windowA);
    await poll(nativePanelState, state => state.events.slice(before).some(event => event.type === 'closed' && event.windowId === fixture.windowA), 'native panel closure');
}
async function sidebarEnter(page, label) {
    const input = await sidebarInput(page);
    try { await ui(page, label, async () => { await input.asElement().focus(); await input.asElement().press('Enter'); }); }
    finally { await input.dispose(); }
}

// Open through the real authenticated Spotlight command, then identify its native renderer.
// Only fixture-owned disposable windows may use this native host adapter.
async function nativeMoveWindowSidebar({ windowId }) {
    assert(Number.isSafeInteger(windowId) && ![fixture.windowA, fixture.windowB].includes(windowId));
    const seed = await arcifyOptions.evaluate(id => chrome.tabs.query({ windowId:id }), windowId);
    assert(seed.length && seed.every(tab => tab.url?.startsWith(`${fixture.base}/tab-menu/`)));
    await arcifyOptions.evaluate(() => {
        globalThis.__pairedMoveWindowEvents = [];
        chrome.sidePanel.onOpened.addListener(info => globalThis.__pairedMoveWindowEvents.push({type: 'opened', ...info}));
    });
    const helper = await newTabPage('chrome://newtab/', windowId);
    const removeLauncher = async () => {
        const exists = await arcifyOptions.evaluate(id => chrome.tabs.get(id).then(()=>true,()=>false), helper.tab.id);
        if (exists) await arcifyOptions.evaluate(id => chrome.tabs.remove(id), helper.tab.id);
    };
    try {
        await waitSidebarCommand(helper.page); await search(helper.page, 'Open Arcify sidebar');
        await helper.page.waitForSelector(`${sidebarSelector}.selected`);
        await sidebarEnter(helper.page, 'Open native panel in disposable Move to New Window source');
        await waitSidebarSuccess(helper.page);
        const proof = await poll(() => arcifyOptions.evaluate(async () => ({
            contexts:await chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']}), events:globalThis.__pairedMoveWindowEvents
        })), data => data.events.some(e=>e.windowId===windowId) && data.contexts.some(c=>(c.windowId===windowId || c.windowId===-1) && c.documentUrl===`chrome-extension://${arcifyId}/sidebar.html`), 'native disposable window panel context and opened event');
        assertNativeSidebarEvidence(proof.contexts, proof.events, {extensionId:arcifyId,windowId});
        const page = await poll(async () => {
            const matches=[];
            for(const target of browser.targets().filter(t=>t.url()===`chrome-extension://${arcifyId}/sidebar.html`)) {
                const candidate=await target.asPage();
                const host=await candidate.evaluate(async()=>({tab:await chrome.tabs.getCurrent()||null,windowId:(await chrome.windows.getCurrent()).id}));
                if(host.tab===null&&host.windowId===windowId)matches.push(candidate);
            }
            assert(matches.length<=1);return matches[0]||null;
        }, Boolean, 'exact native disposable source renderer');
        const observed=await observePage(page);
        await poll(()=>observed.evaluate(readNativeSidebarRender),createNativeSidebarReadiness(arcifyId),'real disposable panel render');
        (report.moveWindowNativeHosts ||= []).push({windowId,proof});await saveReport();
        return {page:observed,ownedTabIds:[helper.tab.id],removeLauncher};
    } catch(error) { await removeLauncher().catch(cleanup=>{error.cleanupError=cleanup.message;});throw error; }
}

async function nativeTodayMoveSidebar({ revealSpaceId = null } = {}) {
    await arcifyOptions.evaluate(() => {
        globalThis.__pairedSidebarEvents = [];
        chrome.sidePanel.onOpened.addListener(info => globalThis.__pairedSidebarEvents.push({ type: 'opened', ...info }));
        chrome.sidePanel.onClosed.addListener(info => globalThis.__pairedSidebarEvents.push({ type: 'closed', ...info }));
    });
    const helper = await newTabPage('chrome://newtab/');
    let eventCount = null, panelOwned = false, cleanupPromise;
    const removeLauncher = async () => {
        await arcifyOptions.evaluate(async id => {
            const exists = (await chrome.tabs.query({})).some(tab => tab.id === id);
            if (exists) await chrome.tabs.remove(id);
        }, helper.tab.id);
        return { tabId: helper.tab.id, windowId: helper.tab.windowId };
    };
    const cleanup = primaryError => cleanupPromise ||= (async () => {
        const errors = [];
        try {
            // A failed/uncertain open must not close a pre-existing or foreign
            // panel. Require this invocation's fresh receipt and exact host.
            if (!panelOwned && eventCount !== null) {
                const state = await nativePanelState();
                if (state.events.slice(eventCount).some(event => event.type === 'opened' &&
                    event.windowId === fixture.windowA && ['sidebar.html', '/sidebar.html'].includes(event.path))) {
                    assertNativeSidebarEvidence(state.contexts, state.events, { extensionId: arcifyId,
                        windowId: fixture.windowA, afterEvent: eventCount });
                    const { hosting } = await resolveNativeSidebarTarget();
                    assert.equal(hosting.tab, null); assert.equal(hosting.windowId, fixture.windowA);
                    panelOwned = true;
                }
            }
            if (panelOwned) await closeNativeSidebar();
        } catch (error) { errors.push(error); }
        // Launcher cleanup is independent of panel-state lookup/close. An
        // already-absent owned launcher is complete, not an action to replay.
        try {
            await removeLauncher();
        } catch (error) { errors.push(error); }
        if (errors.length) {
            const diagnostic = { type: 'native-sidebar-fixture-cleanup', helperTabId: helper.tab.id,
                windowId: helper.tab.windowId, primaryError: primaryError?.message || null, errors: errors.map(error => error.message) };
            report.diagnostics.push(diagnostic);
            try { await saveReport(); } catch (error) { errors.push(error); diagnostic.errors.push(`Report: ${error.message}`); }
            // Never mutate or replace a primary Error, including frozen ones.
            if (!primaryError) throw new AggregateError(errors, 'Native sidebar fixture cleanup failed.');
        }
    })();
    try {
        await waitSidebarCommand(helper.page);
        await search(helper.page, 'Open Arcify sidebar');
        await helper.page.waitForSelector(`${sidebarSelector}.selected`);
        const beforeOpen = await nativePanelState();
        assert(!beforeOpen.contexts.some(context => context.documentUrl === `chrome-extension://${arcifyId}/sidebar.html`),
            'Native fixture must not adopt a pre-existing Arcify panel.');
        eventCount = beforeOpen.events.length;
        await sidebarEnter(helper.page, 'Open genuine native panel for Today Move');
        await waitSidebarSuccess(helper.page);
        if (revealSpaceId !== null) {
            const { page } = await resolveNativeSidebarTarget();
            const reveal = await revealNativeSidebarSpace({ page, poll, extensionId: arcifyId, windowId: fixture.windowA, spaceId: revealSpaceId });
            (report.nativeSidebarReveals ||= []).push(reveal); await saveReport();
        }
        const evidence = await captureNativeSidebar(eventCount, 'today-move-native-panel-host-proof');
        panelOwned = true;
        const { page } = await resolveNativeSidebarTarget();
        return { page: await observePage(page), evidence,
            removeLauncher: async () => { assert(panelOwned, 'Only a proved native panel may release its launcher early.'); return removeLauncher(); },
            close: async () => {
                await cleanup();
                return { tabId: helper.tab.id, windowId: helper.tab.windowId };
            } };
    } catch (error) {
        await cleanup(error);
        throw error;
    }
}

// This adapter operates on the recovered overlay itself. A helper/new-tab
// launch here would invalidate the recovery case's native-tab conservation.
async function verifyRecoveredOverlaySidebar({ page, surface, sourceTab }) {
    assert.equal(sourceTab.windowId, fixture.windowA);
    assert.notEqual(surface, page, 'Recovery Sidebar input must originate in the existing isolated frame.');
    const host = await page.$('#arcify-spotlight-host'); assert(host);
    const beforeTabs = await tabsIn(sourceTab.windowId);
    let panelOpened = false, primaryError;
    try {
        await search(page, 'Open Arcify sidebar');
        await surface.waitForSelector(`${sidebarSelector}.selected`, { visible: true });
        await surface.evaluate(() => {
            globalThis.__recoverySidebarInput = [];
            const listener = event => {
                if (event.key === 'Enter') globalThis.__recoverySidebarInput.push({ trusted: event.isTrusted,
                    focusedInput: event.target.matches('[data-testid="spotlight-input"]'),
                    selected: document.querySelector('[data-testid="spotlight-result"].selected')?.dataset.resultType });
            };
            document.addEventListener('keydown', listener, { capture: true, once: true });
        });
        const afterEvent = (await nativePanelState()).events.length;
        await sidebarEnter(page, 'Invoke Sidebar with genuine Enter in the recovered overlay');
        await waitSidebarSuccess(page); panelOpened = true;
        const input = await surface.evaluate(() => globalThis.__recoverySidebarInput);
        assert.deepEqual(input, [{ trusted: true, focusedInput: true, selected: 'arcify-sidebar-command' }]);
        const native = await captureNativeSidebar(afterEvent, 'overlay-recovery-native-sidebar-direct-gesture');
        assert.deepEqual((await tabsIn(sourceTab.windowId)).map(tab => tab.id), beforeTabs.map(tab => tab.id));
        await closeNativeSidebar(); panelOpened = false;
        await ui(page, 'Return focus to the same recovered Spotlight input', async () => {
            const input = await sidebarInput(page);
            try { await input.asElement().focus(); } finally { await input.dispose(); }
        });
        assert.equal(await host.evaluate(node => node.isConnected && node === document.getElementById('arcify-spotlight-host') && node.shadowRoot.querySelector('dialog')?.open === true), true,
            'Native sidebar open/close must leave the exact recovered overlay available.');
        return { ...native, sourceTabId: sourceTab.id, trustedInput: input, sameRecoveredOverlay: true };
    } catch (error) { primaryError = error; throw error; }
    finally {
        try {
            if (panelOpened || primaryError && (await nativePanelState()).contexts.length) await closeNativeSidebar();
        } catch (error) {
            if (!primaryError) throw error;
            primaryError.sidebarCleanupError = error.message;
        } finally { await host.dispose(); }
    }
}

async function runHostedOverlayRecovery() {
    const nonce = randomBytes(16).toString('hex');
    const url = `${fixture.base}/overlay-recovery-host?nonce=${nonce}`;
    const helperUrl = `chrome-extension://${spotlightId}/newtab.html`;
    const beforeTabs = await arcifyOptions.evaluate(() => chrome.tabs.query({}));
    const originalActive = beforeTabs.find(tab => tab.windowId === fixture.windowA && tab.active); assert(originalActive);
    const beforeTargets = new Set(browser.targets());
    const created = await arcifyOptions.evaluate(options => chrome.tabs.create(options), { windowId: fixture.windowA, url, active: true });
    report.overlayRecovery = { nonce, sourceTabId: created.id, checkpoints: [] };
    const record = async observation => { report.overlayRecovery.checkpoints.push(observation); await saveReport(); };
    let targetsCdp, primaryError, evidence;
    try {
        const source = await attachCreatedFixtureTab(created, async () => {
            const sourceTab = await poll(() => tab(created.id), tab => tab.status === 'complete' && tab.url === url && !tab.pendingUrl,
                'exact nonce-bearing recovery source settled');
            assert.equal(sourceTab.windowId, fixture.windowA);
            const freshTabs = (await arcifyOptions.evaluate(() => chrome.tabs.query({}))).filter(tab => !beforeTabs.some(old => old.id === tab.id));
            assert.deepEqual(freshTabs.map(tab => tab.id), [created.id], 'Recovery setup creates only its exact source tab.');
            const target = await poll(async () => {
                const fresh = browser.targets().filter(target => target.type() === 'page' && !beforeTargets.has(target));
                assert(fresh.length <= 1, 'Do not guess among multiple fresh recovery page targets.');
                return fresh.length === 1 && fresh[0].url() === url ? fresh[0] : null;
            }, Boolean, 'one exact fresh recovery source target');
            return { sourceTab, page: await observePage(await target.page()) };
        }, id => arcifyOptions.evaluate(id => chrome.tabs.remove(id), id));
        targetsCdp = await browser.target().createCDPSession();
        const readTargets = async () => (await targetsCdp.send('Target.getTargets')).targetInfos;
        evidence = await exerciseOverlayRecovery({ browser, ...source, arcifyOptions, spotlightId, ui, poll, record, screenshot,
            reloadSpotlight: async () => (await reloadPairedExtension('spotlight', { preserveForeground: true })).evidence,
            stopSpotlightWorker: async () => {
                const url = `chrome-extension://${spotlightId}/background.js`;
                const target = browser.targets().find(target => target.type() === 'service_worker' && target.url() === url); assert(target);
                const worker = await target.worker(), observations = [];
                await terminateObservedWorker({ worker, url, readTargets,
                    releaseNetwork: async () => {
                        const network = await networkTargets.get(target); assert(network);
                        const id = network.id(); await network.detach(); networkTargets.delete(target); return id;
                    },
                    record: async observation => { observations.push(observation); await record({ phase: 'recovery-worker-stop', observation }); }
                });
                // No page/peer/status/worker evaluation after close. The exercise
                // now performs its final raw absence read and one guarded send.
                return { observations };
            },
            observeReplacementWorker: target => blockExternalHttps(target),
            verifySidebar: verifyRecoveredOverlaySidebar });
        assert.deepEqual(evidence.cases.map(item => item.kind), ['dormant', 'cold-worker', 'marked-orphan', 'unmarked-legacy-shape']);
        report.overlayRecovery.evidence = evidence;
        return evidence;
    } catch (error) { primaryError = error; throw error; }
    finally {
        const cleanup = { removedTabIds: [], failures: [] };
        try {
            const current = await arcifyOptions.evaluate(() => chrome.tabs.query({}));
            const helpers = current.filter(tab => tab.windowId === fixture.windowA && (tab.url === helperUrl || tab.pendingUrl === helperUrl) && !beforeTabs.some(old => old.id === tab.id));
            // These exact new helper identities are captured even when the
            // exercise throws after a native fallback and cannot return evidence.
            cleanup.helpers = helpers; assert(helpers.length <= 1, 'Unexpected extra recovery helpers fail cleanup rather than broadening deletion.');
            for (const helper of helpers) {
                assert(!helper.pendingUrl || helper.pendingUrl === helperUrl, 'Never remove a helper navigating outside its exact owned URL.');
                await arcifyOptions.evaluate(id => chrome.tabs.remove(id), helper.id); cleanup.removedTabIds.push(helper.id);
            }
        } catch (error) { cleanup.failures.push({ phase: 'helper', message: error.message }); }
        try {
            const present = await arcifyOptions.evaluate(id => chrome.tabs.query({}).then(tabs => tabs.some(tab => tab.id === id)), created.id);
            if (present) { await arcifyOptions.evaluate(id => chrome.tabs.remove(id), created.id); cleanup.removedTabIds.push(created.id); }
            await activate(originalActive.id);
        } catch (error) { cleanup.failures.push({ phase: 'source', message: error.message }); }
        try { await targetsCdp?.detach(); } catch (error) { cleanup.failures.push({ phase: 'raw-target-observer', message: error.message }); }
        report.overlayRecovery.cleanup = cleanup; await saveReport();
        if (cleanup.failures.length) {
            if (primaryError) primaryError.recoveryCleanupErrors = cleanup.failures;
            else throw new Error(`Recovery cleanup failed: ${JSON.stringify(cleanup.failures)}`);
        }
    }
}

// Retain the same raw-target, original-view, registry and fresh-identity proof
// for every real reload, including Favorite continuity acceptance.
async function reloadPairedExtension(name, { preserveForeground = false } = {}) {
    const observingCase=report.checks.find(check=>check.status==='running')?.caseIndex;
    if(name==='arcify'&&[40,41].includes(observingCase))await earlyTimeline.beforeReload(observingCase);
    assert(['arcify', 'spotlight'].includes(name));
    assert(!preserveForeground || name === 'spotlight', 'Only overlay recovery reloads preserve foreground.');
    const id = name === 'arcify' ? arcifyId : spotlightId;
    const page = name === 'arcify' ? arcifyOptions : spotlightOptions;
    const url = `chrome-extension://${id}/background.js`;
    const workerTarget = browser.targets().find(target => target.type() === 'service_worker' && target.url() === url);
    assert(workerTarget);
    const worker = await workerTarget.worker();
    const targetsCdp = await browser.target().createCDPSession();
    const viewCdp = await page.target().createCDPSession();
    const defaultContexts = new Set();
    let collectingInitialContexts = true;
    const view = { url: page.url(), contexts: [], invalidations: [] };
    viewCdp.on('Runtime.executionContextCreated', ({ context }) => {
        view.contexts.push(context);
        if (collectingInitialContexts && context.auxData?.isDefault) defaultContexts.add(context.id);
    });
    viewCdp.on('Runtime.executionContextDestroyed', event => {
        if (defaultContexts.has(event.executionContextId)) view.invalidations.push(event);
    });
    viewCdp.on('Runtime.executionContextsCleared', () => view.invalidations.push({ allContextsCleared: true }));
    report.extensionReloads ||= [];
    const evidence = { name, view, preserveForeground, observations: [], registry: [] };
    let onboardingBefore = null;
    const expected = { ...report.extensions[name], path: resolve(name === 'arcify' ? ROOT : COMPANION, 'dist') };
    const readRegistry = async () => (await targetsCdp.send('Extensions.getExtensions')).extensions;
    const recordRegistry = async (phase, extensions) => { evidence.registry.push({ phase, extensions, observedAt: new Date().toISOString() }); await saveReport(); };
    report.extensionReloads.push(evidence);
    try {
        onboardingBefore = name === 'arcify' ? await page.evaluate(readReloadOnboardingState) : null;
        if (onboardingBefore) evidence.onboardingBefore = onboardingBefore;
        const installedBefore = await readRegistry();
        await recordRegistry('before-reload', installedBefore);
        assert.equal(findInstalledExtension(installedBefore, expected).enabled, true);
        await viewCdp.send('Runtime.enable');
        collectingInitialContexts = false;
        assert(defaultContexts.size > 0, 'The original extension options realm must be observed before reload.');
        const readTargets = async () => (await targetsCdp.send('Target.getTargets')).targetInfos;
        const original = await reloadObservedExtension({ url, readTargets,
            releaseObservers: async () => {
                const network = await networkTargets.get(workerTarget);
                assert(network, 'The fixture-owned worker network session must be tracked.');
                evidence.detachedNetworkSessionId = network.id();
                await network.detach();
                networkTargets.delete(workerTarget);
                evidence.detachedWorkerSessionId = worker.client.id();
                await worker.client.detach();
            },
            reload: () => requestObservedExtensionReload(page, ui, { name, preserveForeground }),
            viewInvalidated: async () => { view.closed = page.isClosed(); return view.closed || view.invalidations.length > 0; },
            record: async observation => { evidence.observations.push({ ...observation, observedAt: new Date().toISOString() }); await saveReport(); }
        });
        await waitForEnabledExtension(readRegistry, expected, extensions => recordRegistry('after-unload', extensions));
        // A reloaded MV3 worker need not stay running without an event.
        // Reconnect through the same fresh settings/peer check a user uses.
        const reopened = await observePage(await browser.newPage());
        await reopened.goto(`chrome-extension://${id}/options.html`);
        if (name === 'arcify') arcifyOptions = reopened; else spotlightOptions = reopened;
        if (!page.isClosed()) await page.close();
        if (name === 'arcify') {
            evidence.onboarding = await waitForExpectedReloadOnboarding({
                before: onboardingBefore, extensionId: id, readState: () => reopened.evaluate(readReloadOnboardingState), poll,
                readDocument: async (_tab, onboardingUrl) => {
                    const pages = (await browser.pages()).filter(candidate => candidate.url() === onboardingUrl);
                    assert.equal(pages.length, 1, 'Expected one exact onboarding document, without ambiguous URL selection');
                    const onboarding = await observePage(pages[0]);
                    await onboarding.waitForFunction(() => document.readyState === 'complete', { polling: 50, timeout: 20_000 });
                    return onboarding.evaluate(readReloadOnboardingDocument);
                }
            });
            await saveReport();
            await clickUI(spotlightOptions, '#refresh-connection', '#refresh-connection:not([disabled])');
            await spotlightOptions.waitForSelector('#connection-status[data-state="connected"]');
        } else {
            await clickUI(arcifyOptions, '#bridgeCheck', '#bridgeCheck:not([disabled])');
            await arcifyOptions.waitForSelector('#bridgeStatus[data-state="connected"]');
        }
        const after = await poll(readTargets, targets => targets.some(target => target.type === 'service_worker' && target.url === url && target.targetId !== original.targetId), 'the reloaded extension worker');
        evidence.replacement = findExactWorkerTarget(after, url);
        assert.notEqual(evidence.replacement.targetId, original.targetId);
        const replacement = await browser.waitForTarget(target => target !== workerTarget && target.type() === 'service_worker' && target.url() === url);
        await blockExternalHttps(replacement);
        evidence.identity = await waitForExtensionWorkerIdentity(await replacement.worker(), id);
    } finally {
        try { await recordRegistry('final', await readRegistry()); }
        catch (error) { report.diagnostics.push({ type: 'reload-registry-read', message: error.message }); }
        await viewCdp.detach().catch(error => report.diagnostics.push({ type: 'reload-view-detach', message: error.message }));
        await targetsCdp.detach();
        await saveReport();
    }
    if(name==='arcify'&&[40,41].includes(observingCase))await earlyTimeline.afterReload(observingCase);
    return { evidence, arcifyOptions, spotlightOptions };
}

await mkdir(OUTPUT, { recursive: true });
try {
    report.environment.arcifyHead = head(ROOT);
    report.environment.spotlightHead = head(COMPANION);
    report.environment.expectedSpotlightHead = PINNED_SPOTLIGHT;
    if ('little-arc' === report.runMode) {
        report.environment.acceptanceContext = process.env.ARCIFY_LITTLE_ARC_UX === '1' ? readLittleArcUxContext(process.env,report.environment.arcifyHead) : readLittleArcAcceptanceContext(process.env, report.environment.arcifyHead);
        report.environment.expectedSpotlightHead = process.env.ARCIFY_LITTLE_ARC_UX === '1' ? report.environment.acceptanceContext.spotlightHead : PINNED_LITTLE_ARC_SPOTLIGHT;
        assert.equal(process.env.ARCIFY_SPOTLIGHT_HEAD, report.environment.expectedSpotlightHead, 'Little Arc job must declare the reviewed companion pin.');
    }
    assert.equal(report.environment.spotlightHead, report.environment.expectedSpotlightHead, 'Companion must match the reviewed pinned commit for this run mode.');
    if (process.env.ARCIFY_TEST_HEAD) assert.equal(report.environment.arcifyHead, process.env.ARCIFY_TEST_HEAD);
    report.environment.puppeteer = JSON.parse(await readFile(resolve(ROOT, 'scripts/paired-chrome-runtime/node_modules/puppeteer-core/package.json'), 'utf8')).version;
    assert.equal(report.environment.puppeteer, '25.12.0', 'Paired CI must use its isolated, reviewed browser driver.');
    await step(stepNames[0], async () => {
        validateNamespaceLaunchEnvironment(process.env, process.getuid?.());
        const chromeExecutable = await puppeteer.executablePath('chrome');
        assert.equal(chromeExecutable, CHROME_EXECUTABLE, 'The installed stable channel must resolve to the expected system browser.');
        try {
            report.environment.chromeRuntime = await inspectInstalledChromeRuntime(chromeExecutable);
        } catch (error) {
            report.environment.chromeRuntime = error.chromeRuntimeEvidence || { path: CHROME_EXECUTABLE, validated: false };
            throw error;
        }
        await saveReport();
        profile = await mkdtemp(resolve(process.env.RUNNER_TEMP || tmpdir(), 'paired-chrome-'));
        // enableExtensions enables Puppeteer's documented extension-debugging API.
        // Installed stable Chrome has the runner's existing AppArmor allowance.
        // Require its namespace sandbox; do not select/repair a setuid helper or
        // change permission, AppArmor, sysctl or other policy settings.
        // No sandbox-disabling or web-security-disabling fallback flags.
        const launch = launchOptions = snapshotChromeLaunchOptions({ channel: 'chrome', headless: false, pipe: true, enableExtensions: true, dumpio: true, userDataDir: profile, timeout: 60_000, protocolTimeout: 30_000, defaultViewport: { width: 1280, height: 900 } });
        report.environment.requestedLaunch = { ...launch, userDataDir: '<fresh disposable runner profile>' };
        validateChromeLaunchArguments(await puppeteer.defaultArgs(structuredClone(launch)));
        browser = await puppeteer.launch(structuredClone(launch));
        report.environment.chromeExecutable = browser.process().spawnfile;
        report.environment.chromeArguments = browser.process().spawnargs.map(arg => arg.startsWith('--user-data-dir=') ? '--user-data-dir=<disposable-profile>' : arg);
        assert.equal(report.environment.chromeExecutable, CHROME_EXECUTABLE, 'Unexpected actual spawned Chrome executable.');
        validateChromeLaunchArguments(report.environment.chromeArguments);
        try {
            report.environment.chromeProcess = await inspectChromeProcessRuntime(browser.process().pid);
        } catch (error) {
            report.environment.chromeProcess = error.chromeProcessEvidence || { validated: false };
            throw error;
        }
        report.environment.chromeVersion = await browser.version();
        assert.equal(report.environment.chromeVersion, `Chrome/${report.environment.chromeRuntime.package.browserVersion}`, 'Actual Chrome version must match the recorded installed package.');
        report.environment.chromeUserAgent = await browser.userAgent();
        const browserSession = await browser.target().createCDPSession();
        try {
            report.environment.browserProtocol = await browserSession.send('Browser.getVersion');
            assert.equal(report.environment.browserProtocol.product, report.environment.chromeVersion);
        } finally { await browserSession.detach(); }
        const lifecycleSession = await browser.target().createCDPSession();
        observeTargetDiagnostics(lifecycleSession, 'browser', event => report.targetLifecycle.push(event));
        await lifecycleSession.send('Target.setDiscoverTargets', { discover: true });
        browser.on('targetcreated', target => { blockExternalHttps(target).catch(error => report.diagnostics.push({ type: 'network-blocking', message: error.message })); });
        const sandboxPage = await observePage(await browser.newPage());
        await sandboxPage.goto('chrome://sandbox/', { waitUntil: 'domcontentloaded' });
        await sandboxPage.waitForFunction(() => document.querySelector('#sandbox-status tr') && document.getElementById('evaluation')?.textContent.trim());
        const sandboxStatus = await sandboxPage.evaluate(() => ({
            url: location.href, title: document.title, bodyText: document.body.innerText,
            evaluation: document.getElementById('evaluation')?.textContent || '',
            rows: [...document.querySelectorAll('#sandbox-status tr')].map(row => {
                const cells = row.querySelectorAll('td');
                return { name: cells[0]?.textContent || '', value: cells[1]?.textContent || '' };
            })
        }));
        report.environment.chromeSandbox = { ...sandboxStatus, capturedAt: new Date().toISOString(), validated: false };
        await writeFile(resolve(OUTPUT, 'chrome-sandbox-status.txt'), sandboxStatus.bodyText);
        await screenshot(sandboxPage, 'actual-chrome-sandbox-status');
        // Preserve the diagnostic screenshot and raw report even if this fails.
        report.environment.chromeSandbox.validation = validateChromeNamespaceSandboxStatus(sandboxStatus);
        report.environment.chromeSandbox.validated = true;
        await saveReport();
        await sandboxPage.close();
        // Explicitly approved normal Developer-mode UI, scoped to this disposable
        // CI profile. A policy-controlled/disabled setting is a hard stop.
        const extensionsPage = await observePage(await browser.newPage());
        await extensionsPage.goto('chrome://extensions/');
        report.environment.developerModeUi = { observations: [] };
        await ui(extensionsPage, 'Enable normal Chrome Developer mode', async () => {
            report.environment.developerModeUi.result = await enableDeveloperModeViaUi({
                read: () => extensionsPage.evaluate(readDeveloperModeDomState),
                record: async observation => {
                    report.environment.developerModeUi.observations.push({ ...observation, observedAt: new Date().toISOString() });
                    await saveReport();
                },
                click: async () => {
                    const handle = await extensionsPage.evaluateHandle(() => document.querySelector('extensions-manager')
                        .shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode'));
                    try {
                        const fresh = await extensionsPage.evaluate(readDeveloperModeDomState);
                        assert(developerModeStateReady(fresh) && !fresh.manager.inDevMode, 'Developer-mode state changed before real input; stop.');
                        await handle.asElement().click();
                    } finally { await handle.dispose(); }
                }
            });
            await screenshot(extensionsPage, 'developer-mode-enabled-unmanaged-disposable-profile');
        });
        await extensionsPage.close();
        arcifyId = await browser.installExtension(resolve(ROOT, 'dist'));
        spotlightId = await browser.installExtension(resolve(COMPANION, 'dist'));
        assert.match(arcifyId, /^[a-p]{32}$/); assert.match(spotlightId, /^[a-p]{32}$/); assert.notEqual(arcifyId, spotlightId);
        report.extensions = {};
        for (const [name, id] of [['arcify', arcifyId], ['spotlight', spotlightId]]) {
            const target = await browser.waitForTarget(target => target.type() === 'service_worker' && target.url() === `chrome-extension://${id}/background.js`, { timeout: 30_000 });
            await blockExternalHttps(target);
            const worker = await target.worker();
            observeTargetDiagnostics(worker.client, `worker:${name}:${target.url()}`, event => report.targetLifecycle.push(event));
            const diagnostics = await target.createCDPSession();
            report.workerContexts ||= [];
            const workerExceptions = [];
            diagnostics.on('Runtime.executionContextCreated', event => report.workerContexts.push({ extension: name, type: 'context', ...event.context }));
            diagnostics.on('Runtime.exceptionThrown', event => {
                workerExceptions.push(event.exceptionDetails);
                report.workerContexts.push({ extension: name, type: 'exception', ...event.exceptionDetails });
            });
            let actual;
            try {
                await diagnostics.send('Runtime.enable');
                const started = Date.now();
                actual = await waitForExtensionWorkerIdentity(worker, id, async observation => {
                    report.workerReadiness ||= [];
                    report.workerReadiness.push({ extension: name, targetUrl: target.url(), elapsedMs: Date.now() - started, observedAt: new Date().toISOString(), ...observation });
                    await saveReport();
                });
            } finally {
                await diagnostics.detach().catch(error => report.diagnostics.push({ type: 'worker-diagnostics-detach', message: error.message }));
                await saveReport();
            }
            assertNoWorkerExceptions(workerExceptions);
            assert.equal(actual.id, id);
            report.extensions[name] = { id, name: actual.manifest.name, version: actual.manifest.version, workerUrl: target.url() };
        }
        const installedSession = await browser.target().createCDPSession();
        try {
            report.installedExtensions = (await installedSession.send('Extensions.getExtensions')).extensions;
            for (const name of ['arcify', 'spotlight']) {
                const expected = { ...report.extensions[name], path: resolve(name === 'arcify' ? ROOT : COMPANION, 'dist') };
                assert.equal(findInstalledExtension(report.installedExtensions, expected).enabled, true);
            }
        } finally { await installedSession.detach(); await saveReport(); }
        for (const page of await browser.pages()) if (/installation-onboarding\.html/.test(page.url())) await page.close();
        arcifyOptions = await observePage(await browser.newPage());
        await arcifyOptions.goto(`chrome-extension://${arcifyId}/options.html`);
        await screenshot(arcifyOptions, 'installed-arcify-options');
        spotlightOptions = await observePage(await browser.newPage());
        await spotlightOptions.goto(`chrome-extension://${spotlightId}/options.html`);
        return report.extensions;
    });
    await step(stepNames[1], async () => {
        const controlWindow = await spotlightOptions.evaluate(async () => (await chrome.windows.getCurrent()).id);
        const unpaired = await external(spotlightOptions, arcifyId, 'hello', { windowId: controlWindow });
        assert.equal(unpaired.ok, false); assert.equal(unpaired.error.code, 'UNAUTHORIZED'); assert.equal('snapshot' in unpaired, false);
        await arcifyOptions.waitForFunction(() => document.getElementById('bridgeStatus')?.textContent.includes('Standalone'), { polling: 50 }); await typeUI(arcifyOptions, '#bridgePeerId', spotlightId); await clickUI(arcifyOptions, '#bridgeSave');
        await poll(() => arcifyOptions.evaluate(() => chrome.storage.local.get('arcifyBridgePeerId')), result => result.arcifyBridgePeerId === spotlightId, 'Arcify pairing save');
        await arcifyOptions.waitForSelector('#bridgeStatus[data-state="pending"]');
        assert.equal(await arcifyOptions.$eval('#bridgeSavedPeerId', node => node.textContent), spotlightId);
        await screenshot(arcifyOptions, 'arcify-first-awaiting-approval');
        await spotlightOptions.waitForSelector('#arcify-peer-id:not([disabled])');
        await typeUI(spotlightOptions, '#arcify-peer-id', arcifyId); await clickUI(spotlightOptions, '#save-connection');
        await spotlightOptions.waitForSelector('#connection-status[data-state="connected"]');
        await clickUI(arcifyOptions, '#bridgeCheck');
        await arcifyOptions.waitForFunction(() => document.getElementById('bridgeStatus').textContent.includes('Connected to Spotlight'));
        // Repeat in the opposite order: saving locally succeeds even while the
        // companion rejects hello. Neither save silently approves an unknown ID.
        await clickUI(arcifyOptions, '#bridgeDisconnect');
        await arcifyOptions.waitForSelector('#bridgeStatus[data-state="disabled"]');
        await clickUI(spotlightOptions, '#disconnect-connection');
        await spotlightOptions.waitForSelector('#connection-status[data-state="disabled"]');
        await typeUI(spotlightOptions, '#arcify-peer-id', arcifyId);
        await clickUI(spotlightOptions, '#save-connection');
        await spotlightOptions.waitForSelector('#connection-status[data-state="pending"]');
        assert((await spotlightOptions.$eval('#saved-peer-id', node => node.textContent)).includes(arcifyId));
        await screenshot(spotlightOptions, 'spotlight-first-awaiting-approval');
        await typeUI(arcifyOptions, '#bridgePeerId', spotlightId);
        await clickUI(arcifyOptions, '#bridgeSave');
        await arcifyOptions.waitForSelector('#bridgeStatus[data-state="connected"]');
        await screenshot(arcifyOptions, 'paired-arcify-options');
        await clickUI(spotlightOptions, '#refresh-connection');
        await spotlightOptions.waitForSelector('#connection-status[data-state="connected"]');
        await screenshot(spotlightOptions, 'paired-spotlight-options');
        return { pairingOrders: ['arcify-first', 'spotlight-first'], unpairedError: unpaired.error.code, arcifyStatus: await arcifyOptions.$eval('#bridgeStatus', node => node.textContent), spotlightStatus: await spotlightOptions.$eval('#connection-status-message', node => node.textContent) };
    });
    await step(stepNames[2], async () => {
        const titles = { '/source-a': 'Pair Source A', '/alpha': 'Pair Alpha Target', '/source-b': 'Pair Source B', '/beta': 'Pair Beta Target', '/duplicate': 'Pair Shared URL', '/current-navigation': 'Pair Current Navigation', '/helper-open': 'Pair Helper Open', '/sync-off-open': 'Pair Sync Off Open', '/journal-open': 'Pair Journal Open', '/sidebar-match': 'Open Arcify sidebar', '/logical-one': 'Logical Tab One', '/logical-two': 'Logical Tab Two', '/today-selection-one': 'Today Selection One', '/today-selection-two': 'Today Selection Two', '/today-selection-four': 'Today Selection Four', '/today-selection-five': 'Today Selection Five', '/today-selection-six': 'Today Selection Six' };
        server = createServer((request, response) => {
            if (serveLittleArcFixture(request, response)) return;
            if (serveSpotlightActionFixture(request, response)) return;
            if (serveSpotlightNavigationFixture(request, response)) return;
            if (serveSpotlightTabFixture(request, response)) return;
            if (serveSpotlightSplitFixture(request, response)) return;
            if (serveSpotlightArchiveFixture(request, response)) return;
            const recovery = overlayRecoveryFixtureResponse(request.url);
            if (recovery) {
                response.writeHead(200, { 'content-type': recovery.type, 'content-security-policy': recovery.csp, 'cache-control': 'no-store' });
                response.end(recovery.body); return;
            }
            if (serveNativeSplitFixture(request, response)) return;
            if (serveTabMenuFixture(request, response)) return;
            if (serveTodayMoveFixture(request, response)) return;
            if (serveSavedMoveFixture(request, response)) return;
            if (serveTodayOrderFixture(request, response)) return;
            if (serveOrdinaryFavoriteFixture(request, response)) return;
            if (serveFavoriteIconFixture(request, response)) return;
            const path = new URL(request.url, 'http://localhost').pathname;
            if (path === '/keyboard-host' || path === '/keyboard-host.js') {
                response.writeHead(200, { 'content-type':path.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8', 'content-security-policy':KEYBOARD_CSP, 'cache-control':'no-store' });
                response.end(path.endsWith('.js') ? KEYBOARD_SCRIPT : KEYBOARD_HTML);
                return;
            }
            const title = titles[path] || 'Pair Local Fixture';
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
            response.end(`<!doctype html><html><head><title>${title}</title><link rel="icon" href="data:,"></head><body style="font:24px system-ui;padding:3rem;background:#eef2ff"><h1>${title}</h1><p>Local GitHub Actions test page. No external resources.</p></body></html>`);
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${server.address().port}`;
        fixture = await arcifyOptions.evaluate(async (base,withFolderReceipt) => {
            await chrome.storage.sync.set({ syncTabGroups: false });
            const root = (await chrome.bookmarks.search({ title: 'Arcify' })).find(node => !node.url);
            if (!root) throw new Error('Arcify failed to create its root bookmark folder.');
            const folders = {};
            for (const [key, title] of [['work', 'Pair Work'], ['personal', 'Pair Personal'], ['empty', 'Pair Empty']]) folders[key] = await chrome.bookmarks.create({ parentId: root.id, title });
            const nested = await chrome.bookmarks.create({ parentId: folders.work.id, title: 'Pair Nested' });
            const one = await chrome.bookmarks.create({ parentId: nested.id, title: 'Pair Twin One', url: `${base}/duplicate` });
            const two = await chrome.bookmarks.create({ parentId: nested.id, title: 'Pair Twin Two', url: `${base}/duplicate` });
            const discovered = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'get' });
            if (!discovered.success) throw new Error(discovered.error);
            const spaces = Object.fromEntries(Object.entries(folders).map(([key, folder]) => [key, discovered.spaces.find(space => space.bookmarkFolderId === folder.id).id]));
            const a = await chrome.windows.create({ type: 'normal', url: [`${base}/source-a`, `${base}/alpha`], focused: true });
            const b = await chrome.windows.create({ type: 'normal', url: [`${base}/source-b`, `${base}/beta`], focused: false });
            const tabA = await chrome.tabs.query({ windowId: a.id }); const tabB = await chrome.tabs.query({ windowId: b.id });
            const idFor = (tabs, suffix) => tabs.find(tab => (tab.url || tab.pendingUrl) === `${base}${suffix}`).id;
            const sourceA = idFor(tabA, '/source-a'), alpha = idFor(tabA, '/alpha'), sourceB = idFor(tabB, '/source-b'), beta = idFor(tabB, '/beta');
            for (const [tabId, spaceId] of [[sourceA, spaces.work], [alpha, spaces.personal], [sourceB, spaces.work], [beta, spaces.work]]) {
                const assigned = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'assign', tabId, spaceId });
                if (!assigned.success) throw new Error(assigned.error);
            }
            await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'activate', windowId: a.id, spaceId: spaces.work });
            await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'activate', windowId: b.id, spaceId: spaces.work });
            return { ...(withFolderReceipt?{earlyFolderIds:Object.fromEntries(Object.entries(folders).map(([key,folder])=>[key,folder.id]))}:{}), base, windowA: a.id, windowB: b.id, sourceA, alpha, sourceB, beta, spaces, bookmarks: { one: one.id, two: two.id }, initialSpaceOrder: discovered.spaces.map(space => space.id) };
        }, base,earlyMode);
        report.fixture = fixture;
        sourcePage = await pageForUrl(`${base}/source-a`);
        await poll(() => tab(fixture.alpha), tab => tab.title === 'Pair Alpha Target' && tab.status === 'complete', 'local target page load');
        await poll(() => Promise.all([tab(fixture.sourceA), tab(fixture.alpha), tab(fixture.sourceB), tab(fixture.beta)]), tabs => tabs.every(tab => tab.status === 'complete' && tab.url?.startsWith(base)), 'all local fixture pages loaded');
        const a = await snapshot(); const b = await snapshot(fixture.windowB);
        assert.deepEqual(a.spaces.map(space => space.id), fixture.initialSpaceOrder);
        assert(a.tabs.every(tab => tab.windowId === fixture.windowA)); assert(!a.tabs.some(tab => tab.id === fixture.beta));
        assert(b.tabs.every(tab => tab.windowId === fixture.windowB)); assert(!b.tabs.some(tab => tab.id === fixture.alpha));
        assert.deepEqual(a.spaces.find(space => space.id === fixture.spaces.empty).tabIds, []);
        assert.equal(a.bookmarks.filter(item => Object.values(fixture.bookmarks).includes(item.id)).length, 2);
        for (const id of [fixture.sourceA, fixture.alpha, fixture.sourceB, fixture.beta]) assert.equal((await tab(id)).groupId, -1);
        await ui(sourcePage, 'Capture local window A', () => screenshot(sourcePage, 'local-window-a'));
        const sourceBPage = await pageForUrl(`${base}/source-b`);
        await ui(sourceBPage, 'Capture local window B', () => screenshot(sourceBPage, 'local-window-b'));
        await activate(fixture.sourceA);
        fixture.windowBBaseline = await windowBState();
        return { windowA: a.windowId, windowB: b.windowId, spaceOrder: a.spaces.map(space => space.id), duplicateBookmarkIds: fixture.bookmarks };
    });
    // Supplemental runs share setup, but never depend on unrelated
    // full-suite cases or retry a failed case in an already-mutated profile.
    if (report.runMode === 'full' || earlyMode) {
    await step(stepNames[3], async () => {
        // Keep the real sidebar document mounted while Spotlight changes spaces.
        // Checking snapshots alone misses a stale visible space and selected chip.
        sidebarFixture = await newTabPage(`chrome-extension://${arcifyId}/sidebar.html`);
        await sidebarFixture.page.waitForSelector('#spacesList > .space');
        await activate(fixture.sourceA);
        await assertSidebarSpace(fixture.spaces.work);
        const beforeCount = (await tabsIn(fixture.windowA)).length;
        await launchOverlay(); await search(sourcePage, 'Pair Alpha Target');
        await sourcePage.waitForFunction(() => document.getElementById('arcify-spotlight-host')?.shadowRoot?.querySelector('[data-testid="spotlight-frame"]')?.contentDocument?.body.textContent.includes('Pair Alpha Target'));
        await screenshot(sourcePage, 'overlay-live-tab-search'); await clickResult(sourcePage, 'Pair Alpha Target');
        await poll(() => tab(fixture.alpha), tab => tab.active, 'exact live-tab selection');
        const state = await snapshot(); assert.equal(state.activeSpaceId, fixture.spaces.personal);
        assert.equal((await tabsIn(fixture.windowA)).length, beforeCount);
        assert.equal((await snapshot(fixture.windowB)).activeSpaceId, fixture.spaces.work);
        const renderedSidebar = await assertSidebarSpace(fixture.spaces.personal);
        await screenshot(sidebarFixture.page, 'sidebar-rendered-nonempty-space-after-spotlight-selection');
        return { selectedTabId: fixture.alpha, selectedSpaceId: state.activeSpaceId, renderedSidebar, tabCountUnchanged: true };
    });
    await step(stepNames[4], async () => {
        const opened = [];
        const renderedBookmarkTitles = [];
        for (const [title, bookmarkId] of [['Pair Twin One', fixture.bookmarks.one], ['Pair Twin Two', fixture.bookmarks.two], ['Pair Twin One', fixture.bookmarks.one]]) {
            await launchOverlay(); await search(sourcePage, 'Pair Twin');
            await screenshot(sourcePage, `bookmark-search-${title}`); await clickResult(sourcePage, title);
            const state = await poll(snapshot, state => state.bookmarks.find(bookmark => bookmark.id === bookmarkId)?.tabId, `bookmark ${bookmarkId} binding`);
            const id = state.bookmarks.find(bookmark => bookmark.id === bookmarkId).tabId;
            await poll(() => tab(id), tab => tab.active, `bookmark ${bookmarkId} activation`); opened.push(id);
            await assertSidebarSpace(fixture.spaces.work);
            await poll(() => tab(id), tab => tab.status === 'complete' && tab.title === 'Pair Shared URL', 'live page title differs from its saved bookmark title');
            await sidebarFixture.page.waitForFunction(({ id, title, spaceId }) => {
                const space = [...document.querySelectorAll('#spacesList > .space')].find(space => space.dataset.spaceId === spaceId);
                return space?.querySelector(`.pinned-tabs .tab[data-tab-id="${id}"] .tab-title-display`)?.textContent === title;
            }, { polling: 50 }, { id, title, spaceId: fixture.spaces.work });
            renderedBookmarkTitles.push({ bookmarkId, tabId: id, title });
        }
        assert.notEqual(opened[0], opened[1]); assert.equal(opened[0], opened[2]);
        const duplicateTabs = (await tabsIn(fixture.windowA)).filter(tab => tab.url === `${fixture.base}/duplicate`);
        assert.equal(duplicateTabs.length, 2);
        fixture.duplicateTabs = opened.slice(0, 2);
        await screenshot(sidebarFixture.page, 'sidebar-reopened-duplicate-bookmarks-keep-saved-titles');
        return { bookmarkIds: fixture.bookmarks, tabIds: fixture.duplicateTabs, renderedBookmarkTitles, repeatReusedExactIdentity: true };
    });
    await step(stepNames[5], async () => {
        const count = (await tabsIn(fixture.windowA)).length;
        await launchOverlay('current-tab'); await enterUrl(sourcePage, `${fixture.base}/current-navigation`);
        await poll(() => tab(fixture.sourceA), tab => tab.url === `${fixture.base}/current-navigation` && tab.status === 'complete', 'same-tab navigation');
        const state = await snapshot(); assert.equal(state.tabs.find(tab => tab.id === fixture.sourceA).spaceId, fixture.spaces.work);
        assert.equal((await tabsIn(fixture.windowA)).length, count);
        await screenshot(sourcePage, 'same-tab-url-navigation');
        return { tabId: fixture.sourceA, owner: fixture.spaces.work, tabCountUnchanged: true };
    });
    await step(stepNames[6], async () => {
        await activate(fixture.sourceA);
        const helper = await newTabPage(`chrome-extension://${spotlightId}/newtab.html`);
        await search(helper.page, 'Pair Empty'); const count = (await tabsIn(fixture.windowA)).length;
        await screenshot(helper.page, 'helper-search-empty-space'); await clickResult(helper.page, 'Pair Empty');
        await poll(snapshot, state => state.activeSpaceId === fixture.spaces.empty, 'empty-space selection');
        const renderedSidebar = await assertSidebarSpace(fixture.spaces.empty);
        await screenshot(sidebarFixture.page, 'sidebar-rendered-empty-space-after-spotlight-selection');
        assert.equal((await tabsIn(fixture.windowA)).length, count);
        assert.equal(helper.page.isClosed(), false); assert.equal((await tab(helper.tab.id)).id, helper.tab.id);
        await screenshot(helper.page, 'empty-space-helper-remains-open');
        await enterUrl(helper.page, `${fixture.base}/helper-open`);
        const state = await poll(snapshot, state => state.tabs.some(tab => tab.url === `${fixture.base}/helper-open`), 'helper-created destination');
        const destination = state.tabs.find(tab => tab.url === `${fixture.base}/helper-open`);
        assert.equal(destination.spaceId, fixture.spaces.empty); assert.notEqual(destination.id, helper.tab.id);
        await poll(() => tabsIn(fixture.windowA), tabs => !tabs.some(tab => tab.id === helper.tab.id), 'helper closure after successful new tab');
        await screenshot(await pageForUrl(`${fixture.base}/helper-open`), 'helper-created-owned-tab');
        return { emptySpaceId: fixture.spaces.empty, renderedSidebar, helperTabId: helper.tab.id, destinationTabId: destination.id };
    });
    await step(stepNames[7], async () => {
        await exerciseBookmarkFallback({apiPage:arcifyOptions,spotlightOptions,arcifyOptions,newTabPage,ui,screenshot,poll,fixture,
            spotlightId,arcifyId,search,sidebarInput,typeUI,clickUI,snapshot,
            record:async observation=>{report.bookmarkFallback=observation;await saveReport();}});
        const newtab = await newTabPage('chrome://newtab/');
        await newtab.page.waitForSelector('[data-testid="spotlight-input"]');
        const identity = await newtab.page.evaluate(() => ({ extensionId: chrome.runtime.id, url: location.href, title: document.title }));
        assert.equal(identity.extensionId, spotlightId);
        await screenshot(newtab.page, 'chrome-newtab-override');
        await arcifyOptions.evaluate(id => chrome.tabs.remove(id), newtab.tab.id);
        return identity;
    });
    await step(stepNames[8], async () => {
        const sidebar = sidebarFixture;
        await activate(sidebar.tab.id);
        await sidebar.page.waitForSelector('.space.active .temporary-tabs > #newTabBtn:not([disabled])');
        await sidebar.page.waitForSelector('#spacesList > .space');
        const before = new Set((await tabsIn(fixture.windowA)).map(tab => tab.id));
        await screenshot(sidebar.page, 'sidebar-html-regular-tab-not-native-sidepanel'); await clickUI(sidebar.page, '#newTabBtn');
        const after = await poll(() => tabsIn(fixture.windowA), tabs => tabs.some(tab => !before.has(tab.id) && tab.url === `chrome-extension://${spotlightId}/newtab.html`), 'sidebar button helper launch');
        const helper = after.find(tab => !before.has(tab.id) && tab.url === `chrome-extension://${spotlightId}/newtab.html`);
        const helperPage = await pageForUrl(helper.url); await helperPage.waitForSelector('[data-testid="spotlight-input"]');
        await screenshot(helperPage, 'sidebar-button-spotlight-helper');
        const response = await external(arcifyOptions, spotlightId, 'launch', { windowId: fixture.windowA, mode: 'new-tab' });
        assert.equal(response.ok, true);
        assert.equal((await tabsIn(fixture.windowA)).length, after.length, 'An active Spotlight helper must be reused.');
        await arcifyOptions.evaluate(ids => chrome.tabs.remove(ids), [helper.id, sidebar.tab.id]);
        return { surface: 'sidebar.html in regular tab', windowId: fixture.windowA, helperTabId: helper.id, repeatedLaunchReusedHelper: true };
    });
    await step(stepNames[9], async () => {
        const order = (await snapshot()).spaces.map(space => space.id);
        await arcifyOptions.reload({ waitUntil: 'domcontentloaded' });
        await arcifyOptions.waitForSelector('#syncTabGroups');
        assert.equal(await arcifyOptions.$eval('#syncTabGroups', element => element.checked), false);
        await clickUI(arcifyOptions, 'label.toggle-label[for="syncTabGroups"]');
        await poll(() => Promise.all([tab(fixture.sourceA), tab(fixture.sourceB), tab(fixture.alpha)]), tabs => tabs.every(tab => tab.groupId >= 0), 'one-way group projection');
        const a = await tab(fixture.sourceA), b = await tab(fixture.sourceB), personal = await tab(fixture.alpha);
        assert.notEqual(a.groupId, b.groupId); assert.notEqual(a.groupId, personal.groupId);
        const groups = await arcifyOptions.evaluate(ids => Promise.all(ids.map(id => chrome.tabGroups.get(id))), [a.groupId, b.groupId, personal.groupId]);
        assert.deepEqual(groups.map(group => group.title), ['Pair Work', 'Pair Work', 'Pair Personal']);
        assert.deepEqual(groups.map(group => group.windowId), [fixture.windowA, fixture.windowB, fixture.windowA]);
        assert.deepEqual((await snapshot()).spaces.map(space => space.id), order);
        await screenshot(arcifyOptions, 'group-sync-enabled-options');
        await clickUI(arcifyOptions, 'label.toggle-label[for="syncTabGroups"]');
        await poll(() => arcifyOptions.evaluate(() => chrome.storage.sync.get('syncTabGroups')), settings => settings.syncTabGroups === false, 'group sync disabled');
        const opened = await bridge('openTab', { spaceId: fixture.spaces.work, url: `${fixture.base}/sync-off-open` });
        assert.equal((await tab(opened.tabId)).groupId, -1);
        assert.equal((await tab(fixture.sourceA)).groupId, a.groupId, 'Turning sync off leaves existing groups unchanged.');
        assert.deepEqual(opened.snapshot.spaces.map(space => space.id), order);
        return { workGroups: [a.groupId, b.groupId], personalGroup: personal.groupId, ungroupedNewTabWhenOff: opened.tabId };
    });
    await step(stepNames[10], async () => {
        const before = await tabsIn(fixture.windowB);
        const wrongWindow = await external(spotlightOptions, arcifyId, 'activateTab', { windowId: fixture.windowA, tabId: fixture.beta });
        assert.equal(wrongWindow.ok, false); assert.equal(wrongWindow.error.code, 'STALE_TAB');
        const invalid = await external(spotlightOptions, arcifyId, 'openTab', { windowId: fixture.windowA, url: 'javascript:alert(1)' });
        assert.equal(invalid.ok, false); assert.equal(invalid.error.code, 'INVALID_REQUEST');
        const version = await spotlightOptions.evaluate(async ({ peerId, windowId }) => chrome.runtime.sendMessage(peerId, { type: 'arcify-bridge', version: 999, requestId: 'ci-wrong-version', command: 'snapshot', windowId }), { peerId: arcifyId, windowId: fixture.windowA });
        assert.equal(version.ok, false); assert.equal(version.error.code, 'VERSION_MISMATCH');
        assert.deepEqual((await tabsIn(fixture.windowB)).map(tab => [tab.id, tab.active]), before.map(tab => [tab.id, tab.active]));
        return { wrongWindow: wrongWindow.error.code, unsafeUrl: invalid.error.code, wrongVersion: version.error.code };
    });
    await step(stepNames[11], async () => {
        const url = `chrome-extension://${arcifyId}/background.js`;
        const workerTarget = await browser.waitForTarget(target => target.type() === 'service_worker' && target.url() === url);
        const worker = await workerTarget.worker();
        const cdp = await browser.target().createCDPSession();
        const readTargets = async () => (await cdp.send('Target.getTargets')).targetInfos;
        report.workerTermination = [];
        try {
            const requestId = `ci-journal-${crypto.randomUUID()}`;
            const payload = { spaceId: fixture.spaces.work, url: `${fixture.base}/journal-open` };
            const first = await bridge('openTab', payload, requestId);
            const before = await terminateObservedWorker({ worker, url, readTargets,
                releaseNetwork: async () => {
                    const network = await networkTargets.get(workerTarget);
                    assert(network, 'The fixture-owned worker network session must be tracked.');
                    const sessionId = network.id();
                    await network.detach();
                    networkTargets.delete(workerTarget);
                    return sessionId;
                },
                record: async observation => { report.workerTermination.push({ ...observation, observedAt: new Date().toISOString() }); await saveReport(); }
            });
            const repeated = await bridge('openTab', payload, requestId);
            assert.equal(repeated.tabId, first.tabId);
            assert.equal((await tabsIn(fixture.windowA)).filter(tab => tab.url === payload.url).length, 1);
            const after = await poll(readTargets, targets => targets.some(target => target.type === 'service_worker' && target.url === url && target.targetId !== before.targetId), 'a distinct raw Chrome worker after wake');
            const restarted = findExactWorkerTarget(after, url);
            assert.notEqual(restarted.targetId, before.targetId);
            const target = await browser.waitForTarget(target => target !== workerTarget && target.type() === 'service_worker' && target.url() === url);
            await blockExternalHttps(target);
            const identity = await waitForExtensionWorkerIdentity(await target.worker(), arcifyId);
            report.workerTermination.push({ phase: 'restarted', target: restarted, identity, observedAt: new Date().toISOString() });
            return { method: 'Puppeteer WebWorker.close', oldTargetId: before.targetId, restartedTargetId: restarted.targetId,
                repeatedRequestId: requestId, originalAndReplayedTabId: first.tabId, realWorkerRestarted: true };
        } finally { await cdp.detach(); await saveReport(); }
    });
    await step(stepNames[12], async () => {
        const before = await snapshot();
        for (const name of ['arcify', 'spotlight']) await reloadPairedExtension(name);
        await clickUI(spotlightOptions, '#refresh-connection', '#refresh-connection:not([disabled])'); await spotlightOptions.waitForSelector('#connection-status[data-state="connected"]');
        const after = await snapshot();
        assert.deepEqual(after.spaces.map(space => space.id), before.spaces.map(space => space.id));
        for (const tabId of [fixture.sourceA, fixture.alpha]) assert.equal(after.tabs.find(tab => tab.id === tabId)?.spaceId, before.tabs.find(tab => tab.id === tabId)?.spaceId);
        const replayed = await bridge('activateTab', { tabId: fixture.alpha }); assert.equal(replayed.tabId, fixture.alpha);
        await ui(spotlightOptions, 'Capture connected settings after reloads', () => screenshot(spotlightOptions, 'connected-after-both-extension-reloads'));
        return { reloadedExtensionIds: [arcifyId, spotlightId], stableSpaceIds: after.spaces.map(space => space.id), note: 'Extension reload is distinct from service-worker suspension and from a full Chrome restart. Existing page content scripts require a page refresh after extension reload.' };
    });
    await step(stepNames[13], async () => {
        const arcify = await arcifyOptions.evaluate(() => chrome.commands.getAll());
        const spotlight = await spotlightOptions.evaluate(() => chrome.commands.getAll());
        for (const name of ['toggleSpotlight', 'toggleSpotlightNewTab']) assert(spotlight.some(command => command.name === name));
        assert(arcify.some(command => command.name === '_execute_action'));
        await ui(arcifyOptions, 'Capture final Arcify settings', () => screenshot(arcifyOptions, 'final-arcify-settings'));
        await ui(spotlightOptions, 'Capture final Spotlight settings', () => screenshot(spotlightOptions, 'final-spotlight-settings'));
        return { arcify, spotlight, actualOsShortcutPressTested: false, nativeSidePanelTestedByThisCheck: false };
    });

    } // End verified prerequisites 0–13.
    if (report.runMode === 'full' || report.runMode === 'appearance-actions' || earlyMode) {
    await step(stepNames[33], () => exerciseSidebarAppearance({ apiPage:arcifyOptions,newTabPage,ui,screenshot,
        screenshotBytes:captured => readFile(resolve(OUTPUT,captured.filename)),snapshot,poll,fixture,arcifyId,
        record:async observation => { report.sidebarAppearance ||= []; report.sidebarAppearance.push(observation); await saveReport(); } }));

    } // Shared appearance prerequisite: case 33.

    if (report.runMode === 'full' || earlyMode) {
    await step(stepNames[34], () => exerciseManagementScroll({ apiPage:arcifyOptions,ui,screenshot,snapshot,poll,fixture,
        record:async observation => { report.managementScroll ||= []; report.managementScroll.push(observation); await saveReport(); },
        nativeSidebar:async () => {
            // Options reload in the appearance case intentionally replaces the old
            // observation document. Register fresh passive native-host evidence.
            await arcifyOptions.evaluate(() => {
                globalThis.__pairedSidebarEvents = [];
                chrome.sidePanel.onOpened.addListener(info => globalThis.__pairedSidebarEvents.push({ type:'opened', ...info }));
                chrome.sidePanel.onClosed.addListener(info => globalThis.__pairedSidebarEvents.push({ type:'closed', ...info }));
            });
            const helper = await newTabPage('chrome://newtab/');
            try {
                await waitSidebarCommand(helper.page);
                await search(helper.page, 'Open Arcify sidebar');
                await helper.page.waitForSelector(`${sidebarSelector}.selected`);
                const eventCount = (await nativePanelState()).events.length;
                await sidebarEnter(helper.page, 'Open native panel for genuine management scroll regression');
                await waitSidebarSuccess(helper.page);
                const evidence = await captureNativeSidebar(eventCount, 'native-panel-management-scroll-host-proof');
                const target = await browser.waitForTarget(target => target.url() === `chrome-extension://${arcifyId}/sidebar.html`);
                return { page:await observePage(await target.asPage()), evidence,
                    close:async () => { await closeNativeSidebar(); await arcifyOptions.evaluate(id => chrome.tabs.remove(id), helper.tab.id); } };
            } catch (error) {
                if ((await nativePanelState()).contexts.length) await closeNativeSidebar().catch(cleanup => { error.cleanupError = cleanup.message; });
                await arcifyOptions.evaluate(id => chrome.tabs.remove(id), helper.tab.id).catch(cleanup => { error.cleanupError = cleanup.message; });
                throw error;
            }
        } }));

    await step(stepNames[35], () => exerciseTodaySelection({ apiPage:arcifyOptions,newTabPage,ui,screenshot,
        snapshot,poll,fixture,arcifyId,spotlightId,search,
        record:async observation => { report.todaySelection ||= []; report.todaySelection.push(observation); await saveReport(); } }));

    // Menu fixtures own disposable data and finish before ordinary-Favorite
    // restart receipts are captured or a full restart changes window identities.
    await step(stepNames[37], () => exerciseSpaceContextBasics({ apiPage:arcifyOptions,newTabPage,pageForUrl,ui,screenshot,
        snapshot,poll,fixture,arcifyId,screenshotBytes:shot=>readFile(resolve(OUTPUT,shot.filename)),
        record:async observation => { report.spaceContextMenus ||= []; report.spaceContextMenus.push(observation); await saveReport(); } }));

    } // Full-only cases 34–35 and 37.

    // Case 38 owns its data and native onOpened observer; no earlier menu,
    // appearance, recovery or Little Arc case is a prerequisite.
    if (report.runMode === 'full' || report.runMode === 'move-drag' || earlyMode) {
    await step(stepNames[38], async () => {
        await exerciseTabMenuActions({ apiPage:arcifyOptions,nativeSidebar:nativeTodayMoveSidebar,newTabPage,pageForUrl,ui,screenshot,
            snapshot,poll,fixture,arcifyId,spotlightId,search,
            record:async observation => { report.tabMenus = observation; await saveReport(); } });
        return exerciseMoveToNewWindow({apiPage:arcifyOptions,newTabPage,pageForUrl,nativeSidebar:nativeMoveWindowSidebar,
            ui,screenshot,snapshot,poll,fixture,arcifyId,
            record:async observation=>{report.moveWindow=observation;await saveReport();}});
    });
    } // Shared tab-menu and Move/drag case 38.

    if (report.runMode === 'full' || earlyMode) {
    await step(stepNames[40], () => exerciseTodayMove({ apiPage:arcifyOptions,nativeSidebar:nativeTodayMoveSidebar,newTabPage,pageForUrl,ui,screenshot,
        snapshot,poll,fixture,arcifyId,spotlightId,search,groupSync:false,reloadArcify:()=>reloadPairedExtension('arcify'),
        record:async observation => { report.todayMoveSyncOff = observation; await saveReport(); } }));
    await step(stepNames[41], () => exerciseTodayMove({ apiPage:arcifyOptions,nativeSidebar:nativeTodayMoveSidebar,newTabPage,pageForUrl,ui,screenshot,
        snapshot,poll,fixture,arcifyId,spotlightId,search,groupSync:true,reloadArcify:()=>reloadPairedExtension('arcify'),
        record:async observation => { report.todayMoveSyncOn = observation; await saveReport(); } }));
    } // End early observations; late failure and full-suite acceptance not run.
    assert(report.screenshots.length > 0, 'Successful browser verification requires screenshot evidence.');
    assertNoTargetCrashes(report.targetLifecycle);
    assertNoPageErrors(report.diagnostics);
    assertPairedChromeRunPassed(report);
    report.status = 'passed';
} catch (error) {
    report.status = 'failed'; report.failure = { message: error.message, stack: error.stack };
    console.error(error.stack || error);
    await saveReport();
    if (browser) {
        report.optionalFailureCaptures = [];
        for (const [index, page] of (await browser.pages().catch(() => [])).entries()) {
            const label = `failure-page-${index + 1}`;
            report.optionalFailureCaptures.push(await captureVisibleFailurePage(page, label, () => screenshot(page, label)));
        }
    }
    process.exitCode = 1;
} finally {
    try {await earlyTimeline.flush(report.status);} catch {
        report.status='failed';report.diagnostics.push({type:'early-observation-write-failed'});process.exitCode=1;
    } // Failed QA receipt writes must not prevent browser/profile cleanup.
    report.finishedAt = new Date().toISOString();
    report.summary = Object.fromEntries(['passed', 'failed', 'skipped', 'not_run'].map(status => [status, report.checks.filter(check => check.status === status).length]));
    if (browser) {
        report.finalTargets = browser.targets().map(target => ({ type: target.type(), url: target.url() }));
        await browser.close().catch(error => report.diagnostics.push({ type: 'browser-close', message: error.message }));
    }
    if (server) await new Promise(resolve => server.close(resolve));
    if (profile) await rm(profile, { recursive: true, force: true }).catch(error => report.diagnostics.push({ type: 'profile-cleanup', message: error.message }));
    await saveReport();
    console.log(`Evidence: ${OUTPUT}/report.json (${report.runMode}: ${report.status}); ${report.summary.passed}/${report.expectedCaseCount} expected cases passed; ${report.screenshots.length} screenshots.`);
}
