// Applies observability to disposable hosted checkouts only. It is never a product patch.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const flag=process.argv[2], root=process.argv[3];
assert(flag==='--hosted' && root && process.env.GITHUB_ACTIONS==='true' && process.env.CI==='true',
  'Projection diagnostics may run only inside the isolated hosted browser comparison');
const edits=new Map();
function stage(file,from,to){(edits.get(file)??(edits.set(file,[]),edits.get(file))).push([from,to]);}

stage('durable-today-layout.js',
  "export const DURABLE_LAYOUT_KEY = 'spaceDurableTodayLayout';",
  `export const DURABLE_LAYOUT_KEY = 'spaceDurableTodayLayout';
// Hosted-only V8 logging. No Chrome call or await is added to the product decision.
const qaSeen=new Set();
globalThis.__arcifyQaProjection=(phase,data)=>{
    if(qaSeen.size>=420)return;
    const encoded=JSON.stringify({phase,...data});
    if(qaSeen.has(encoded))return;
    qaSeen.add(encoded);
    console.debug('Arcify QA projection',encoded);
};
globalThis.__arcifyQaGroupFixture=tab=>/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/today-(move|order)\\//.test(tab?.url||'');
`);
stage('durable-today-layout.js',
  "    return new Set(tabs.filter(t=>eligible(store,t)&&(terminalLayoutRefusal(store,t)||urls.has(t.url)&&!current.has(t.windowId))).map(t=>t.windowId));",
  `    const result=new Set(tabs.filter(t=>eligible(store,t)&&(terminalLayoutRefusal(store,t)||urls.has(t.url)&&!current.has(t.windowId))).map(t=>t.windowId));
    const qaFixtureIds=new Set(tabs.filter(globalThis.__arcifyQaGroupFixture).map(t=>t.windowId));
    for(const win of qaFixtureIds)globalThis.__arcifyQaProjection('layout-gate',{
        win, deferred:result.has(win), exactCurrent:current.has(win), pending:store.layoutPending?.size??0,
        fixture:tabs.filter(t=>t.windowId===win&&globalThis.__arcifyQaGroupFixture(t)).map(t=>[t.id,t.index,t.groupId]),
        blocking:tabs.filter(t=>t.windowId===win&&eligible(store,t)&&(terminalLayoutRefusal(store,t)||urls.has(t.url)&&!current.has(win)))
            .map(t=>({id:t.id,index:t.index,pendingURLOverlap:urls.has(t.url),terminal:terminalLayoutRefusal(store,t),
                candidate:store.recoveryCandidates?.has(t.id)??false,explicit:explicitTodayOwner(store,t)}))
    });
    return result;`);
stage('tab-group-sync.js',
  "    const byId = new Map(tabs.map(t => [t.id, t]));",
  `    const byId = new Map(tabs.map(t => [t.id, t]));
    const qaWindows=new Set(tabs.filter(t=>globalThis.__arcifyQaGroupFixture?.(t)).map(t=>t.windowId));
    const qaGroup=(phase,win,fields={})=>{
        if(qaWindows.has(win))globalThis.__arcifyQaProjection?.(phase,{win,...fields});
    };
    for(const win of qaWindows)qaGroup('projection-entry',win,{
        layoutDeferred:Boolean(options.isProjectionDeferredWindow?.(win)),
        excludedWindow:Boolean(options.isExcludedWindow?.(win)),
        fixture:tabs.filter(t=>t.windowId===win&&globalThis.__arcifyQaGroupFixture?.(t))
            .map(t=>[t.id,t.index,t.groupId,excluded(t)])
    });`);
stage('tab-group-sync.js',
  "                if (state.excluded || state.missing || state.blocked) { if (state.blocked) defer(); continue; }\n                // Adding an active tab",
  `                if(state.excluded||state.missing||state.blocked)
                    qaGroup('partition-withheld',windowId,{ids,groupId,excluded:state.excluded,missing:state.missing,split:state.blocked});
                if (state.excluded || state.missing || state.blocked) { if (state.blocked) defer(); continue; }
                // Adding an active tab`);
stage('tab-group-sync.js',
  "                groupId = await chrome.tabs.group({ tabIds: ids, ...(groupId === undefined ? { createProperties: { windowId } } : { groupId }) });",
  `                qaGroup('native-group-attempt',windowId,{ids,groupId});
                groupId = await chrome.tabs.group({ tabIds: ids, ...(groupId === undefined ? { createProperties: { windowId } } : { groupId }) });
                qaGroup('native-group-created',windowId,{ids,groupId});`);
stage('scripts/paired-chrome-smoke.mjs',
  "        observeTargetDiagnostics(session, \`network:\${target.type()}:\${target.url()}\`, event => report.targetLifecycle.push(event));",
  `        observeTargetDiagnostics(session, \`network:\${target.type()}:\${target.url()}\`, event => report.targetLifecycle.push(event));
        if(target.type()==='service_worker'){
            let qaEmitted=0;
            session.on('Runtime.consoleAPICalled',event=>{
                if(event.args?.[0]?.value!=='Arcify QA projection'||qaEmitted>=420||
                    target.url()!==\`chrome-extension://\${arcifyId}/background.js\`)return;
                const payload=event.args?.[1]?.value;
                if(typeof payload==='string'&&payload.length<=10000){
                    qaEmitted++;
                    console.log('ARCIFY_QA_PROJECTION '+payload);
                }
            });
            void session.send('Runtime.enable').catch(()=>{});
        }`);

stage('space-store.js',
  "        const replay = await readSpaceContinuitySnapshot(identity, data[SPACE_CONTINUITY_KEY], data.spaceTabSnapshot);",
  `        const replay = await readSpaceContinuitySnapshot(identity, data[SPACE_CONTINUITY_KEY], data.spaceTabSnapshot);
        globalThis.__arcifyQaProjection?.('receipt-replay',{hasRecoveredIdentity:Boolean(identity),
            hasDurableStamp:Boolean(data[SPACE_CONTINUITY_KEY]),accepted:Boolean(replay),
            liveRows:replay?.live?.length??0,pendingRows:replay?.pending?.length??0});`);
stage('space-store.js',
  "        if(currentReplay)await stageCurrentLayoutAuthority(this,currentReplay.live,live,currentReplay.epoch);",
  `        if(currentReplay)await stageCurrentLayoutAuthority(this,currentReplay.live,live,currentReplay.epoch);
        globalThis.__arcifyQaProjection?.('initial-authority',{existingSession:Boolean(session.spaceSession),
            exactReplay:Boolean(currentReplay),replayedRows:currentReplay?.live?.length??0,
            witnessCount:this.explicitToday?.size??0,pending:this.layoutPending?.size??0,
            replayTransition:Boolean(this.currentLayoutTransition),
            epochs:this.explicitTodayEpochs?.map(e=>e.kind)??[]});
        if(currentReplay){
            const byId=new Map(currentReplay.live.map(record=>[record.tabId,record]));
            const observed=live.filter(t=>!t.incognito&&!t.pinned&&this.isRestoreWindowMember?.(t)!==false
                &&!this.isGlobalTab(t)&&!this.isTransientTab(t)&&!isStartupLauncherTab(t));
            for(const win of new Set(observed.map(t=>t.windowId))){
                const tabs=observed.filter(t=>t.windowId===win), rows=tabs.map(t=>byId.get(t.id));
                const keys=new Set(rows.filter(Boolean).map(r=>r.windowKey).filter(Boolean));
                const ids=new Set(tabs.map(t=>t.id));
                const urlChanges=tabs.filter((t,i)=>rows[i]&&rows[i].url!==t.url).length;
                const indexChanges=tabs.filter((t,i)=>rows[i]&&rows[i].tabIndex!==t.index).length;
                const replayPins=rows.filter(r=>r?.section==='spaceBookmarks');
                globalThis.__arcifyQaProjection?.('replay-window-coverage',{win,native:tabs.length,
                    authenticatedRows:rows.filter(Boolean).length,savedPins:replayPins.length,
                    savedPinsWithBinding:replayPins.filter(r=>r.pinnedState?.bookmarkId).length,
                    distinctWindowKeys:keys.size,missingMembers:currentReplay.live.filter(r=>keys.has(r.windowKey)&&!ids.has(r.tabId)).length,
                    urlChanges,indexChanges,pending:tabs.filter(t=>t.pendingUrl&&t.pendingUrl!==t.url).length,
                    nativeSplit:tabs.filter(t=>Number.isInteger(t.splitViewId)&&t.splitViewId>=0).length});
            }
        }`);
stage('durable-today-layout.js',
  "        if(pending.length&&!existing){\n            if(!fresh)for(const c of pending)",
  `        if(pending.length&&!existing){
            globalThis.__arcifyQaProjection?.('admission-after-overlap',{win:w.id,nativeCount:w.tabs.length,
                pending:pending.length,explicitIntent:intent.length,exactCurrentOwners:w.tabs.filter(actualOwner).length,
                anyCurrentOwners:w.tabs.filter(t=>explicitTodayOwner(store,t)).length,
                allowFreshExplicit,provenContextOnly,knownReplayScope:Boolean(replayScope),fresh:Boolean(fresh)});
            if(!fresh)for(const c of pending)`);

for(const [file,replacements] of edits){
 const full=path.join(root,file);
 let source=await readFile(full,'utf8');
 for(const [from,to] of replacements){
  const at=source.indexOf(from);
  assert(at>=0&&source.indexOf(from,at+from.length)===-1,'Unexpected diagnostic anchor in '+file);
  source=source.slice(0,at)+to+source.slice(at+from.length);
 }
 await writeFile(full,source);
}
