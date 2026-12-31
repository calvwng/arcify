import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { initializeStartupPrompt } from '../../startup-prompt-page.js';
import { STARTUP_PROMPT_SESSION } from '../../startup-prompt.js';

const html = readFileSync(new URL('../../startup-prompt.html', import.meta.url), 'utf8');
const event = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); },
    emit(...args) { this.listeners.forEach(fn => fn(...args)); } });
const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
    const { document, window } = parseHTML(html);
    const state = { time: 2000, focused: true, opened: [], closed: 0, listeners: {}, enabled: true,
        record: { status: 'open', token: 'token', tabId: 10, windowId: 1, promptWindowId: 20, createdAt: 1000, url: 'https://example.test/' },
        tab: { id: 10, windowId: 1, active: true, url: 'https://example.test/' },
        own: { id: 20, type: 'popup', focused: true }, targetWindow: { id: 1, type: 'normal' } };
    document.hasFocus = () => state.focused;
    const host = { location: { href: 'chrome-extension://arcify/startup-prompt.html?token=token' },
        navigator: { userActivation: { isActive: true } }, close: () => state.closed++,
        addEventListener: (name, fn) => { state.listeners[name] = fn; } };
    const browser = {
        sidePanel: { open: value => { state.opened.push(value); return Promise.resolve(); } },
        storage: { session: { get: async () => ({ [STARTUP_PROMPT_SESSION]: state.record }) },
            sync: { get: async () => ({ startupPromptEnabled: state.enabled }) }, onChanged: event() },
        windows: { getCurrent: async () => state.own, get: async () => state.targetWindow, onRemoved: event() },
        tabs: { get: async () => state.tab, onRemoved: event(), onDetached: event(), onReplaced: event(), onActivated: event(), onUpdated: event() }
    };
    const button = document.getElementById('openSidebar');
    button.focus = () => { state.buttonFocused = true; };
    const click = (trusted = true) => { const ev = new window.Event('click'); ev.isTrusted = trusted; button.dispatchEvent(ev); };
    const init = () => initializeStartupPrompt(document, browser, host,
        { now: () => state.time, wait: async () => {}, setTimer: fn => { state.expire = fn; } });
    return { state, document, window, host, browser, button, click, init };
}
test('ready prompt focuses an accessible button but never opens automatically', async () => {
    const app = fixture(); assert.equal(app.button.disabled, true); await app.init();
    assert.equal(app.button.disabled, false); assert.equal(app.state.buttonFocused, true);
    assert.deepEqual(app.state.opened, []); assert.equal(app.state.closed, 0);
});
test('genuine gesture opens synchronously with original target and closes only after success', async () => {
    const app = fixture(); await app.init();
    app.browser.tabs.get = () => { throw Error('No async lookup before open'); };
    app.click(); assert.deepEqual(app.state.opened, [{ tabId: 10, windowId: 1 }]);
    app.click(); assert.equal(app.state.opened.length, 1); assert.equal(app.state.closed, 0);
    await settle(); assert.equal(app.state.closed, 1);
});
test('synthetic, inactive and unfocused events never call open', async () => {
    const app = fixture(); await app.init();
    app.click(false); app.button.click(); app.host.navigator.userActivation.isActive = false; app.click();
    app.host.navigator.userActivation.isActive = true; app.state.focused = false; app.click();
    assert.deepEqual(app.state.opened, []);
});
for (const kind of ['token', 'window', 'moved', 'selection', 'navigation', 'incognito', 'disabled', 'expired', 'unfocused']) {
    test(`initial ${kind} mismatch prevents opening`, async () => {
        const app = fixture();
        if (kind === 'token') app.state.record.token = 'wrong';
        if (kind === 'window') app.state.own.id = 99;
        if (kind === 'moved') app.state.tab.windowId = 99;
        if (kind === 'selection') app.state.tab.active = false;
        if (kind === 'navigation') app.state.tab.pendingUrl = 'https://changed.test/';
        if (kind === 'incognito') app.state.targetWindow.incognito = true;
        if (kind === 'disabled') app.state.enabled = false;
        if (kind === 'expired') app.state.time = 61000;
        if (kind === 'unfocused') app.state.focused = false;
        await app.init(); app.click(); assert.equal(app.button.disabled, true); assert.deepEqual(app.state.opened, []);
    });
}
for (const kind of ['blur', 'selection', 'navigation', 'removed', 'detached', 'replaced', 'window', 'disabled', 'expired']) {
    test(`ready prompt expires on ${kind}`, async () => {
        const app = fixture(); await app.init();
        if (kind === 'blur') app.state.listeners.blur();
        if (kind === 'selection') app.browser.tabs.onActivated.emit({ windowId: 1, tabId: 11 });
        if (kind === 'navigation') app.browser.tabs.onUpdated.emit(10, { pendingUrl: 'https://changed.test/' });
        if (kind === 'removed') app.browser.tabs.onRemoved.emit(10);
        if (kind === 'detached') app.browser.tabs.onDetached.emit(10);
        if (kind === 'replaced') app.browser.tabs.onReplaced.emit(11, 10);
        if (kind === 'window') app.browser.windows.onRemoved.emit(1);
        if (kind === 'disabled') app.browser.storage.onChanged.emit({ startupPromptEnabled: { newValue: false } }, 'sync');
        if (kind === 'expired') app.state.expire();
        app.click(); assert.equal(app.button.disabled, true); assert.deepEqual(app.state.opened, []);
    });
}
test('Cancel and Escape dismiss without opening or changing browsing tabs', async () => {
    for (const escape of [false, true]) {
        const app = fixture(); await app.init();
        if (escape) { const ev = new app.window.Event('keydown'); ev.key = 'Escape'; app.document.dispatchEvent(ev); }
        else app.document.getElementById('cancel').click();
        assert.equal(app.state.closed, 1); assert.deepEqual(app.state.opened, []);
    }
});
test('open rejection leaves a retry button; a target change still prevents retry', async () => {
    const app = fixture(); await app.init();
    app.browser.sidePanel.open = () => Promise.reject(Error('Gesture rejected'));
    app.click(); await settle(); assert.equal(app.button.disabled, false); assert.equal(app.state.closed, 0);
    app.browser.tabs.onDetached.emit(10); app.click(); assert.equal(app.button.disabled, true);
});

test('same restored URL notification leaves ready prompt usable', async () => {
    const app = fixture(); await app.init();
    app.browser.tabs.onUpdated.emit(10, { url: 'https://example.test/' });
    assert.equal(app.button.disabled, false); app.click();
    assert.deepEqual(app.state.opened, [{ tabId: 10, windowId: 1 }]);
});



// A late session result must not erase a target departure delivered while
// startup-prompt-page was waiting to learn which tab/window it owns.
const targetEvents = {
    'detach-return': app => app.browser.tabs.onDetached.emit(10, { oldWindowId: 1 }),
    'remove': app => app.browser.tabs.onRemoved.emit(10, { windowId: 1 }),
    'replace': app => app.browser.tabs.onReplaced.emit(11, 10),
    'window-close': app => app.browser.windows.onRemoved.emit(1),
    'activation-away-back': app => {
        app.browser.tabs.onActivated.emit({ windowId: 1, tabId: 11 });
        app.browser.tabs.onActivated.emit({ windowId: 1, tabId: 10 });
    },
    'navigation-away-back': app => {
        app.browser.tabs.onUpdated.emit(10, { pendingUrl: 'https://elsewhere.test/' });
        app.browser.tabs.onUpdated.emit(10, { url: app.state.record.url });
    },
    'conflicting-URL-fields': app => app.browser.tabs.onUpdated.emit(10,
        { pendingUrl: app.state.record.url, url: 'https://elsewhere.test/' }),
    'blur': app => app.state.listeners.blur(),
    'disabled-then-enabled': app => {
        app.browser.storage.onChanged.emit({ startupPromptEnabled: { newValue: false } }, 'sync');
        app.browser.storage.onChanged.emit({ startupPromptEnabled: { newValue: true } }, 'sync');
    }
};
const benignEvents = {
    'same-URL-announcement': app => {
        app.browser.tabs.onUpdated.emit(10, { status: 'loading', url: app.state.record.url });
        app.browser.tabs.onUpdated.emit(10, { status: 'complete' });
        app.browser.tabs.onActivated.emit({ windowId: 1, tabId: 10 });
    },
    'other-tab-window-popup': app => {
        app.browser.tabs.onRemoved.emit(30);
        app.browser.tabs.onDetached.emit(31);
        app.browser.tabs.onReplaced.emit(32, 33);
        app.browser.windows.onRemoved.emit(7);
        app.browser.tabs.onActivated.emit({ windowId: 2, tabId: 9 });
        app.browser.tabs.onActivated.emit({ windowId: 2, tabId: 8 });
        app.browser.tabs.onActivated.emit({ windowId: 20, tabId: 40 });
        app.browser.tabs.onUpdated.emit(40, { url: app.host.location.href });
        app.browser.tabs.onUpdated.emit(30, { url: 'https://elsewhere.test/' });
    },
    'repeated-unrelated-events': app => {
        for (let i = 0; i < 3000; i++) app.browser.tabs.onActivated.emit({ windowId: 2, tabId: 30 + i % 2 });
    },
    'malformed-notifications': app => {
        app.browser.tabs.onRemoved.emit(undefined);
        app.browser.windows.onRemoved.emit(undefined);
        app.browser.tabs.onActivated.emit(null);
        app.browser.tabs.onActivated.emit({ windowId: 1 });
        app.browser.tabs.onUpdated.emit(10, null);
        app.browser.tabs.onUpdated.emit(10, { url: true, pendingUrl: '' });
    }
};
for (const timing of ['first-open-read', 'first-creating-read', 'during-creating-poll']) {
    for (const [kind, deliver] of Object.entries({ ...targetEvents, ...benignEvents })) {
        test(`startup page ${timing} retains ${kind} evidence without rebasing`, async () => {
            const app = fixture();
            let release, reads = 0;
            const pending = new Promise(resolve => { release = resolve; });
            const open = { ...app.state.record };
            const { promptWindowId, ...creatingFields } = open;
            const creating = { ...creatingFields, status: 'creating' };
            app.browser.storage.session.get = async () => {
                reads++;
                if (timing !== 'during-creating-poll' && reads === 1) await pending;
                if (timing === 'during-creating-poll' && reads === 2) deliver(app);
                const record = timing === 'first-open-read' || reads >= 3 ? open : creating;
                return { [STARTUP_PROMPT_SESSION]: record };
            };
            const run = app.init();
            if (timing !== 'during-creating-poll') deliver(app);
            release();
            await run;
            const allowed = Object.hasOwn(benignEvents, kind);
            assert.equal(app.button.disabled, !allowed);
            assert.deepEqual(app.state.opened, []);
            app.click();
            assert.deepEqual(app.state.opened, allowed ? [{ tabId: 10, windowId: 1 }] : []);
        });
    }
}
for (const key of ['tabId', 'windowId', 'url', 'createdAt', 'token']) {
    test(`creating claim cannot rebind ${key} on a later read`, async () => {
        const app = fixture();
        const open = { ...app.state.record };
        const { promptWindowId, ...creatingFields } = open;
        const first = { ...creatingFields, status: 'creating' };
        const replacement = { ...open, [key]: {
            tabId: 99, windowId: 9, url: 'https://different.test/', createdAt: 1001, token: 'different'
        }[key] };
        let reads = 0;
        app.browser.storage.session.get = async () => ({ [STARTUP_PROMPT_SESSION]: ++reads === 1 ? first : replacement });
        app.state.tab = { ...app.state.tab, id: replacement.tabId, windowId: replacement.windowId, url: replacement.url };
        app.state.targetWindow.id = replacement.windowId;
        await app.init();
        assert.equal(app.button.disabled, true);
        app.click();
        assert.deepEqual(app.state.opened, []);
    });
}
for (const count of [1024, 1025]) {
    test(`early evidence cap: ${count} distinct keys`, async () => {
        const app = fixture();
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        app.browser.storage.session.get = async () => {
            await pending; return { [STARTUP_PROMPT_SESSION]: app.state.record };
        };
        const run = app.init();
        for (let i = 0; i < count; i++) app.browser.tabs.onUpdated.emit(1000 + i, { url: 'https://other.test/' });
        release();
        await run;
        assert.equal(app.button.disabled, count > 1024);
        app.click();
        assert.deepEqual(app.state.opened, count <= 1024 ? [{ tabId: 10, windowId: 1 }] : []);
    });
}

for (const kind of ['missing-url-token', 'missing-record-token', 'wrong-status', 'invalid-tab-id',
    'invalid-window-id', 'empty-target-url', 'invalid-created-at', 'invalid-prompt-window-id']) {
    test(`startup page rejects malformed claim: ${kind}`, async () => {
        const app = fixture();
        if (kind === 'missing-url-token') app.host.location.href = 'chrome-extension://arcify/startup-prompt.html';
        if (kind === 'missing-record-token') delete app.state.record.token;
        if (kind === 'wrong-status') app.state.record.status = 'claimed';
        if (kind === 'invalid-tab-id') app.state.record.tabId = -1;
        if (kind === 'invalid-window-id') app.state.record.windowId = -1;
        if (kind === 'empty-target-url') app.state.record.url = '';
        if (kind === 'invalid-created-at') app.state.record.createdAt = NaN;
        if (kind === 'invalid-prompt-window-id') app.state.record.promptWindowId = -1;
        // Model internally matching stale/malformed browser snapshots as well.
        app.state.tab = { ...app.state.tab, id: app.state.record.tabId,
            windowId: app.state.record.windowId, url: app.state.record.url };
        app.state.targetWindow.id = app.state.record.windowId;
        app.state.own.id = app.state.record.promptWindowId;
        await app.init();
        assert.equal(app.button.disabled, true);
        app.click();
        assert.deepEqual(app.state.opened, []);
    });
}
