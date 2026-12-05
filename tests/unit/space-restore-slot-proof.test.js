import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdLegacyDuplicateAfterClose, matchRestoreRecord, retainLegacyDuplicateCloseHolds } from '../../space-restore.js';

const F = 'https://same.example.invalid/', X = 'https://anchor.example.invalid/', Y = 'https://distinct.example.invalid/';
const setup = 'chrome://setup/';
const pending = (tabIndex, url = F, windowKey = 'a') => ({ tabId: 10 + tabIndex, url, windowKey, tabIndex,
    spaceId: 'blue', section: 'temporaryTabs', order: 0, nameOverride: { title: 'Only the historical slot' } });
const historical = (urls, key = 'a') => ({ key, tabs: urls.map((url, index) => ({index, url, pinned: false})) });
const live = (urls, windowId = 11) => urls.map((url, index) => ({ id: windowId * 10 + index, index, windowId, url, pinned: false }));
const match = (queue, history, strip, index, bound = true) =>
    matchRestoreRecord(strip[index], queue, history, new Map(bound ? [[11, 'a']] : []), strip);

test('one pending alias cannot authenticate a surviving historical duplicate that compacted', () => {
    const history = [historical([F, F, X])], partial = live([F, X]);
    for (const pendingSlot of [0, 1]) {
        const queue = [pending(pendingSlot)];
        assert.equal(match(queue, history, partial, 0), -1);
        assert.equal(match(queue, history, live([F, X, setup]), 0), -1);
        assert.equal(match(queue, history, partial, 0, false), -1, 'a true window anchor cannot prove an ordinal');
        for (const urls of [[F, F, X], [F, F, X, setup]]) {
            const full = live(urls);
            assert.equal(match(queue, history, full, pendingSlot), 0, 'genuine complete restored strip retains indexed proof');
            assert.equal(match(queue, history, full, 1 - pendingSlot), -1);
        }
    }
});

test('a historically unique target can change native index with a trustworthy window anchor', () => {
    const history = [historical([Y, F, X])], current = live([F, X]);
    assert.equal(match([pending(1)], history, current, 0, false), 0);
    const literal = live([F, X, Y]);
    assert.equal(match([pending(1)], history, literal, 0), 0);
    assert.equal(match([pending(0)], history, current, 0), -1, 'the queue must name the historical occurrence');
});

test('malformed, incomplete, and current-only strips cannot assert saved alias identity', () => {
    const target = live([F, X]), history = historical([F, X]), queue = [pending(0)];
    const cases = [
        [], [historical([F, X], 'other')], [{...history, recoveryRole: 'current-only'}],
        [{...history, recoveryRole: 'unknown'}], [history, history], [{...history, tabs: [history.tabs[0], null]}],
        [{...history, tabs: [history.tabs[0], {...history.tabs[1], index: 0}]}],
        [historical([F, ''])], [{ ...history, tabs: [history.tabs[0], { ...history.tabs[1], pendingUrl: F }] }]
    ];
    for (const saved of cases) assert.equal(match(queue, saved, target, 0), -1);
    assert.equal(match(queue, [history], live([F, '']), 0), -1, 'unsettled empty native slot is not uniqueness proof');
    assert.equal(match(queue, [history], live([F, F, X]), 0), -1);
    assert.equal(matchRestoreRecord({ ...target[0], id: 9999 }, queue, [history], new Map([[11, 'a']]), target), -1);
});

test('exact individual-close evidence holds only that historical duplicate and survives identical refill', () => {
    const q = [pending(0), pending(1), pending(2, X), { ...pending(1, F, 'b'), tabId: 80 }];
    const history = [historical([F, F, X]), historical([F, Y], 'b')];
    const marker = 'legacyDuplicateCloseHold';
    assert.equal(holdLegacyDuplicateAfterClose(q, history, 'a', X), q, 'unrelated URL is not changed');
    assert.equal(holdLegacyDuplicateAfterClose(q, history, 'b', F), q, 'another window with a unique F is unaffected');
    assert.equal(holdLegacyDuplicateAfterClose(q, history, undefined, F), q, 'unknown window is not guessed');
    const marked = holdLegacyDuplicateAfterClose(q, history, 'a', F);
    assert.deepEqual(marked.map(row => row[marker]), [true, true, undefined, undefined]);
    assert.deepEqual(q.map(row => row[marker]), [undefined, undefined, undefined, undefined], 'original rows are not mutated');
    const full = live([F, F, X]);
    for (const value of [true, null, false, 'malformed']) {
        for (const index of [0, 1]) assert.equal(match([{ ...q[index], [marker]: value }], [history[0]], full, index), -1);
    }
    assert.equal(match([marked[2]], [history[0]], full, 2), 0, 'unrelated URL still restores normally');
});

test('stale session queue imports only negative close evidence on exact local historical identities', () => {
    const q = [pending(0), pending(1), pending(2, X), { ...pending(0), windowKey: 'b' },
        { ...pending(0), spaceId: 'red' }, { ...pending(0), section: 'spaceBookmarks' }];
    const local = [{ ...q[0], legacyDuplicateCloseHold: null, order: 25, urlFromLocal: 'never imported' }];
    assert.deepEqual(retainLegacyDuplicateCloseHolds(q, local), [{ ...q[0], legacyDuplicateCloseHold: true }, ...q.slice(1)]);
    assert.equal(retainLegacyDuplicateCloseHolds(q, []), q);
    assert.deepEqual(retainLegacyDuplicateCloseHolds(q, [{ ...local[0], tabId: 999 }]), q);
});

test('genuinely unique committed URL retains safe matching without optional legacy indices', () => {
    const indexed = historical([Y, F, X]), observed = live([F, X]);
    const withoutIndex = rows => rows.map(({index, ...row}) => row);
    for (const saved of [indexed, {...indexed, tabs: withoutIndex(indexed.tabs)}]) {
        for (const current of [observed, withoutIndex(observed)]) {
            for (const row of [pending(1), {...pending(1), tabIndex: undefined}]) {
                assert.equal(match([row], [saved], current, 0), 0);
                assert.equal(match([row], [saved], current, 0, false), 0, 'unique X can establish historical window');
                assert.equal(match([row], [saved, historical([Y], 'other')], current, 0), 0);
            }
        }
    }
    const held = withoutIndex(live([F])), saved = {...indexed, tabs: withoutIndex(indexed.tabs)};
    const rival = historical([F, Y], 'other');
    for (const other of [rival, {...rival, tabs: withoutIndex(rival.tabs)}]) {
        assert.equal(match([pending(1)], [saved,other], held, 0), -1, 'unpositioned plausible rival cannot be ruled out');
    }
    assert.equal(matchRestoreRecord(observed[0], [pending(1)], [indexed], new Map([[11,'a'],[12,'a']]), observed), -1,
        'contradictory prior scoped mappings cannot authenticate the caller');
    assert.equal(match([{...pending(1), tabIndex:undefined}], [historical([F,F,X])], withoutIndex(observed), 0), -1,
        'indexless legacy compatibility grants no ordinal to duplicates');
});

test('older unscoped and provisional current-only ordinary URL formats keep their legacy path', () => {
    const observed = live([F]);
    const plain = { spaceId:'blue', section:'temporaryTabs', url:F };
    assert.equal(match([plain], [], observed, 0), 0);
    const currentOnly = {...historical([F]), recoveryRole:'current-only'};
    assert.equal(match([{...plain, windowKey:'a'}], [currentOnly], observed, 0), 0);
    assert.equal(match([{...plain, windowKey:'a', nameOverride:'No provisional authority'}], [currentOnly], observed, 0), -1);
});

test('unpositioned rival can veto a full indexed duplicate strip without being a candidate', () => {
    const a=historical([F,F]), rows=[pending(1)], target=live([F,F]);
    for(const b of [historical([F,F],'b'),historical([Y,F,F],'b')]){
        const legacy={...b,tabs:b.tabs.map(({index,...row})=>row)};
        assert.equal(match(rows,[a,legacy],target,1,false),-1);
        assert.equal(match(rows,[a,legacy],target,1,true),-1);
    }
    assert.equal(match(rows,[a,{key:'b',tabs:[{url:Y},{url:X}]}],target,1,false),0);
});

test('unbound close veto is window/session-specific and only applies to unresolved duplicate histories', async () => {
    const {holdUnboundLegacyDuplicateAfterClose: hold}=await import('../../space-restore.js');
    const histories=[historical([F,F,X],'a'),historical([F,F,Y],'b'),historical([F],'unique')];
    const q=[pending(1),pending(1,F,'b'),pending(0,F,'unique'),pending(2,X)];
    const epoch='31353961-b8f1-44d8-b25e-c1306c99f218', marked=hold(q,histories,11,epoch,F,new Map());
    const current=[...live([F,F,X],11),...live([F,F,Y],22)];
    const check=(at,e=epoch,queue=marked)=>matchRestoreRecord(current[at],queue,histories,new Map(),current,{closeEpoch:e});
    assert.equal(check(1),-1);
    assert.equal(check(4),1,'independently anchored other window keeps its own same-URL row');
    assert.equal(check(2),3,'unrelated URL in observed window remains eligible');
    assert.equal(check(4,'new-session'),-1,'native window IDs cannot carry authority across cold restart');
    assert.equal(check(4,null),-1);
    assert.deepEqual(marked.slice(2),q.slice(2));
    assert.deepEqual(hold(q,histories,11,epoch,F,new Map([[22,'b']]))[1],q[1],'already bound rival is untouched');
    const {bindLegacyDuplicateCloseHolds:bind}=await import('../../space-restore.js');
    const proven=bind(marked,'a',11,epoch);
    assert.equal(proven[0].legacyDuplicateCloseHold,true);
    assert.deepEqual(proven[1],marked[1],'newly identified primary does not make a rival hold permanent');
    const twice=hold(marked,histories,22,epoch,F,new Map());
    assert.equal(check(4,epoch,twice),-1);
    assert.deepEqual(retainLegacyDuplicateCloseHolds(marked,twice)[0].legacyDuplicateCloseHold.windowIds,[11,22]);
    assert.equal(check(4,epoch,retainLegacyDuplicateCloseHolds(q,marked)),1,'canonical checkpoint retains narrow scope');
    for(const mark of [{epoch,windowIds:[]},{epoch,windowIds:[0]},true,false,null]){
        const fault=marked.map(r=>({...r,legacyDuplicateCloseHold:mark}));
        assert.equal(check(4,epoch,fault),-1);
    }
});
