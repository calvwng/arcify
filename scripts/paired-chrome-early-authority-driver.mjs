import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {installEarlyAuthorityObserver,readEarlyAuthorityObserver,stopEarlyAuthorityObserver} from './paired-chrome-early-authority-observer.mjs';
import {evaluateWithoutGesture} from './paired-chrome-sidebar.mjs';

// The seven identities originate in successful named actions, not in matching a URL.
export function earlyFixtureSpec(f,checks) {
    const result=i=>{const c=checks.find(c=>c.caseIndex===i);assert.equal(c?.status,'passed');assert(c.details);return c.details;};
    const pins=result(4),current=result(5),empty=result(6),syncOff=result(9),journal=result(11);
    const roots=f.earlyFolderIds,spaces=f.spaces;
    assert(roots&&spaces&&pins.repeatReusedExactIdentity===true&&journal.realWorkerRestarted===true);
    const savedBookmarkIds=[f.bookmarks.one,f.bookmarks.two],savedTabIds=pins.tabIds;
    assert.deepEqual(pins.bookmarkIds,f.bookmarks);
    assert.deepEqual(pins.renderedBookmarkTitles.map(r=>[r.bookmarkId,r.tabId]),
        [[savedBookmarkIds[0],savedTabIds[0]],[savedBookmarkIds[1],savedTabIds[1]],[savedBookmarkIds[0],savedTabIds[0]]]);
    assert.equal(current.tabId,f.sourceA);assert.equal(current.owner,spaces.work);
    assert.equal(empty.emptySpaceId,spaces.empty);
    const items=[[f.alpha,'personal'],[current.tabId,'work'],[syncOff.ungroupedNewTabWhenOff,'work'],[journal.originalAndReplayedTabId,'work'],[empty.destinationTabId,'empty']];
    const todayTabIds=items.map(([tabId])=>tabId);
    assert.equal(savedTabIds.length,2);assert.equal(new Set([...savedTabIds,...todayTabIds]).size,7);
    assert([...savedTabIds,...todayTabIds,f.windowA].every(id=>Number.isSafeInteger(id)&&id>0));
    assert([savedBookmarkIds, Object.values(roots),Object.values(spaces)].every(a=>a.every(s=>typeof s==='string'&&s)));
    assert.equal(new Set([roots.work,roots.personal,roots.empty]).size,3);assert.equal(new Set([spaces.work,spaces.personal,spaces.empty]).size,3);
    return {windowId:f.windowA,spaceId:spaces.work,bookmarkFolderId:roots.work,savedTabIds,savedBookmarkIds,todayTabIds,
        todayOwners:items.map(([tabId,key])=>({tabId,spaceId:spaces[key],bookmarkFolderId:roots[key]}))};
}

// Reads only the existing ordinary Arcify Options page. Do not focus a window,
// navigate, reinstall an observer after a lost realm, or invoke any product RPC.
async function observe(page,id,fn,arg) {
    const expected='chrome-extension://'+id+'/options.html';
    assert(page&&!page.isClosed()&&page.url()===expected);
    const session=await page.target().createCDPSession();
    try {
        return await evaluateWithoutGesture(session,'(location.href === '+JSON.stringify(expected)+') ? ('+fn.toString()+')('+JSON.stringify(arg)+') : null');
    } finally {await session.detach();}
}

const names=new Map([[34,'sidebar-scroll'],[35,'today-selection'],[37,'space-menu'],[38,'tab-menu-and-move-window'],[40,'today-move-sync-off'],[41,'today-move-sync-on']]);
export function makeEarlyTimeline(path,get) {
    const out={schemaVersion:1,scope:'synthetic native Chrome; QA-only early observation, not full-suite acceptance',atomic:false,
        comparison:'Same causal seven fixture IDs required at entry; earlier unselected full-suite cases were not replayed.',
        precondition:'not-reached',outcome:'indeterminate',sourceRealmLost:false,boundaries:[],lastAvailableTrace:null};
    let installed=false,everAttempted=false,finished=false,gap=false;
    const save=()=>writeFile(resolve(path,'window-authority.json'),JSON.stringify(out,null,2)+'\n');
    async function capture(caseIndex,phase,kind='read') {
        const context=get();
        const mark={fixture:names.get(caseIndex)||'runner',phase};
        try {
            if(kind==='install') {
                if(everAttempted)throw Error('duplicate install');
                everAttempted=true;
                out.arcifyHead=context.head;out.spotlightHead=context.peerHead;
            }
            if(kind!=='install'&&!installed){mark.status=gap?'original-realm-lost':'no-observer';return;}
            const fn=kind==='install'?installEarlyAuthorityObserver:kind==='stop'?stopEarlyAuthorityObserver:readEarlyAuthorityObserver;
            const arg=kind==='install'?earlyFixtureSpec(context.fixture,context.checks):{phase};
            const trace=await observe(context.page,context.id,fn,arg);
            if(trace?.schemaVersion!==1||trace.source!=='synthetic-options-read-only'||trace.atomic!==false||trace.observationOnly!==true)
                throw Error('invalid observer response');
            if(trace.unavailable){mark.status=trace.unavailable;if(kind!=='install'){gap=true;out.sourceRealmLost=true;}installed=false;return;}
            installed=kind!=='stop';if(kind==='install')out.precondition=trace.precondition;
            const last=trace.samples.at(-1);
            mark.status=last?.recordStatus||'no-sample';mark.nativeScope=last?.nativeScope||'unknown';mark.sample=last?.sample??null;
            mark.observedEvents=last?.observedEventSequence??null;mark.gapBefore=!!last?.gapBefore;
            out.lastAvailableTrace=trace;
        } catch {mark.status=kind==='install'?'entry-unavailable':'sample-unavailable';gap=true;if(kind!=='install'){out.sourceRealmLost=true;installed=false;}}
        finally {out.boundaries.push(mark);await save();}
    }
    async function flush(runnerStatus) {
        if(finished)return;finished=true;
        if(installed)await capture(null,'finish','stop');
        out.scopedRunner=runnerStatus==='passed'?'passed':runnerStatus==='failed'?'failed':'incomplete';
        const trace=out.lastAvailableTrace;
        // Never treat an event observation as heap authority, a causal claim, or a product pass.
        out.outcome=out.precondition!=='matched-full-record'?'indeterminate-entry-not-matched':
            trace?.firstObservedMissingRecord?'matched-entry-then-current-window-incumbent-binding-not-observed':
            gap||out.sourceRealmLost||trace?.samples.some(s=>s.gapBefore)||trace?.droppedReads||trace?.droppedEvents?'indeterminate-coverage-gap':'no-current-window-binding-loss-observed-in-bounded-samples';
        if(!trace)out.coverage='No usable trace; no inference.';
        await save();
    }
    return {async before(i){if(!names.has(i))return;if(i===34)await capture(i,'before-case','install');else await capture(i,'before-case');},
        async after(i){if(names.has(i))await capture(i,'after-case');},
        async beforeReload(i){if(names.has(i))await capture(i,'before-reload');},async afterReload(i){if(names.has(i))await capture(i,'after-reload');},flush};
}
