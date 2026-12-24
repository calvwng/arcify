// Disposable paired CI only. Never infer a worker decision or restore ownership
// from these separately sampled, persisted inputs and native window readings.
import { readDurableLayout } from '../durable-today-layout.js';
import { readExplicitCheckpoint, validExplicitWitness } from '../explicit-today-ownership.js';
import { encodeFavoriteContinuityState as encode } from '../favorite-continuity.js';

// Before the first retained Move read there is no native sample to reuse.
// The results of both getters stay local to the sampler, never in the report.
async function readWindow(windowId) {
    const [tabs, session] = await Promise.all([
        chrome.tabs.query({ windowId }), chrome.storage.session.get('spaceGroupProjection')
    ]);
    return { tabs: tabs.map(({ id, windowId, index, url, pendingUrl, groupId, splitViewId, pinned, incognito }) =>
        ({ id, windowId, index, url, pendingUrl, groupId, splitViewId, pinned, incognito })),
        projection: session.spaceGroupProjection || {} };
}

async function summarize(input, state, windowId, fixture) {
    const tabs = state.tabs.filter(t => t.windowId === windowId);
    const byId = new Map(tabs.map(t => [t.id, t]));
    if (!tabs.length || tabs.length > 256 || byId.size !== tabs.length || tabs.some(t => t.incognito !== false))
        return { status: 'unavailable' };
    const native = { tabs: tabs.length, grouped: tabs.filter(t => t.groupId >= 0).length,
        mappings: Object.keys(state.projection).filter(key => key.endsWith(`:${windowId}`)).length,
        fixture: tabs.filter(t => fixture.has(t.id)).length, fixtureGrouped: tabs.filter(t => fixture.has(t.id) && t.groupId >= 0).length,
        splits: tabs.filter(t => t.splitViewId >= 0).length, navigating: tabs.filter(t => t.pendingUrl && t.pendingUrl !== t.url).length };
    if (input?.source !== 'persisted-inputs-only' || input.schemaVersion !== 1 || input.atomic !== false
        || input.complete !== true || input.truncated !== 0 || input.unknownFields !== 0) return { status: 'incomplete-input', native };
    const { local, session, sync } = input.data;
    const setting = sync.syncTabGroups?.value;
    const context = { native, syncEnabled: typeof setting === 'boolean' ? setting : null,
        recoveryCandidates: session.spaceRecoveryCandidates.value?.filter(id => byId.has(id)).length ?? null,
        splitDeferrals: session.spaceGroupSplitDeferrals.value?.filter(d => d.windowId === windowId).length ?? null };
    if (local.spaceDurableTodayLayout.present === false) return { status: 'absent', ...context };
    const layout = await readDurableLayout(local.spaceDurableTodayLayout.value);
    if (!layout) return { status: 'invalid-layout', ...context };
    const retired = new Set((layout.retirements || []).map(r => r.cohortId));
    const records = { ordinary: 0, contextSubset: 0, explicitChoice: 0, retired: 0, exactFullOrdinary: 0,
        edgesToRetired: 0, edgesToUnretired: 0, browserEpoch: 0, sessionEpoch: 0 };
    const exact = new Set(), overrides = new Map(), retiredUrls = new Set();
    const liveUrls = new Set(tabs.map(t => t.url));
    const overlap = { unretired: 0, missingOverrideFromWindow: 0, missingSignatureUrl: 0, otherWindowOrUnbound: 0 };
    for (const c of layout.cohorts) {
        const target = c.binding?.windowId === windowId;
        if (retired.has(c.id)) {
            if (target) records.retired++;
            for (const slot of c.signature) retiredUrls.add(slot.url);
            continue;
        }
        if (c.signature.some(slot => liveUrls.has(slot.url))) {
            overlap.unretired++;
            if (c.overrides.some(o => !byId.has(o.tabId))) overlap.missingOverrideFromWindow++;
            if (c.signature.some(slot => !liveUrls.has(slot.url))) overlap.missingSignatureUrl++;
            if (!target) overlap.otherWindowOrUnbound++;
        }
        if (!target) continue;
        records[c.explicitOnly ? 'explicitChoice' : c.contextSubset ? 'contextSubset' : 'ordinary']++;
        records[c.binding.epoch.kind === 'browser' ? 'browserEpoch' : 'sessionEpoch']++;
        for (const next of c.blockedBy || []) records[retired.has(next) ? 'edgesToRetired' : 'edgesToUnretired']++;
        for (const o of c.overrides) overrides.set(encode(o), o);
        let full = c.signature.length === tabs.length;
        for (const [i, id] of c.binding.tabIds.entries()) {
            const tab = byId.get(id), slot = c.signature[i];
            if (tab && tab.url === slot.url) exact.add(id);
            if (!tab || tab.url !== slot.url || tab.index !== slot.index || tab.pinned !== slot.pinned) full = false;
        }
        if (full && !c.explicitOnly && !c.contextSubset) records.exactFullOrdinary++;
    }
    const stored = { version: layout.version, records, overlap, exactIdAndUrl: exact.size,
        exactFixtureIdAndUrl: [...exact].filter(id => fixture.has(id)).length,
        retiredUrlOverlap: tabs.filter(t => retiredUrls.has(t.url)).length };
    const checkpoint = await readExplicitCheckpoint(Object.fromEntries(Object.entries(local).map(([k, v]) => [k, v.value])));
    if (!checkpoint || layout.snapshotProof?.liveCount !== checkpoint.live.length ||
        layout.snapshotProof?.rankFingerprint !== local.spaceRankCheckpoint.value.fingerprint)
        return { status: 'unmatched-checkpoint', ...context, stored };

    // A matching witness in this live prefix says nothing about whether the
    // worker accepted its epoch, has provisional tabs, or applied any guard.
    const witnesses = new Map();
    let absentFromTarget = 0;
    for (const row of checkpoint.live) {
        const w = row.currentOwnership;
        if (row.section !== 'temporaryTabs' || w?.windowId !== windowId) continue;
        if (!byId.has(row.tabId)) { absentFromTarget++; continue; }
        if (row.url === byId.get(row.tabId).url && w.spaceId === row.spaceId && validExplicitWitness(w, w.epoch)
            && checkpoint.live.filter(r => r.tabId === row.tabId).length === 1) witnesses.set(row.tabId, w);
    }
    const ownership = { absentFromTarget, exact: witnesses.size, fixtureExact: [...witnesses.keys()].filter(id => fixture.has(id)).length,
        browserEpoch: 0, sessionEpoch: 0, unknownEpoch: 0 };
    for (const w of witnesses.values()) ownership[w.epoch?.kind === 'browser' ? 'browserEpoch' : w.epoch?.kind === 'session' ? 'sessionEpoch' : 'unknownEpoch']++;
    const distinctOverrides = { absentFromTarget: 0, liveUnmatched: 0, liveEpochAndIncarnationMatch: 0 };
    for (const o of overrides.values()) {
        const w = witnesses.get(o.tabId);
        if (!byId.has(o.tabId)) distinctOverrides.absentFromTarget++;
        else if (w && w.incarnation === o.incarnation && encode(w.epoch) === encode(o.epoch)) distinctOverrides.liveEpochAndIncarnationMatch++;
        else distinctOverrides.liveUnmatched++;
    }
    const live = checkpoint.live.filter(r => byId.has(r.tabId));
    const saved = live.filter(r => r.section === 'spaceBookmarks');
    const prefix = { rows: live.length, windowKeys: new Set(live.map(r => r.windowKey)).size,
        exactSlots: live.filter(r => byId.get(r.tabId).url === r.url && byId.get(r.tabId).index === r.tabIndex).length,
        saved: saved.length, distinctPins: new Set(saved.map(r => r.pinnedState?.bookmarkId).filter(Boolean)).size,
        matchedBindings: state.bindings && state.aliases ? saved.filter(r => r.pinnedState?.bookmarkId &&
            encode(r.pinnedState) === encode(state.bindings[r.tabId]) &&
            encode(r.nameOverride) === encode(state.aliases[r.tabId])).length : null,
        unrecordedWithOverlap: tabs.filter(t => !live.some(r => r.tabId === t.id) &&
            layout.cohorts.some(c => c.signature.some(slot => slot.url === t.url))).length };
    return { status: 'sampled', ...context, stored, ownership, distinctOverrides, prefix };
}

// The caller never waits on this diagnostic. Reuse existing native observations
// where available. A reload may interrupt a sample. No retry or failure details.
export async function sampleMoveGrouping({ page, windowId, base, seed, state, deadlineMs = 1500 }) {
    if (!Number.isSafeInteger(windowId) || windowId <= 0 || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/today-move\/[a-f0-9]{32}$/.test(base))
        return { status: 'unavailable' };
    let timer;
    try {
        const fixture = new Set(seed);
        const read = async () => {
            const { readTodayOrderProjectionInputs } = await import('./paired-chrome-today-order.mjs');
            const [input, native] = await Promise.all([page.evaluate(readTodayOrderProjectionInputs),
                state || page.evaluate(readWindow, windowId)]);
            return summarize(input, native, windowId, fixture);
        };
        return await Promise.race([read(), new Promise(resolve => {
            timer = setTimeout(() => resolve({ status: 'read-timeout' }), deadlineMs);
        })]);
    } catch { return { status: 'read-failed' }; }
    finally { clearTimeout(timer); }
}
