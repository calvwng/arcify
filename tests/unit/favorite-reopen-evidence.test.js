import test from 'node:test';
import assert from 'node:assert/strict';
import { withFavoriteReopenEvidence, captureFavoriteReopen } from '../e2e/helpers/favorite-reopen-evidence.js';

test('strict success is returned without capture, and failure retains the original error', async () => {
    const original = new Error('strict wait failed');
    let captured = 0, reports = 0, receipt;
    assert.equal(await withFavoriteReopenEvidence(async () => 17, async () => { captured++; }, () => { reports++; }), 17);
    assert.equal(captured, 0);
    await assert.rejects(withFavoriteReopenEvidence(async () => { throw original; },
        async () => { captured++; return { exact: true }; },
        (_, json) => { reports++; receipt = JSON.parse(json); }), error => error === original);
    assert.equal(captured, 1);
    assert.equal(reports, 1);
    assert.deepEqual(receipt, { exact: true });
});

test('capture failure, report failure and capture timeout never substitute for strict failure', async () => {
    const original = new Error('strict wait failed');
    const wait = async () => { throw original; };
    await assert.rejects(withFavoriteReopenEvidence(wait, async () => { throw Error('capture failed'); },
        () => { throw Error('report failed'); }), error => error === original);
    let receipt;
    await assert.rejects(withFavoriteReopenEvidence(wait, () => new Promise(() => {}),
        (_, json) => { receipt = JSON.parse(json); }, 1), error => error === original);
    assert.deepEqual(receipt, { capture: 'timed-out' });
});

test('terminal receipt separates exact fixture identity, tab membership and address relation without raw content', async () => {
    const context = { a: 11, b: 12, first: '51', second: '52', spaceId: 's', folderId: 'f', url: 'http://127.0.0.1:123/' };
    const previous = { chrome: globalThis.chrome, document: globalThis.document };
    try {
        const row = { dataset: { tabId: '13', bookmarkId: '52', url: context.url }, classList: { contains: () => false },
            closest: selector => selector === '[data-tab-type]' ? { dataset: { tabType: 'pinned' } } : { dataset: { spaceId: 's' } } };
        globalThis.document = { visibilityState: 'hidden', hasFocus: () => false, querySelectorAll: () => [row],
            getElementById: () => ({ textContent: 'arbitrary-sensitive-message' }) };
        globalThis.chrome = {
            windows: { getCurrent: async () => ({ id: 1, focused: true, tabs: [
                { id: 11, active: false, url: context.url }, { id: 13, active: true, url: context.url, title: 'arbitrary-sensitive-title' },
                { id: 99, url: 'arbitrary-private-unrelated-url' }
            ] }) },
            runtime: { getURL: path => 'chrome-extension://fake/' + path },
            storage: { local: { get: async () => ({
                spaces: [{ id: 's', spaceBookmarks: [11], temporaryTabs: [13] }],
                pinnedTabStatesById: { 11: { bookmarkId: '51', pinnedUrl: context.url },
                    13: { bookmarkId: '52', pinnedUrl: context.url } }
            }) }, session: { get: async () => ({ activeSpaces: { 1: 's' } }) } },
            bookmarks: { get: async id => [{ id, parentId: 'f', url: context.url, title: 'arbitrary-sensitive-title' }] }
        };
        const receipt = await captureFavoriteReopen({ evaluate: (fn, args) => fn(args) }, context, { focused: true });
        assert.equal(receipt.after.doc.notice, 'other');
        assert.equal(receipt.after.doc.rows[0].bookmarkId, '52');
        assert.equal(receipt.after.bindings.find(b => b.id === 13).bookmarkId, '52');
        assert.equal(receipt.after.membership.find(m => m.id === 13).today, true);
        assert.equal(receipt.after.membership.find(m => m.id === 13).pinned, false);
        assert.equal(receipt.after.bookmarks[1].expectedAddress, true);
        const json = JSON.stringify(receipt);
        assert.equal(json.includes(context.url), false);
        assert.equal(json.includes('arbitrary-'), false);
        assert.equal(receipt.after.window.tabs.some(t => t.id === 99), false);
    } finally { globalThis.chrome = previous.chrome; globalThis.document = previous.document; }
});
