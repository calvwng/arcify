// Hosted synthetic fixture observer. This file is not packaged into Arcify.
// Serialize these functions into the existing ordinary Options tab with
// Runtime.evaluate userGesture:false. It never sends a product request.
export async function installEarlyAuthorityObserver(spec, env = {}) {
    const root = env.root || globalThis, api = env.api || root.chrome;
    const now = env.now || (() => Date.now()), start = now();
    const key = '__arcifyEarlyAuthorityObserver';
    const limits = { samples: 48, events: 256, durationMs: 120000, readMs: 2000, layoutChars: 2000000 };
    const limitations = ['non-atomic persisted/native reads', 'event delivery can lag or be coalesced',
        'bookmark ancestry is endpoint-checked; asynchronously undelivered away-and-back mutations cannot be excluded',
        'worker layoutPending and provisional maps unavailable', 'live recovered browser-epoch proof unavailable',
        'actual group projection decision unavailable', 'first observed transition is not necessarily first actual transition or cause'];
    const trace = { schemaVersion:1, source:'synthetic-options-read-only', atomic:false, observationOnly:true,
        precondition:'left-censored', samples:[], firstObservedTransition:null, firstObservedMissingRecord:null,
        events:{}, droppedEvents:0, coalescedReads:0, droppedReads:0, stopped:false, limitations, limits };
    const clone = value => JSON.parse(JSON.stringify(value));
    const output = () => clone(trace);
    const unavailable = reason => ({...output(), unavailable:reason});
    const id = value => Number.isSafeInteger(value) && value > 0;
    const text = value => typeof value === 'string' && value.length > 0 && value.length <= 16384;
    const integer = value => Number.isSafeInteger(value) && value >= 0;
    const token = value => text(value) && value.length <= 256;
    const unique = items => new Set(items).size === items.length;
    const object = v => !!v&&typeof v==='object'&&!Array.isArray(v);
    const encode = value => JSON.stringify(value, (_key, entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
        ? Object.fromEntries(Object.keys(entry).sort().map(k => [k, entry[k]])) : entry);
    const same = (a,b) => encode(a) === encode(b);
    const hash = async value => Array.from(new Uint8Array(await root.crypto.subtle.digest('SHA-256',
        new TextEncoder().encode(encode(value))))).map(b => b.toString(16).padStart(2,'0')).join('');
    const epochShape = e => !!e && token(e.epoch) && (e.kind === 'session' && Object.keys(e).length === 2 ||
        e.kind === 'browser' && token(e.generation) && Object.keys(e).length === 3);
    const saved = spec?.savedTabIds, marks = spec?.savedBookmarkIds, today = spec?.todayTabIds, owners = spec?.todayOwners;
    if (!id(spec?.windowId) || !text(spec?.spaceId) || !text(spec?.bookmarkFolderId)
        || !Array.isArray(saved) || saved.length !== 2 || !Array.isArray(marks) || marks.length !== 2 || !marks.every(text) || !unique(marks)
        || !Array.isArray(today) || today.length !== 5 || ![...saved,...today].every(id) || !unique([...saved,...today])
        || !Array.isArray(owners) || owners.length !== today.length || !unique(owners.map(o => o?.tabId))
        || !owners.every(o => today.includes(o?.tabId) && text(o.spaceId) && text(o.bookmarkFolderId))) return unavailable('invalid-fixture-spec');
    if (root[key]) return unavailable('observer-already-installed');
    const incumbentIds = [...saved, ...today], target = new Set(incumbentIds), rootIds = [...new Set([spec.bookmarkFolderId,...owners.map(o=>o.bookmarkFolderId)])];
    const expected = new Map([...saved.map((tabId,i)=>[tabId,{spaceId:spec.spaceId,folderId:spec.bookmarkFolderId,section:'spaceBookmarks',mark:marks[i]}]),
        ...owners.map(o=>[o.tabId,{spaceId:o.spaceId,folderId:o.bookmarkFolderId,section:'temporaryTabs'}])]);
    const localKeys = ['spaces','pinnedTabStatesById','tabNameOverridesById','persistentFavorites','spaceDurableTodayLayout',
        'arcifyBridgePairingGeneration','arcifyBridgePeerId'];
    const sessionKeys = ['spaceSession','spaceExplicitTodayEpoch','favoriteContinuityReceipt','favoriteSession',
        'favoriteRestartRecovery','transientWindowSession','spaceRecoveryCandidates'];
    const removers = [];
    let baseline = null, arming = true, inFlight = null, sequence = 0, eventTotal = 0;
    let incumbentLifetimeChanged = false, incumbentOwnerChanged = false, bookmarkContextChanged = false, gaps = false;
    const bounded = promise => {
        let timer;
        return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('observation-timeout')),limits.readMs)})])
            .finally(()=>clearTimeout(timer));
    };
    const localUrl = value => {
        if (value === 'chrome://newtab/') return true;
        try { const u = new URL(value); return ['http:','https:'].includes(u.protocol)
            && ['127.0.0.1','localhost','[::1]'].includes(u.hostname) && !u.username && !u.password; }
        catch { return false; }
    };
    const signature = tabs => tabs.map(t=>({index:t.index,url:t.url,pinned:t.pinned}));
    const ordered = tabs => [...tabs].sort((a,b)=>a.index-b.index);
    const phaseName = phase => ['entry','before-case','after-case','before-action','after-action','before-reload','after-reload','finish','event','checkpoint'].includes(phase)
        ? phase : 'checkpoint';
    function validCohort(c) {
        return !!c && text(c.id) && Array.isArray(c.signature) && c.signature.length>0 && c.signature.length<=10000
            && c.signature.every(t=>integer(t?.index)&&text(t.url)&&typeof t.pinned==='boolean') && unique(c.signature.map(t=>t.index))
            && Array.isArray(c.placements) && c.placements.length<=c.signature.length && unique(c.placements.map(p=>p?.index))
            && c.placements.every(p=>integer(p?.index)&&text(p.spaceId)&&text(p.bookmarkFolderId)&&integer(p.order)&&c.signature.some(t=>t.index===p.index))
            && (c.binding===null || c.binding && epochShape(c.binding.epoch) && id(c.binding.windowId) && Array.isArray(c.binding.tabIds)
                && c.binding.tabIds.length===c.signature.length && c.binding.tabIds.every(id) && unique(c.binding.tabIds))
            && Array.isArray(c.overrides) && c.overrides.length<=10000 && c.overrides.every(o=>id(o?.tabId)&&text(o.incarnation)&&epochShape(o.epoch))
            && (c.contextSubset===undefined||c.contextSubset===true)
            && (c.choiceRevision===undefined&&c.explicitOnly===undefined||c.explicitOnly===true&&integer(c.choiceRevision)&&c.choiceRevision>0)
            && (c.blockedBy===undefined||Array.isArray(c.blockedBy)&&c.blockedBy.length<=1000&&c.blockedBy.every(text)&&unique(c.blockedBy));
    }
    async function validLayout(value) {
        if(![1,2,3,4].includes(value?.version)||!integer(value.revision)||!Array.isArray(value.cohorts)||value.cohorts.length>1000
            ||encode(value).length>limits.layoutChars||!value.cohorts.every(validCohort)||!unique(value.cohorts.map(c=>c.id))
            ||value.cohorts.some(c=>(c.choiceRevision||0)>value.revision||(c.blockedBy||[]).some(cid=>!value.cohorts.some(n=>n.id===cid&&n.choiceRevision>(c.choiceRevision||0)&&n.choiceRevision<=value.revision))))return false;
        if(value.fingerprint!==await hash({revision:value.revision,cohorts:value.cohorts,snapshotProof:value.snapshotProof,
            ...(value.version===4?{retirements:value.retirements}:{})}))return false;
        if(value.version!==4)return value.retirements===undefined;
        if(!Array.isArray(value.retirements)||!value.retirements.length||value.retirements.length>1000||!unique(value.retirements.map(r=>r?.cohortId)))return false;
        for(const r of value.retirements) {
            const c=value.cohorts.find(v=>v.id===r?.cohortId);
            if(!c?.contextSubset||!c.binding||r.reason!=='observed-individual-close'||!integer(r.revision)||r.revision<1||r.revision>value.revision
                ||Object.keys(r).sort().join(',')!=='closed,cohortFingerprint,cohortId,reason,revision'
                ||!Array.isArray(r.closed)||r.closed.length!==c.binding.tabIds.length||r.cohortFingerprint!==await hash(c)
                ||r.closed.some((x,i)=>!x||Object.keys(x).sort().join(',')!=='index,tabId,witness'
                    ||x.tabId!==c.binding.tabIds[i]||x.index!==c.signature[i].index||x.witness?.version!==1
                    ||!token(x.witness.incarnation)||!token(x.witness.transaction)||!token(x.witness.spaceId)||!token(x.witness.bookmarkFolderId)
                    ||x.witness.windowId!==c.binding.windowId||!same(x.witness.epoch,c.binding.epoch)
                    ||Object.keys(x.witness).some(k=>!['version','incarnation','transaction','spaceId','bookmarkFolderId','windowId','epoch'].includes(k))))return false;
        }
        return true;
    }
    async function observedEpochs(local, session, favoriteState) {
        const epochs=[];
        if(token(session.spaceExplicitTodayEpoch))epochs.push({kind:'session',epoch:session.spaceExplicitTodayEpoch});
        const r=session.favoriteContinuityReceipt;
        // A surviving own receipt is only persisted compatibility. The worker's
        // recovered proof and reciprocal peer witness are not observable here.
        if(r?.version===1&&r.schema==='exact-global-favorites-v2'&&token(r.epoch)&&token(r.generation)&&integer(r.revision)
            &&(r.phase===undefined||r.phase==='committed')&&r.generation===local.arcifyBridgePairingGeneration
            &&r.peerId===(/^[a-p]{32}$/.test(local.arcifyBridgePeerId||'')?local.arcifyBridgePeerId:null)&&r.fingerprint===await hash(favoriteState))
            epochs.push({kind:'browser',epoch:r.epoch,generation:r.generation});
        return epochs;
    }
    // Do not turn malformed exclusions into an empty ordinary window. These
    // schema checks are only for observed IDs; they do not validate runtime ownership.
    const validFavoriteUrl=value=>{try{return text(value)&&['http:','https:'].includes(new URL(value).protocol);}catch{return false;}};
    function validFavorites(f,items) {
        if(!object(f)||f.version!==1||!Array.isArray(f.bindings)||!Array.isArray(f.attempts)
            ||f.bindings.length+f.attempts.length>20000||!Array.isArray(items))return false;
        if(!items.every(x=>object(x)&&token(x.id)&&typeof x.title==='string'&&x.title.length<=4096&&validFavoriteUrl(x.url)
            &&(x.sourceBookmarkId===null||token(x.sourceBookmarkId)))||!unique(items.map(x=>x.id))
            ||!unique(items.filter(x=>x.sourceBookmarkId!==null).map(x=>x.sourceBookmarkId)))return false;
        const pairs=new Map(),tabPairs=new Map();
        for(const [attempt,list] of [[false,f.bindings],[true,f.attempts]]) {
            const seen=new Set();
            for(const x of list) {
                if(!object(x)||!id(x.windowId)||!token(x.favoriteId)||!(id(x.tabId)||attempt&&x.tabId===null)
                    ||x.mode!==undefined&&x.mode!=='ordinary'||attempt&&(!validFavoriteUrl(x.url)||x.kind!==undefined&&x.kind!=='adopt'))return false;
                const pair=encode([x.favoriteId,x.windowId]), old=pairs.get(pair);
                if(seen.has(pair)||old&&(old.tabId!==x.tabId||old.mode!==x.mode)
                    ||x.tabId!==null&&tabPairs.has(x.tabId)&&tabPairs.get(x.tabId)!==pair)return false;
                seen.add(pair);pairs.set(pair,x);if(x.tabId!==null)tabPairs.set(x.tabId,pair);
            }
        }
        return true;
    }
    function validRecovery(r) {
        if(r==null)return true;
        return object(r)&&r.version===1&&Array.isArray(r.entries)&&r.entries.length<=64
            &&r.entries.every(x=>object(x)&&id(x.windowId)&&id(x.tabId)&&token(x.favoriteId)&&text(x.token)
                &&object(x.hint)&&x.hint.favoriteId===x.favoriteId&&(x.phase===undefined||x.phase==='undoing'))
            &&unique(r.entries.map(x=>x.tabId))&&unique(r.entries.map(x=>encode([x.favoriteId,x.windowId])))
            &&(r.protectedTabs===undefined||Array.isArray(r.protectedTabs)&&r.protectedTabs.length<=64
                &&r.protectedTabs.every(x=>object(x)&&id(x.windowId)&&id(x.tabId)));
    }
    function validTransient(r) {
        if(r===undefined)return true;
        if(!object(r)||r.version!==1||!Array.isArray(r.records)||r.records.length>128)return false;
        const tokens=[],controllers=[],pages=[];let members=0;
        for(const x of r.records) {
            if(!object(x)||typeof x.token!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x.token)
                ||!['opening','ready','moving','committed','uncertain','orphan'].includes(x.phase)
                ||!(id(x.originWindowId)||x.originWindowId===null&&(x.phase==='orphan'||x.recovered===true))
                ||!(id(x.windowId)||x.windowId===null)||!(id(x.controllerTabId)||x.controllerTabId===null)
                ||(x.windowId===null)!==(x.controllerTabId===null)||!(id(x.tabId)||x.tabId===null)
                ||x.tabId!==null&&(x.windowId===null||x.tabId===x.controllerTabId)
                ||!Array.isArray(x.memberTabIds)||x.memberTabIds.length>2048||!x.memberTabIds.every(id)||!unique(x.memberTabIds)
                ||(members+=x.memberTabIds.length)>8192||x.controllerTabId!==null&&!x.memberTabIds.includes(x.controllerTabId)
                ||x.tabId!==null&&x.phase!=='committed'&&!x.memberTabIds.includes(x.tabId)
                ||x.windowId===null&&(x.memberTabIds.length||!['opening','uncertain'].includes(x.phase))
                ||['ready','moving','committed'].includes(x.phase)&&x.tabId===null||['opening','orphan'].includes(x.phase)&&x.tabId!==null
                ||x.target!==undefined&&(!object(x.target)||!id(x.target.windowId)||!token(x.target.spaceId)||!token(x.target.bookmarkFolderId))
                ||['moving','committed'].includes(x.phase)&&x.target===undefined||['opening','ready','orphan'].includes(x.phase)&&x.target!==undefined)return false;
            tokens.push(x.token);if(x.controllerTabId!==null)controllers.push(x.controllerTabId);if(x.tabId!==null)pages.push(x.tabId);
        }
        return unique(tokens)&&unique(controllers)&&unique(pages)&&!pages.some(t=>controllers.includes(t));
    }
    async function observe() {
        const [local,session,native,win,tree,folders] = await Promise.all([
            api.storage.local.get(localKeys),api.storage.session.get(sessionKeys),api.tabs.query({windowId:spec.windowId}),
            api.windows.get(spec.windowId),api.bookmarks.getSubTree(spec.bookmarkFolderId),api.bookmarks.get(rootIds)]);
        const counts={native:Array.isArray(native)?native.length:null,ordinaryFull:0,incumbentOrdinary:0,subset:0,retired:0,staleOrdinary:0,ordinaryMismatch:0};
        const no = (recordStatus,nativeScope='unknown')=>({recordStatus,nativeScope,counts});
        if(win?.id!==spec.windowId||win.type!=='normal'||win.incognito!==false||!Array.isArray(native)||!unique(native.map(t=>t.id)))return no('native-unavailable');
        const tabs=ordered(native), byId=new Map(tabs.map(t=>[t.id,t]));
        if(incumbentIds.some(t=>!byId.has(t)))return no('incumbent-native-missing','changed');
        const nativeScope=tabs.length===incumbentIds.length?'exact':tabs.length>incumbentIds.length?'expanded':'changed';
        if(tabs.some(t=>!id(t.id)||t.windowId!==spec.windowId||t.incognito!==false||t.pinned!==false||!integer(t.index)
            ||!text(t.url)||!localUrl(t.url)||t.status!=='complete'||t.pendingUrl&&t.pendingUrl!==t.url
            ||Number.isInteger(t.splitViewId)&&t.splitViewId>=0)||!unique(tabs.map(t=>t.index)))return no('native-incomplete-or-excluded',nativeScope);
        if(baseline&&incumbentIds.some(t=>byId.get(t).url!==baseline.urls.get(t))||incumbentLifetimeChanged)
            return no('incumbent-native-changed','changed');
        if(session.spaceSession!==true||!Array.isArray(session.spaceRecoveryCandidates)||!session.spaceRecoveryCandidates.every(id)||!Array.isArray(local.spaces))return no('owner-or-session-unavailable',nativeScope);
        if(session.spaceRecoveryCandidates.some(t=>byId.has(t)))return no('recovery-candidate',nativeScope);
        const f=session.favoriteSession, recovery=session.favoriteRestartRecovery, transient=session.transientWindowSession;
        if(!validFavorites(f,local.persistentFavorites??[])||!validRecovery(recovery)||!validTransient(transient))return no('exclusions-unavailable',nativeScope);
        if([...f.bindings,...f.attempts,...(recovery?.entries||[]),...(recovery?.protectedTabs||[])].some(x=>x?.windowId===spec.windowId||byId.has(x?.tabId))
            ||(transient?.records||[]).some(x=>x?.windowId===spec.windowId||byId.has(x?.tabId)||byId.has(x?.controllerTabId)||x?.memberTabIds?.some(t=>byId.has(t)))
            ||(local.persistentFavorites||[]).some(x=>tabs.some(t=>t.url===x?.url)))return no('global-or-transient-excluded',nativeScope);
        const memberships=new Map(tabs.map(t=>[t.id,[]]));
        const spaces=local.spaces;
        if(spaces.some(s=>!text(s?.id)||!text(s.bookmarkFolderId)||!Array.isArray(s.temporaryTabs)||!Array.isArray(s.spaceBookmarks))
            ||!unique(spaces.map(s=>s.id))||!unique(spaces.map(s=>s.bookmarkFolderId)))return no('owner-unavailable',nativeScope);
        for(const s of spaces)for(const section of ['spaceBookmarks','temporaryTabs']) for(const t of s[section])
            if(memberships.has(t))memberships.get(t).push({spaceId:s.id,folderId:s.bookmarkFolderId,section});
        const binding=local.pinnedTabStatesById||{}, aliases=local.tabNameOverridesById||{};
        if(incumbentIds.some(t=>{const a=memberships.get(t),e=expected.get(t);
            return a.length!==1||a[0].spaceId!==e.spaceId||a[0].folderId!==e.folderId||a[0].section!==e.section
                ||(e.mark?(binding[t]?.bookmarkId!==e.mark):!!binding[t]||!!aliases[t]);})||incumbentOwnerChanged)return no('incumbent-owner-changed-or-missing',nativeScope);
        if(tabs.some(t=>memberships.get(t.id).length!==1))return no('expanded-owner-incomplete',nativeScope);
        if(!Array.isArray(tree)||tree.length!==1||tree[0].id!==spec.bookmarkFolderId||tree[0].url||!Array.isArray(folders)
            ||!rootIds.every(fid=>folders.filter(f=>f.id===fid&&!f.url&&f.parentId===tree[0].parentId).length===1))return no('bookmark-root-unavailable',nativeScope);
        const parent=await api.bookmarks.get(tree[0].parentId);
        if(parent?.length!==1||parent[0].url||parent[0].title!=='Arcify'||bookmarkContextChanged)return no('bookmark-context-changed-or-unavailable',nativeScope);
        const leaves=[], ancestors=new Set([...rootIds,tree[0].parentId]);
        const walk=(node,path=[])=>{
            if(node.url){leaves.push(node);if(marks.includes(node.id))for(const aid of path)ancestors.add(aid);}
            else for(const child of node.children||[])walk(child,[...path,node.id]);
        };
        walk(tree[0]);const selected=marks.map(mid=>leaves.filter(x=>x.id===mid));
        if(selected.some(a=>a.length!==1)||selected[0][0].url!==selected[1][0].url||leaves.filter(x=>x.url===selected[0][0].url).length!==2
            ||saved.some((t,i)=>byId.get(t).url!==selected[i][0].url||binding[t].pinnedUrl!==selected[i][0].url))return no('saved-twin-context-missing',nativeScope);
        const epochs=await observedEpochs(local,session,f);
        if(!epochs.length||baseline&&!epochs.some(e=>same(e,baseline.epoch)))return no('epoch-unavailable-or-changed',nativeScope);
        const layout=local.spaceDurableTodayLayout;
        if(layout===undefined||layout===null)return no('layout-unavailable',nativeScope);
        if(!await validLayout(layout))return no('layout-invalid-or-over-budget',nativeScope);
        const accepted=c=>epochs.some(e=>same(e,c.binding?.epoch));
        const retired=new Set((layout.retirements||[]).map(r=>r.cohortId));
        const relevant=layout.cohorts.filter(c=>c.binding?.windowId===spec.windowId&&c.binding.tabIds.some(t=>target.has(t)));
        counts.retired=relevant.filter(c=>retired.has(c.id)).length;
        const active=relevant.filter(c=>!retired.has(c.id)&&accepted(c));
        counts.staleOrdinary=relevant.filter(c=>!retired.has(c.id)&&!accepted(c)&&!c.contextSubset&&!c.explicitOnly).length;
        if(relevant.some(c=>!retired.has(c.id)&&!accepted(c))&&!active.length)return no('epoch-unavailable-or-changed',nativeScope);
        const ordinary=active.filter(c=>!c.explicitOnly&&!c.contextSubset);
        const currentOwner=(c,p)=>{
            const i=c.signature.findIndex(s=>s.index===p.index),t=c.binding.tabIds[i], a=memberships.get(t);
            return a?.length===1 && a[0].section==='temporaryTabs' && a[0].spaceId===p.spaceId && a[0].folderId===p.bookmarkFolderId
                && !binding[t] && !aliases[t];
        };
        const slot=(c,t)=>c.signature[c.binding.tabIds.indexOf(t)];
        const covers=c=>!c.blockedBy?.length&&incumbentIds.every(t=>slot(c,t)?.url===byId.get(t).url&&slot(c,t).pinned===byId.get(t).pinned)
            && today.every(t=>c.placements.some(p=>p.index===slot(c,t)?.index&&currentOwner(c,p)))
            && c.placements.every(p=>!target.has(c.binding.tabIds[c.signature.findIndex(s=>s.index===p.index)])||currentOwner(c,p));
        const retained=ordinary.filter(covers);
        const full=retained.filter(c=>same(c.binding.tabIds,tabs.map(t=>t.id))&&same(c.signature,signature(tabs))
            &&c.placements.every(p=>currentOwner(c,p)));
        counts.ordinaryFull=full.length;counts.incumbentOrdinary=retained.length;counts.ordinaryMismatch=ordinary.length-retained.length;
        counts.subset=active.filter(c=>c.contextSubset||c.explicitOnly).length;
        const recordStatus=full.length===1?'matched-full-record':full.length>1?'ordinary-ambiguous':retained.length?'incumbent-record-retained'
            :ordinary.length?'ordinary-record-mismatch':counts.staleOrdinary?'stale-ordinary-record-present':counts.subset?'subset-only':'ordinary-record-missing';
        return {recordStatus,nativeScope,counts,epochSource:full.length===1?(full[0].binding.epoch.kind==='session'?'session-token-match':'browser-receipt-compatible'):'none',
            _baseline:full.length===1?{urls:new Map(incumbentIds.map(t=>[t,byId.get(t).url])),epoch:full[0].binding.epoch,bookmarkAncestors:ancestors}:null};
    }
    function attempt(phase) {
        if(trace.stopped||trace.samples.length>=limits.samples||now()-start>limits.durationMs){trace.droppedReads++;gaps=true;return Promise.resolve(null);}
        if(inFlight){trace.coalescedReads++;gaps=true;return inFlight;}
        const before=sequence;
        const task=bounded(Promise.resolve().then(observe)).catch(()=>({recordStatus:'read-unavailable',nativeScope:'unknown',counts:null})).then(value=>{
            const changed=before!==sequence;
            if(changed){value={recordStatus:'unstable-observation',nativeScope:'unknown',counts:null};gaps=true;}
            const { _baseline, ...safe }=value;
            const sample={sample:trace.samples.length+1,phase:phaseName(phase),elapsedMs:Math.max(0,now()-start),...safe,observedEventSequence:sequence,gapBefore:gaps};
            trace.samples.push(sample);
            if(arming) {
                if(!changed&&safe.recordStatus==='matched-full-record'&&safe.nativeScope==='exact'&&_baseline) {
                    baseline=_baseline;trace.precondition='matched-full-record';
                }
            } else if(baseline) {
                if(!trace.firstObservedTransition&&(safe.recordStatus!=='matched-full-record'||safe.nativeScope!=='exact'))trace.firstObservedTransition=sample;
                if(!trace.firstObservedMissingRecord&&['ordinary-record-missing','subset-only'].includes(safe.recordStatus)
                    &&['exact','expanded'].includes(safe.nativeScope))trace.firstObservedMissingRecord=sample;
            }
            if(!['matched-full-record','incumbent-record-retained','ordinary-record-missing','subset-only'].includes(safe.recordStatus))gaps=true;
            return sample;
        }).finally(()=>{if(inFlight===task)inFlight=null;});
        inFlight=task;return task;
    }
    const note = (kind, invalidation, readOnEvent=false) => {
        if(trace.stopped)return;
        sequence++;
        if(invalidation==='lifetime')incumbentLifetimeChanged=true;
        if(invalidation==='owner')incumbentOwnerChanged=true;
        if(invalidation==='bookmark')bookmarkContextChanged=true;
        if(++eventTotal>limits.events){trace.droppedEvents++;gaps=true;return;}
        trace.events[kind]=(trace.events[kind]||0)+1;
        if(!arming&&readOnEvent)void attempt('event');
    };
    const on=(event,fn)=>{
        if(!event?.addListener||!event.removeListener)throw Error('observer-source-unavailable');
        const guarded=(...args)=>{try{fn(...args);}catch{sequence++;trace.droppedEvents++;gaps=true;}};
        event.addListener(guarded);removers.push(()=>event.removeListener(guarded));
    };
    const projection=value=>(Array.isArray(value)?value:[]).map(s=>[s.id,s.bookmarkFolderId,
        (s.spaceBookmarks||[]).filter(t=>target.has(t)).sort((a,b)=>a-b),(s.temporaryTabs||[]).filter(t=>target.has(t)).sort((a,b)=>a-b)])
        .filter(r=>r[2].length||r[3].length).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
    const targetMap=value=>incumbentIds.map(t=>value?.[t]??null);
    try {
        const source=await bounded(api.tabs.getCurrent());
        if(root.location?.href!==api.runtime.getURL('options.html')||!id(source?.id)||source?.windowId===spec.windowId||source.incognito!==false
            ||source.url!==root.location.href||source.pendingUrl&&source.pendingUrl!==source.url)return unavailable('not-ordinary-options-control');
        const sourceWindow=await bounded(api.windows.get(source.windowId));
        if(sourceWindow?.id!==source.windowId||sourceWindow.type!=='normal'||sourceWindow.incognito!==false)return unavailable('not-ordinary-options-control');
        on(api.storage.onChanged,(changes,area)=>{
            const keys=area==='local'?localKeys:area==='session'?sessionKeys:[];
            const relevant=keys.filter(k=>Object.hasOwn(changes,k));if(!relevant.length)return;
            const changedOwner=area==='local'&&(changes.spaces&&!same(projection(changes.spaces.oldValue),projection(changes.spaces.newValue))
                ||['pinnedTabStatesById','tabNameOverridesById'].some(k=>changes[k]&&!same(targetMap(changes[k].oldValue),targetMap(changes[k].newValue))));
            if(relevant.length===1&&relevant[0]==='spaces'&&!changedOwner)return;
            const layout=relevant.includes('spaceDurableTodayLayout');
            const epoch=area==='session'&&relevant.includes('spaceExplicitTodayEpoch')||area==='local'&&relevant.some(k=>['arcifyBridgePairingGeneration','arcifyBridgePeerId'].includes(k));
            note(layout?'layout-storage':epoch?'epoch-storage':area==='session'?'session-storage':'local-storage',changedOwner?'owner':null,layout||epoch);
        });
        on(api.tabs.onCreated,t=>{if(t.windowId===spec.windowId)note('native-created',null,true);});
        on(api.tabs.onRemoved,(tab,info)=>{if(target.has(tab)||info.windowId===spec.windowId)note('native-removed',target.has(tab)?'lifetime':null,true);});
        on(api.tabs.onAttached,(tab,info)=>{if(target.has(tab)||info.newWindowId===spec.windowId)note('native-attached',target.has(tab)?'lifetime':null);});
        on(api.tabs.onDetached,(tab,info)=>{if(target.has(tab)||info.oldWindowId===spec.windowId)note('native-detached',target.has(tab)?'lifetime':null);});
        on(api.tabs.onReplaced,(added,removed)=>{if(target.has(added)||target.has(removed))note('native-replaced','lifetime');});
        on(api.tabs.onMoved,(tab,info)=>{if(target.has(tab)||info.windowId===spec.windowId)note('native-reordered');});
        on(api.tabs.onUpdated,(tab,change,t)=>{if(t?.windowId===spec.windowId&&['url','pendingUrl','pinned','splitViewId','status'].some(k=>Object.hasOwn(change,k)))
            note('native-updated',target.has(tab)&&['url','pendingUrl','pinned','splitViewId'].some(k=>Object.hasOwn(change,k))?'lifetime':null);});
        on(api.windows.onRemoved,w=>{if(w===spec.windowId)note('native-window-removed','lifetime');});
        for(const event of ['onCreated','onRemoved','onMoved','onChanged','onChildrenReordered'])
            on(api.bookmarks[event],bookmark=>{if(marks.includes(String(bookmark))||rootIds.includes(String(bookmark))||baseline?.bookmarkAncestors.has(String(bookmark)))note('bookmark-event','bookmark');else note('bookmark-event');});
    } catch { for(const remove of removers)try{remove();}catch{} return unavailable('listener-or-source-unavailable'); }
    root[key]={
        async read(phase){await attempt(phase);return output();},
        async stop(phase){
            try{await attempt(phase);}
            finally{trace.stopped=true;for(const remove of removers)try{remove();}catch{trace.droppedEvents++;}delete root[key];baseline=null;}
            return output();
        }
    };
    await attempt('entry'); arming=false;
    return output();
}

export async function readEarlyAuthorityObserver({phase='checkpoint'}={}) {
    const observer=globalThis.__arcifyEarlyAuthorityObserver;
    if(!observer)return {schemaVersion:1,source:'synthetic-options-read-only',atomic:false,observationOnly:true,
        precondition:'left-censored',unavailable:'observer-realm-lost-or-not-installed'};
    return observer.read(phase);
}
export async function stopEarlyAuthorityObserver({phase='finish'}={}) {
    const observer=globalThis.__arcifyEarlyAuthorityObserver;
    if(!observer)return {schemaVersion:1,source:'synthetic-options-read-only',atomic:false,observationOnly:true,
        precondition:'left-censored',unavailable:'observer-realm-lost-or-not-installed'};
    const result=await observer.stop(phase);return {...result,stopped:true};
}
