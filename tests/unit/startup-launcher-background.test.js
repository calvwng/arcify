import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { registerGroupObservation } from '../../group-projection-observation.js';
import { isStartupLauncherTab } from '../../startup-launcher-tab.js';
import { ArchiveStore } from '../../archive-store.js';
import { ownerOf } from '../../space-store.js';
import { projectLiveTabTitles } from '../../tab-title-projection.js';
import { createNativeSplitWriteGuard, hasNativeSplit } from '../../native-split-safety.js';
import { enqueueBookmarkOperation } from '../../bookmark-writer.js';

const source = readFileSync(new URL('../../background.js', import.meta.url), 'utf8').replace(/^import .*;\s*$/gm, '');
function fixture({ alarmIntegration = false } = {}) {
    const onAlarm = [], onActivated = [], onChanged = [], hooks = {}, alarmState = new Map();
    const clock = { now: 1_800_000_000_000 };
    const settings = { autoArchiveEnabled: true, autoArchiveIdleMinutes: 10 };
    const messages = [], startups = [], archives = [], removed = [], alarms = [], actions = [], globals = new Set();
    const bookmarkCreates = [], bookmarkNodes = [];
    const local = { tabLastActivity: { 1: 1, 2: 1 }, tabNameOverridesById: {}, pinnedTabStatesById: {} };
    const session = { tabLastActivitySessionV1: { 1: 1, 2: 1 } };
    const area = state => ({ get: async key => { await hooks.beforeGet?.(key); return structuredClone(state); }, set: async values => { Object.assign(state, structuredClone(values)); await hooks.afterSet?.(values); }, remove: async key => { delete state[key]; } });
    const tabs = [{ id: 1, url: 'chrome-extension://arcify/startup-launcher.html', title: 'Arcify launcher', active: false },
        { id: 2, url: 'https://browsing.test/', title: 'Browsing tab', active: false }];
    const event = { addListener() {} };
    const chrome = {
        runtime: { id: 'arcify', getURL: path => `chrome-extension://arcify/${path}`, onInstalled: event,
            onStartup: { addListener: fn => startups.push(fn) }, onMessage: { addListener: fn => messages.push(fn) } },
        sidePanel: { setPanelBehavior: async () => {} }, commands: { onCommand: event },
        alarms: { onAlarm: { addListener: fn => onAlarm.push(fn) },
            clear: async name => { await hooks.beforeClearAlarm?.(name); alarmState.delete(name); },
            create: async (name, spec) => { alarms.push([name, spec]); await hooks.beforeCreateAlarm?.(name, spec); alarmState.set(name, structuredClone(spec)); } },
        storage: { onChanged: { addListener: fn => onChanged.push(fn) }, local: area(local), session: area(session) },
        windows: { onRemoved: event },
        tabs: { onCreated: event, onActivated: { addListener: fn => onActivated.push(fn) }, onUpdated: event, onRemoved: event, query: async () => tabs,
            get: async id => tabs.find(tab => tab.id === id), remove: async id => removed.push(id) },
        bookmarks: { search: async () => [], getChildren: async () => structuredClone(bookmarkNodes),
            create: async data => { const node = { ...data, id: 'created' }; bookmarkCreates.push(node); bookmarkNodes.push(node); return node; } }
    };
    if (alarmIntegration) {
        for (const tab of tabs) tab.windowId = 1;
        chrome.windows.get = async id => ({ id, type: 'normal' });
        chrome.bookmarks.get = async id => [{ id, parentId: 'root' }];
        chrome.bookmarks.search = async () => [{ id: 'root', title: 'Arcify' }];
        chrome.bookmarks.getSubTree = async () => [{ id: 'root', children: [] }];
    }
    globalThis.chrome = chrome;
    let launcherRegistered = 0;
    const context = { chrome, console, Date: class extends Date { static now() { return clock.now; } }, createNativeSplitWriteGuard, hasNativeSplit, enqueueBookmarkOperation, registerGroupObservation, registerRecoveryObservation() {}, selectedRecoveryDiagnosticsEnabled: true, registerSelectedRecoveryDiagnostics() {}, summarizeRecoveryObservation() {}, registerTourMessages() {}, registerBookmarkListeners() {}, registerSpotlightBridge() {},
        registerStartupLauncher() { launcherRegistered++; }, registerStartupPrompt() {},
        isStartupLauncherTab: tab => isStartupLauncherTab(tab, chrome), ownerOf, projectLiveTabTitles, isProtectedFavorite: () => false,
        createLittleArcWindowGeometry: () => ({}), createTransientWindowStore: () => ({ initialize: async () => {}, observe() {}, observeRemoved() {}, observeWindowRemoved() {},
            observeReplacement() {}, observeDetached() {}, flushObservedUnlocked: async () => {}, isExcluded: () => false, isTransientWindow: () => false }),
        registerTransientControlMessages() {}, registerDimmingPreferences() {},
        registerPeek() {},
        createFavoriteContinuity: () => ({}), FavoriteStore: class { install() {} }, registerFavoriteMessages() {}, registerTodayFolderMessages() {}, registerTodayMoveMessages() {}, registerGeneralUndoMessages() {}, registerTodayRecoveryMessages() {}, registerSharedToday() {}, registerLittleArcHeader() {}, registerLittleArcLinkMenu() {}, registerSavedMoveMessages() {}, registerSelectedTabClose() {}, registerTabMenuMessages() {}, registerSidebarPinOpen() {}, registerTodaySplitMessages() {}, registerSavedSplitMessages() {}, registerSplitPinMessages() {}, registerMoveTabWindowMessages() {}, registerArchiveMessages() {},
        SpaceStore: class { isTransientTab() { return false; } isTransientWindow() { return false; } forgetTab() {} async persist() {} archiveStore = alarmIntegration ? new ArchiveStore(this) : { archiveUnlocked: async request => { archives.push({ url: request.url, spaceId: request.spaceId }); removed.push(request.tabId); } }; spaces = [{ id: 'home', bookmarkFolderId: 'home-folder', spaceBookmarks: [], temporaryTabs: [1, 2] }]; install() {} async run(fn) { await hooks.beforeRun?.(); return fn(); } isGlobalTab(tab) { return globals.has(tab.id); } async dispatch(message) { actions.push(message); return this.spaces; } },
        Utils: { getSettings: async () => { const observed = { ...settings }; await hooks.beforeSettings?.(observed); return observed; },
            getPinnedTabStates: async () => ({}), addArchivedTab: async tab => archives.push(tab) },
        Logger: { log() {}, error(error) { throw error; } } };
    runInNewContext(source, context);
    return { fire: () => onAlarm[0]({ name: 'autoArchiveTabsAlarm' }), activate: id => Promise.all(onActivated.map(fn => fn({ tabId: id, windowId: 1 }))),
        settingsChanged: change => onChanged.forEach(fn => fn(change, 'sync')), hooks, alarmState, clock, settings, context, messages, startups, archives, removed, alarms, launcherRegistered, actions, globals, tabs, local, session, bookmarkCreates };
}

test('startup launcher registration preserves existing auto-archive startup hook', async () => {
    const app = fixture();
    assert.equal(app.launcherRegistered, 1);
    for (const listener of app.startups) listener();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(app.alarms.map(([name]) => name), ['autoArchiveTabsAlarm']);
});

test('auto-archive excludes launcher even with stale workspace ownership', async () => {
    const app = fixture();
    await app.context.runAutoArchiveCheck();
    assert.deepEqual(app.removed, [2]);
    assert.equal(app.archives.length, 1);
    assert.equal(app.archives[0].url, 'https://browsing.test/');
});

test('background tab search and recent-tabs results omit the launcher', async () => {
    const app = fixture();
    for (const action of ['searchTabs', 'getRecentTabs']) {
        const replies = [];
        for (const listener of app.messages) listener({ action }, {}, reply => replies.push(reply));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(replies.length, 1);
        assert.equal(replies[0].success, true);
        assert.deepEqual(Array.from(replies[0].tabs, tab => tab.id), [2]);
    }
});

test('background live search matches and displays exact ordinary aliases across navigation and removal', async () => {
    const app = fixture();
    app.tabs.push({ ...app.tabs[1], id: 3, title: 'Duplicate URL page' });
    app.local.tabNameOverridesById = { 2: { name: 'My named tab', originalDomain: 'browsing.test' }, 3: { name: 'Other twin' } };
    const search = async query => {
        const replies = [];
        for (const listener of app.messages) listener({ action: 'searchTabs', query }, {}, reply => replies.push(reply));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(replies.length, 1); assert.equal(replies[0].success, true);
        return Array.from(replies[0].tabs, tab => ({ id: tab.id, title: tab.title }));
    };
    assert.deepEqual(await search('NAMED'), [{ id: 2, title: 'My named tab' }]);
    assert.deepEqual(await search('twin'), [{ id: 3, title: 'Other twin' }]);
    const recent = [];
    for (const listener of app.messages) listener({ action: 'getRecentTabs' }, {}, reply => recent.push(reply));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(recent[0].success, true);
    assert.deepEqual(Array.from(recent[0].tabs, tab => ({ id: tab.id, title: tab.title })), [
        { id: 2, title: 'My named tab' }, { id: 3, title: 'Other twin' }
    ]);
    app.tabs[1].url = 'https://new-domain.test/'; app.tabs[1].title = 'New page title';
    assert.deepEqual(await search('named'), [{ id: 2, title: 'My named tab' }]);
    delete app.local.tabNameOverridesById[2];
    assert.deepEqual(await search('named'), []);
    assert.deepEqual(await search('new page'), [{ id: 2, title: 'New page title' }]);
    assert.deepEqual(await search('twin'), [{ id: 3, title: 'Other twin' }]);
});


test('auto-archive final queued recheck protects an ordinary global Favorite despite stale Space arrays', async () => {
    const app = fixture(); app.globals.add(2);
    await app.context.runAutoArchiveCheck();
    assert.deepEqual(app.removed, []); assert.deepEqual(app.archives, []);
});

test('destructive Space actions reject foreign senders and malformed targets before dispatch', () => {
    const app = fixture();
    const check = (message, sender, code) => {
        const replies = []; for (const listener of app.messages) listener(message, sender, reply => replies.push(reply));
        assert.equal(replies.length, 1); assert.equal(replies[0].code, code); assert.equal(app.actions.length, 0);
    };
    const clean = { type: 'spaceStore', action: 'clean', spaceId: 'home', windowId: 1 };
    for (const sender of [{}, { id: 'foreign' }, { id: 'arcify', url: 'https://untrusted.test/' },
        { id: 'arcify', origin: 'https://untrusted.test' }, { id: 'arcify', tab: { windowId: 2 } }]) check(clean, sender, 'UNAUTHORIZED');
    const sender = { id: 'arcify', url: 'chrome-extension://arcify/sidebar.html' };
    for (const windowId of [0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1]) check({ ...clean, windowId }, sender, 'INVALID_REQUEST');
    for (const message of [{ ...clean, unexpected: true }, { ...clean, spaceId: '' }, { type: 'spaceStore', action: 'delete', spaceId: 'home', windowId: 1 }]) check(message, sender, 'INVALID_REQUEST');
});

test('trusted exact Space cleanup enters the authoritative queue action', async () => {
    const app = fixture(), replies = [], message = { type: 'spaceStore', action: 'clean', spaceId: 'home', windowId: 1 };
    for (const listener of app.messages) listener(message, { id: 'arcify', url: 'chrome-extension://arcify/sidebar.html', tab: { windowId: 1 } }, reply => replies.push(reply));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(replies[0].success, true); assert.deepEqual(app.actions, [message]);
});


test('background builds the queued live bookmark split guard and propagates native refusal before create', async () => {
    const app = fixture(); Object.assign(app.tabs[1], { windowId: 10, splitViewId: 77 });
    const request = { type: 'bookmarkOrder', guardTab: { tabId: 2, windowId: 10 },
        operation: { parents: [{ parentId: 'p', expectedCanonicalIds: [], desiredCanonicalIds: ['$new'] }], relocation: { kind: 'create', parentId: 'p', title: 'Page', url: app.tabs[1].url } } };
    const replies = []; for (const listener of app.messages) listener(request, { id: 'arcify' }, reply => replies.push(reply));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(replies.length, 1); assert.equal(replies[0].success, false); assert.match(replies[0].error, /End Split View/);
    assert.deepEqual(app.bookmarkCreates, []);
    app.tabs[1].splitViewId = -1; replies.length = 0;
    for (const listener of app.messages) listener(request, { id: 'arcify' }, reply => replies.push(reply));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(replies[0].success, true); assert.equal(replies[0].createdId, 'created'); assert.equal(app.bookmarkCreates.length, 1);
});

test('private tabs are excluded from background search, recents, activity writes and automatic archive', async () => {
    const app = fixture();
    app.tabs[1].incognito = true;
    const original = JSON.stringify(app.session), writes = [];
    app.context.chrome.storage.session.set = async values => { writes.push(values); Object.assign(app.session, values); };
    await app.context.updateTabLastActivity(2);
    assert.equal(JSON.stringify(app.session), original); assert.equal(writes.length, 0);
    await app.context.runAutoArchiveCheck();
    assert.deepEqual(app.archives, []); assert.deepEqual(app.removed, []);
    for (const action of ['searchTabs', 'getRecentTabs']) {
        const replies = [];
        for (const listener of app.messages) listener({ action }, {}, reply => replies.push(reply));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(replies.length, 1); assert.equal(replies[0].success, true);
        assert.deepEqual(Array.from(replies[0].tabs), []);
    }
    app.tabs[1].incognito = false;
    await app.context.updateTabLastActivity(2); assert.equal(writes.length, 1);
    assert(app.session.tabLastActivitySessionV1[2] > 1);
});

for (const boundary of ['before-sweep', 'queued', 'before-write', 'after-write']) {
    test(`an ordinary idle tab still archives when earlier pages join a native split at ${boundary}`, async () => {
        const app = fixture({ alarmIntegration: true });
        const left = Object.assign(app.tabs[0], { url: 'https://split-left.test/', title: 'Left', splitViewId: -1 });
        const right = { ...left, id: 3, url: 'https://split-right.test/', title: 'Right' };
        app.tabs.splice(1, 0, right);
        runInNewContext('spaceStore.spaces', app.context)[0].temporaryTabs = [1, 3, 2];
        app.session.tabLastActivitySessionV1[3] = 1;
        const errors = [];
        app.context.Logger.error = (message, error) => errors.push(error?.code ?? message);
        let joined = false;
        const join = () => { if (!joined) { joined = true; left.splitViewId = right.splitViewId = 44; } };
        if (boundary === 'before-sweep') join();
        if (boundary === 'queued') app.hooks.beforeRun = join;
        if (boundary === 'before-write') app.hooks.beforeGet = key => { if (key === 'archivedTabs') join(); };
        if (boundary === 'after-write') app.hooks.afterSet = values => { if (values.archivedTabs) join(); };

        await app.fire();
        assert(joined); assert.deepEqual(errors, []);
        assert.deepEqual(app.removed, [2], 'Neither browser-owned split pane may close');
        assert.deepEqual(app.local.archivedTabs.map(row => [row.url, row.spaceId]), [['https://browsing.test/', 'home']]);
        assert.equal(left.splitViewId, 44); assert.equal(right.splitViewId, 44);
    });
}

for (const url of ['chrome://newtab/', 'chrome://newtab/?fixture#test', 'chrome://flags/', 'chrome-extension://other/page.html']) {
    test(`automatic archive keeps an unreopenable ${url} and still archives the next eligible Today tab`, async () => {
        const app = fixture({ alarmIntegration: true });
        Object.assign(app.tabs[0], { url, title: 'Unreopenable page', splitViewId: -1 });
        await app.fire();
        assert.deepEqual(app.removed, [2]);
        assert.deepEqual(app.local.archivedTabs.map(entry => [entry.url, entry.spaceId]), [['https://browsing.test/', 'home']]);
    });
}

test('automatic archive still handles a supported browser page', async () => {
    const app = fixture({ alarmIntegration: true });
    Object.assign(app.tabs[0], { url: 'chrome://version/', title: 'Version' });
    await app.fire();
    assert.deepEqual(app.removed, [1, 2]);
    assert.deepEqual(app.local.archivedTabs.map(entry => entry.url).sort(), ['chrome://version/', 'https://browsing.test/']);
});

test('manual and unguarded writers retain the original native-split refusal', async () => {
    for (const options of [{}, { automatic: true }]) {
        const app = fixture({ alarmIntegration: true });
        const tab = app.tabs[1]; tab.splitViewId = 0;
        const store = runInNewContext('spaceStore.archiveStore', app.context);
        const request = { tabId: tab.id, windowId: tab.windowId, spaceId: 'home', bookmarkFolderId: 'home-folder', url: tab.url };
        await assert.rejects(store.archiveUnlocked(request, options), { code: 'NATIVE_SPLIT_ACTIVE' });
        assert.deepEqual(app.removed, []); assert.equal(app.local.archivedTabs, undefined);
    }
});

for (const boundary of ['enumeration', 'queued', 'before-write', 'after-write']) {
    test(`an earlier pending native navigation does not starve a later eligible Today tab at ${boundary}`, async () => {
        const app = fixture({ alarmIntegration: true });
        const early = Object.assign(app.tabs[0], { url: 'about:blank', title: 'About blank', splitViewId: -1 });
        const destination = 'https://loading.example.test/next';
        let changed = false;
        const pending = () => { if (!changed) { changed = true; early.pendingUrl = destination; } };
        if (boundary === 'enumeration') pending();
        if (boundary === 'queued') app.hooks.beforeRun = pending;
        if (boundary === 'before-write') app.hooks.beforeGet = key => { if (key === 'archivedTabs') pending(); };
        if (boundary === 'after-write') app.hooks.afterSet = values => { if (values.archivedTabs) pending(); };
        const errors = [];
        app.context.Logger.error = (message, error) => errors.push(error?.code ?? message);
        await app.fire();
        assert(changed);
        assert.deepEqual(errors, []);
        assert.deepEqual(app.removed, [2], 'The exact pending tab stays open; the later eligible tab archives');
        assert.equal(early.url, 'about:blank'); assert.equal(early.pendingUrl, destination);
        assert.deepEqual(app.local.archivedTabs.map(row => [row.url, row.spaceId]), [['https://browsing.test/', 'home']]);
    });
}

test('manual and unguarded automation keep the original pending-navigation refusal', async () => {
    for (const options of [{}, { automatic: true }]) {
        const app = fixture({ alarmIntegration: true });
        const tab = app.tabs[1]; tab.pendingUrl = 'https://loading.example.test/other';
        const store = runInNewContext('spaceStore.archiveStore', app.context);
        const request = { tabId: tab.id, windowId: tab.windowId, spaceId: 'home', bookmarkFolderId: 'home-folder', url: tab.url };
        await assert.rejects(store.archiveUnlocked(request, options), { code: 'STALE_ARCHIVE' });
        assert.deepEqual(app.removed, []); assert.equal(app.local.archivedTabs, undefined);
    }
});

for (const failure of ['shared-root', 'duplicate-ownership', 'committed-navigation', 'diverged-history']) {
    test(`late pending navigation cannot turn ${failure} into a safe continuation`, async () => {
        const app = fixture({ alarmIntegration: true });
        const early = Object.assign(app.tabs[0], { url: 'about:blank', title: 'About blank' });
        const space = runInNewContext('spaceStore.spaces', app.context)[0];
        let injected = false;
        app.hooks.afterSet = values => {
            if (injected || !values.archivedTabs) return;
            injected = true;
            early.pendingUrl = 'https://loading.example.test/next';
            if (failure === 'shared-root') app.context.chrome.bookmarks.search = async () => [{ id: 'root', title: 'Arcify' }, { id: 'other-root', title: 'Arcify' }];
            if (failure === 'duplicate-ownership') space.temporaryTabs.push(early.id);
            if (failure === 'committed-navigation') early.url = early.pendingUrl;
            if (failure === 'diverged-history') app.local.archivedTabs.push({ entryId: 'foreign', url: 'https://history.test/', name: 'Unrelated', spaceId: 'home', archivedAt: 100 });
        };
        const errors = [];
        app.context.Logger.error = (message, error) => errors.push(error?.code ?? message);
        await app.fire();
        assert(injected);
        assert.deepEqual(app.removed, [], 'No close is issued with shared/uncertain identity or history');
        assert.deepEqual(errors, [failure === 'diverged-history' ? 'ARCHIVE_ROLLBACK_CONFLICT' : 'STALE_ARCHIVE']);
        assert.equal(app.local.archivedTabs[0].url, 'about:blank');
        if (failure === 'diverged-history') assert.equal(app.local.archivedTabs[1].entryId, 'foreign');
    });
}

test('equal pending and committed URL keeps existing automatic eligibility', async () => {
    const app = fixture({ alarmIntegration: true });
    app.tabs[1].pendingUrl = app.tabs[1].url;
    await app.fire();
    assert.deepEqual(app.removed, [2]);
});

test('real auto-archive alarm grants unseen and malformed timestamps one full idle interval', async () => {
    for (const initial of [undefined, '1', 0, -1, null]) {
        const app = fixture({ alarmIntegration: true });
        app.session.tabLastActivitySessionV1[2] = initial;
        await app.fire();
        assert.deepEqual(app.removed, []);
        assert.equal(app.local.archivedTabs, undefined);
        assert.equal(app.session.tabLastActivitySessionV1[2], app.clock.now);
        app.clock.now += 10 * 60_000;
        await app.fire(); assert.deepEqual(app.removed, [], 'exact interval is not older than the configured threshold');
        app.clock.now++;
        await app.fire(); assert.deepEqual(app.removed, [2]);
        assert.equal(app.local.archivedTabs.length, 1);
    }
});

for (const change of ['activated-then-left', 'disabled', 'longer-interval', 'missing-timestamp', 'native-recent']) {
    test(`real auto-archive alarm skips a queued tab after ${change}`, async () => {
        const app = fixture({ alarmIntegration: true });
        app.session.tabLastActivitySessionV1[2] = app.clock.now - 11 * 60_000;
        app.hooks.beforeRun = async () => {
            if (change === 'activated-then-left') await app.activate(2);
            if (change === 'disabled') app.settings.autoArchiveEnabled = false;
            if (change === 'longer-interval') app.settings.autoArchiveIdleMinutes = 30;
            if (change === 'missing-timestamp') delete app.session.tabLastActivitySessionV1[2];
            if (change === 'native-recent') app.tabs[1].lastAccessed = app.clock.now - 5;
        };
        await app.fire(); assert.deepEqual(app.removed, []); assert.equal(app.local.archivedTabs, undefined);
    });
}

for (const boundary of ['before-write', 'after-write']) test(`real alarm respects fresh activity ${boundary}`, async () => {
    const app = fixture({ alarmIntegration: true });
    let fired = false;
    const touch = async () => { fired = true; await app.activate(2); };
    app.hooks.beforeGet = async key => { if (!fired && boundary === 'before-write' && key === 'archivedTabs') await touch(); };
    app.hooks.afterSet = async value => { if (!fired && boundary === 'after-write' && value.archivedTabs) await touch(); };
    await app.fire(); assert(fired); assert.deepEqual(app.removed, []);
    assert(!Object.hasOwn(app.local, 'archivedTabs'), 'a cancelled first insertion restores the absent archive key');
    assert.equal(app.session.tabLastActivitySessionV1[2], app.clock.now);
});

test('unseen tabs share one baseline write; disabled alarm never seeds; private tabs and launcher are excluded', async () => {
    const app = fixture({ alarmIntegration: true });
    app.session.tabLastActivitySessionV1 = { 49: 777 };
    app.tabs.push({ id: 3, windowId: 1, url: 'https://second.test/' },
        { id: 4, windowId: 1, incognito: true, url: 'https://private.test/' });
    let writes = 0; app.hooks.afterSet = value => { if (value.tabLastActivitySessionV1) writes++; };
    app.settings.autoArchiveEnabled = false;
    await app.fire();
    assert.equal(writes, 0);
    app.settings.autoArchiveEnabled = true;
    await app.fire();
    assert.equal(writes, 1); assert.deepEqual(app.session.tabLastActivitySessionV1, { 2: app.clock.now, 3: app.clock.now, 49: 777 });
    assert.deepEqual(app.removed, []);
});

test('overlapping activations cannot overwrite the other tab’s last visit in the session map', async () => {
    const app = fixture({ alarmIntegration: true });
    app.tabs.push({ id: 3, windowId: 1, url: 'https://second.test/' });
    await Promise.all([app.activate(2), app.activate(3)]);
    assert.equal(app.session.tabLastActivitySessionV1[2], app.clock.now);
    assert.equal(app.session.tabLastActivitySessionV1[3], app.clock.now);
});

test('disabling in the archive-write callback rolls back just this insertion without issuing a close', async () => {
    const app = fixture({ alarmIntegration: true });
    app.local.archivedTabs = []; // distinct from no prior archive key
    app.hooks.afterSet = value => {
        if (!value.archivedTabs) return;
        app.settings.autoArchiveEnabled = false;
        app.settingsChanged({ autoArchiveEnabled: { oldValue: true, newValue: false } });
    };
    await app.fire(); assert.deepEqual(app.removed, []); assert.equal(app.local.archivedTabs.length, 0);
});

test('unrelated tab activity during an archive write does not starve confirmed idle tabs', async () => {
    const app = fixture({ alarmIntegration: true });
    app.tabs.push({ id: 3, windowId: 1, url: 'https://second.test/' });
    app.session.tabLastActivitySessionV1[3] = app.clock.now;
    app.hooks.afterSet = async value => { if (value.archivedTabs) await app.activate(3); };
    await app.fire(); assert.deepEqual(app.removed, [2]); assert.equal(app.local.archivedTabs.length, 1);
});

test('cancelled auto-archive restores a full preexisting archive including the evicted tail and legacy fields', async () => {
    const app = fixture({ alarmIntegration: true });
    const before = Array.from({ length: 100 }, (_, i) => ({ entryId: 'archive-' + i, url: 'https://history.test/' + i,
        archivedAt: 100 - i, name: 'Kept ' + i, unknown: { position: i } }));
    app.local.archivedTabs = structuredClone(before);
    let inserted = false;
    app.hooks.afterSet = async value => {
        if (inserted || !value.archivedTabs) return;
        inserted = true;
        assert.equal(value.archivedTabs.length, 100);
        assert(!value.archivedTabs.some(entry => entry.entryId === 'archive-99'));
        await app.activate(2);
    };
    await app.fire(); assert(inserted); assert.deepEqual(app.removed, []); assert.deepEqual(app.local.archivedTabs, before);
});

test('a cancelled duplicate cannot overwrite or delete the old archive entry', async () => {
    const app = fixture({ alarmIntegration: true });
    const before = [{ entryId: 'original', url: app.tabs[1].url, archivedAt: 12, name: 'Preserved name' }];
    app.local.archivedTabs = structuredClone(before);
    let touched = false, archiveWrites = 0;
    app.hooks.beforeGet = async key => {
        if (touched || key !== 'archivedTabs') return;
        touched = true; await app.activate(2);
    };
    app.hooks.afterSet = values => { if (values.archivedTabs) archiveWrites++; };
    await app.fire(); assert(touched); assert.equal(archiveWrites, 0);
    assert.deepEqual(app.removed, []); assert.deepEqual(app.local.archivedTabs, before);
});

test('cancelled auto-archive refuses to restore over an unexpected divergent archive list', async () => {
    const app = fixture({ alarmIntegration: true });
    let writes = 0;
    const unexpected = { entryId: 'not-ours', url: 'https://existing.test/', archivedAt: 1, name: 'Keep this' };
    app.hooks.afterSet = async values => {
        if (!values.archivedTabs) return;
        writes++;
        if (writes === 1) { app.local.archivedTabs.push(unexpected); await app.activate(2); }
    };
    const errors = [];
    app.context.Logger.error = (...args) => errors.push(args);
    await app.fire();
    assert.equal(errors.length, 1); assert.equal(errors[0][1].code, 'ARCHIVE_ROLLBACK_CONFLICT');
    assert.deepEqual(app.removed, []); assert.equal(writes, 1); assert.equal(app.local.archivedTabs.length, 2);
    assert.deepEqual(app.local.archivedTabs[1], unexpected);
});


test('browser restart cannot authorize archive from a reused tab ID in the old local activity map', async () => {
    const app = fixture({ alarmIntegration: true });
    // A fresh browser session, with a stale durable timestamp for this ID.
    delete app.session.tabLastActivitySessionV1;
    app.local.tabLastActivity[2] = app.clock.now - 60 * 60_000;
    await app.fire();
    assert.deepEqual(app.removed, []);
    assert.equal(app.local.archivedTabs, undefined);
    assert.equal(app.session.tabLastActivitySessionV1[2], app.clock.now);
    assert.equal(app.local.tabLastActivity[2], app.clock.now - 60 * 60_000, 'Leave legacy data untouched, never assign it to a new identity');
    app.clock.now += 10 * 60_000 + 1;
    await app.fire();
    assert.deepEqual(app.removed, [2]);
    assert.equal(app.local.archivedTabs.length, 1);
});

test('recent tabs use only current-session observations and native recent activity', async () => {
    const app = fixture();
    delete app.session.tabLastActivitySessionV1;
    app.local.tabLastActivity = { 2: app.clock.now + 1 };
    app.tabs.push({ id: 3, title: 'Current recent tab', url: 'https://recent.test/', lastAccessed: app.clock.now });
    const replies = [];
    for (const listener of app.messages) listener({ action: 'getRecentTabs' }, {}, reply => replies.push(reply));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(replies[0].success, true);
    assert.deepEqual(Array.from(replies[0].tabs, tab => [tab.id, tab.lastActivity]), [[3, app.clock.now], [2, 0]]);
});

function alarmGate() {
    let entered, release;
    return { started: new Promise(resolve => { entered = resolve; }), hold: () => { entered(); return new Promise(resolve => { release = resolve; }); }, open: () => release() };
}

test('a superseded settings read cannot recreate an alarm after newer explicit disable', async () => {
    const app = fixture(), old = alarmGate();
    const name = 'autoArchiveTabsAlarm';
    app.alarmState.set(name, { periodInMinutes: 5 });
    let reads = 0;
    app.hooks.beforeSettings = () => ++reads === 1 ? old.hold() : undefined;
    const first = app.context.setupAutoArchiveAlarm();
    await old.started;
    app.settings.autoArchiveEnabled = false;
    const newest = app.context.setupAutoArchiveAlarm();
    // Deliver the captured read after the new request; it has stale enabled=true.
    await new Promise(resolve => setImmediate(resolve));
    old.open();
    await Promise.all([first, newest]);
    assert.equal(app.alarmState.has(name), false, 'the latest disable must win');
    assert.deepEqual(app.alarms, [], 'superseded observation cannot issue create');
});

for (const direction of ['create-then-disable', 'clear-then-enable', 'create-then-extend']) test('an earlier issued alarm operation cannot outlast newer reconciliation: ' + direction, async () => {
        const app = fixture(), old = alarmGate(), name = 'autoArchiveTabsAlarm';
        let nativeOperations = 0;
        const holdFirst = () => ++nativeOperations === 1 ? old.hold() : undefined;
        app.hooks.beforeCreateAlarm = holdFirst;
        app.hooks.beforeClearAlarm = holdFirst;
        app.settings.autoArchiveEnabled = direction !== 'clear-then-enable';
        app.settings.autoArchiveIdleMinutes = 60;
        const first = app.context.setupAutoArchiveAlarm(); await old.started;
        if (direction === 'create-then-disable') app.settings.autoArchiveEnabled = false;
        else {
            app.settings.autoArchiveEnabled = true;
            app.settings.autoArchiveIdleMinutes = 1440;
        }
        const newest = app.context.setupAutoArchiveAlarm();
        await new Promise(resolve => setImmediate(resolve)); old.open();
        await Promise.all([first, newest]);
        assert.equal(nativeOperations, 2);
        if (direction === 'create-then-disable') assert.equal(app.alarmState.has(name), false, direction);
        else assert.deepEqual(app.alarmState.get(name), { periodInMinutes: 720 }, direction);
});

test('the scheduler skips obsolete queued revisions and resumes after a reported native error', async () => {
    const app = fixture(), old = alarmGate(), name = 'autoArchiveTabsAlarm';
    let firstCall = true;
    app.hooks.beforeCreateAlarm = async () => {
        if (firstCall) { firstCall = false; await old.hold(); throw new Error('synthetic native failure'); }
    };
    const first = app.context.setupAutoArchiveAlarm();
    // The fake logger intentionally throws; still do not poison newer work.
    const failed = assert.rejects(first);
    await old.started;
    app.settings.autoArchiveIdleMinutes = 60;
    const obsolete = app.context.setupAutoArchiveAlarm();
    app.settings.autoArchiveIdleMinutes = 1440;
    const newest = app.context.setupAutoArchiveAlarm();
    old.open();
    await Promise.all([failed, obsolete, newest]);
    assert.deepEqual(app.alarms.map(([,spec]) => spec.periodInMinutes), [5,720]);
    assert.deepEqual(app.alarmState.get(name), { periodInMinutes: 720 });
});
