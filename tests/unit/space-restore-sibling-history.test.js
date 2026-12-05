import test from 'node:test';
import assert from 'node:assert/strict';
import {keepRestoreEvidenceWindows, matchRestoreRecord} from '../../space-restore.js';
import {layoutEvidence} from '../../durable-today-layout.js';

const F = 'https://fixture.test/duplicate', X = 'https://fixture.test/sibling-anchor';
const Y = 'https://fixture.test/unrelated', U = 'https://fixture.test/unique';
const strip = urls => urls.map((url, index) => ({url, index, pinned: false}));
const historical = (key, urls, extra = {}) => ({key, tabs: strip(urls), ...extra});
const live = (id, urls) => strip(urls).map(slot => ({...slot, id: id * 100 + slot.index, windowId: id, incognito: false}));
const short = historical('short', [F, F]);
const queue = [0, 1].map(tabIndex => ({ windowKey: 'short', url: F, tabIndex, section: 'temporaryTabs', nameOverride: 'Historical' }));
const options = {candidateKeys: new Set(['short'])};

for (const [placement, sibling] of [['first', [X,F,F]], ['middle',[F,X,F]], ['last',[F,F,X]]]) {
    test(`A missing ${placement} native row may compact; only a distinct full anchored sibling clears the legacy veto`, () => {
        const histories = [short, historical('sibling', sibling)];
        const observed = live(20, [F,F]), actual = live(10, [F,F]), recovered = live(20, sibling);
        for (const originalOrder of [observed, [...observed].reverse()]) {
            const keys = new Map();
            assert.equal(matchRestoreRecord(originalOrder[0], queue, histories, keys, originalOrder, options), -1);
            assert.equal(keys.size, 0);
        }
        assert.equal(matchRestoreRecord(observed[0], queue, histories, new Map([[20,'short']]), observed, options), -1,
            'Recheck before applying any more historical rows to an existing association');
        const blank = recovered.map(t => t.url === X ? {...t, url: undefined, pendingUrl: X} : t);
        assert.equal(matchRestoreRecord(actual[0], queue, histories, new Map(), [...actual, ...blank], options), -1);
        const duplicatePending = live(30, [Y]).map(t => ({...t, pendingUrl: X}));
        assert.equal(matchRestoreRecord(actual[0], queue, histories, new Map(), [...actual, ...recovered, ...duplicatePending], options), -1);
        const confirmed = new Map();
        assert.equal(matchRestoreRecord(actual[0], queue, histories, confirmed, [...recovered, ...actual].reverse(), options), 0);
        assert.deepEqual([...confirmed], [[10,'short']], 'Negative history can never claim the sibling window');
        assert.equal(matchRestoreRecord(recovered.find(t=>t.url===F), queue, histories, new Map(), recovered, options), -1);
    });
}

test('A competing anchor cannot borrow or displace an already established historical association', () => {
    const suspected = live(10,[F,F]), matching = live(20,[F,F,X]);
    const histories = [short,historical('sibling',[F,F,X]),historical('known',[Y])];
    const native = [...suspected,...matching,...live(30,[Y])];
    for (const initial of [[[20,'known']], [[30,'sibling']], [[20,'sibling'],[30,'sibling']]]) {
        const keys = new Map(initial);
        assert.equal(matchRestoreRecord(suspected[0],queue,histories,keys,native,options),-1);
        assert.deepEqual([...keys],initial);
    }
    const alreadyMatching = new Map([[20,'sibling']]);
    assert.equal(matchRestoreRecord(suspected[0],queue,histories,alreadyMatching,native,options),0);
    assert.deepEqual([...alreadyMatching],[[20,'sibling'],[10,'short']]);
});

test('Unrelated, incompatible and current-only histories do not block proven ordinary legacy restores', () => {
    const original = live(10, [F,F]);
    for (const rival of [
        historical('replaced', [F,X]),
        historical('unrelated', [Y,Y]),
        historical('current-only',[F,F,X],{recoveryRole:'current-only'}),
        {...historical('different-pin',[F,F,X]), tabs: strip([F,F,X]).map((r,i) => ({ ...r, pinned: i===1 }))}
    ]) {
        const keys = new Map();
        assert.equal(matchRestoreRecord(original[1], queue, [rival,short], keys, original, options), 1);
        assert.deepEqual([...keys], [[10,'short']]);
    }
    const q = [{...queue[0], url: U}], here = live(10,[U]), saved = [historical('short',[U]),historical('missing',[F,F,X])];
    assert.equal(matchRestoreRecord(here[0],q,saved,new Map(),here,options),0);
    assert.equal(matchRestoreRecord(here[0],[{...q[0],windowKey:undefined}],[],new Map(),here),0, 'Old unscoped unique-URL compatibility');
});

test('Retain only relevant historical blockers; never freeze a known window or grant current-only authority', () => {
    const shadow = historical('sibling',[X,F,F]), unrelated = historical('unrelated',[Y]), current = historical('current',[F],{recoveryRole:'current-only'});
    const histories = [short, shadow, unrelated, current];
    assert.deepEqual(keepRestoreEvidenceWindows(histories,queue),[short, shadow]);
    assert.deepEqual(keepRestoreEvidenceWindows(histories,queue,[],['sibling']),[short], 'A known live key may recapture instead of retaining a stale shadow');
    assert.deepEqual(keepRestoreEvidenceWindows(histories,[],['current']),[current]);
    assert.deepEqual(keepRestoreEvidenceWindows(histories,[]),[]);
    const malformed=[null,{key:'gone',tabs:null},{key:'bad-row',tabs:[null]}];
    assert.deepEqual(keepRestoreEvidenceWindows([...histories,...malformed],queue),[short,shadow]);
    const clear=live(10,[F,F]);
    assert.equal(matchRestoreRecord(clear[0],queue,[short,...malformed],new Map(),clear,options),0);
});

test('Native Setup cannot supply missing historical identity, while unchanged exact one-history Setup still restores', () => {
    const ordinary = live(10,[F,F,'chrome://setup/']);
    const sibling = historical('sibling',[F,X,F]);
    assert.equal(matchRestoreRecord(ordinary[0],queue,[short,sibling],new Map(),ordinary,options),-1);
    assert.equal(matchRestoreRecord(ordinary[0],queue,[short],new Map(),ordinary,options),0);
});

test('Durable mapping also keeps partial competing history pending without poisoning a different unique cohort', () => {
    const small = {id:'small',signature:strip([F,F])};
    for (const shape of [[X,F,F],[F,X,F],[F,F,X]]) {
        const larger = {id:'larger',signature:strip(shape)};
        for (const present of [[F,F], [F,F,Y]]) {
            const observed = {id:10,signature:strip(present)};
            const statuses = layoutEvidence([small,larger],[observed]);
            assert.equal(statuses[0].status,'ambiguous');
            assert.notEqual(statuses[1].status,'ready');
        }
        const exactUnique = {id:'unique',signature:strip([U])}, witness = {id:11,signature:strip([U])};
        assert.equal(layoutEvidence([larger,small,exactUnique],[witness]).at(-1).status,'ready');
        assert.equal(layoutEvidence([small,larger],[{id:10,signature:small.signature},{id:20,signature:larger.signature}])[0].status,'ambiguous');
        assert.equal(layoutEvidence([small,larger],[{id:10,signature:small.signature}],[{cohortId:'larger'}])[0].status,'ready', 'Retirement remains separate negative authority in apply guards');
        assert.equal(layoutEvidence([{...larger,blockedBy:['small']},small],[{id:10,signature:small.signature}])[1].status,'ready', 'Known lineage does not invent a competing window');
    }
});
