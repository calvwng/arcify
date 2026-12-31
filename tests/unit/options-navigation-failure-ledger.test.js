import test from 'node:test';
import assert from 'node:assert/strict';
import { gotoWithOptionsFailureLedger } from '../e2e/helpers/options-navigation-failure-ledger.js';

const url = 'chrome-extension://synthetic-id/options.html';
const secret = 'https://fonts.googleapis.com/css2?fixture-secret';
const timeout = new Error('original timeout');
function fixture(script) {
    const listeners = new Map(), args = [], reports = [];
    let current = 0, frameUrl = 'about:blank';
    const frame = { url: () => frameUrl };
    const page = {
        mainFrame: () => frame,
        on(name, handler) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(handler);
        },
        off(name, handler) { listeners.get(name).delete(handler); },
        async goto(...input) { args.push(input); return script(api); },
    };
    const api = {
        request(address, navigation = false, owner = frame) {
            return { url: () => address, frame: () => owner, isNavigationRequest: () => navigation };
        },
        emit(name, ...values) { for (const handler of listeners.get(name) ?? []) handler(...values); },
        commit() { frameUrl = url; this.emit('framenavigated', frame); },
        advance(ms) { current = ms; },
        start() { const req = this.request(url, true); this.emit('request', req); return req; },
    };
    return { page, args, reports, api,
        count: () => [...listeners.values()].reduce((n, group) => n + group.size, 0),
        options: { clock: () => current, report: entry => reports.push(entry) },
    };
}
async function failed(f) {
    await assert.rejects(gotoWithOptionsFailureLedger(f.page, url, f.options), error => error === timeout);
    assert.deepEqual(f.args, [[url]]);
    assert.equal(f.count(), 0);
    assert.equal(f.reports.length, 1);
    return f.reports[0];
}
test('success retains the original load invocation, result, and silence', async () => {
    const marker = {};
    const f = fixture(a => { a.start(); a.commit(); a.emit('domcontentloaded'); a.emit('load'); return marker; });
    assert.equal(await gotoWithOptionsFailureLedger(f.page, url, f.options), marker);
    assert.deepEqual(f.args, [[url]]);
    assert.equal(f.count(), 0);
    assert.deepEqual(f.reports, []);
});
test('commit with pending CSS gives categorized observations only', async () => {
    const f = fixture(a => {
        const request = a.start(); a.commit(); a.emit('requestfinished', request);
        a.emit('request', a.request(secret));
        a.advance(30_000); throw timeout;
    });
    const report = await failed(f);
    assert.equal(report.status, 'observed-no-loss');
    assert.deepEqual(report.pendingKinds, ['google-fonts-css']);
    assert.deepEqual(report.records.map(r => r.event), ['request', 'main-frame-commit', 'request-finished', 'request']);
    assert.equal(JSON.stringify(report).includes('fixture-secret'), false);
    f.api.emit('load');
    assert.equal(report.records.length, 4);
});
test('uncommitted navigation has only a started document observation', async () => {
    const f = fixture(a => { a.start(); a.advance(30_000); throw timeout; });
    const report = await failed(f);
    assert.deepEqual(report.pendingKinds, ['options-document']);
    assert.deepEqual(report.records.map(r => r.event), ['request']);
});
test('observed load is not converted to a passing gate', async () => {
    const f = fixture(a => {
        const request = a.start(); a.commit(); a.emit('requestfinished', request);
        a.emit('domcontentloaded'); a.emit('load'); a.advance(30_000); throw timeout;
    });
    const report = await failed(f);
    assert.equal(report.records.at(-1).event, 'load');
});
for (const [label, action] of [
    ['missing document-start', a => a.commit()],
    ['missing request-start', a => { a.start(); a.emit('requestfinished', a.request(secret)); }],
    ['duplicate request-start', a => { const r = a.start(); a.emit('request', r); }],
    ['lifecycle without commit', a => { a.start(); a.emit('load'); }],
    ['missing DOMContentLoaded', a => { a.start(); a.commit(); a.emit('load'); }],
    ['unknown request owner', a => { a.start(); a.emit('request', a.request(secret, false, null)); }],
    ['overflow', a => { a.start(); for (let i = 0; i < 64; i++) a.emit('request', a.request(secret)); }],
    ['expiry', a => { a.start(); a.advance(35_001); }],
    ['clock reverses', a => { a.advance(50); a.start(); a.advance(49); }],
]) {
    test('fail closed: ' + label, async () => {
        const f = fixture(a => { action(a); throw timeout; });
        assert.deepEqual(await failed(f), { status: 'unavailable' });
    });
}
test('renderer error is categorized, and diagnostics cannot replace the original error', async () => {
    const f = fixture(a => { a.start(); a.emit('pageerror', new Error('do-not-log')); throw timeout; });
    const result = await failed(f);
    assert.equal(result.records.at(-1).event, 'renderer-error');
    assert.equal(JSON.stringify(result).includes('do-not-log'), false);
    const broken = fixture(a => { a.start(); throw timeout; });
    broken.options.report = () => { throw new Error('diagnostic report failed'); };
    await assert.rejects(gotoWithOptionsFailureLedger(broken.page, url, broken.options), error => error === timeout);
    assert.deepEqual(broken.args, [[url]]);
    assert.equal(broken.count(), 0);
});
test('registration failure still invokes exact navigation and removes prior listeners', async () => {
    const f = fixture(() => { throw timeout; });
    const original = f.page.on;
    f.page.on = (name, handler) => {
        if (name === 'load') throw new Error('cannot subscribe');
        original(name, handler);
    };
    assert.deepEqual(await failed(f), { status: 'unavailable' });
});

test('initial clock failure never prevents the original navigation or masks its error', async () => {
    const f = fixture(() => { throw timeout; });
    f.options.clock = () => { throw new Error('clock failed'); };
    await assert.rejects(gotoWithOptionsFailureLedger(f.page, url, f.options), error => error === timeout);
    assert.deepEqual(f.args, [[url]]);
    assert.equal(f.count(), 0);
});
