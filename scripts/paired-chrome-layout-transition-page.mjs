// Runs via page.evaluate in an already-open disposable Arcify Options document. Do not import
// code into this function: Puppeteer serializes it without this module's lexical environment.
export function installLayoutTransitionProbe(scope) {
    const slot = Symbol.for('arcify.pairedQA.layoutTransition.v1');
    const id = v => Number.isSafeInteger(v) && v > 0;
    const index = v => Number.isSafeInteger(v) && v >= 0;
    const text = v => typeof v === 'string' && v.length > 0 && v.length <= 16384;
    const token = v => typeof v === 'string' && /^[\w-]{16,80}$/.test(v);
    const pair = (v, valid) => Array.isArray(v) && v.length === 2 && v.every(valid) && v[0] !== v[1];
    const key = v => text(v) && v.length <= 200;
    let timer, stopped = false, matched = false;
    const listeners = [];
    const off = () => { for (const [e, f] of listeners.splice(0)) { try { e.removeListener(f); } catch { /* document unloading */ } } };
    const stop = () => { stopped = true; off(); clearTimeout(timer); if (globalThis[slot]?.stop === stop) delete globalThis[slot]; };
    try {
        if (globalThis.top !== globalThis || globalThis.self !== globalThis || !scope || !/^[a-p]{32}$/.test(scope.extensionId) ||
            globalThis.location.href !== 'chrome-extension://' + scope.extensionId + '/options.html' ||
            globalThis.chrome?.runtime?.id !== scope.extensionId || !id(scope.windowId) ||
            !pair(scope.pinTabIds, id) || !pair(scope.bookmarkIds, key) || !key(scope.spaceId) ||
            typeof scope.token !== 'string' || !/^[a-f0-9]{32}$/.test(scope.token) ||
            !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(scope.fixtureOrigin) ||
            new URL(scope.fixtureOrigin).origin !== scope.fixtureOrigin) return 'unavailable';
        if (globalThis[slot]) return globalThis[slot].token === scope.token ? 'existing' : 'unavailable';
        const api = globalThis.chrome;
        const listen = (e, f) => {
            if (typeof e?.addListener !== 'function' || typeof e.removeListener !== 'function') return false;
            e.addListener(f); listeners.push([e,f]); return true;
        };
        const validEpoch = e => {
            if (!e || !key(e.epoch) || !['session','browser'].includes(e.kind)) return false;
            const names = e.kind === 'session' ? ['kind','epoch'] : ['kind','epoch','generation'];
            if (e.kind === 'browser' && !key(e.generation)) return false;
            let count = 0;
            for (const name in e) {
                if (!Object.hasOwn(e,name) || !names.includes(name) || ++count > names.length) return false;
            }
            return count === names.length;
        };
        const exactRows = (v,n,valid) => {
            if (!Array.isArray(v) || v.length !== n) return false;
            for (let i=0;i<n;i++) if (!Object.hasOwn(v,i) || !valid(v[i])) return false;
            return true;
        };
        // Fixture-only identifiers from the sealed QA history, never a product release
        // predicate or evidence that an ordinary page is extension-owned.
        const oldPlacedUrls = new Set(['/current-navigation','/sync-off-open','/journal-open','/alpha','/helper-open']
            .map(path => scope.fixtureOrigin + path));
        const target = (c, after) => {
            if (!c || !key(c.id) || c.contextSubset !== (after ? true : undefined) || c.explicitOnly !== undefined ||
                c.choiceRevision !== undefined || c.binding?.windowId !== scope.windowId || !validEpoch(c.binding.epoch)) return false;
            const ids = c.binding.tabIds, sig = c.signature, places = c.placements;
            if (!exactRows(ids,7,id) || new Set(ids).size !== 7 ||
                !exactRows(sig,7,s => index(s?.index) && text(s.url) && s.pinned === false) ||
                new Set(sig.map(s => s.index)).size !== 7 ||
                !exactRows(places,5,p => index(p?.index) && key(p.spaceId) && key(p.bookmarkFolderId) && index(p.order))) return false;
            const placed = new Set(places.map(p => p.index));
            // The observed signature's two unplaced slots must be the seeded pair, including
            // the expected URL; a reused tab ID at a different page is not scoped evidence.
            if (placed.size !== 5 || !sig.every((s,i) => {
                const seeded = scope.pinTabIds.includes(ids[i]);
                return placed.has(s.index) !== seeded && (!seeded || s.url === scope.fixtureOrigin + '/duplicate');
            })) return false;
            // Restrict the first observation to the known original five placed URLs.
            // The after state may differ: those changes are reported explicitly.
            const urls = new Set(sig.filter(s => placed.has(s.index)).map(s => s.url));
            return after || urls.size === oldPlacedUrls.size && [...urls].every(url => oldPlacedUrls.has(url));
        };
        const version = l => (l?.version === 3 || l?.version === 4) && index(l.revision) &&
            Array.isArray(l.cohorts) && l.cohorts.length <= 256 &&
            (l.version === 3 ? l.retirements === undefined : Array.isArray(l.retirements) && l.retirements.length <= 256);
        const first = change => {
            const a = change?.oldValue, b = change?.newValue;
            if (!version(a) || !version(b) || b.revision <= a.revision) return;
            let found;
            for (const old of a.cohorts) {
                if (!target(old,false)) continue;
                const nexts = b.cohorts.filter(c => c?.id === old.id);
                if (a.cohorts.filter(c => c?.id === old.id).length !== 1 || nexts.length !== 1) return;
                if (!target(nexts[0],true) || a.retirements?.some(r => r?.cohortId === old.id) ||
                    b.retirements?.some(r => r?.cohortId === old.id)) continue;
                if (found) return;
                found = [old,nexts[0],a,b];
            }
            return found;
        };
        // Refuse large, malformed or non-JSON values before canonical serialization.
        const hash = async obj => {
            let count = 0, size = 0;
            function visit(v, d) {
                if (++count > 32768 || d > 16 || size > 512000) return false;
                if (typeof v === 'string') { size += v.length; return size <= 512000; }
                if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return true;
                if (!v || typeof v !== 'object') return false;
                if (Array.isArray(v)) return v.length <= 4096 && v.every(x => visit(x,d+1));
                const keys = Object.keys(v); if (keys.length > 64) return false;
                return keys.every(k => k.length <= 128 && visit(v[k],d+1));
            }
            if (!visit(obj,0)) return null;
            const data = JSON.stringify(obj, (_k,v) => v && typeof v === 'object' && !Array.isArray(v)
                ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v);
            return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))),
                x=>x.toString(16).padStart(2,'0')).join('');
        };
        const finger = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
        async function seal(l) {
            if (!finger(l.fingerprint)) return 'unknown';
            const {revision,cohorts,snapshotProof} = l;
            const digest = await hash({revision,cohorts,snapshotProof,...(l.version === 4 ? {retirements:l.retirements} : {})});
            return digest === null ? 'unknown' : digest === l.fingerprint ? 'digest-match' : 'digest-mismatch';
        }
        const stampShape = s => s?.version === 1 && token(s.epoch) && token(s.generation) &&
            index(s.liveCount) && s.liveCount <= 256 && finger(s.fingerprint) &&
            Object.keys(s).every(k => ['version','epoch','generation','liveCount','fingerprint'].includes(k));
        const pin = (v,i) => v?.bookmarkId === scope.bookmarkIds[i] && v.pinnedUrl === scope.fixtureOrigin + '/duplicate';
        async function prefix(s, rows) {
            if (!stampShape(s) || !Array.isArray(rows) || s.liveCount > rows.length) return 'unknown';
            const live = rows.slice(0,s.liveCount);
            if (!live.every(r => id(r?.tabId) && text(r.spaceId) && ['temporaryTabs','spaceBookmarks'].includes(r.section)) ||
                new Set(live.map(r => r.tabId)).size !== live.length) return 'unknown';
            const digest = await hash({epoch:s.epoch,generation:s.generation,liveCount:s.liveCount,live});
            if (!digest || digest !== s.fingerprint) return 'unknown';
            return scope.pinTabIds.every((id,i) => live.some(r => r.tabId === id && r.spaceId === scope.spaceId &&
                r.section === 'spaceBookmarks' && pin(r.pinnedState,i) && r.url === scope.fixtureOrigin + '/duplicate')) ? 'matched' : 'not-matched';
        }
        const same = (a,b,keys) => keys.every(k => a[k] === b[k]);
        const sameRows = (a,b,keys) => a.every((r,i) => same(r,b[i],keys));
        const born = new Set();
        let birthsAvailable = false;
        const watchBirth = tab => {
            if (tab?.windowId !== scope.windowId || !id(tab.id) || tab.incognito !== false) return;
            if (born.size >= 128) { birthsAvailable = false; born.clear(); return; }
            if (birthsAvailable) born.add(tab.id);
        };
        const native = (tabs, ids, observedBirths, observedBirthsAvailable) => {
            if (!Array.isArray(tabs) || tabs.length === 0 || tabs.length > 128 || !tabs.every(t => t?.windowId === scope.windowId &&
                t.incognito === false && id(t.id)) || new Set(tabs.map(t => t.id)).size !== tabs.length) return null;
            let originalSlotsPresent=0, extraSlots=0, extraOwnExtension=0, extraFixtureOrigin=0, extraOther=0, births=0;
            for (const t of tabs) {
                if (ids.includes(t.id)) { originalSlotsPresent++; continue; }
                extraSlots++; if (observedBirths.has(t.id)) births++;
                let u;
                try { if (text(t.url) && (!t.pendingUrl || t.url === t.pendingUrl)) u = new URL(t.url); } catch { /* unknown URL */ }
                if (u?.protocol === 'chrome-extension:' && u.host === scope.extensionId) extraOwnExtension++;
                else if (u?.origin === scope.fixtureOrigin) extraFixtureOrigin++;
                else extraOther++;
            }
            return {originalSlotsPresent,extraSlots,extraOwnExtension,extraFixtureOrigin,extraOther,extraCreatedObserved:observedBirthsAvailable ? births : null};
        };
        const bounded = (fn, fallback) => {
            let t; return Promise.race([Promise.resolve().then(fn).catch(()=>fallback),
                new Promise(resolve => { t = setTimeout(()=>resolve(fallback),1000); })]).finally(()=>clearTimeout(t));
        };
        const changed = (changes, area) => {
            if (matched || stopped || area !== 'local') return;
            const hit = first(changes?.spaceDurableTodayLayout);
            if (!hit) return;
            matched = true; off();
            // Copy the bounded observer-only evidence now, even if an already-dispatched
            // tab listener arrives later. Native sampling is independently asynchronous.
            const observedBirths = new Set(born), observedBirthsAvailable = birthsAvailable;
            const [before,after,oldLedger,newLedger] = hit;
            const oldStamp = changes.spaceContinuityStamp?.oldValue, newStamp = changes.spaceContinuityStamp?.newValue;
            const summary = {schemaVersion:1,
                bindingUnchanged:same(before.binding.epoch,after.binding.epoch,['kind','epoch','generation']) &&
                    before.binding.tabIds.every((id,i) => id === after.binding.tabIds[i]),
                signatureUnchanged:sameRows(before.signature,after.signature,['index','url','pinned']),
                placementsUnchanged:sameRows(before.placements,after.placements,['index','spaceId','bookmarkFolderId','order']),
                oldSeal:'unknown',newSeal:'unknown',oldPinPrefix:'unknown',newPinPrefix:'unknown',
                oldStampVsLocalReceipt:'unknown',newStampVsLocalReceipt:'unknown',peerReceipt:'not-observed',
                originalSlotsPresent:null,extraSlots:null,extraOwnExtension:null,extraFixtureOrigin:null,extraOther:null,
                extraCreatedObserved:null,currentPinMapMatches:null,workerRecovery:'not-observed'};
            void (async () => {
                try {
                    // Request later samples before computing digests. They are explicitly not an atomic
                    // view of the storage change or evidence of the worker's recovered identity.
                    const [receipt,pins,sample,oldSeal,newSeal,oldPinPrefix,newPinPrefix] = await Promise.all([
                        bounded(async()=>(await api.storage.session.get('favoriteContinuityReceipt')).favoriteContinuityReceipt,null),
                        bounded(async()=>(await api.storage.local.get('pinnedTabStatesById')).pinnedTabStatesById,null),
                        bounded(async()=>native(await api.tabs.query({windowId:scope.windowId}),before.binding.tabIds,observedBirths,observedBirthsAvailable),null),
                        bounded(()=>seal(oldLedger),'unknown'),bounded(()=>seal(newLedger),'unknown'),
                        bounded(()=>prefix(oldStamp,changes.spaceTabSnapshot?.oldValue),'unknown'),
                        bounded(()=>prefix(newStamp,changes.spaceTabSnapshot?.newValue),'unknown')
                    ]);
                    Object.assign(summary,{oldSeal,newSeal,oldPinPrefix,newPinPrefix},sample);
                    const receiptOK = receipt?.version === 1 && receipt.schema === 'exact-global-favorites-v2' &&
                        token(receipt.epoch) && token(receipt.generation) && index(receipt.revision) && finger(receipt.fingerprint) &&
                        (receipt.phase === undefined || receipt.phase === 'committed');
                    const cmp = (s,p) => receiptOK && p !== 'unknown' ?
                        same(receipt,s,['epoch','generation']) ? 'agrees' : 'differs' : 'unknown';
                    summary.oldStampVsLocalReceipt = cmp(oldStamp,oldPinPrefix);
                    summary.newStampVsLocalReceipt = cmp(newStamp,newPinPrefix);
                    if (pins && typeof pins === 'object' && !Array.isArray(pins) &&
                        scope.pinTabIds.every(id => !Object.hasOwn(pins,id) ||
                            key(pins[id]?.bookmarkId) && text(pins[id]?.pinnedUrl)))
                        summary.currentPinMapMatches = scope.pinTabIds.filter((id,i)=>pin(pins[id],i)).length;
                } finally {
                    if (!stopped) console.debug('arcify-layout-transition-v1:'+scope.token+' '+JSON.stringify(summary));
                }
            })().catch(()=>{});
        };
        if (!listen(api.storage?.onChanged,changed)) return 'unavailable';
        birthsAvailable = !!(listen(api.tabs?.onCreated,watchBirth) &&
            listen(api.tabs?.onRemoved,id=>born.delete(id)) && listen(api.tabs?.onReplaced,(added,removed)=>{ born.delete(added); born.delete(removed); }));
        globalThis[slot] = {token:scope.token,stop};
        timer = setTimeout(stop,30*60*1000); timer?.unref?.();
        return 'installed';
    } catch { stop(); return 'unavailable'; }
}

// Serializable teardown. Suppresses emissions from earlier reads/hashes still resolving.
export function stopLayoutTransitionProbe(token) {
    const state = globalThis[Symbol.for('arcify.pairedQA.layoutTransition.v1')];
    if (state && (token === undefined || token === state.token)) state.stop();
}
