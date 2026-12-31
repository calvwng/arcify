import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { launchBrowserWithExtension, openOptionsPage, openSidebar } from '../helpers/extension-helper.js';
import { enterArchiveInterval } from '../helpers/archive-interval-keyboard.js';

const observer = await readFile(new URL('./archive-interval-observer.js', import.meta.url), 'utf8');
const field = '.space.active .archived-tabs-popup.visible .archiving-time-input';
async function traverseToField(page) {
    for (let i = 0; i < 32; i++) {
        await page.keyboard.press('Tab');
        if (await page.$eval(field, input => document.activeElement === input)) return;
    }
    throw Error('Tab did not reach the exact Archive interval field.');
}

let firstBrowserVersion;
async function run(mode) {
    const { browser, extensionId } = await launchBrowserWithExtension();
    let stage = 'setup', trace = null, editingError;
    try {
        const version = await browser.version();
        firstBrowserVersion ??= version;
        assert.equal(version, firstBrowserVersion);
        const options = await openOptionsPage(browser, extensionId);
        await options.bringToFront();
        await options.waitForFunction(() => Boolean(document.querySelector('#defaultSpaceName')?.value)
            && /^\d+$/.test(document.querySelector('#autoArchiveIdleMinutes')?.value ?? ''));
        const expectConfig = async minutes => options.waitForFunction(async n => {
            const value = await chrome.storage.sync.get({ autoArchiveEnabled: false, autoArchiveIdleMinutes: 360 });
            return value.autoArchiveEnabled === true && value.autoArchiveIdleMinutes === n;
        }, { polling: 50 }, minutes);
        await options.click('label.toggle-label[for="autoArchiveEnabled"]');
        await expectConfig(360);
        await enterArchiveInterval(options, '#autoArchiveIdleMinutes', '7');
        await expectConfig(7);

        const page = await openSidebar(browser, extensionId);
        await page.bringToFront();
        const opener = await page.waitForSelector('.space.active .sidebar-button', { visible: true });
        await opener.click();
        await page.waitForFunction(selector => document.querySelector(selector)?.value === '7', { polling: 50 }, field);
        const entry = await page.evaluate((button, selector) => {
            const inputs = document.querySelectorAll(selector);
            return { openerFocused: button.isConnected && document.activeElement === button,
                foreground: document.visibilityState === 'visible' && document.hasFocus(),
                exactField: inputs.length === 1 && !inputs[0].disabled && inputs[0].value === '7' };
        }, opener, field);
        console.info('Archive interval entry', JSON.stringify({ mode, version, entry }));
        assert(entry.openerFocused && entry.foreground && entry.exactField);
        assert.equal((await page.evaluate(observer)).armed, true);
        stage = 'measured';
        try {
            const acquire = mode === 'keyboard' ? () => traverseToField(page) : undefined;
            await enterArchiveInterval(page, field, '', console.info, acquire);
        } catch (error) { editingError = error; }
        try { trace = await page.evaluate(() => globalThis.__archiveIntervalRead()); }
        finally { if (editingError) throw editingError; }
        assert(trace.same && trace.dropped === 0);
        assert.equal(trace.after, '');
        assert.equal(trace.invalid, 'true');
        assert.match(trace.description, /not saved/i);
        assert.deepEqual(trace.stored, { autoArchiveEnabled: true, autoArchiveIdleMinutes: 7 });
        stage = 'passed';
    } finally {
        console.info('Archive interval focus diagnostic', JSON.stringify({ mode, stage, trace }));
        await browser.close();
    }
}

for (const mode of ['center', 'keyboard']) {
    try { await run(mode); }
    catch (error) { console.error(mode, error); process.exitCode = 1; }
}
