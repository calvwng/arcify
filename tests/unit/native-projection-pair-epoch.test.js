import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fixture } from './today-recovery-fixture.js';
import { encodeFavoriteContinuityState as encode } from '../../favorite-continuity.js';
import { createSpaceRankCheckpoint } from '../../space-continuity.js';
import { createExplicitCheckpoint, explicitTodayEpochs, explicitTodayOwner, restoreExplicitToday } from '../../explicit-today-ownership.js';
import { initializeDurableLayout, layoutEvidence, pendingLayoutWindowIds, readDurableLayout, sealDurableLayout, terminalLayoutRefusal } from '../../durable-today-layout.js';
import { syncSpaceGroups } from '../../tab-group-sync.js';

const copy = structuredClone;
const oldEpoch = { kind: 'browser', epoch: 'before-repair', generation: 'before-generation' };
const newEpoch = { kind: 'browser', epoch: 'after-repair', generation: 'after-generation' };
const target = 10;
const space = (id, temporaryTabs = [], spaceBookmarks = []) => ({
    id, name: id, color: 'blue', bookmarkFolderId: id + '-root', temporaryTabs, spaceBookmarks
});
const tab = (id, index, slug, groupId, windowId = target) => ({
    id, index, windowId, url: 'https://fixture.test/' + slug, groupId, status: 'complete',
    active: id === 105 || id === 201, pinned: false, incognito: false, splitViewId: -1
});
const witness = (id, owner, epoch) => ({
    version: 1, epoch, incarnation: 'incarnation-' + id, transaction: 'transaction-' + id,
    windowId: target, spaceId: owner.id, bookmarkFolderId: owner.bookmarkFolderId
});
const signature = tabs => tabs.map(({ index, url, pinned }) => ({ index, url, pinned }));

// Reduced from the first sync-on creation in #102's native full-pair run.
// Runtime pending and current-owner sets must be reconstructed by product code, not seeded.
async function setup(identity) {
    const f = fixture({ syncGroups: true });
    const home = space('home', [103, 104, 105], [101, 102]);
    const work = space('work', [106, 107]);
    const fresh = space('fresh');
    const isolated = space('other', [201]);
    f.store.spaces = [home, work, fresh, isolated];
    f.store.active = { [target]: fresh.id, 20: isolated.id };
    const originals = ['same-pin', 'same-pin', 'one', 'two', 'three', 'four', 'five']
        .map((slug, index) => tab(101 + index, index, slug, index < 5 ? 61 : 62));
    f.tabs.splice(0, f.tabs.length, ...originals, tab(201, 0, 'other-window', -1, 20));
    f.groups.push({ id: 61, windowId: target, title: 'home', collapsed: false },
        { id: 62, windowId: target, title: 'work', collapsed: false });
    f.local.pinnedTabStatesById = Object.fromEntries([101, 102].map(id =>
        [id, { bookmarkId: 'bookmark-' + id, pinnedUrl: originals[id - 101].url }]));
    f.store.favoriteStore = { ownershipPersistence: { browserIdentity: async () => identity } };
    const owner = id => f.store.spaces.find(s => [...s.temporaryTabs, ...s.spaceBookmarks].includes(id));
    const snapshot = originals.map(t => {
        const s = owner(t.id), pin = f.local.pinnedTabStatesById[t.id];
        const section = pin ? 'spaceBookmarks' : 'temporaryTabs';
        return { tabId: t.id, tabIndex: t.index, url: t.url, windowKey: 'fixture-window', spaceId: s.id,
            section, order: s[section].indexOf(t.id), ...(pin ? { pinnedState: pin } :
                { currentOwnership: witness(t.id, s, newEpoch) }) };
    });
    const placements = originals.slice(2).map(t => ({ index: t.index, spaceId: owner(t.id).id,
        bookmarkFolderId: owner(t.id).bookmarkFolderId, order: owner(t.id).temporaryTabs.indexOf(t.id) }));
    const cohort = (id, tabs, placed, extra = {}) => ({ id, contextSubset: true, signature: signature(tabs),
        placements: placed, binding: { epoch: oldEpoch, windowId: target, tabIds: tabs.map(t => t.id) },
        overrides: [], ...extra });
    const closed = tab(771, 7, 'unrelated-retired-tab', -1);
    const closedCohort = cohort('unrelated-closed', [closed],
        [{ index: 7, spaceId: 'home', bookmarkFolderId: 'home-root', order: 3 }], { explicitOnly: true, choiceRevision: 1 });
    const cohorts = [cohort('old-context', originals, placements, { blockedBy: ['old-five'] }),
        cohort('old-five', originals.slice(2), placements, { explicitOnly: true, choiceRevision: 2 }), closedCohort];
    // A real sealed v4 ledger, not a terminal-URL mismatch disguised as a stale binding.
    const retirements = [{ cohortId: closedCohort.id,
        cohortFingerprint: createHash('sha256').update(encode(closedCohort)).digest('hex'),
        reason: 'observed-individual-close', revision: 3,
        closed: [{ index: 7, tabId: closed.id, witness: witness(closed.id, home, oldEpoch) }] }];
    const ranks = await createSpaceRankCheckpoint(snapshot.map(r => [r.tabId, r.order]), snapshot);
    const proof = await createExplicitCheckpoint(snapshot.length, ranks.fingerprint);
    const ledger = await sealDurableLayout(4, cohorts, { liveCount: snapshot.length, rankFingerprint: ranks.fingerprint }, retirements);
    const data = { spaceDurableTodayLayout: ledger, spaceTabSnapshot: snapshot, spaceRankCheckpoint: ranks, spaceExplicitTodayCheckpoint: proof };
    assert.deepEqual(await readDurableLayout(ledger), ledger);
    await restoreExplicitToday(f.store, data, f.tabs);
    await initializeDurableLayout(f.store, data, f.tabs);
    return { f, fresh, ledger, originals };
}

for (const [label, identity, held] of [
    ['rotated proven pairing epoch', newEpoch, true], ['no recovered identity', null, true],
    ['unchanged old epoch control', oldEpoch, false]
]) test('native projection after ' + label + ': stale versus current binding controls the projection gate', async () => {
    const { f, fresh, ledger, originals } = await setup(identity);
    const epochs = await explicitTodayEpochs(f.store);
    const gate = () => pendingLayoutWindowIds(f.store, f.tabs, epochs);
    assert.equal(gate().has(target), held, 'gate state is determined before the new tab exists');
    assert.deepEqual(originals.filter(t => explicitTodayOwner(f.store, t)).map(t => t.id),
        identity === newEpoch ? [103, 104, 105, 106, 107] : []);
    assert.deepEqual(originals.filter(t => terminalLayoutRefusal(f.store, t)), []);
    assert.equal(f.store.layoutPending.has('old-context'), held);
    assert.equal(f.store.layoutPending.has('old-five'), held);

    const added = tab(108, 7, 'new-and-never-in-history', -1);
    f.tabs.push(added);
    // The canonical membership layer has already accepted this tab in the hosted failure.
    // This is a projection-boundary test, not a replacement for the browser creation test.
    fresh.temporaryTabs.push(added.id);
    assert(!ledger.cohorts.some(c => c.signature.some(slot => slot.url === added.url)));
    assert(!explicitTodayOwner(f.store, added), 'a canonical new tab is not yet an explicit current witness');
    const targetIds = new Set(f.tabs.filter(t => t.windowId === target).map(t => t.id));
    const targetGroupIds = new Set(f.groups.filter(g => g.windowId === target).map(g => g.id));
    const membership = copy(f.store.spaces);
    const baselineLedger = copy(f.store.durableLayout);
    assert.deepEqual(baselineLedger, ledger);
    const withheld = gate();
    const result = await syncSpaceGroups(f.store.spaces, f.store.active, [],
        { isProjectionDeferredWindow: id => withheld.has(id) });
    assert.deepEqual(result.deferred, [], 'native split deferrals are a different mechanism');
    assert.deepEqual(f.store.spaces, membership);
    assert.deepEqual(f.store.durableLayout, baselineLedger, 'grouping does not bless or rewrite restoration history');
    assert.equal(f.effects.some(([op, arg]) => op === 'group' && arg.tabIds.includes(added.id)), !held);
    assert.equal(added.groupId >= 0, !held);
    assert(!withheld.has(20));
    assert(f.tabs.find(t => t.id === 201).groupId >= 0, 'other windows still project');
    if (held) {
        const targetWrites = f.effects.filter(([op, arg]) =>
            op === 'group' && (arg.createProperties?.windowId === target || targetGroupIds.has(arg.groupId) || arg.tabIds.some(id => targetIds.has(id))) ||
            op === 'move' && [].concat(arg).some(id => targetIds.has(id)) ||
            ['groupMove', 'groupUpdate'].includes(op) && targetGroupIds.has(arg));
        assert.deepEqual(targetWrites, [], 'a withheld window receives no native grouping, ordering or metadata write');
        assert.deepEqual(originals.map(t => t.groupId), [61, 61, 61, 61, 61, 62, 62]);
        assert(!Object.keys(f.session.spaceGroupProjection).some(key => key.endsWith(':' + target)));
    }
});

test('a live projection ticket cannot be inserted as another durable restore choice', () => {
    const slots = signature([tab(1, 0, 'anchor', -1), tab(2, 1, 'shared', -1)]);
    const history = (id, spaceId, epoch) => ({ id, signature: copy(slots), placements: [{ index: 1, spaceId,
        bookmarkFolderId: spaceId + '-root', order: 0 }], binding: { epoch, windowId: 30, tabIds: [701, 702] }, overrides: [] });
    const old = history('old', 'home', oldEpoch), hypothetical = history('ticket', 'work', newEpoch);
    const live = [{ id: 40, signature: slots }];
    assert.deepEqual(layoutEvidence([old], live).map(r => r.status), ['ready']);
    assert.deepEqual(layoutEvidence([old, hypothetical], live).map(r => r.status), ['ambiguous', 'ambiguous']);
});
