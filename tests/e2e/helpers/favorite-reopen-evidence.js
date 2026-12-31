// Capture only this synthetic same-URL fixture, and only after its original
// strict wait fails. No refresh, re-focus, retry, or extension message.
export async function withFavoriteReopenEvidence(wait, capture, report = console.error, timeoutMs = 2000) {
    try { return await wait(); }
    catch (original) {
        let timer, evidence;
        try {
            evidence = await Promise.race([
                Promise.resolve().then(capture),
                new Promise(resolve => { timer = setTimeout(() => resolve({ capture: 'timed-out' }), timeoutMs); })
            ]);
        } catch { evidence = { capture: 'unavailable' }; }
        finally { clearTimeout(timer); }
        try { report('Exact saved-pin reopen failure:', JSON.stringify(evidence)); }
        catch { /* Preserve original strict gate. */ }
        throw original;
    }
}

export async function captureFavoriteReopen(page, context, before) {
    const after = await page.evaluate(async ({ a, b, first, second, spaceId, folderId, url }) => {
        const read = async fn => { try { return { ok: true, value: await fn() }; } catch { return { ok: false }; } };
        const matchId = id => id === first || id === second;
        const rowRecords = [...document.querySelectorAll('.space .tab')]
            .filter(row => matchId(row.dataset.bookmarkId) || [String(a), String(b)].includes(row.dataset.tabId) || row.dataset.url === url)
            .slice(0, 20).map(row => ({
                tabId: row.dataset.tabId || null, bookmarkId: row.dataset.bookmarkId || null,
                spaceId: row.closest('.space')?.dataset.spaceId || null,
                activeSpace: !!row.closest('.space.active'), bookmarkOnly: row.classList.contains('bookmark-only'),
                section: row.closest('[data-tab-type]')?.dataset.tabType || null
            }));
        const message = document.getElementById('favoritesDropStatus')?.textContent || '';
        // Never dump document text or arbitrary error payloads.
        const notices = new Map([
            ['Closed 1 tab. Saved pins and Favorites are kept.', 'close-ok'],
            ['The saved pin changed. Choose it again in Pinned.', 'stale-row'],
            ['The saved pin or Space changed. Choose it again in Pinned.', 'stale-space'],
            ['The saved pin, window or selected Space changed. Check Pinned again.', 'stale-window-or-pin'],
            ['This saved page is already open. Choose its existing tab in this window.', 'already-open'],
            ['An open tab changed or was replaced. Check Pinned again.', 'uncertain-replacement'],
            ['The tab opened, but its saved pin could not be confirmed. Check Pinned before trying again.', 'post-create-unconfirmed'],
            ['Several tabs have an uncertain live binding. Choose the open tab in Pinned.', 'multiple-bindings']
        ]);
        const doc = { visibility: document.visibilityState, focused: document.hasFocus(), 
            notice: notices.get(message) || (message ? 'other' : 'none'), rows: rowRecords };
        const [win, local, session, pins] = await Promise.all([
            read(() => chrome.windows.getCurrent({ populate: true })),
            read(() => chrome.storage.local.get(['spaces', 'pinnedTabStatesById'])),
            read(() => chrome.storage.session.get('activeSpaces')),
            Promise.all([first, second].map(id => read(async () => {
                const [node] = await chrome.bookmarks.get(id);
                return { exactId: node?.id === id, expectedParent: node?.parentId === folderId, expectedAddress: node?.url === url };
            })))
        ]);
        const native = win.value;
        const bindings = local.value?.pinnedTabStatesById || {};
        const relevant = new Set([a, b]);
        for (const tab of native?.tabs || []) {
            if (tab.url === url || tab.pendingUrl === url || matchId(bindings[tab.id]?.bookmarkId)) relevant.add(tab.id);
        }
        for (const [id, binding] of Object.entries(bindings)) {
            if (matchId(binding?.bookmarkId)) relevant.add(Number(id));
        }
        const ids = [...relevant].slice(0, 20);
        const tabs = native?.tabs?.filter(t => relevant.has(t.id) || t.active).slice(0, 20).map(t => ({
            id: t.id, active: t.active, pinned: t.pinned, expectedAddress: t.url === url,
            expectedPendingAddress: t.pendingUrl === url, sidebarDocument: t.url === chrome.runtime.getURL('sidebar.html')
        }));
        return {
            doc, reads: { window: win.ok, local: local.ok, session: session.ok, bookmarks: pins.map(p => p.ok) },
            window: native && { id: native.id, focused: native.focused, tabs },
            activeSpace: native && session.value?.activeSpaces?.[native.id] === spaceId,
            bindings: ids.map(id => ({ id, present: !!bindings[id], bookmarkId: matchId(bindings[id]?.bookmarkId) ? bindings[id].bookmarkId : null,
                otherBookmark: !!bindings[id]?.bookmarkId && !matchId(bindings[id]?.bookmarkId), expectedAddress: bindings[id]?.pinnedUrl === url })),
            membership: ids.map(id => ({ id, pinned: local.value?.spaces?.some(s => s.id === spaceId && s.spaceBookmarks?.includes(id)),
                today: local.value?.spaces?.some(s => s.id === spaceId && s.temporaryTabs?.includes(id)),
                elsewhere: local.value?.spaces?.some(s => s.id !== spaceId && (s.spaceBookmarks?.includes(id) || s.temporaryTabs?.includes(id))) })),
            bookmarks: pins.map(p => p.value), truncated: relevant.size > 20
        };
    }, context);
    // The URL is used only to match exact fixture addresses locally.
    const { url: _url, ...ids } = context;
    return { fixture: ids, before, after };
}
