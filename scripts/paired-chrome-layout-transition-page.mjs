// Runs via page.evaluate in an already-open disposable Arcify Options document. Do not import
// code into this function: Puppeteer serializes it without this module's lexical environment.
export function installLayoutTransitionProbe(scope) {
    const slot = Symbol.for('arcify.pairedQA.layoutTransition.v2');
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
            (scope.peerId !== undefined && (!/^[a-p]{32}$/.test(scope.peerId) || scope.peerId === scope.extensionId)) ||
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
            if (!Array.isArray(ids) || ids.length < 2 || ids.length > 128 ||
                !exactRows(ids,ids.length,id) || new Set(ids).size !== ids.length ||
                !exactRows(sig,ids.length,s => index(s?.index) && text(s.url) && s.pinned === false) ||
                new Set(sig.map(s => s.index)).size !== ids.length ||
                !Array.isArray(places) || places.length > ids.length-2 ||
                !exactRows(places,places.length,p => index(p?.index) && key(p.spaceId) && key(p.bookmarkFolderId) && index(p.order))) return false;
            const placed = new Set(places.map(p => p.index));
            // Earlier stages may have fewer Today members or additional pending anchors.
            // Require the same two seeded native IDs at their exact, unplaced URLs.
            return placed.size === places.length && places.every(p => sig.some(s => s.index === p.index)) &&
                scope.pinTabIds.every(id => {
                    const slot = sig[ids.indexOf(id)];
                    return slot?.url === scope.fixtureOrigin + '/duplicate' && !placed.has(slot.index);
                });
        };
        const version = l => (l?.version === 3 || l?.version === 4) && index(l.revision) &&
            Array.isArray(l.cohorts) && l.cohorts.length <= 256 &&
            (l.version === 3 ? l.retirements === undefined : Array.isArray(l.retirements) && l.retirements.length <= 256);
        const first = change => {
            const a = change?.oldValue, b = change?.newValue;
            // Restore can change the in-memory cohort before capture compares it
            // to its current baseline. The two persisted seals can differ at
            // the same revision. Never treat a rollback as a forward event.
            if (!version(a) || !version(b) || b.revision < a.revision) return;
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
        const sameRows = (a,b,keys) => a.length === b.length && a.every((r,i) => same(r,b[i],keys));
        const epochKeys=['kind','epoch','generation'];
        function context(c) {
            const placements = new Set(c.placements.map(p => p.index));
            const paths = new Set(c.signature.filter(s => placements.has(s.index)).map(s => s.url));
            return { slots:c.signature.length, placed:placements.size, epoch:c.binding.epoch.kind,
                knownSeven:c.signature.length === 7 && paths.size === 5 && [...paths].every(url => oldPlacedUrls.has(url)),
                overrides:Array.isArray(c.overrides) && c.overrides.length <= 256 ? c.overrides.length : null,
                successors:Array.isArray(c.blockedBy) ? (c.blockedBy.length <= 256 ? c.blockedBy.length : null) :
                    c.blockedBy === undefined ? 0 : null, prefix:null };
        }
        // A change event can omit unchanged keys. If later reads supply missing
        // data, require the original ledger's exact rank+snapshot digest as well.
        // No suffix entries or unauthenticated window keys participate.
        async function rankPrefix(changes,side,l,c,later,observed) {
            const proof=l.snapshotProof;
            if (!index(proof?.liveCount) || proof.liveCount > 256 || !finger(proof.rankFingerprint)) return null;
            const use = k => Object.hasOwn(changes,k) ? changes[k]?.[side] : later?.[k];
            const rows=use('spaceTabSnapshot'), r=use('spaceRankCheckpoint');
            if (!Array.isArray(rows) || rows.length>4096 || rows.length<proof.liveCount ||
                r?.version!==1 || r.fingerprint!==proof.rankFingerprint || !Array.isArray(r.ranks) ||
                r.ranks.length>4096 || !r.ranks.every(a=>Array.isArray(a)&&a.length===2&&id(a[0])&&index(a[1])) ||
                new Set(r.ranks.map(a=>a[0])).size!==r.ranks.length ||
                await hash({snapshot:rows,ranks:r.ranks})!==proof.rankFingerprint) return null;
            const live=rows.slice(0,proof.liveCount), ids=c.binding.tabIds;
            if (!live.every(row=>id(row?.tabId)&&key(row.windowKey)&&index(row.tabIndex)&&key(row.spaceId)&&
                ['spaceBookmarks','temporaryTabs'].includes(row.section)) ||
                new Set(live.map(r=>r.tabId)).size!==live.length) return null;
            const byId=new Map(live.map(row=>[row.tabId,row]));
            const pins=scope.pinTabIds.map(id=>byId.get(id));
            if (!pins[0] || pins[0].windowKey!==pins[1]?.windowKey) return null;
            const members=live.filter(r=>r.windowKey===pins[0].windowKey);
            const extras=members.filter(r=>!ids.includes(r.tabId));
            const prefix={
                source:changes.spaceTabSnapshot && changes.spaceRankCheckpoint ? 'event' : 'digest-linked-read',
                matchedPins:pins.filter((r,i)=>r.spaceId===scope.spaceId && r.section==='spaceBookmarks' &&
                    pin(r.pinnedState,i) && r.url===scope.fixtureOrigin+'/duplicate').length,
                exactSlots:0, matchingSpaceAndRank:0, placedWitness:0, placedRootAndEpoch:0,
                extras:extras.length, extraWitness:0, extraFixture:0, extraOwnExtension:0, extraPeerNewTab:0,
                extraChromeNewTab:0, extraOther:0, extraCreationSeen:observed ? 0 : null
            };
            for (const [i,slot] of c.signature.entries()) {
                const r=byId.get(ids[i]);
                if (!r || r.windowKey!==pins[0].windowKey || r.tabIndex!==slot.index || r.url!==slot.url) continue;
                prefix.exactSlots++;
                const p=c.placements.find(p=>p.index===slot.index), w=r.currentOwnership;
                if (!p || r.section!=='temporaryTabs' || r.pinnedState || r.nameOverride) continue;
                if (r.spaceId===p.spaceId && r.order===p.order) prefix.matchingSpaceAndRank++;
                if (w) prefix.placedWitness++;
                if (w?.version===1 && key(w.incarnation) && key(w.transaction) && w.windowId===scope.windowId &&
                    w.spaceId===r.spaceId && w.spaceId===p.spaceId && w.bookmarkFolderId===p.bookmarkFolderId &&
                    validEpoch(w.epoch) && same(w.epoch,c.binding.epoch,epochKeys)) prefix.placedRootAndEpoch++;
            }
            for (const r of extras) {
                if (r.currentOwnership) prefix.extraWitness++;
                if (observed?.has(r.tabId)) prefix.extraCreationSeen++;
                if (scope.peerId && r.url==='chrome-extension://'+scope.peerId+'/newtab.html') prefix.extraPeerNewTab++;
                else if (r.url==='chrome://newtab/') prefix.extraChromeNewTab++;
                else if (text(r.url) && r.url.startsWith(scope.fixtureOrigin+'/')) prefix.extraFixture++;
                else if (text(r.url) && r.url.startsWith('chrome-extension://'+scope.extensionId+'/')) prefix.extraOwnExtension++;
                else prefix.extraOther++;
            }
            return prefix;
        }
        // Disposable case 35. Compare browser events with the first reported
        // snapshot and witness field, without reading or waking the worker.
        // Delivery order in Options cannot establish a worker read boundary.
        const selections = new Set(['one','two','four','five','six'].map(x => scope.fixtureOrigin + '/today-selection-' + x));
        const navigation = new Map();
        const role = url => !url ? 'empty' : url === 'about:blank' ? 'blank' : selections.has(url) ? 'seed' : 'other';
        const note = (entry, kind, url, pending, status) => {
            if (entry.length >= 12) return;
            entry.push([kind,role(url),pending && pending === url ? 'same' : role(pending),
                status === 'loading' || status === 'complete' ? status : 'unknown']);
        };
        const observeUpdate = (n, change, tab) => {
            if (stopped || matched || !navigation.has(n)) return;
            if (tab?.id !== n || tab.incognito !== false || tab.pinned !== false || tab.windowId !== scope.windowId) {
                navigation.delete(n); return;
            }
            const kind = change?.url !== undefined ? 'url' : change?.status !== undefined ? 'status' : null;
            if (kind) note(navigation.get(n),kind,tab.url,tab.pendingUrl,tab.status);
        };
        const observeSnapshot = rows => {
            if (!navigation.size || !Array.isArray(rows) || rows.length > 256) return;
            for (const row of rows) {
                const entry = navigation.get(row?.tabId);
                if (!entry || row.section !== 'temporaryTabs') continue;
                const kind = row.currentOwnership ? 'witness-field' : 'snapshot';
                if (!entry.some(([k]) => k === kind)) note(entry,kind,row.url);
            }
        };
        let emitted = 0;
        const finish = n => {
            const entry = navigation.get(n);
            navigation.delete(n);
            if (!entry || stopped || emitted >= 6 || !entry.some(([,url,pending]) => url === 'seed' || pending === 'seed')) return;
            emitted++;
            try { console.debug('arcify-seed-loading:'+scope.token+' '+JSON.stringify(entry)); } catch { /* optional */ }
        };
        const born = new Set();
        let birthsAvailable = false;
        const watchBirth = tab => {
            if (stopped || matched || tab?.windowId !== scope.windowId || !id(tab.id) || tab.incognito !== false) return;
            if (born.size >= 128) { birthsAvailable = false; born.clear(); return; }
            if (birthsAvailable) born.add(tab.id);
            if (scope.sampleControls === true && birthsAvailable && tab.pinned === false && navigation.size < 64) {
                const entry = [];
                note(entry,'created',tab.url,tab.pendingUrl,tab.status);
                navigation.set(tab.id,entry);
            }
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
        // A healthy run can have no subset transition. Sample seven-member
        // controls and the adjacent creation/close edges from event values
        // only. Never issue new reads, wake a worker or wait at an input.
        let observations = 0;
        const control = changes => {
            const change = changes?.spaceDurableTodayLayout;
            if (scope.sampleControls !== true || !scope.peerId || observations >= 80 || !change ||
                !version(change.oldValue) || !version(change.newValue)) return;
            const pick = l => l.cohorts.filter(c => target(c, false));
            const a = pick(change.oldValue), b = pick(change.newValue);
            if (a.length !== 1 || b.length !== 1 || a[0].id !== b[0].id ||
                ![a[0],b[0]].some(c => context(c).knownSeven)) return;
            if (![a[0],b[0]].every(c => c.signature.length <= 12)) return;
            const sample = ++observations;
            const before = a[0], after = b[0];
            const side = async (c, ledger, field) => {
                const value = context(c);
                const stamp = changes.spaceContinuityStamp?.[field];
                const [proof, pins] = await Promise.all([
                    seal(ledger), prefix(stamp, changes.spaceTabSnapshot?.[field])
                ]);
                if (proof !== 'digest-match') return null;
                value.prefix = await rankPrefix(changes,field,ledger,c,null,null);
                const peer = c.signature.findIndex(s => s.url === 'chrome-extension://' + scope.peerId + '/newtab.html');
                const browser = c.signature.findIndex(s => s.url === 'chrome://newtab/');
                return { value, pins, boundToStamp: pins === 'matched' && c.binding.epoch.kind === 'browser'
                        ? same(c.binding.epoch,stamp,['epoch','generation']) : null,
                    hasPeer:peer >= 0, hasChrome:browser >= 0 };
            };
            void Promise.all([side(before,change.oldValue,'oldValue'),side(after,change.newValue,'newValue')])
                .then(([old,next]) => {
                    if (stopped || matched || !old || !next) return;
                    const out = { sample, old, next, sameEpoch:same(before.binding.epoch,after.binding.epoch,epochKeys) };
                    console.debug('arcify-ordinary-control:'+scope.token+' '+JSON.stringify(out));
                }).catch(()=>{});
        };
        const changed = (changes, area) => {
            if (matched || stopped || area !== 'local') return;
            try { observeSnapshot(changes?.spaceTabSnapshot?.newValue); } catch { /* optional */ }
            const hit = first(changes?.spaceDurableTodayLayout);
            if (!hit) { try { control(changes); } catch { /* optional observation */ } return; }
            matched = true; off();
            for (const n of navigation.keys()) finish(n);
            // Copy the bounded observer-only evidence now, even if an already-dispatched
            // tab listener arrives later. Native sampling is independently asynchronous.
            const observedBirths = new Set(born), observedBirthsAvailable = birthsAvailable;
            const [before,after,oldLedger,newLedger] = hit;
            const oldStamp = changes.spaceContinuityStamp?.oldValue, newStamp = changes.spaceContinuityStamp?.newValue;
            const summary = {schemaVersion:2,oldContext:context(before),newContext:context(after),
                revisionChange:oldLedger.revision===newLedger.revision ? 'unchanged' : 'advanced',
                bindingUnchanged:same(before.binding.epoch,after.binding.epoch,epochKeys) &&
                    before.binding.tabIds.length === after.binding.tabIds.length &&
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
                    const keys=['pinnedTabStatesById'];
                    if (oldLedger.snapshotProof || newLedger.snapshotProof)
                        for (const k of ['spaceTabSnapshot','spaceRankCheckpoint']) if (!Object.hasOwn(changes,k)) keys.push(k);
                    const [receipt,local,sample,oldSeal,newSeal,oldPinPrefix,newPinPrefix] = await Promise.all([
                        bounded(async()=>(await api.storage.session.get('favoriteContinuityReceipt')).favoriteContinuityReceipt,null),
                        bounded(()=>api.storage.local.get(keys.length===1 ? keys[0] : keys),null),
                        bounded(async()=>native(await api.tabs.query({windowId:scope.windowId}),before.binding.tabIds,observedBirths,observedBirthsAvailable),null),
                        bounded(()=>seal(oldLedger),'unknown'),bounded(()=>seal(newLedger),'unknown'),
                        bounded(()=>prefix(oldStamp,changes.spaceTabSnapshot?.oldValue),'unknown'),
                        bounded(()=>prefix(newStamp,changes.spaceTabSnapshot?.newValue),'unknown')
                    ]);
                    Object.assign(summary,{oldSeal,newSeal,oldPinPrefix,newPinPrefix},sample);
                    const pins=local?.pinnedTabStatesById;
                    const births=observedBirthsAvailable ? observedBirths : null;
                    [summary.oldContext.prefix,summary.newContext.prefix]=await Promise.all([
                        oldSeal==='digest-match' ? bounded(()=>rankPrefix(changes,'oldValue',oldLedger,before,local,births),null) : null,
                        newSeal==='digest-match' ? bounded(()=>rankPrefix(changes,'newValue',newLedger,after,local,births),null) : null
                    ]);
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
                    if (!stopped) console.debug('arcify-layout-transition-v2:'+scope.token+' '+JSON.stringify(summary));
                }
            })().catch(()=>{});
        };
        if (!listen(api.storage?.onChanged,changed)) return 'unavailable';
        birthsAvailable = !!(listen(api.tabs?.onCreated,watchBirth) &&
            listen(api.tabs?.onRemoved,id=>{born.delete(id);finish(id);}) && listen(api.tabs?.onReplaced,(added,removed)=>{
                born.delete(added);born.delete(removed);navigation.delete(added);navigation.delete(removed);
            }));
        if (scope.sampleControls === true && birthsAvailable) listen(api.tabs?.onUpdated,observeUpdate);
        globalThis[slot] = {token:scope.token,stop};
        timer = setTimeout(stop,30*60*1000); timer?.unref?.();
        return 'installed';
    } catch { stop(); return 'unavailable'; }
}

// Serializable teardown. Suppresses emissions from earlier reads/hashes still resolving.
export function stopLayoutTransitionProbe(token) {
    const state = globalThis[Symbol.for('arcify.pairedQA.layoutTransition.v2')];
    if (state && (token === undefined || token === state.token)) state.stop();
}
