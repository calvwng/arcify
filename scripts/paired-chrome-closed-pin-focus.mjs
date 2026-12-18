// Passive diagnostic for one synthetic closed-pin focus acquisition. No input,
// focus, menu, native query, storage, retry or added wait. The strict existing
// focus assertion remains the acceptance gate, independently of this receipt.
export function beginClosedPinFocusReceipt(selector) {
    if (globalThis.__pairedClosedPinFocusReceipt) throw new Error('Closed-pin focus receipt already active.');
    const initial = document.querySelector(selector), events = [];
    const LIMIT = 64;
    let dropped = 0, stopped = false, last = '';
    const nodes = () => [...document.querySelectorAll(selector)];
    const category = node => !node ? 'none' : node === document.body ? 'body' : node === initial ? 'original-row' :
        node.matches?.(selector) ? 'current-exact-row' : node.closest?.(selector) ? 'exact-row-descendant' :
        node.closest?.('.tab[data-bookmark-id]') ? 'other-saved-row' : node.closest?.('.tab[data-tab-id]') ? 'other-live-row' :
        node.closest?.('#tabEditDialog') ? 'editor' : node.closest?.('#tab-context-menu') ? 'menu' :
        node.closest?.('#spaceSwitcher') ? 'space-switcher' : 'other';
    const sample = (geometry = false) => {
        const current = nodes(), target = current.length === 1 ? current[0] : null;
        // Avoid forced layout on every mutation/focus event. Geometry is sampled
        // only at the initial and final endpoints.
        const rect = geometry ? target?.getBoundingClientRect() : null, style = geometry && target ? window.getComputedStyle(target) : null;
        return { matchCount: current.length, originalConnected: !!initial?.isConnected,
            sameOriginal: target !== null && target === initial, targetConnected: !!target?.isConnected,
            targetRole: target?.getAttribute('role') || null, targetTabIndex: target?.tabIndex ?? null,
            targetClosed: target?.classList.contains('bookmark-only') ?? null,
            targetHasNativeTab: Boolean(target?.dataset.tabId), disabled: Boolean(target?.closest('[disabled], [aria-disabled="true"], [inert]')),
            hidden: Boolean(target?.closest('[hidden], .folder-content.collapsed, .pinned-tabs.collapsed')),
            display: style?.display ?? null, cssVisibility: style?.visibility ?? null,
            bounds: rect ? { width: rect.width, height: rect.height } : null,
            active: category(document.activeElement), focused: document.hasFocus(), visibility: document.visibilityState };
    };
    const add = value => { if (stopped) return; if (events.length >= LIMIT) { dropped++; return; } events.push({ at: performance.now(), ...value }); };
    const changed = () => { const state = sample(), key = JSON.stringify(state); if (key !== last) { last = key; add({ type: 'state-change', state }); } };
    const processMutations = records => {
        const containsOriginal = node => Boolean(initial && (node === initial || node.contains?.(initial)));
        const containsRequested = node => Boolean(node.matches?.(selector) || node.querySelector?.(selector));
        let removed = 0, added = 0;
        for (const record of records) if (record.type === 'childList') {
            removed += [...record.removedNodes].filter(containsOriginal).length;
            added += [...record.addedNodes].filter(containsRequested).length;
        }
        if (removed || added) add({ type: 'row-mutation', originalRemoved: removed, exactTargetAdded: added });
        changed();
    };
    const listener = event => { try { add({ type: event.type, trusted: event.isTrusted, target: category(event.target), related: category(event.relatedTarget), state: sample() }); } catch { add({ type: 'diagnostic-sample-failed' }); } };
    const documentEvents = ['focusin', 'focusout', 'visibilitychange'];
    const windowEvents = ['focus', 'blur', 'pagehide'];
    const observer = new MutationObserver(records => { try { processMutations(records); } catch { add({ type: 'diagnostic-sample-failed' }); } });
    const before = sample(true); last = JSON.stringify(sample());
    const cleanup = () => {
        observer.disconnect();
        for (const type of documentEvents) document.removeEventListener(type, listener, true);
        for (const type of windowEvents) window.removeEventListener(type, listener);
    };
    try {
        for (const type of documentEvents) document.addEventListener(type, listener, true);
        for (const type of windowEvents) window.addEventListener(type, listener);
        observer.observe(document.body, { subtree: true, childList: true, attributes: true,
            attributeFilter: ['class', 'style', 'hidden', 'role', 'tabindex', 'disabled', 'aria-disabled', 'inert', 'data-bookmark-id', 'data-tab-id'] });
    } catch (error) { cleanup(); throw error; }
    const stop = () => {
        if (!stopped) {
            try { processMutations(observer.takeRecords()); }
            finally { cleanup(); stopped = true; }
        }
        return { before, after: sample(true), events: [...events], dropped, limit: LIMIT };
    };
    globalThis.__pairedClosedPinFocusReceipt = { stop };
    return before;
}

export function finishClosedPinFocusReceipt() {
    const receipt = globalThis.__pairedClosedPinFocusReceipt;
    if (!receipt) return null;
    try { return receipt.stop(); }
    finally { delete globalThis.__pairedClosedPinFocusReceipt; }
}
