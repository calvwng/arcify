/** Full-suite disposable fixture only. The observer never drives browser input. */
import { randomBytes } from 'node:crypto';
import { installLayoutTransitionProbe, stopLayoutTransitionProbe } from './paired-chrome-layout-transition-page.mjs';

const hashPattern = /^[a-f0-9]{64}$/;
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 256;
const optionUrl = scope => `chrome-extension://${scope.extensionId}/options.html`;

// Called only on either side of an existing Arcify extension reload. A change
// during the missing Options document can be BRACKETED, not observed directly.
// The salted comparison key stays in process memory; it never enters report.
export async function readLayoutTransitionBoundary(scope) {
    const id = v => Number.isSafeInteger(v) && v > 0;
    const string = v => typeof v === 'string' && v.length > 0 && v.length <= 128;
    const pair = v => Array.isArray(v) && v.length === 2 && v[0] !== v[1] && v.every(id);
    if (!scope || window !== window.top || !/^[a-p]{32}$/.test(scope.extensionId) || !id(scope.windowId) || !pair(scope.pinTabIds)
        || location.href !== `chrome-extension://${scope.extensionId}/options.html` || chrome.runtime?.id !== scope.extensionId
        || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(scope.fixtureOrigin) || new URL(scope.fixtureOrigin).origin !== scope.fixtureOrigin
        || !/^[a-f0-9]{32}$/.test(scope.token)) return { kind: 'unavailable' };
    const { spaceDurableTodayLayout: ledger } = await chrome.storage.local.get('spaceDurableTodayLayout');
    if (!ledger) return { kind: 'absent' };
    if (![3,4].includes(ledger.version) || !Number.isSafeInteger(ledger.revision) || ledger.revision < 0
        || !Array.isArray(ledger.cohorts) || ledger.cohorts.length > 256
        || (ledger.version === 3 ? ledger.retirements !== undefined : !Array.isArray(ledger.retirements) || ledger.retirements.length > 256)) return { kind: 'unavailable' };
    const urls = new Set(['/current-navigation','/sync-off-open','/journal-open','/alpha','/helper-open'].map(s => scope.fixtureOrigin+s));
    const epochParts = e => {
        if (!e || !string(e.epoch) || (e.kind !== 'session' && e.kind !== 'browser')) return null;
        const allowed = e.kind === 'browser' ? ['kind','epoch','generation'] : ['kind','epoch'];
        if (allowed.length === 3 && !string(e.generation)) return null;
        for (const k in e) if (!allowed.includes(k)) return null;
        return allowed.map(k => e[k]);
    };
    const dense = (v,n) => Array.isArray(v) && v.length === n && Array.from({length:n},(_,i)=>Object.hasOwn(v,i)).every(Boolean);
    const eligible = c => {
        const b = c?.binding, sig = c?.signature, p = c?.placements;
        if (!b || b.windowId !== scope.windowId || !epochParts(b.epoch) || c.explicitOnly !== undefined || c.choiceRevision !== undefined || !string(c.id)
            || !dense(sig,7) || !dense(b.tabIds,7) || new Set(b.tabIds).size !== 7 || !b.tabIds.every(id)
            || !dense(p,5) || !p.every(v => Number.isSafeInteger(v?.index)) || new Set(p.map(v => v.index)).size !== 5) return false;
        if (sig.some(s => !s || !Number.isSafeInteger(s.index) || s.index < 0 || typeof s.url !== 'string'
            || !s.url.length || s.url.length > 2048 || s.pinned !== false) || new Set(sig.map(s => s.index)).size !== 7) return false;
        if (!p.every(x => sig.some(s => s.index === x.index) && Number.isSafeInteger(x.order) && x.order >= 0
            && [x.spaceId, x.bookmarkFolderId].every(string))) return false;
        const placed = new Set(p.map(x=>x.index)), seen = new Set();
        for (let i=0;i<sig.length;i++) {
            const s=sig[i], seed=scope.pinTabIds.includes(b.tabIds[i]);
            if (seed ? placed.has(s.index) || s.url !== scope.fixtureOrigin+'/duplicate' : !placed.has(s.index) || !urls.has(s.url)) return false;
            if (!seed) seen.add(s.url);
        }
        return seen.size === 5;
    };
    const all = ledger.cohorts.filter(eligible);
    if (!all.length) return { kind: 'absent' };
    if (all.length !== 1 || ledger.cohorts.filter(c => c?.id === all[0].id).length !== 1
        || ledger.retirements?.some(r => r?.cohortId === all[0].id)) return { kind: 'ambiguous' };
    const c = all[0];
    if (c.contextSubset !== true && c.contextSubset !== undefined) return { kind: 'unavailable' };
    // Salted keys are for transient, local equality checks. They are not restore evidence.
    const digest = async data => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data))))].map(n => n.toString(16).padStart(2,'0')).join('');
    const [key, epochKey] = await Promise.all([digest([scope.token, c.id, c.binding.windowId, c.binding.tabIds,
        c.signature.map(s => [s.index, s.url, s.pinned]), c.placements.map(p => [p.index, p.spaceId, p.bookmarkFolderId, p.order])]), digest([scope.token,...epochParts(c.binding.epoch)])]);
    const tabs = await chrome.tabs.query({windowId: scope.windowId});
    if (!Array.isArray(tabs) || tabs.length > 256 || tabs.some(t => !id(t?.id) || t.incognito !== false || t.windowId !== scope.windowId)
        || new Set(tabs.map(t=>t.id)).size !== tabs.length) return { kind: 'unavailable' };
    const extra = tabs.filter(t => !c.binding.tabIds.includes(t.id));
    const role = t => {
        try { if (typeof t.url !== 'string' || (t.pendingUrl && t.pendingUrl !== t.url)) return 'other';
            const u = new URL(t.url);
            return u.protocol === 'chrome-extension:' && u.hostname === scope.extensionId ? 'ownExtension' : u.origin === scope.fixtureOrigin ? 'fixture' : 'other';
        } catch { return 'other'; }
    };
    const inventory = { extras: extra.length, fixture: 0, ownExtension: 0, other: 0,
        bothSeedPinsPresent: scope.pinTabIds.every(id => tabs.some(t => t.id === id && t.url === scope.fixtureOrigin + '/duplicate' && !t.pinned && (!t.pendingUrl || t.pendingUrl === t.url))) };
    for (const t of extra) inventory[role(t)]++;
    return { kind: c.contextSubset ? 'subset' : 'ordinary', key, epochKey, revision: ledger.revision, inventory };
}

function boundary(raw) {
    if (['absent','ambiguous','unavailable'].includes(raw?.kind)) return { kind: raw.kind };
    if (!['ordinary','subset'].includes(raw?.kind) || !hashPattern.test(raw.key || '') || !hashPattern.test(raw.epochKey || '')
        || !Number.isSafeInteger(raw.revision) || raw.revision < 0) return { kind: 'unavailable' };
    const src = raw.inventory;
    if (!src || ![src.extras,src.fixture,src.ownExtension,src.other].every(count)
        || src.fixture + src.ownExtension + src.other !== src.extras || typeof src.bothSeedPinsPresent !== 'boolean') return { kind: 'unavailable' };
    return { kind: raw.kind, key: raw.key, epochKey: raw.epochKey, revision: raw.revision, inventory: { extras: src.extras, fixture: src.fixture, ownExtension: src.ownExtension, other: src.other,
        bothSeedPinsPresent: src.bothSeedPinsPresent } };
}

async function limited(action, onLate, timeoutMs) {
    let timer, abandoned = false;
    const value = Promise.resolve().then(action).then(v => { if (abandoned) onLate?.(); return v; }, () => null);
    try { return await Promise.race([value, new Promise(resolve => { timer = setTimeout(() => { abandoned = true; resolve(null); }, timeoutMs); })]); }
    finally { clearTimeout(timer); }
}

// The emitter is a disposable Options page, not a trusted producer of free-form
// report fields. Rebuild an allowlisted output, never copy arbitrary JSON.
export function decodeTransitionSummary(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const groups = {
        bool: ['bindingUnchanged','signatureUnchanged','placementsUnchanged'],
        seal: ['oldSeal','newSeal'], prefix: ['oldPinPrefix','newPinPrefix'],
        receipt: ['oldStampVsLocalReceipt','newStampVsLocalReceipt'],
        numbers: ['originalSlotsPresent','extraSlots','extraOwnExtension','extraFixtureOrigin','extraOther','extraCreatedObserved','currentPinMapMatches']
    };
    const keys = ['schemaVersion','peerReceipt','workerRecovery', ...Object.values(groups).flat()];
    if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value,key)) || value.schemaVersion !== 1
        || value.peerReceipt !== 'not-observed' || value.workerRecovery !== 'not-observed'
        || !groups.bool.every(key => typeof value[key] === 'boolean')
        || !groups.seal.every(key => ['digest-match','digest-mismatch','unknown'].includes(value[key]))
        || !groups.prefix.every(key => ['matched','not-matched','unknown'].includes(value[key]))
        || !groups.receipt.every(key => ['agrees','differs','unknown'].includes(value[key]))) return null;
    for (const key of groups.numbers) {
        const max = key === 'originalSlotsPresent' ? 7 : key === 'currentPinMapMatches' ? 2 : 128;
        if (value[key] !== null && (!count(value[key]) || value[key] > max)) return null;
    }
    const extras = [value.extraOwnExtension,value.extraFixtureOrigin,value.extraOther];
    if (value.extraSlots === null ? extras.some(n => n !== null) || value.extraCreatedObserved !== null
        : extras.some(n => n === null) || extras.reduce((a,b) => a+b,0) !== value.extraSlots
          || (value.extraCreatedObserved !== null && value.extraCreatedObserved > value.extraSlots)) return null;
    return Object.fromEntries(keys.map(key => [key,value[key]]));
}

export function createLayoutTransitionObserver({ extensionId, fixture, getCaseIndex, token = randomBytes(16).toString('hex'), timeoutMs = 1500 }) {
    const ids = fixture?.duplicateTabs || [], bookmarkIds = [fixture?.bookmarks?.one, fixture?.bookmarks?.two];
    if (!/^[a-p]{32}$/.test(extensionId) || !/^[a-f0-9]{32}$/.test(token) || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(fixture?.base || '')
        || !Number.isSafeInteger(fixture?.windowA) || fixture.windowA < 1 || ids.length !== 2 || ids[0] === ids[1]
        || !ids.every(n => Number.isSafeInteger(n) && n > 0) || !bookmarkIds.every(s => typeof s === 'string' && s.length > 0 && s.length <= 128)
        || bookmarkIds[0] === bookmarkIds[1] || typeof fixture.spaces?.work !== 'string' || !fixture.spaces.work.length || fixture.spaces.work.length > 128) throw Error('Invalid isolated layout fixture.');
    const scope = { extensionId, windowId: fixture.windowA, pinTabIds: [...ids], bookmarkIds, spaceId: fixture.spaces.work, fixtureOrigin: fixture.base, token };
    const url = optionUrl(scope);
    const report = { schemaVersion: 1, scope: 'seven-slot-disposable-window', status: 'not-observed', documentCoverage: 'may-miss-reload-gaps',
        successfulInstalls: 0, unavailableInstalls: 0, boundaryPairs: 0, unmatchedGaps: 0, observation: null };
    let binding = null, stopped = false, pendingBoundary = null;
    const enabled = () => !stopped && !report.observation;
    const receiptCaseIndex = () => { try { const n = getCaseIndex?.(); return Number.isSafeInteger(n) && n >= 0 && n <= 128 ? n : null; } catch { return null; } };
    const safeIncrement = key => { report[key] = Math.min(1000, report[key] + 1); };
    const exact = p => { try { return !!p && !p.isClosed() && p.url() === url; } catch { return false; } };
    const remove = async (p, docToken) => { if (docToken && exact(p)) await limited(() => p.evaluate(stopLayoutTransitionProbe, docToken), null, timeoutMs); };
    const detach = b => { if (b) { try { b.page.off('console', b.console); b.page.off('domcontentloaded', b.document); } catch {} } };
    const stop = async () => { stopped = true; pendingBoundary = null; const b = binding; binding = null; detach(b); if (b) await remove(b.page, b.docToken); };
    const install = b => {
        if (!enabled() || binding !== b || !exact(b.page)) return Promise.resolve();
        // Invalidate immediately on a document event. Serialize cleanup/installation
        // so two overlapping detections cannot strand the older listener.
        const previous = b.docToken, docToken = randomBytes(16).toString('hex'); b.docToken = docToken;
        const current = () => enabled() && binding === b && b.docToken === docToken && exact(b.page);
        const run = async () => {
            if (previous) await remove(b.page, previous);
            if (!current()) return;
            const r = await limited(() => b.page.evaluate(installLayoutTransitionProbe, { ...scope, token: docToken }),
                () => { void remove(b.page, docToken); }, timeoutMs);
            if (!current()) { await remove(b.page, docToken); return; }
            safeIncrement(r === 'installed' || r === 'existing' ? 'successfulInstalls' : 'unavailableInstalls');
        };
        b.pending = (b.pending || Promise.resolve()).then(run, run).catch(() => { if (current()) safeIncrement('unavailableInstalls'); });
        return b.pending;
    };
    const bind = async p => {
        if (!enabled() || !exact(p)) return;
        if (binding?.page === p) return;
        const old = binding; detach(old); binding = null; if (old) await remove(old.page, old.docToken);
        if (!enabled() || !exact(p)) return;
        const b = { page: p, docToken: null };
        b.document = () => { void install(b); };
        b.console = event => {
            if (!enabled() || binding !== b || !b.docToken || !exact(p)) return;
            try {
                if (event.type() !== 'debug') return;
                const tag = `arcify-layout-transition-v1:${b.docToken} `;
                const text = event.text(); if (typeof text !== 'string' || !text.startsWith(tag) || text.length > 4096) return;
                const data = decodeTransitionSummary(JSON.parse(text.substring(tag.length))); if (!data) return;
                report.observation = { kind: 'storage-change', receiptCaseIndex: receiptCaseIndex(), ...data };
                report.status = 'observed'; void stop();
            } catch { /* Ignore malformed/unrelated console data, never save it. */ }
        };
        binding = b;
        try { p.on('console', b.console); p.on('domcontentloaded', b.document); await install(b); }
        catch { detach(b); if (binding === b) binding = null; safeIncrement('unavailableInstalls'); }
    };
    const capture = async p => {
        try { return exact(p) ? boundary(await limited(() => p.evaluate(readLayoutTransitionBoundary, scope), null, timeoutMs)) : { kind: 'unavailable' }; }
        catch { return { kind: 'unavailable' }; }
    };
    const beforeReload = async p => {
        if (!enabled()) return;
        pendingBoundary = await capture(p);
    };
    const afterReload = async p => {
        if (!enabled()) return;
        const before = pendingBoundary; pendingBoundary = null; await bind(p);
        if (!before || !enabled()) return;
        const after = await capture(p); if (!enabled()) return;
        safeIncrement('boundaryPairs');
        if (before.kind === 'ordinary' && after.kind === 'subset' && before.key === after.key && after.revision > before.revision) {
            report.observation = { kind: 'across-reload-only', receiptCaseIndex: receiptCaseIndex(), exactEventObserved: false,
                bindingEpoch: before.epochKey === after.epochKey ? 'unchanged' : 'changed', ledgerSeal: 'not-validated',
                before: before.inventory, after: after.inventory, pinStampAtChange: 'unknown', workerDecision: 'not-observed' };
            report.status = 'bracketed-only'; await stop();
        } else safeIncrement('unmatchedGaps');
    };
    return { report, bind, beforeReload, afterReload, stop };
}
