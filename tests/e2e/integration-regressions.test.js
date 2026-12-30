import { launchBrowserWithExtension } from './helpers/extension-helper.js';

// Exercise the production bundle and real Chrome events, not a mocked API.
describe('Upstream integration regressions', () => {
    let browser, extensionId, page;
    async function openOptions(options) {
        const launch = await launchBrowserWithExtension(options);
        ({ browser, extensionId } = launch);
        page = await browser.newPage();
        await page.goto(`chrome-extension://${extensionId}/options.html`);
        return launch;
    }
    afterEach(async () => {
        const current = browser;
        browser = undefined;
        await current?.close();
    });

    test('rapid open-close-open renders one archive row and one set of controls', async () => {
        await openOptions();
        await page.goto(`chrome-extension://${extensionId}/sidebar.html`);
        await page.bringToFront();
        const button = await page.waitForSelector('.space .sidebar-button', { visible: true });
        const fixture = await button.evaluate(async button => {
            const space = button.closest('.space');
            const { windowId } = await chrome.tabs.getCurrent();
            const added = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'add', windowId,
                entry: { name: 'Popup race sample', url: 'https://example.test/popup-race', spaceId: space.dataset.spaceId } });
            if (!added?.success || !added.result?.added) throw Error('Expected an exact synthetic archive entry.');
            return { windowId, entryId: added.result.entry.entryId };
        });
        // Same task deliberately overlaps the two real asynchronous reads;
        // no browser API, returned archive data or sidebar handler is mocked.
        const states = await button.evaluate(button => {
            const popup = button.closest('.space').querySelector('.archived-tabs-popup');
            return Array.from({ length: 3 }, () => { button.click(); return popup.classList.contains('visible'); });
        });
        expect(states).toEqual([true, false, true]);
        await page.waitForFunction(entryId => Array.from(document.querySelectorAll('.archived-tabs-popup.visible .archived-item'))
            .some(row => row.dataset.archiveEntryId === entryId), { polling: 50 }, fixture.entryId);
        const observed = await page.evaluate(async ({ windowId }) => {
            const fresh = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'view', windowId });
            if (!fresh?.success) throw Error('Could not confirm the original archive entry.');
            const popup = document.querySelector('.archived-tabs-popup.visible');
            return { rows: [...popup.querySelectorAll('.archived-item')].map(row => row.dataset.archiveEntryId),
                stored: fresh.result.entries.map(row => row.entry.entryId),
                toggles: popup.querySelectorAll('[role="switch"]').length, intervals: popup.querySelectorAll('.archiving-time-input').length };
        }, fixture);
        expect(observed).toEqual({ rows: [fixture.entryId], stored: [fixture.entryId], toggles: 1, intervals: 1 });
    });

    test('two synced groups settle without repeated native tab moves', async () => {
        await openOptions();
        const ids = await page.evaluate(async () => {
            const request = async (action, extra = {}) => (await chrome.runtime.sendMessage({ type: 'spaceStore', action, ...extra })).spaces;
            const before = await request('get');
            const root = (await chrome.bookmarks.search({ title: 'Arcify' })).find(n => !n.url);
            const folder = await chrome.bookmarks.create({ parentId: root.id, title: 'Sync B' });
            const second = { id: 'sync-b', name: 'Sync B', color: 'blue', bookmarkFolderId: folder.id, spaceBookmarks: [], temporaryTabs: [] };
            await request('patch', { before, after: [...before, second] });
            const a = await chrome.tabs.create({ url: 'data:text/html,SyncA', active: false });
            const b = await chrome.tabs.create({ url: 'data:text/html,SyncB', active: false });
            await request('assign', { tabId: a.id, spaceId: before[0].id });
            await request('assign', { tabId: b.id, spaceId: second.id });
            await chrome.storage.sync.set({ syncTabGroups: true });
            return { a: a.id, b: b.id };
        });
        await page.waitForFunction(async ({ a, b }) => {
            const first = await chrome.tabs.get(a), second = await chrome.tabs.get(b);
            return first.groupId >= 0 && second.groupId >= 0 && first.groupId !== second.groupId && first.index < second.index;
        }, { polling: 100 }, ids);
        await page.evaluate(() => {
            window.integrationMoves = 0;
            chrome.tabs.onMoved.addListener(() => { window.integrationMoves++; });
        });
        // Let the event-triggered follow-up pass settle, then observe a quiet strip.
        await new Promise(resolve => setTimeout(resolve, 700));
        await page.evaluate(() => { window.integrationMoves = 0; });
        await new Promise(resolve => setTimeout(resolve, 700));
        expect(await page.evaluate(() => window.integrationMoves)).toBe(0);
        await page.evaluate(() => chrome.storage.sync.set({ syncTabGroups: false }));
    });

    test('cold store initialization restores duplicate URL ownership and metadata by window context', async () => {
        const { coldStart } = await openOptions({ forColdStart: true });
        const setup = await page.evaluate(async () => {
            const request = async (action, extra = {}) => (await chrome.runtime.sendMessage({ type: 'spaceStore', action, ...extra })).spaces;
            const before = await request('get');
            const root = (await chrome.bookmarks.search({ title: 'Arcify' })).find(n => !n.url);
            const folder = await chrome.bookmarks.create({ parentId: root.id, title: 'Restore B' });
            const second = { id: 'restore-b', name: 'Restore B', color: 'blue', bookmarkFolderId: folder.id, spaceBookmarks: [], temporaryTabs: [] };
            await request('patch', { before, after: [...before, second] });
            const same = 'data:text/html,SharedDuplicate';
            const a = await chrome.tabs.create({ url: same, active: false });
            const otherWindow = await chrome.windows.create({ url: [same, 'data:text/html,AnchorB'], focused: false });
            const b = otherWindow.tabs.find(t => t.url === same || t.pendingUrl === same);
            await request('assign', { tabId: a.id, spaceId: before[0].id });
            await request('assign', { tabId: b.id, spaceId: second.id, pinned: true });
            await chrome.storage.local.set({ tabNameOverridesById: { [a.id]: 'A duplicate', [b.id]: 'B duplicate' },
                pinnedTabStatesById: { [b.id]: { bookmarkId: 'restore-favorite', pinnedUrl: same } } });
            return { a: a.id, b: b.id, spaceA: before[0].id, spaceB: second.id };
        });
        await page.waitForFunction(async ({ a, b }) => {
            const { spaceTabSnapshot } = await chrome.storage.local.get('spaceTabSnapshot');
            return spaceTabSnapshot?.some(t => t.tabId === a && t.nameOverride === 'A duplicate')
                && spaceTabSnapshot?.some(t => t.tabId === b && t.pinnedState?.bookmarkId === 'restore-favorite');
        }, { polling: 100 }, setup);
        await page.evaluate(async () => {
            const { spaceTabSnapshot } = await chrome.storage.local.get('spaceTabSnapshot');
            // Old IDs and snapshot enumeration must not determine the restored identity.
            await chrome.storage.local.set({ spaceTabSnapshot: spaceTabSnapshot.reverse().map((t, i) => ({ ...t, tabId: -100 - i })) });
            await chrome.storage.session.clear();
        });
        // A pending checkpoint could overwrite the seed after its local row
        // became visible. Check it read-only after stop, before the only wake.
        const checkColdState = () => page.evaluate(async () => {
            const [session, { spaceTabSnapshot }] = await Promise.all([
                chrome.storage.session.get('spaceSession'), chrome.storage.local.get('spaceTabSnapshot')
            ]);
            if (Object.hasOwn(session, 'spaceSession') || !spaceTabSnapshot?.length
                || !spaceTabSnapshot.every((t, i) => t.tabId === -100 - i)) {
                const rows = Array.isArray(spaceTabSnapshot) ? spaceTabSnapshot : null;
                const receipt = {
                    sessionMarkerPresent: Object.hasOwn(session, 'spaceSession'),
                    snapshotKind: rows ? 'array' : spaceTabSnapshot == null ? 'absent' : 'other',
                    snapshotCount: rows?.length ?? null,
                    ordinalMismatchCount: rows ? rows.filter((row, index) => row?.tabId !== -100 - index).length : null
                };
                throw Error('Cold restore seed changed before wake. ' + JSON.stringify(receipt));
            }
        });
        const wake = () => page.evaluate(async ({ a, b }) => {
            const response = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'get' });
            if (!response.success) throw new Error(response.error);
            const metadata = await chrome.storage.local.get(['tabNameOverridesById', 'pinnedTabStatesById']);
            return { ownerA: response.spaces.find(s => [...s.spaceBookmarks, ...s.temporaryTabs].includes(a))?.id,
                ownerB: response.spaces.find(s => [...s.spaceBookmarks, ...s.temporaryTabs].includes(b))?.id,
                nameA: metadata.tabNameOverridesById[a], nameB: metadata.tabNameOverridesById[b],
                bookmarkB: metadata.pinnedTabStatesById[b]?.bookmarkId };
        }, setup);
        const restored = await coldStart(wake, checkColdState);
        expect(restored).toEqual({ ownerA: setup.spaceA, ownerB: setup.spaceB,
            nameA: 'A duplicate', nameB: 'B duplicate', bookmarkB: 'restore-favorite' });
    });
});
