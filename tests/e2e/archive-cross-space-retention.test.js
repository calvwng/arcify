import { createServer } from 'node:http';
import { launchBrowserWithExtension, createSpace, openSidebar } from './helpers/extension-helper.js';

describe('Exact archive retention across Spaces in a packaged browser', () => {
    let server, browser, url;
    beforeAll(async () => {
        server = createServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<title>Identical archived site</title>');
        });
        await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${server.address().port}/same`;
    });
    afterEach(async () => { await browser?.close(); browser = null; });
    afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

    test('editing the archive timer by keyboard leaves a rejected value unsaved and accepts a quarter hour', async () => {
        const launch = await launchBrowserWithExtension(); browser = launch.browser;
        const page = await openSidebar(browser, launch.extensionId);
        await page.bringToFront();
        // Establish a known saved value. All subsequent edits use the extension UI.
        await page.evaluate(() => chrome.storage.sync.set({ autoArchiveEnabled: true, autoArchiveIdleMinutes: 360 }));
        const archiveButton = '::-p-aria(View archived tabs[role="button"])';
        await page.waitForSelector(archiveButton, { visible: true });
        await page.click(archiveButton);
        const timer = '::-p-aria(Auto-archive interval in hours[role="spinbutton"])';
        await page.waitForSelector(timer, { visible: true });
        const saved = () => page.evaluate(async () => (await chrome.storage.sync.get('autoArchiveIdleMinutes')).autoArchiveIdleMinutes);
        const edit = async value => {
            await page.focus(timer);
            await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
            if (value) await page.keyboard.type(value);
            else await page.keyboard.press('Backspace');
            await page.keyboard.press('Tab');
        };
        expect(await page.$eval(timer, target => Number(target.value))).toBe(6);
        for (const invalid of ['', '0.1', '1.1']) {
            await edit(invalid);
            const feedback = await page.$eval(timer, target => ({
                invalid: target.getAttribute('aria-invalid'),
                text: document.getElementById(target.getAttribute('aria-describedby'))?.innerText
            }));
            expect(feedback.invalid).toBe('true');
            expect(feedback.text).toMatch(/not saved/i);
            expect(await saved()).toBe(360);
        }
        await edit('0.25');
        await page.waitForFunction(async () => (await chrome.storage.sync.get('autoArchiveIdleMinutes')).autoArchiveIdleMinutes === 15);
        expect(await page.$eval(timer, target => target.getAttribute('aria-invalid'))).toBeNull();
    });

    test('archiving two live tabs with one URL keeps two exact destinations; reopening one leaves its twin intact', async () => {
        const launch = await launchBrowserWithExtension(); browser = launch.browser;
        const page = await createSpace(browser, launch.extensionId, 'Other archive destination');
        await page.waitForFunction(() => !document.querySelector('#addSpaceInputContainer')?.classList.contains('visible'));
        await page.bringToFront();
        const fixture = await page.evaluate(async url => {
            const { success, spaces } = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'get' });
            const { windowId } = await chrome.tabs.getCurrent();
            if (!success || spaces.length !== 2) throw Error('Expected exactly two real Spaces.');
            const targets = [];
            for (const { id: spaceId, bookmarkFolderId } of spaces) {
                const { id: tabId } = await chrome.tabs.create({ windowId, url, active: false });
                targets.push({ tabId, spaceId, bookmarkFolderId, windowId, url });
            }
            return { targets, windowId };
        }, url);
        await page.waitForFunction(async targets => (await Promise.all(targets.map(async ({ tabId, url }) => {
            const tab = await chrome.tabs.get(tabId);
            return !tab.active && !tab.pinned && tab.url === url && !tab.pendingUrl && tab.status === 'complete' && tab.title === 'Identical archived site';
        }))).every(Boolean), { polling: 100 }, fixture.targets);
        // Assign synthetic test tabs through the ordinary owner. No archive
        // records, Space storage, native tab observations or restore IDs are seeded.
        await page.evaluate(async targets => {
            for (const { tabId, spaceId, windowId } of targets) {
                const response = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'assign', tabId, spaceId, windowId, pinned: false });
                if (!response?.success) throw Error(response?.error || 'Fixture assignment failed');
            }
        }, fixture.targets);
        await page.waitForFunction(async targets => {
            const { spaces = [], archivedTabs = [] } = await chrome.storage.local.get(['spaces', 'archivedTabs']);
            return archivedTabs.length === 0 && targets.every(({ tabId, spaceId }) =>
                spaces.filter(space => space.temporaryTabs.includes(tabId)).length === 1 &&
                spaces.some(space => space.id === spaceId && space.temporaryTabs.includes(tabId)));
        }, { polling: 100 }, fixture.targets);
        const result = await page.evaluate(async ({ targets, windowId }) => {
            const receipts = [];
            for (const target of targets) {
                const response = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'archive', ...target });
                if (!response?.success || response.result?.archived !== true) throw Error(response?.error || 'Archive did not close the exact tab.');
                receipts.push(response.result.entryId);
            }
            const opened = await chrome.tabs.query({ windowId });
            const view = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'view', windowId });
            if (!view.success) throw Error(view.error);
            return { receipts, liveIds: opened.map(tab => tab.id), entries: view.result.entries };
        }, fixture);
        expect(new Set(result.receipts).size).toBe(2);
        expect(result.entries).toHaveLength(2);
        for (const [i, target] of fixture.targets.entries()) {
            expect(result.liveIds).not.toContain(target.tabId);
            expect(result.entries.find(row => row.entry.entryId === result.receipts[i])).toMatchObject({
                entry: { spaceId: target.spaceId, url, name: 'Identical archived site' }, bookmarkFolderId: target.bookmarkFolderId
            });
        }
        const chosen = result.receipts[1], keep = result.entries.find(row => row.entry.entryId === result.receipts[0]).entry;
        const reopened = await page.evaluate(async ({ chosen, windowId }) => {
            const view = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'view', windowId });
            if (!view.success) throw Error(view.error);
            const { entry, bookmarkFolderId } = view.result.entries.find(row => row.entry.entryId === chosen);
            const response = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'reopen', windowId, requestId: crypto.randomUUID(),
                expected: entry, bookmarkFolderId, context: view.result.context });
            if (!response.success) throw Error(response.error);
            return response.result;
        }, { chosen, windowId: fixture.windowId });
        expect(reopened.status).toBe('reopened'); expect(reopened.consumed).toBe(true);
        const final = await page.evaluate(async ({ tabId, url, windowId }) => {
            const { spaces, archivedTabs } = await chrome.storage.local.get(['spaces', 'archivedTabs']);
            const restored = (await chrome.tabs.query({ windowId })).filter(tab => tab.url === url);
            return { archivedTabs, restoredIds: restored.map(tab => tab.id),
                owners: spaces.filter(space => space.temporaryTabs.includes(tabId)).map(space => space.id) };
        }, { tabId: reopened.tabId, windowId: fixture.windowId, url });
        expect(final).toEqual({ archivedTabs: [keep], restoredIds: [reopened.tabId], owners: [fixture.targets[1].spaceId] });
    });
});
