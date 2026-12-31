// Passive test-only witness. Never substitutes for Puppeteer's original load gate.
export async function gotoWithOptionsFailureLedger(page, expectedUrl, {
    clock = () => performance.now(),
    report = evidence => console.error('Independent spaces options navigation failure:', JSON.stringify(evidence)),
} = {}) {
    const LIMIT = 64, EXPIRY_MS = 35_000;
    const records = [], pending = new Map(), subscriptions = [];
    let incomplete = false, committed = false, started = false, domReady = false, loaded = false, closed = false, frame, start;
    try { start = clock(); if (!Number.isFinite(start)) incomplete = true; }
    catch { incomplete = true; }
    const time = () => Math.round(clock() - start);
    const record = (event, kind) => {
        const ms = time();
        if (!Number.isFinite(ms) || ms < 0 || ms > EXPIRY_MS || ms < (records.at(-1)?.ms ?? 0) || records.length >= LIMIT) {
            incomplete = true;
            return;
        }
        records.push({ ms, event, ...(kind ? { kind } : {}) });
    };
    const classify = address => {
        if (address === expectedUrl) return 'options-document';
        // Emit only fixed classifications, never addresses, titles, headers, or content.
        if (address.startsWith(expectedUrl.slice(0, -'options.html'.length))) return 'extension-resource';
        if (address.startsWith('https://fonts.googleapis.com/')) return 'google-fonts-css';
        if (address.startsWith('https://fonts.gstatic.com/')) return 'google-fonts-resource';
        return 'other-resource';
    };
    const guard = fn => (...args) => {
        try { if (!closed) fn(...args); } catch { incomplete = true; }
    };
    const on = (event, fn) => {
        const listener = guard(fn);
        subscriptions.push([event, listener]);
        page.on(event, listener);
    };
    const requestKind = request => {
        if (request.frame() !== frame) {
            // A frame-less request cannot establish its attribution.
            if (!request.frame()) incomplete = true;
            return undefined;
        }
        return classify(request.url());
    };
    const finish = (request, event) => {
        const kind = requestKind(request);
        if (!kind) return;
        const entry = pending.get(request);
        if (!entry || entry !== kind) { incomplete = true; return; }
        pending.delete(request);
        record(event, kind);
    };
    try {
        try {
            frame = page.mainFrame();
            if (!frame) throw new Error('missing frame');
            on('request', request => {
                const kind = requestKind(request);
                if (!kind) return;
                if (pending.has(request) || pending.size >= LIMIT) { incomplete = true; return; }
                if (kind === 'options-document') {
                    if (started || !request.isNavigationRequest()) incomplete = true;
                    started = true;
                } else if (request.isNavigationRequest()) incomplete = true;
                pending.set(request, kind);
                record('request', kind);
            });
            on('requestfinished', request => finish(request, 'request-finished'));
            on('requestfailed', request => finish(request, 'request-failed'));
            on('framenavigated', candidate => {
                if (candidate !== frame) return;
                if (candidate.url() === expectedUrl) {
                    if (committed || !started) incomplete = true;
                    committed = true;
                    record('main-frame-commit');
                } else {
                    incomplete = true;
                    record('other-main-frame-navigation');
                }
            });
            on('domcontentloaded', () => {
                if (!committed || page.mainFrame() !== frame || frame.url() !== expectedUrl) incomplete = true;
                else {
                    if (domReady) incomplete = true;
                    domReady = true;
                    record('domcontentloaded');
                }
            });
            on('load', () => {
                if (!committed || page.mainFrame() !== frame || frame.url() !== expectedUrl) incomplete = true;
                else {
                    if (loaded || !domReady) incomplete = true;
                    loaded = true;
                    record('load');
                }
            });
            on('close', () => record('page-close'));
            on('error', () => record('page-error'));
            on('pageerror', () => record('renderer-error'));
            on('framedetached', candidate => {
                if (candidate === frame) { incomplete = true; record('main-frame-detach'); }
            });
        } catch { incomplete = true; }
        try {
            return await page.goto(expectedUrl); // exact original default waitUntil: load and timeout
        } catch (error) {
            // A partial/expired witness supplies no reliable event chronology.
            // Its lack of observations must not imply any causal conclusion.
            try {
                const ms = time();
                const complete = started && !incomplete && ms >= (records.at(-1)?.ms ?? 0) && ms <= EXPIRY_MS;
                report(complete ? {
                    status: 'observed-no-loss', elapsedMs: ms, records: [...records],
                    pendingKinds: [...pending.values()],
                } : { status: 'unavailable' });
            } catch { /* diagnostic/reporting must never replace the original error */ }
            throw error;
        }
    } finally {
        closed = true;
        for (const [event, listener] of subscriptions) {
            try { page.off(event, listener); } catch { /* do not mask the original outcome */ }
        }
        pending.clear();
    }
}
