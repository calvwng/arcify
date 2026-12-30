import {armDigitRange} from './archive-interval-digit-range.mjs';
import { watchSelectionStart } from './select-start.mjs';
import { measureNumberParts } from './number-hit.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { launchBrowserWithExtension, openOptionsPage, openSidebar } from '../helpers/extension-helper.js';
import { enterArchiveInterval } from '../helpers/archive-interval-keyboard.js';

const observer = await readFile(new URL('./archive-interval-observer.js', import.meta.url), 'utf8');
const field = '.space.active .archived-tabs-popup.visible .archiving-time-input';
let firstBrowserVersion;
async function run(mode) {
    const { browser, extensionId } = await launchBrowserWithExtension();
    let stage = 'setup', trace = null, editingError;
    try {
        const version = await browser.version();
        assert.equal(version, 'Chrome/145.0.7632.46', 'Require the Chrome version of the original two-arm receipt.');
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
        const selectWatch=await page.evaluateHandle(watchSelectionStart,field);
        const stopRanges = await armDigitRange(page, field);
        stage = 'measured';
        try {
            const hit = await measureNumberParts(page, field);
            console.info('Pre-click UA hits', JSON.stringify({mode, ...hit}));
            const expected = mode === 'center' ? hit.centerHit : hit.textHit;
            assert(expected, hit.reason);
            const note = await page.evaluateHandle(selector => {
                const exact = document.querySelector(selector);
                const bounds = n => {
                    const {x,y,width,height} = n.getBoundingClientRect();
                    return [x,y,width,height];
                };
                const before = bounds(exact), events = [];
                const listen = e => events.push({x:e.clientX,y:e.clientY,top:e.target===exact,
                    trusted:e.isTrusted,same:exact.isConnected && document.querySelector(selector)===exact,
                    bounds:bounds(exact)});
                document.addEventListener('pointerdown',listen,true);
                return {stop() { document.removeEventListener('pointerdown',listen,true); return {before,events}; }};
            }, field);
            const acquire = async () => {
                try {
                    if(mode==='center') await page.click(field);
                    else await page.mouse.click(expected.x,expected.y);
                } finally {
                    const delivery = await note.evaluate(n=>n.stop());
                    await note.dispose();
                    console.info('Actual field delivery', JSON.stringify({mode, expected, delivery}));
                    assert.equal(delivery.events.length,1);
                    const [event] = delivery.events;
                    assert(event.trusted && event.top && event.same);
                    assert.deepEqual(delivery.before,event.bounds);
                    assert(Math.abs(event.x-expected.x)<=1 && Math.abs(event.y-expected.y)<=1);
                }
            };
            await enterArchiveInterval(page, field, '', console.info, acquire);
        } catch (error) { editingError = error; }
        try { console.info('Native selectstart scope',JSON.stringify(await selectWatch.evaluate(w=>w.stop()))); }
        finally { await selectWatch.dispose(); }
        try {
            trace = await page.evaluate(() => globalThis.__archiveIntervalRead());
            const ranges = await stopRanges();
            console.info('Exact native digit selection', JSON.stringify({mode, ranges}));
            assert.equal(ranges.duplicate, false);
            assert.deepEqual(ranges.samples.map(s => s.phase), ['after-select','before-delete']);
            assert(ranges.samples.every(s => s.same && s.focused && s.value === '7'
                && ['editor','ua-root','outside-root'].includes(s.scope)), 'Native selection witness incomplete');
        }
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

for (const mode of ['center', 'digit']) {
    try { await run(mode); }
    catch (error) { console.error(mode, error); process.exitCode = 1; }
}
