import { launchBrowserWithExtension } from './helpers/extension-helper.js';

// Exercise the production bundle and real Chrome events, not a mocked API.
describe('Upstream integration regressions', () => {
    let browser, extensionId, page, reportColdFailure;
    beforeEach(async () => {
        ({ browser, extensionId } = await launchBrowserWithExtension());
        page = await browser.newPage();
        await page.goto(`chrome-extension://${extensionId}/options.html`);
    });
    afterEach(async () => {
        // Jest can time out a pending promise without unwinding the test body.
        // Read only cached driver state before closing this disposable browser.
        try { reportColdFailure?.(); } catch { /* Never mask the test or cleanup. */ }
        reportColdFailure = undefined;
        await browser?.close();
    });

    test('rapid open-close-open renders one archive row and one set of controls', async () => {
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
        const workerUrl = `chrome-extension://${extensionId}/background.js`;
        const workers = () => {
            try { return browser.targets().filter(t => t.type() === 'service_worker' && t.url() === workerUrl); }
            catch { return null; }
        };
        const initial = workers();
        const snapshot = () => {
            const current = workers();
            return current && { count: current.length, original: initial?.length === 1 ? current.includes(initial[0]) : null };
        };
        let phase = 'seed', beforeStop = null, afterStop = null, lastStatus = null;
        reportColdFailure = () => console.warn('[arcify-cold-restore]', JSON.stringify({
            phase, initial: initial?.length ?? null, beforeStop, afterStop, atFailure: snapshot(), lastStatus
        }));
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
        phase = 'snapshot';
        await page.waitForFunction(async ({ a, b }) => {
            const { spaceTabSnapshot } = await chrome.storage.local.get('spaceTabSnapshot');
            return spaceTabSnapshot?.some(t => t.tabId === a && t.nameOverride === 'A duplicate')
                && spaceTabSnapshot?.some(t => t.tabId === b && t.pinnedState?.bookmarkId === 'restore-favorite');
        }, { polling: 100 }, setup);
        phase = 'rewrite-and-clear';
        await page.evaluate(async () => {
            const { spaceTabSnapshot } = await chrome.storage.local.get('spaceTabSnapshot');
            // Old IDs and snapshot enumeration must not determine the restored identity.
            await chrome.storage.local.set({ spaceTabSnapshot: spaceTabSnapshot.reverse().map((t, i) => ({ ...t, tabId: -100 - i })) });
            await chrome.storage.session.clear();
        });
        phase = 'page-session';
        const cdp = await page.createCDPSession();
        // The existing session reports these events until detach. Never send a
        // probe, retain identifiers or use a notification as restore evidence.
        cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
            for (const { scriptURL, runningStatus } of versions) {
                if (scriptURL === workerUrl && ['starting', 'running', 'stopping', 'stopped'].includes(runningStatus)) {
                    lastStatus = runningStatus;
                }
            }
        });
        phase = 'enable';
        await cdp.send('ServiceWorker.enable');
        beforeStop = snapshot();
        phase = 'stop';
        await cdp.send('ServiceWorker.stopAllWorkers');
        afterStop = snapshot();
        phase = 'detach';
        await cdp.detach();
        phase = 'cold-read';
        const restored = await page.evaluate(async ({ a, b }) => {
            const response = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'get' });
            if (!response.success) throw new Error(response.error);
            const metadata = await chrome.storage.local.get(['tabNameOverridesById', 'pinnedTabStatesById']);
            return { ownerA: response.spaces.find(s => [...s.spaceBookmarks, ...s.temporaryTabs].includes(a))?.id,
                ownerB: response.spaces.find(s => [...s.spaceBookmarks, ...s.temporaryTabs].includes(b))?.id,
                nameA: metadata.tabNameOverridesById[a], nameB: metadata.tabNameOverridesById[b],
                bookmarkB: metadata.pinnedTabStatesById[b]?.bookmarkId };
        }, setup);
        phase = 'assert';
        expect(restored).toEqual({ ownerA: setup.spaceA, ownerB: setup.spaceB,
            nameA: 'A duplicate', nameB: 'B duplicate', bookmarkB: 'restore-favorite' });
        reportColdFailure = undefined;
    });
});
