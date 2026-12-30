import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHTML } from 'linkedom';
import { ARCIFY_COMMANDS, formatShortcutAssignments, mountShortcutReference } from '../../arcify-shortcut-reference.js';

const html = await readFile(new URL('../../options.html', import.meta.url), 'utf8');
const manifest = JSON.parse(await readFile(new URL('../../manifest.json', import.meta.url), 'utf8'));
const settle = () => new Promise(resolve => setImmediate(resolve));
const entries = commandRows => Object.fromEntries([...commandRows].map(node => [node.dataset.arcifyCommand, node.textContent]));

function fixture(getAll) {
    const { window, document } = parseHTML(html);
    const details = document.getElementById('shortcutReference');
    const button = document.getElementById('shortcutReferenceRefresh');
    const status = document.getElementById('shortcutReferenceStatus');
    const read = () => entries(document.querySelectorAll('[data-arcify-command]'));
    const controller = mountShortcutReference(document, Object.freeze({ commands: Object.freeze({ getAll }) }));
    const emit = (element, type) => element.dispatchEvent(new window.Event(type, { bubbles: true }));
    return { details, button, status, read, controller, document, emit };
}
const fresh = [{ name: '_execute_action', shortcut: 'Alt+S' }, { name: 'quickPinToggle', shortcut: 'Alt+Shift+D' },
    { name: 'NextTabInSpace', shortcut: '' }, { name: 'PrevTabInSpace', shortcut: 'Ctrl+Shift+J' },
    { name: 'goToSpace2', shortcut: 'Alt+2' }, { name: 'goToSpace3', shortcut: '' }];

test('reference rows exactly cover registered Arcify commands and use native disclosure and form-safe button', () => {
    const { document } = parseHTML(html);
    const rows = [...document.querySelectorAll('[data-arcify-command]')];
    assert.deepEqual(ARCIFY_COMMANDS, Object.keys(manifest.commands));
    assert.deepEqual(rows.map(row => row.dataset.arcifyCommand), ARCIFY_COMMANDS);
    assert.equal(document.getElementById('shortcutReference').hasAttribute('open'), false);
    assert.equal(document.querySelector('#shortcutReference > summary').textContent, 'View keyboard reference');
    assert.equal(document.getElementById('shortcutReferenceRefresh').getAttribute('type'), 'button');
    assert.equal(document.getElementById('shortcutReferenceStatus').getAttribute('role'), 'status');
    assert(document.querySelector('script[type="module"][src="arcify-shortcut-reference.js"]'));
    assert.match(document.getElementById('shortcutReference').textContent, /not browser-global shortcuts/);
    assert.match(document.getElementById('shortcutReference').textContent, /Browser-owned close behavior/);
});

test('formatter reports actual keys, empty key, missing and unusable rows separately, ignores unknown commands', () => {
    const report = [...fresh, { name: 'copyCurrentUrl', shortcut: null }, { name: 'not-arcify', shortcut: 'Alt+Q' }];
    assert.deepEqual([...formatShortcutAssignments(report)], [
        ['_execute_action', 'Alt+S'], ['quickPinToggle', 'Alt+Shift+D'], ['NextTabInSpace', 'Unassigned'],
        ['PrevTabInSpace', 'Ctrl+Shift+J'], ['goToSpace1', 'Not reported'], ['goToSpace2', 'Alt+2'],
        ['goToSpace3', 'Unassigned'], ['goToSpace4', 'Not reported'], ['goToSpace5', 'Not reported'], ['copyCurrentUrl', 'Not reported']
    ]);
    report.push({ name: 'quickPinToggle', shortcut: 'Alt+D' });
    assert.equal(formatShortcutAssignments(report).get('quickPinToggle'), 'Not reported');
    assert.throws(() => formatShortcutAssignments(null), /Invalid command report/);
});

test('opening reads assignments on demand, renders text safely, and refreshes from actual API without defaults', async () => {
    let calls = 0, result = fresh;
    const f = fixture(async () => { calls++; return result; });
    assert.equal(calls, 0);
    assert(Object.values(f.read()).every(value => value === 'Not read'));
    f.details.setAttribute('open', '');
    f.emit(f.details, 'toggle');
    await settle();
    assert.equal(calls, 1);
    assert.deepEqual(f.read(), { _execute_action: 'Alt+S', quickPinToggle: 'Alt+Shift+D',
        NextTabInSpace: 'Unassigned', PrevTabInSpace: 'Ctrl+Shift+J', goToSpace1: 'Not reported', goToSpace2: 'Alt+2',
        goToSpace3: 'Unassigned', goToSpace4: 'Not reported', goToSpace5: 'Not reported', copyCurrentUrl: 'Not reported' });
    const markup = '<b>not markup</b>';
    result = [{ name: '_execute_action', shortcut: markup }];
    f.emit(f.button, 'click');
    await settle();
    assert.equal(calls, 2);
    assert.equal(f.status.textContent, 'Assignments read from this browser.');
    assert.equal(f.read()._execute_action, markup);
    assert.equal(f.document.querySelector('#shortcutAssignments b'), null);
    assert.equal(f.read().quickPinToggle, 'Not reported');
});

test('a slow earlier read cannot overwrite newer assignments or unavailable status', async () => {
    let resolveFirst, rejectSecond, calls = 0;
    const f = fixture(() => ++calls === 1 ? new Promise(resolve => { resolveFirst = resolve; })
        : calls === 2 ? new Promise((_, reject) => { rejectSecond = reject; })
            : Promise.resolve([{ name: 'copyCurrentUrl', shortcut: '' }]));
    const first = f.controller.refresh(), second = f.controller.refresh();
    const third = f.controller.refresh();
    await third;
    assert.equal(f.read().copyCurrentUrl, 'Unassigned');
    resolveFirst(fresh); rejectSecond(new Error('old failure'));
    await Promise.all([first, second]);
    assert.equal(f.read().copyCurrentUrl, 'Unassigned');
    assert.equal(f.read()._execute_action, 'Not reported');
    assert.equal(f.status.textContent, 'Assignments read from this browser.');
});

test('failed or malformed command API never presents an available or suggested default and can be refreshed', async () => {
    let calls = 0;
    const f = fixture(async () => {
        if (++calls === 1) throw new Error('private error detail');
        return calls === 2 ? null : fresh;
    });
    for (let i = 0; i < 2; i++) {
        await f.controller.refresh();
        assert(Object.values(f.read()).every(value => value === 'Unavailable'));
        assert.equal(f.status.textContent, 'Could not read assignments. Refresh to try again.');
    }
    await f.controller.refresh();
    assert.equal(f.read().quickPinToggle, 'Alt+Shift+D');
});
