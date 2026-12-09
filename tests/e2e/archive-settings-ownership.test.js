import { launchBrowserWithExtension, openOptionsPage, openSidebar } from './helpers/extension-helper.js';

// Both values are initialized only by restoreOptions. The next synchronous
// continuation installs the save listeners; a placeholder option is not readiness.
async function readyOptions(page) {
    await page.bringToFront();
    await page.waitForFunction(() => Boolean(document.querySelector('#defaultSpaceName')?.value)
        && /^\d+$/.test(document.querySelector('#autoArchiveIdleMinutes')?.value ?? ''), { polling: 50 });
}

test('an unrelated edit in an older Options tab cannot re-enable automatic cleanup or shorten its interval', async () => {
    const { browser, extensionId } = await launchBrowserWithExtension();
    try {
        const current = await openOptionsPage(browser, extensionId);
        const clickSwitch = (page, id) => page.click('label.toggle-label[for="' + id + '"]');
        const waitConfig = (page, enabled, minutes) => page.waitForFunction(async (enabled, minutes) => {
            const settings = await chrome.storage.sync.get(['autoArchiveEnabled', 'autoArchiveIdleMinutes']);
            return settings.autoArchiveEnabled === enabled && (minutes === null || settings.autoArchiveIdleMinutes === minutes);
        }, {}, enabled, minutes);
        await readyOptions(current);
        await clickSwitch(current, 'autoArchiveEnabled');
        await waitConfig(current, true, null);
        const stale = await openOptionsPage(browser, extensionId);
        await readyOptions(stale);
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
        await readyOptions(confirmed);
        await confirmed.waitForFunction(() => document.querySelector('#autoArchiveIdleMinutes').disabled
            && document.querySelector('#autoArchiveIdleMinutes').value === '1440');
        await clickSwitch(confirmed, 'autoArchiveEnabled');
        await waitConfig(confirmed, true, 1440);
    } finally { await browser.close(); }
});


test('a sidebar archive opt-out survives an unrelated edit in an already-open Options tab', async () => {
    const { browser, extensionId } = await launchBrowserWithExtension();
    try {
        const stale = await openOptionsPage(browser, extensionId);
        const config = (page, enabled, minutes) => page.waitForFunction(async (enabled, minutes) => {
            const saved = await chrome.storage.sync.get({ autoArchiveEnabled: false, autoArchiveIdleMinutes: 360 });
            return saved.autoArchiveEnabled === enabled && saved.autoArchiveIdleMinutes === minutes;
        }, { polling: 50 }, enabled, minutes);
        // Observe the extension's real scheduler in this isolated profile. None of
        // these checks creates/clears an alarm, fires it, or advances the clock.
        const alarmPeriod = (page, minutes) => page.waitForFunction(async minutes => {
            const alarm = await chrome.alarms.get('autoArchiveTabsAlarm');
            return minutes === null ? !alarm : alarm?.periodInMinutes === minutes;
        }, { polling: 50 }, minutes);
        await readyOptions(stale);
        await stale.click('label.toggle-label[for="autoArchiveEnabled"]');
        await config(stale, true, 360);
        await alarmPeriod(stale, 180);

        const sidebar = await openSidebar(browser, extensionId);
        await sidebar.bringToFront();
        const archive = await sidebar.waitForSelector('.space.active .sidebar-button', { visible: true });
        await archive.click();
        const popup = '.archived-tabs-popup.visible';
        const hours = sidebar.locator(popup + ' .archiving-time-input');
        await hours.fill('24');
        await sidebar.keyboard.press('Tab');
        await config(sidebar, true, 1440);
        await alarmPeriod(sidebar, 720);
        await sidebar.click(popup + ' .archiving-toggle-label');
        await config(sidebar, false, 1440);
        await alarmPeriod(sidebar, null);

        await stale.bringToFront();
        const before = await stale.evaluate(() => ({
            checked: document.querySelector('#autoArchiveEnabled').checked,
            minutes: document.querySelector('#autoArchiveIdleMinutes').value
        }));
        expect(before).toEqual({ checked: true, minutes: '360' });
        await stale.click('#advancedOptionsToggle');
        await stale.click('label.toggle-label[for="debugLoggingEnabled"]');
        await stale.waitForFunction(async () => (await chrome.storage.sync.get('debugLoggingEnabled')).debugLoggingEnabled === true, { polling: 50 });
        await config(stale, false, 1440);
        await alarmPeriod(stale, null);

        const fresh = await openOptionsPage(browser, extensionId);
        await readyOptions(fresh);
        await fresh.waitForFunction(() => !document.querySelector('#autoArchiveEnabled').checked &&
            document.querySelector('#autoArchiveIdleMinutes').disabled && document.querySelector('#autoArchiveIdleMinutes').value === '1440', { polling: 50 });
        await fresh.click('label.toggle-label[for="autoArchiveEnabled"]');
        await config(fresh, true, 1440);
        await alarmPeriod(fresh, 720);
        await fresh.locator('#autoArchiveIdleMinutes').fill('2880');
        await fresh.keyboard.press('Tab');
        await config(fresh, true, 2880);
        await alarmPeriod(fresh, 1440);
    } finally { await browser.close(); }
});
