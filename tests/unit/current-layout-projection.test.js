import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './today-recovery-fixture.js';
import { explicitTodayEpochs, explicitTodayOwner } from '../../explicit-today-ownership.js';
import { SpaceStore } from '../../space-store.js';
import { moveTodayTabsToSpace } from '../../today-move-store.js';
import { pendingLayoutWindowIds } from '../../durable-today-layout.js';

test('a current fully bound ordinary window projects an exact move despite unrelated pending historical URL collisions', async () => {
    const f = fixture({ syncGroups: true });
    await f.store.persist();
    const current = f.store.durableLayout.cohorts.find(c => c.binding?.windowId === 10);
    assert(current); assert(!current.explicitOnly); assert(!current.contextSubset);
    const historical = structuredClone(current);
    historical.id = 'pending-history'; historical.binding = null;
    f.store.durableLayout.cohorts.push(historical);
    f.store.layoutPending.add(historical.id);
    const history = structuredClone(historical);
    const result = await f.move();
    assert.deepEqual(result.completed, [1, 3]);
    assert(f.store.spaces.find(s => s.id === 'target').temporaryTabs.includes(1));
    assert.deepEqual(f.store.durableLayout.cohorts.find(c => c.id === historical.id), history);
    assert(f.store.layoutPending.has(historical.id));
    assert.equal(pendingLayoutWindowIds(f.store, f.tabs, await explicitTodayEpochs(f.store)).has(10), false);
    assert.equal(f.tabs.find(t => t.id === 1).groupId, f.session.spaceGroupProjection['target:10']);
});

for (const change of ['subset', 'missing-tab', 'unknown-tab', 'reorder', 'navigation', 'new-epoch', 'conflicting-owner']) test(`ordinary current projection remains deferred with ${change}`, async () => {
    const f = fixture(); await f.store.persist();
    const current = f.store.durableLayout.cohorts.find(c => c.binding?.windowId === 10);
    const historical = structuredClone(current); historical.id = 'pending-history'; historical.binding = null;
    f.store.durableLayout.cohorts.push(historical); f.store.layoutPending.add(historical.id);
    let epochs = await explicitTodayEpochs(f.store);
    assert.equal(pendingLayoutWindowIds(f.store, f.tabs, epochs).has(10), false);
    if (change === 'subset') current.contextSubset = true;
    if (change === 'missing-tab') f.tabs.splice(f.tabs.findIndex(t => t.id === 1), 1);
    if (change === 'unknown-tab') f.tabs.push({ ...f.tabs[0], id: 999, index: 99 });
    if (change === 'reorder') [f.tabs[0].index, f.tabs[1].index] = [f.tabs[1].index, f.tabs[0].index];
    if (change === 'navigation') f.tabs[0].url = 'https://changed.test/';
    if (change === 'new-epoch') epochs = [{ kind: 'session', epoch: 'another-session' }];
    if (change === 'conflicting-owner') f.store.spaces.find(s => s.id === 'target').temporaryTabs.push(1);
    assert.equal(pendingLayoutWindowIds(f.store, f.tabs, epochs).has(10), true);
    assert(f.store.layoutPending.has(historical.id));
});

test('persisting an exact move cannot authorize native projection of an unresolved same-URL neighbour', async () => {
    const f = fixture({ syncGroups: true }); await f.store.persist();
    const current = f.store.durableLayout.cohorts.find(c => c.binding?.windowId === 10);
    const historical = structuredClone(current); historical.id = 'pending-history'; historical.binding = null;
    f.store.durableLayout.cohorts.push(historical); f.store.layoutPending.add(historical.id);
    f.tabs.push({ ...f.tabs[0], id: 999, index: 99, active: false, groupId: -1 });
    f.store.spaces.find(s => s.id === 'source').temporaryTabs.push(999);
    f.store.layoutProvisional = new Set([999]);
    // An exact explicit move preserves unresolved neighbours during persistence.
    f.store.recoveryCandidates.add(1);
    f.effects.length = 0;
    assert.deepEqual((await f.move()).completed, [1, 3]);
    assert(f.store.layoutProvisional.has(999));
    assert(!f.local.spaceTabSnapshot.some(t => t.tabId === 999));
    assert(f.store.layoutPending.has(historical.id));
    assert.equal(pendingLayoutWindowIds(f.store, f.tabs, await explicitTodayEpochs(f.store)).has(10), true);
    assert.equal(f.tabs.find(t => t.id === 999).groupId, -1, 'An unproven neighbour must not be projected from fallback membership.');
});

for (const flag of ['provisional', 'recoveryCandidates']) test(`a fully bound ordinary window remains deferred for a live ${flag} tab`, async () => {
    const f = fixture(); await f.store.persist();
    const current = f.store.durableLayout.cohorts.find(c => c.binding?.windowId === 10);
    const historical = structuredClone(current); historical.id = 'pending-history'; historical.binding = null;
    f.store.durableLayout.cohorts.push(historical); f.store.layoutPending.add(historical.id);
    const epochs = await explicitTodayEpochs(f.store);
    assert.equal(pendingLayoutWindowIds(f.store, f.tabs, epochs).has(10), false);
    f.store[flag].add(1);
    assert.equal(pendingLayoutWindowIds(f.store, f.tabs, epochs).has(10), true);
    assert(f.store.layoutPending.has(historical.id));
});


// Create the historical ordinary binding through the real persistence path,
// lose the old native/session identity, and deliver only part of the saved strip.
async function partialColdStrip() {
    const f = fixture();
    for (const tab of f.tabs) {
        tab.url = `https://layout-fixture.test/${tab.id}`;
        tab.incognito = false;
    }
    // Every row in this control is an ordinary Today page. Saved-pin and alias
    // recovery are separate contracts; no synthetic pin/alias can make this hold.
    f.store.spaces[0].spaceBookmarks = [];
    f.store.spaces[0].temporaryTabs.push(6);
    f.local.pinnedTabStatesById = {};
    f.local.tabNameOverridesById = {};
    for (const windowId of [10, 20]) f.tabs.filter(t => t.windowId === windowId)
        .sort((a,b) => a.index - b.index).forEach((tab,index) => { tab.index = index; });
    await f.store.persist();
    for (const tab of f.tabs) tab.id += 1000;
    f.tabs.splice(f.tabs.findIndex(t => t.id === 1005), 1);
    for (const key of Object.keys(f.session)) delete f.session[key];
    f.sync.syncTabGroups = true;
    const s = new SpaceStore(); s.discoverBookmarkSpaces = async () => false;
    await s.initialize(); s.active[10] = 'source';
    const baseline = s.durableLayout.cohorts.find(c => c.binding?.windowId === 10 && !c.contextSubset);
    assert(baseline && s.layoutPending.has(baseline.id));
    const placed = f.tabs.filter(t => t.windowId === 10);
    assert(placed.every(t => !explicitTodayOwner(s,t) && s.layoutProvisional.has(t.id) && t.groupId === -1));
    assert(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(10));
    // The unrelated complete native window already has healthy projection.
    assert(f.tabs.filter(t => t.windowId === 20).every(t => t.groupId >= 0));
    return { f,s,baseline,placed };
}
const targetNative = (f,id=10) => ({
    tabs:f.tabs.filter(t => t.windowId === id).map(t => [t.id,t.groupId,t.index,t.active]),
    groups:f.groups.filter(g => g.windowId === id).map(g => structuredClone(g)),
    projection:Object.fromEntries(Object.entries(f.session.spaceGroupProjection).filter(([key]) => key.endsWith(':'+id)))
});

for (const navigation of ['settled','pending','no-committed-url']) test(`one current explicit subset does not release unresolved ${navigation} fallback neighbours into native projection`, async () => {
    const {f,s,baseline,placed} = await partialColdStrip();
    const selected = placed.find(t => t.id === 1001);
    const unresolved = placed.filter(t => t.id !== selected.id);
    if (navigation !== 'settled') for (const t of unresolved) {
        t.pendingUrl = `https://pending-fixture.test/${t.id}`;
        if (navigation === 'no-committed-url') delete t.url;
    }
    const before = targetNative(f), other = targetNative(f,20);
    const oldHistory = structuredClone(baseline);
    f.effects.length = 0;
    const result = await moveTodayTabsToSpace(s,{...f.request,entries:[{tabId:selected.id,url:selected.url}]});
    assert.deepEqual(result.completed,[selected.id], 'the explicit choice remains usable while grouping is deferred');
    assert(s.spaces.find(space => space.id === 'target').temporaryTabs.includes(selected.id));
    assert(explicitTodayOwner(s,selected) && s.snapshotByTab.has(selected.id));
    assert(s.layoutPending.has(baseline.id), 'the old history was not retired or widened');
    const stillHistorical = s.durableLayout.cohorts.find(c => c.id === oldHistory.id);
    for (const key of ['signature','placements','binding']) assert.deepEqual(stillHistorical[key],oldHistory[key]);
    const choice = s.durableLayout.cohorts.find(c => c.explicitOnly && c.binding?.tabIds.includes(selected.id));
    assert(choice?.contextSubset && !s.layoutPending.has(choice.id));
    assert.deepEqual(choice.binding.tabIds,[selected.id]);
    assert(unresolved.every(t => s.layoutProvisional.has(t.id) && !explicitTodayOwner(s,t) && !s.snapshotByTab.has(t.id)));
    assert(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(10),
        'one chosen subset is not authority to regroup unresolved neighbouring pages');
    assert.deepEqual(targetNative(f), before, 'no native target group, member, order or mapping changed');
    const ids = new Set(placed.map(t => t.id));
    const targetNativeWrites = f.effects.filter(([type,value]) => {
        if (type === 'group') return value.createProperties?.windowId === 10 || value.tabIds.some(id => ids.has(id));
        if (type === 'move') return value.some(id => ids.has(id));
        if (type === 'groupMove' || type === 'groupUpdate') return f.groups.some(g => g.id === value && g.windowId === 10);
        return false;
    });
    assert.deepEqual(targetNativeWrites,[], 'a no-op native write is not a safe proof');
    assert.deepEqual(targetNative(f,20), other, 'an unrelated window remains projected');
    // Ordinary follow-up persistence can remove a provisional marker without
    // independently witnessing ownership. The projection guard cannot depend
    // solely on those markers surviving a queued native event.
    await s.persist();
    assert(s.layoutPending.has(baseline.id));
    assert(unresolved.every(t => !explicitTodayOwner(s,t)));
    assert(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(10));
    assert.deepEqual(targetNative(f),before,'a later persistence pass must not regroup fallback history');
    assert.deepEqual(targetNative(f,20),other);
});

test('choosing every current unresolved member preserves ordinary explicit-subset projection usability', async () => {
    const {f,s,baseline,placed} = await partialColdStrip();
    const other = targetNative(f,20);
    const selection = placed.map(t => ({tabId:t.id,url:t.url}));
    const result = await moveTodayTabsToSpace(s, {...f.request,entries:selection});
    assert.deepEqual(result.completed,selection.map(t => t.tabId));
    assert(s.layoutPending.has(baseline.id), 'absent historical members are still pending');
    assert(placed.every(t => explicitTodayOwner(s,t) && s.snapshotByTab.has(t.id)));
    assert.equal(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(10),false);
    const destination = f.session.spaceGroupProjection['target:10'];
    assert(Number.isInteger(destination) && placed.every(t => t.groupId === destination));
    assert.deepEqual(targetNative(f,20),other);
    await s.persist(); assert.equal(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(10),false);
    assert(placed.every(t => t.groupId === destination));
    assert.equal(pendingLayoutWindowIds(s,f.tabs,[{kind:'session',epoch:'expired-control'}]).has(10),true);
});


for (const flag of ['provisional','recoveryCandidates']) test(`current explicit subset remains guarded for a live ${flag} member`, async () => {
    const {f,s,placed} = await partialColdStrip();
    const selected = placed.map(t => ({tabId:t.id,url:t.url}));
    assert.deepEqual((await moveTodayTabsToSpace(s,{...f.request,entries:selected})).completed,selected.map(t => t.tabId));
    const epochs = await explicitTodayEpochs(s);
    assert.equal(pendingLayoutWindowIds(s,f.tabs,epochs).has(10), false);
    s[flag].add(placed[0].id);
    assert(pendingLayoutWindowIds(s,f.tabs,epochs).has(10));
    assert.equal(pendingLayoutWindowIds(s,f.tabs,epochs).has(20), false);
});


test('an unrelated settled ordinary page outside the historical URLs does not prevent a proven current subset from grouping', async () => {
    const {f,s,placed}=await partialColdStrip();
    const other=targetNative(f,20);
    const additional={...placed[0],id:9999,index:100,active:false,groupId:-1,url:'https://unrelated-current.test/'};
    f.tabs.push(additional); s.track(additional,{nativeTabs:f.tabs});
    await s.persist();
    assert(!explicitTodayOwner(s,additional) && !s.layoutProvisional.has(additional.id));
    const selection=placed.map(t=>({tabId:t.id,url:t.url}));
    assert.deepEqual((await moveTodayTabsToSpace(s,{...f.request,entries:selection})).completed,selection.map(t=>t.tabId));
    assert.equal(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(10),false);
    const target=f.session.spaceGroupProjection['target:10'],source=f.session.spaceGroupProjection['source:10'];
    assert(Number.isInteger(target)&&Number.isInteger(source)&&target!==source);
    assert(placed.every(t=>t.groupId===target));
    assert.equal(additional.groupId,source);
    assert.deepEqual(targetNative(f,20),other);
});


test('current subset stays held when selected page navigates elsewhere and only unchosen historical URLs are pending', async () => {
    const {f,s,baseline,placed} = await partialColdStrip();
    const selected = placed.find(t => t.id === 1001), unchosen=placed.filter(t=>t!==selected);
    assert.deepEqual((await moveTodayTabsToSpace(s,{...f.request,entries:[{tabId:selected.id,url:selected.url}]})).completed,[selected.id]);
    const before=targetNative(f),other=targetNative(f,20);
    selected.url='https://unrelated-current.test/chosen';
    for(const t of unchosen)t.pendingUrl=`https://in-flight-current.test/${t.id}`;
    assert(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(10),
        'the raw historical overlap is still real while unchosen pages navigate');
    await s.persist();
    assert(s.layoutPending.has(baseline.id)&&unchosen.every(t=>!explicitTodayOwner(s,t)));
    assert(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(10));
    assert.deepEqual(targetNative(f),before);assert.deepEqual(targetNative(f,20),other);
    for(const t of unchosen){t.url=t.pendingUrl;delete t.pendingUrl;}
    await s.persist();
    assert.equal(pendingLayoutWindowIds(s,f.tabs,await explicitTodayEpochs(s)).has(10),false,
        'unrelated settled new URLs no longer trigger pending-history deferral');
});
