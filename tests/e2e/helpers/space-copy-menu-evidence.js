// Passive, bounded evidence for the disposable native Space clipboard test.
// This is not a readiness predicate, and never dispatches input or retries.
// A transport hiccup must not delay the real test or become its result.
// Late read-only operations may finish; timed-out setup carries a browser
// deadline so it cannot register a listener after its budget has expired.
export async function boundedSpaceCopyDiagnostic(operation, budgetMs, onUnavailable = () => {}) {
    let timer;
    try {
        return await Promise.race([
            Promise.resolve().then(operation),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Diagnostic budget exceeded')), budgetMs); })
        ]);
    } catch (error) {
        try { onUnavailable(error); } catch { /* A diagnostic reporter is best-effort too. */ }
        return undefined;
    } finally { clearTimeout(timer); }
}

export function installSpaceCopyMenuEvidence(origin, deadlineAt) {
    if (!Number.isFinite(deadlineAt) || Date.now() > deadlineAt) return false;
    const limit = 64, records = [];
    let overflow = false, stopped = false;
    const menuSelector = '.space-context-menu';
    const menu = node => node ? {
        connected: node.isConnected, name: node.getAttribute('aria-label'),
        items: [...node.querySelectorAll('[role="menuitem"]')].map(item => ({
            label: item.textContent, action: item.getAttribute('data-action'), disabled: item.disabled
        }))
    } : null;
    const current = () => ({
        originCount: document.querySelectorAll(origin).length,
        activeSpaceId: document.querySelector('.space.active')?.getAttribute('data-space-id') ?? null,
        newTabDisabled: document.getElementById('newTabBtn')?.disabled ?? null,
        focused: document.hasFocus(), visibility: document.visibilityState,
        menu: menu(document.querySelector(menuSelector))
    });
    const add = (type, fields = {}) => {
        if (stopped) return;
        if (records.length >= limit) { overflow = true; return; }
        records.push({ type, sampledAt: performance.now(), ...fields });
    };
    const input = event => {
        if (event.type === 'keydown' && !(event.key === 'F10' && event.shiftKey)) return;
        const origins = document.querySelectorAll(origin);
        add('input', { event: event.type, trusted: event.isTrusted, exact: origins.length === 1 && origins[0].contains(event.target), ...current() });
        queueMicrotask(() => add('after-input', current()));
    };
    const process = changes => {
        // Mutation records preserve attach/remove order, but menu contents and
        // connected state are sampled at callback delivery, not mutation time.
        for (const change of changes) {
            for (const [type, nodes] of [['menu-added',change.addedNodes],['menu-removed',change.removedNodes]]) {
                for (const node of nodes) {
                    const surfaces = node.matches?.(menuSelector) ? [node] : [...(node.querySelectorAll?.(menuSelector) || [])];
                    for (const surface of surfaces) add(type, { menu: menu(surface) });
                }
            }
        }
    };
    const observer = new MutationObserver(process);
    try {
        document.addEventListener('contextmenu', input, true);
        document.addEventListener('keydown', input, true);
        observer.observe(document.body, { childList: true, subtree: true });
        add('before-input', current());
    } catch (error) {
        observer.disconnect();
        document.removeEventListener('contextmenu', input, true);
        document.removeEventListener('keydown', input, true);
        throw error;
    }
    globalThis.__spaceCopyMenuEvidence = {
        stop() {
            process(observer.takeRecords()); observer.disconnect();
            document.removeEventListener('contextmenu', input, true);
            document.removeEventListener('keydown', input, true);
            add('stop', current()); stopped = true;
            const result = { records, overflow, final: current() };
            delete globalThis.__spaceCopyMenuEvidence;
            return result;
        }
    };
    return true;
}
