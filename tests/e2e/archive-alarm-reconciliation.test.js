import { launchBrowserWithExtension, openOptionsPage } from './helpers/extension-helper.js';

test('the real named automatic-archive alarm follows the last observed configuration after a burst', async () => {
    const { browser, extensionId } = await launchBrowserWithExtension();
    try {
        const options = await openOptionsPage(browser, extensionId);
        const ready = page => page.waitForFunction(() => Boolean(document.querySelector('#defaultSpaceName')?.value)
            && /^\d+$/.test(document.querySelector('#autoArchiveIdleMinutes')?.value ?? ''), { polling: 50 });
        await ready(options);
        const observe = (page, enabled, minutes, period) => page.waitForFunction(async (enabled, minutes, period) => {
            const saved = await chrome.storage.sync.get(['autoArchiveEnabled', 'autoArchiveIdleMinutes']);
            const alarm = await chrome.alarms.get('autoArchiveTabsAlarm');
            return saved.autoArchiveEnabled === enabled && saved.autoArchiveIdleMinutes === minutes
                && (period === null ? !alarm : alarm?.periodInMinutes === period);
        }, { polling: 50 }, enabled, minutes, period);
        // Synthetic settings, in a fresh packaged-test browser. Only the two
        // actual Settings keys are written; no direct alarm mutation, clock
        // changes, worker instrumentation or accelerated archive event.
        await options.evaluate(() => chrome.storage.sync.set({ autoArchiveEnabled: true, autoArchiveIdleMinutes: 1440 }));
        await observe(options, true, 1440, 720);
        await options.evaluate(async () => {
            // Await storage's real acknowledgement, not background alarm state.
            // This is a burst convergence check, not deterministic native races.
            await chrome.storage.sync.set({ autoArchiveIdleMinutes: 4320 });
            await chrome.storage.sync.set({ autoArchiveIdleMinutes: 2880 });
            await chrome.storage.sync.set({ autoArchiveEnabled: false });
        });
        await observe(options, false, 2880, null);
        const reopened = await openOptionsPage(browser, extensionId);
        await ready(reopened);
        expect(await reopened.$eval('#autoArchiveEnabled', input => input.checked)).toBe(false);
        expect(await reopened.$eval('#autoArchiveIdleMinutes', input => input.value)).toBe('2880');
        await observe(reopened, false, 2880, null);
        await reopened.evaluate(async () => {
            await chrome.storage.sync.set({ autoArchiveEnabled: true });
            await chrome.storage.sync.set({ autoArchiveIdleMinutes: 720 });
            await chrome.storage.sync.set({ autoArchiveIdleMinutes: 4320 });
        });
        await observe(reopened, true, 4320, 2160);
    } finally { await browser.close(); }
});
