import { createServer } from 'node:http';
import { launchBrowserWithExtension, createSpace } from './helpers/extension-helper.js';

describe('Archive original-Space labels in the packaged sidebar', () => {
    let server, url, browser;
    beforeAll(async () => {
        server = createServer((_request, response) => {
            response.writeHead(200, { 'Content-Type': 'text/html' });
            response.end('<title>Same archived page</title>');
        });
        await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${server.address().port}/archived`;
    });
    afterEach(async () => { await browser?.close(); browser = null; });
    afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

    test.each([['Enter', false], ['Space', false], ['Enter', true]])('%s restores the exact entry (same visible Space name: %s)', async (key, sharedName) => {
        const launch = await launchBrowserWithExtension();
        browser = launch.browser;
        const page = await createSpace(browser, launch.extensionId, 'Archive Work');
        // createSpace returns when its data is saved; the async sidebar switch can
        // still be in flight. Wait for the visible form to close before focusing
        // this extension tab, then require DOM and durable active Space to agree.
        await page.waitForFunction(() => !document.querySelector('#addSpaceInputContainer')?.classList.contains('visible'), { polling: 50 });
        await page.bringToFront();
        await page.waitForFunction(async () => {
            const shell = document.querySelector('.space.active');
            const { activeSpaces = {} } = await chrome.storage.session.get('activeSpaces');
            const { id: windowId } = await chrome.windows.getCurrent();
            return shell && shell.dataset.spaceId === activeSpaces[windowId]
                && shell.querySelector('.sidebar-button')?.getBoundingClientRect().width > 0;
        }, { polling: 100 });
        const fixture = await page.evaluate(async url => {
            const { spaces } = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'get' });
            const { activeSpaces } = await chrome.storage.session.get('activeSpaces');
            const { id: windowId } = await chrome.windows.getCurrent();
            const source = spaces.find(space => space.id === activeSpaces[windowId]);
            const destination = spaces.find(space => space.id !== source?.id);
            if (!source || !destination) throw new Error('Expected two distinct Spaces');
            // Preserve the realistic legacy-identical entries; new writes deduplicate URLs.
            const entries = [source, destination].map((space, index) => ({
                entryId: index === 0 ? 'archive-keep' : 'archive-chosen',
                spaceId: space.id, name: 'Same archived page', url, archivedAt: 1000 + index,
            }));
            await chrome.storage.local.set({ archivedTabs: entries });
            return { sourceId: source.id, sourceName: source.name, destinationId: destination.id, destinationName: destination.name,
                destinationFolderId: destination.bookmarkFolderId };
        }, url);
        let sourceLabel = `Original Space: ${fixture.sourceName}`, destinationLabel = `Original Space: ${fixture.destinationName}`;
        let restoreTo = fixture.destinationName;
        if (sharedName) {
            // Native bookmark imports can create distinct folders with the same
            // name despite the sidebar's duplicate-name guard. Don't edit Space
            // records. Let ordinary discovery acquire the real folder rename.
            await page.evaluate(async ({ destinationFolderId, sourceName }) => {
                await chrome.bookmarks.update(destinationFolderId, { title: sourceName });
                const result = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'get' });
                if (!result.success) throw Error('Space rediscovery failed.');
            }, fixture);
            const positions = await page.waitForFunction(({ sourceId, destinationId, sourceName }) => {
                const chips = [...document.querySelectorAll('#spaceSwitcher button[data-space-id]')];
                const find = id => chips.findIndex(chip => chip.dataset.spaceId === id &&
                    chip.querySelector('.space-switcher-name')?.textContent.trim() === sourceName);
                const source = find(sourceId), destination = find(destinationId);
                return source !== -1 && destination !== -1 && source !== destination ? [source + 1, destination + 1] : false;
            }, { polling: 50 }, fixture);
            const [sourceIndex, destIndex] = await positions.jsonValue(); await positions.dispose();
            sourceLabel = `Original Space #${sourceIndex}: ${fixture.sourceName}`;
            destinationLabel = `Original Space #${destIndex}: ${fixture.sourceName}`;
            restoreTo = `sidebar Space ${destIndex}: ${fixture.sourceName}`;
        }
        const shell = `.space[data-space-id="${fixture.sourceId}"]`;
        await page.waitForSelector(`${shell} .sidebar-button`, { visible: true });
        await page.focus(`${shell} .sidebar-button`);
        expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('View archived tabs');
        await page.keyboard.press('Enter');
        const list = `${shell} .archived-tabs-list`;
        const chosen = `${list} [data-archive-entry-id="archive-chosen"] .tab-restore`;
        await page.waitForSelector(chosen, { visible: true });
        expect(await page.$$eval(`${list} .archive-space-label`, nodes => nodes.map(node => node.textContent)))
            .toEqual([sourceLabel, destinationLabel]);
        const expectedName = `Restore Same archived page to ${restoreTo}`;
        expect(await page.$eval(chosen, button => button.getAttribute('aria-label'))).toBe(expectedName);
        await page.focus(chosen);
        expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe(expectedName);
        await page.keyboard.press(key);
        await page.waitForFunction(async ({ destinationId, url }) => {
            const { archivedTabs, spaces } = await chrome.storage.local.get(['archivedTabs', 'spaces']);
            const tabs = (await chrome.tabs.query({})).filter(tab => tab.url === url);
            return archivedTabs.length === 1 && archivedTabs[0].entryId === 'archive-keep'
                && tabs.length === 1 && spaces.find(space => space.id === destinationId)?.temporaryTabs.includes(tabs[0].id);
        }, { polling: 100, timeout: 15000 }, { destinationId: fixture.destinationId, url });
    });
});
