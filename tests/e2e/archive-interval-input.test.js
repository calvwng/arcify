import { launchBrowserWithExtension, openOptionsPage, openSidebar } from './helpers/extension-helper.js';

describe('Archive interval edits in the packaged extension', () => {
    let browser;
    afterEach(async () => { await browser?.close(); });
    test('both editors preserve a long saved interval across an unfinished or invalid edit and accept custom whole minutes', async () => {
        const launch = await launchBrowserWithExtension(); browser = launch.browser;
        const settings = await openOptionsPage(browser, launch.extensionId);
        await settings.evaluate(() => chrome.storage.sync.set({ autoArchiveEnabled: true, autoArchiveIdleMinutes: 1440 }));
        await settings.reload({ waitUntil: 'domcontentloaded' });
        const field = '#autoArchiveIdleMinutes';
        await settings.waitForFunction(() => {
            const input = document.querySelector('#autoArchiveIdleMinutes');
            return input?.value === '1440' && !input.disabled && !!input.list;
        });
        const stored = page => page.evaluate(async () => (await chrome.storage.sync.get('autoArchiveIdleMinutes')).autoArchiveIdleMinutes);
        const replace = async (page, selector, value) => {
            await page.focus(selector);
            await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
            await page.keyboard.press('Backspace'); if (value) await page.keyboard.type(value);
        };
        await replace(settings, field, '7');
        // Cross the old debounce: a pause while typing cannot commit 7 minutes.
        await new Promise(resolve => setTimeout(resolve, 700));
        expect(await stored(settings)).toBe(1440);
        await settings.keyboard.press('Tab');
        await settings.waitForFunction(async () => (await chrome.storage.sync.get('autoArchiveIdleMinutes')).autoArchiveIdleMinutes === 7);
        await replace(settings, field, '');
        await settings.keyboard.press('Tab');
        expect(await settings.$eval(field, input => input.checkValidity())).toBe(false);
        expect(await stored(settings)).toBe(7);
        // Saving any other preference cannot turn the invalid archive draft into a default.
        const nextDebug = await settings.$eval('#debugLoggingEnabled', input => { input.click(); return input.checked; });
        await settings.waitForFunction(async value => (await chrome.storage.sync.get('debugLoggingEnabled')).debugLoggingEnabled === value, {}, nextDebug);
        expect(await stored(settings)).toBe(7);

        const sidebar = await openSidebar(browser, launch.extensionId);
        await sidebar.bringToFront();
        const open = '.space.active .sidebar-button', popupField = '.space.active .archived-tabs-popup.visible .archiving-time-input';
        await sidebar.waitForSelector(open, { visible: true }); await sidebar.focus(open); await sidebar.keyboard.press('Enter');
        await sidebar.waitForSelector(popupField, { visible: true });
        expect(await sidebar.$eval(popupField, el => [el.value, el.getAttribute('aria-label'), el.list?.options.length]))
            .toEqual(['7', 'Auto-archive inactivity interval in minutes', 7]);
        await replace(sidebar, popupField, '0'); await sidebar.keyboard.press('Tab');
        expect(await sidebar.$eval(popupField, input => input.checkValidity())).toBe(false);
        expect(await stored(sidebar)).toBe(7);
        await replace(sidebar, popupField, '1440'); await sidebar.keyboard.press('Tab');
        await sidebar.waitForFunction(async () => (await chrome.storage.sync.get('autoArchiveIdleMinutes')).autoArchiveIdleMinutes === 1440);
        // The old sidebar silently converted an empty edit into a 15-minute schedule.
        await replace(sidebar, popupField, ''); await sidebar.keyboard.press('Tab');
        expect(await sidebar.$eval(popupField, input => input.checkValidity())).toBe(false);
        expect(await stored(sidebar)).toBe(1440);
        await settings.reload({ waitUntil: 'domcontentloaded' });
        await settings.waitForFunction(() => document.querySelector('#autoArchiveIdleMinutes')?.value === '1440');
    });
});
