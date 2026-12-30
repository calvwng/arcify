/**
 * Real packaged options page: native browser-reported command assignments.
 */
import { launchBrowserWithExtension, openOptionsPage } from './helpers/extension-helper.js';

const SPACE_COMMANDS = ['goToSpace1', 'goToSpace2', 'goToSpace3', 'goToSpace4', 'goToSpace5'];
const EXPECTED_COMMANDS = ['_execute_action', 'quickPinToggle', 'NextTabInSpace', 'PrevTabInSpace',
  ...SPACE_COMMANDS, 'copyCurrentUrl'];

describe('Arcify keyboard reference', () => {
  let browser, extensionId;
  beforeAll(async () => ({ browser, extensionId } = await launchBrowserWithExtension()));
  afterAll(async () => { if (browser) await browser.close(); });

  test('opens with native keyboard input and reports exact assignments without writing settings', async () => {
    const page = await openOptionsPage(browser, extensionId);
    try {
      await page.waitForFunction(() => document.getElementById('defaultSpaceName')?.value &&
        !document.getElementById('defaultSpaceName').textContent.includes('Loading spaces'), { polling: 50, timeout: 10000 });
      const initial = await page.evaluate(() => ({
        open: document.getElementById('shortcutReference').open,
        rows: [...document.querySelectorAll('[data-arcify-command]')].map(row => [row.dataset.arcifyCommand, row.textContent])
      }));
      expect(initial.open).toBe(false);
      expect(initial.rows).toEqual(EXPECTED_COMMANDS.map(name => [name, 'Not read']));
      const native = await page.evaluate(async known => {
        const commands = await chrome.commands.getAll();
        return known.map(name => {
          const rows = commands.filter(command => command.name === name);
          const value = rows.length === 1 && typeof rows[0].shortcut === 'string'
            ? (rows[0].shortcut.trim() || 'Unassigned') : 'Not reported';
          return [name, value];
        });
      }, EXPECTED_COMMANDS);
      // A clean native browser profile must report each of the five registered
      // direct commands as unassigned; an invented default or missing command
      // must not pass just because the options UI copied the same placeholder.
      expect(native.filter(([name]) => SPACE_COMMANDS.includes(name)))
        .toEqual(SPACE_COMMANDS.map(name => [name, 'Unassigned']));
      await page.bringToFront();
      const before = await page.evaluate(() => chrome.storage.sync.get(null));
      await page.focus('#shortcutReference > summary');
      await page.keyboard.press('Enter');
      const read = () => page.evaluate(() => [...document.querySelectorAll('[data-arcify-command]')]
        .map(row => [row.dataset.arcifyCommand, row.textContent]));
      const waitForReport = () => page.waitForFunction(() =>
        document.getElementById('shortcutReference').open &&
        document.getElementById('shortcutReferenceStatus').textContent === 'Assignments read from this browser.',
        { polling: 50, timeout: 10000 });
      await waitForReport();
      expect(await read()).toEqual(native);
      await page.evaluate(() => {
        window.__shortcutStatusTransitions = [];
        const status = document.getElementById('shortcutReferenceStatus');
        new MutationObserver(records => {
          for (const record of records) for (const node of record.addedNodes) {
            window.__shortcutStatusTransitions.push(node.textContent);
          }
        }).observe(status, { childList: true });
      });
      await page.click('#shortcutReferenceRefresh');
      await page.waitForFunction(() => {
        const transitions = window.__shortcutStatusTransitions || [];
        const reading = transitions.indexOf('Reading current browser assignments…');
        return reading >= 0 && transitions.indexOf('Assignments read from this browser.', reading + 1) > reading;
      }, { polling: 50, timeout: 10000 });
      await waitForReport();
      expect(await read()).toEqual(native);
      expect(await page.evaluate(() => chrome.storage.sync.get(null))).toEqual(before);
      expect(await page.$eval('#shortcutReferenceStatus', node => node.getAttribute('role'))).toBe('status');
    } finally { await page.close(); }
  }, 60000);
});
