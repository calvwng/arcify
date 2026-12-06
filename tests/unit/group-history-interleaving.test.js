import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import { target, pinned, today, baseIds, makeTab, baseline, reload, events, opened, pinKeys, owns } from '../fixtures/group-history-interleaving.js';
import { explicitTodayEpochs } from '../../explicit-today-ownership.js';
import { DURABLE_LAYOUT_KEY, sealDurableLayout, readDurableLayout, layoutRetired, pendingLayoutWindowIds } from '../../durable-today-layout.js';
import { moveTodayTabsToSpace } from '../../today-move-store.js';

const originals=new Set([...baseIds,301]);
async function assertUnaffectedMembership(f,s) {
    const rows=s.spaces.map(sp=>({id:sp.id,
        spaceBookmarks:sp.spaceBookmarks.filter(id=>originals.has(id)),
        temporaryTabs:sp.temporaryTabs.filter(id=>originals.has(id))}));
    assert.deepEqual(rows,[
        {id:'source',spaceBookmarks:pinned,temporaryTabs:today.slice(0,3)},
        {id:'target',spaceBookmarks:[],temporaryTabs:[...today.slice(3),301]}
    ]);
    assert.deepEqual(pinKeys(f),['bookmark-101','bookmark-102']);
    assert(!pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(20),'independent window remains available');
}

for (const timing of ['stable','extra-during-warm-reload']) test('warm interleaving preserves ownership and unrelated window: '+timing,async()=>{
    const f=await baseline(), extra=makeTab(199,7,'unrelated-temporary-page');
    if(timing!=='stable')f.tabs.push(extra);
    const warm=await reload(f);
    await assertUnaffectedMembership(f,warm);
    assert.deepEqual(f.tabs.filter(t=>today.includes(t.id)&&owns(warm,t)).map(t=>t.id),today);
    if(timing!=='stable') {
        assert(!owns(warm,extra),'existing unexplained tab must not receive a guessed explicit witness');
        assert(f.tabs.includes(extra),'an unrelated ordinary page must remain open');
        f.tabs.splice(f.tabs.findIndex(t=>t.id===extra.id),1);
    }
    const s=await reload(f);
    await assertUnaffectedMembership(f,s);
    events();s.install();
    const active=await opened(f,s,201,'will-move'), sibling=await opened(f,s,202,'other-created-page');
    const outcome=await moveTodayTabsToSpace(s,{...f.request,entries:[{tabId:active.id,url:active.url}]});
    assert.deepEqual(outcome.completed,[active.id]);
    assert(s.spaces.find(sp=>sp.id==='target').temporaryTabs.includes(active.id));
    assert(!s.spaces.find(sp=>sp.id==='source').temporaryTabs.includes(active.id));
    await assertUnaffectedMembership(f,s);
    for(const tab of [active,sibling]){
        f.tabs.splice(f.tabs.findIndex(x=>x.id===tab.id),1);
        await chrome.tabs.onRemoved.emit(tab.id,{windowId:target,isWindowClosing:false});await s.chain;
        assert(!s.spaces.some(sp=>sp.temporaryTabs.includes(tab.id)||sp.spaceBookmarks.includes(tab.id)));
        await assertUnaffectedMembership(f,s);
    }
    assert.deepEqual(f.tabs.filter(t=>t.windowId===target).map(t=>t.id),baseIds);
    f.identity={epoch:'rotated-browser-token',generation:'rotated-generation-token'};
    delete f.session.spaceSession;
    const subsequent=await reload(f);
    // No assumption here about the target's sticky/queued historical records or
    // whether projection is safe after rotation. Test only isolation of window 20.
    assert(!pendingLayoutWindowIds(subsequent,f.tabs,await explicitTodayEpochs(subsequent)).has(20));
    assert.equal(subsequent.spaces.find(sp=>sp.temporaryTabs.includes(301))?.id,'target');
});

test('historical replay requires the original artifacts and does not treat arbitrary local JSON as browser evidence', async () => {
    const { compareRecordedHistory } = await import('../../scripts/replay-group-history-checkpoints.mjs');
    await assert.rejects(compareRecordedHistory([]), /all four original ZIPs/);
    const fixture = new URL('../../package.json', import.meta.url);
    await assert.rejects(compareRecordedHistory([fixture, fixture, fixture, fixture]), /Unknown artifact SHA-256/);
});

test('opt-in CLI rejects local paths without printing names or raw records', () => {
    const script=fileURLToPath(new URL('../../scripts/replay-group-history-checkpoints.mjs',import.meta.url));
    const hidden=fileURLToPath(new URL('./this-private-file-must-not-be-printed.json',import.meta.url));
    const result=spawnSync(process.execPath,[script,hidden,hidden,hidden,hidden],{encoding:'utf8'});
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.equal(result.stderr.trim(),'Historical replay refused an input or failed an invariant. No path or record details were printed.');
});

// Synthetic old-epoch rival history, not a replay of an actual browser. The
// matching control preserves five authenticated current Today witnesses and
// exact saved pins; only the sealed target history differs. Production
// onCreated, track, persistence and native projection paths run unmodified.
for(const mode of ['current-full','old-epoch-pending-only'])test(`observed creation authority depends on a current cohort: ${mode}`,async()=>{
    const f=await baseline();f.sync.syncTabGroups=true;f.sync.todayNewTabsAtTop=true;
    const before=await readDurableLayout(f.local[DURABLE_LAYOUT_KEY]);assert(before);
    if(mode==='old-epoch-pending-only'){
        const original=before.cohorts.find(c=>c.binding?.windowId===target),old=structuredClone(original);
        Object.assign(old,{contextSubset:true,explicitOnly:true,choiceRevision:before.revision+1});
        old.binding.epoch={kind:'browser',epoch:'older-browser-token',generation:'older-pair-generation'};
        const rival=structuredClone(old);rival.id='ambiguous-rival-cohort';
        f.local[DURABLE_LAYOUT_KEY]=await sealDurableLayout(before.revision+1,[...before.cohorts.filter(c=>c.id!==original.id),old,rival],before.snapshotProof);
    }
    delete f.session.spaceSession;const s=await reload(f);
    assert.equal(f.tabs.filter(t=>t.windowId===target&&owns(s,t)).length,5);
    const live=s.durableLayout.cohorts.filter(c=>c.binding?.windowId===target&&!layoutRetired(s.durableLayout,c)&&!s.layoutPending.has(c.id));
    assert.equal(live.length,mode==='current-full'?1:0);
    assert.equal(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(target),mode==='old-epoch-pending-only');
    await assertUnaffectedMembership(f,s);
    events();s.install();await s.chain;s.active[target]='target';
    const t=makeTab(201,7,'unique-standalone-new');f.tabs.push(t);
    const event=chrome.tabs.onCreated.emit(t);
    const captured=s.layoutObservedCreations?.has(t.id)===true;
    await event;await s.chain;
    const owners=s.spaces.filter(x=>x.temporaryTabs.includes(t.id)||x.spaceBookmarks.includes(t.id)),records=f.local.spaceTabSnapshot.filter(x=>x.tabId===t.id);
    assert.equal(owners.length,1);assert.equal(owners[0].id,'target');assert.equal(records.length,1);
    assert.equal(captured,mode==='current-full');assert.equal(owns(s,t),mode==='current-full');
    assert.equal(t.groupId>=0,mode==='current-full');
    assert.equal(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(target),mode==='old-epoch-pending-only');
    await assertUnaffectedMembership(f,s);
});
