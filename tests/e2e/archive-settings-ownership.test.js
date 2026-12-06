import { launchBrowserWithExtension, openOptionsPage } from './helpers/extension-helper.js';

test('an unrelated edit in an older Options tab cannot re-enable automatic cleanup or shorten its interval', async () => {
    const { browser, extensionId } = await launchBrowserWithExtension();
    try {
        const current = await openOptionsPage(browser, extensionId);
        const ready = page => page.waitForFunction(() => document.querySelector('#defaultSpaceName option') !== null);
        const clickSwitch = (page, id) => page.click('label.toggle-label[for="' + id + '"]');
        const waitConfig = (page, enabled, minutes) => page.waitForFunction(async (enabled, minutes) => {
            const settings = await chrome.storage.sync.get(['autoArchiveEnabled', 'autoArchiveIdleMinutes']);
            return settings.autoArchiveEnabled === enabled && (minutes === null || settings.autoArchiveIdleMinutes === minutes);
        }, {}, enabled, minutes);
        await ready(current);
        await clickSwitch(current, 'autoArchiveEnabled');
        await waitConfig(current, true, null);
        const stale = await openOptionsPage(browser, extensionId);
        await ready(stale);
        await stale.waitForFunction(() => document.querySelector('#autoArchiveEnabled').checked);
        await current.bringToFront();
        await current.locator('#autoArchiveIdleMinutes').fill('1440');
        await current.keyboard.press('Tab');
        await waitConfig(current, true, 1440);
        await clickSwitch(current, 'autoArchiveEnabled');
        await waitConfig(current, false, 1440);
        await stale.bringToFront();
        await stale.click('#advancedOptionsToggle');
        await clickSwitch(stale, 'debugLoggingEnabled');
        await stale.waitForFunction(async () => (await chrome.storage.sync.get('debugLoggingEnabled')).debugLoggingEnabled === true);
        const config = await current.evaluate(async () => chrome.storage.sync.get(['autoArchiveEnabled', 'autoArchiveIdleMinutes']));
        expect(config).toEqual({ autoArchiveEnabled: false, autoArchiveIdleMinutes: 1440 });
        // A deliberate, later click still works. Re-open to read durable values independently.
        const confirmed = await openOptionsPage(browser, extensionId);
        await ready(confirmed);
        await confirmed.waitForFunction(() => document.querySelector('#autoArchiveIdleMinutes').disabled
            && document.querySelector('#autoArchiveIdleMinutes').value === '1440');
        await clickSwitch(confirmed, 'autoArchiveEnabled');
        await waitConfig(confirmed, true, 1440);
    } finally { await browser.close(); }
});
