import test from 'node:test';
import assert from 'node:assert/strict';
import { runGuardedAutoArchiveAlarm, runObservedAutoArchiveScenario } from '../../scripts/packaged-observed-auto-archive-scenario.mjs';

function adapter(regression) {
    const state = {}, labels = [], controls = [], previousVisit = {};
    let now = 3_000_000, interval = 0;
    const read = () => ({ ...structuredClone(state), observedAt: now });
    return { labels, controls, setup() {
        for (const name of ['grace', 'recent', 'first-control', 'second-control'])
            state[name] = { live: true, active: false, archiveCount: 0, stamp: null, native: now };
        return { createdAt: now };
    }, observe: read, waitUntil(when) { assert(when >= now); now = when; }, setInterval(minutes) { interval = minutes; },
    seedControl(name, stamp) { assert(name.endsWith('-control')); state[name].stamp = stamp; controls.push(name); },
    quickVisit(name) {
        previousVisit[name] = { stamp: state[name].stamp, native: state[name].native };
        now += 250; state[name].native = now;
        if (regression !== 'ignores-visit') state[name].stamp = now;
        return { nativeAt: now, recordedAt: state[name].stamp };
    }, sweep(positives, ready = () => true) {
        now += 2_000;
        for (const [name, row] of Object.entries(state)) {
            if (!row.live) continue;
            const idleMinutes = regression === 'ignores-interval' ? 1 : interval;
            // The public activation and stored activity are real, but the archival
            // decision erroneously uses a snapshot from before that latest visit.
            const clock = regression === 'stale-visit-snapshot' ? previousVisit[name] || row : row;
            if (row.stamp === null && regression !== 'archives-unknown') row.stamp = now;
            else if (clock.stamp === null || now - Math.max(clock.stamp, clock.native) > idleMinutes * 60_000) {
                row.live = false; row.archiveCount++;
                if (regression === 'duplicates' && name === 'grace') row.archiveCount++;
            }
        }
        assert(positives.every(name => !state[name].live), 'stage requires a positive native-close control');
        if (regression === 'misses-baseline') state.grace.stamp = null;
        assert(ready(state), 'stage requires its stated readiness evidence');
        return read();
    }, record(label) { labels.push(label); }};
}

test('hosted acceptance requires first-observation, longer interval, and quick visit evidence', async () => {
    const api = adapter();
    await runObservedAutoArchiveScenario(api);
    assert.deepEqual(api.labels, ['first-observation', 'longer-interval', 'overdue-before-visit', 'elapsed-after-change-and-quick-visit']);
    assert.deepEqual(api.controls, ['first-control', 'second-control']);
});
for (const regression of ['archives-unknown', 'misses-baseline', 'ignores-interval', 'ignores-visit', 'duplicates'])
    test('hosted observation gate rejects ' + regression, () => assert.rejects(runObservedAutoArchiveScenario(adapter(regression))));

test('fresh recorded and native activity is necessary for the final keep, not incidental', () =>
    assert.rejects(runObservedAutoArchiveScenario(adapter('stale-visit-snapshot')),
        /briefly visited tab must remain inactive and unarchived/));

function alarmApi(mode) {
    const url = 'http://127.0.0.1:1234/positive', name = 'autoArchiveTabsAlarm', id = 123;
    const targets = [{ id, url, name: 'aged-control' }];
    let now = 100_000, registration;
    const event = () => {
        const listeners = new Set();
        return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
            emit: data => { for (const fn of [...listeners]) fn(data); }, get size() { return listeners.size; } };
    };
    const alarms = { onAlarm: event(), async create(name, info) { registration = { name, scheduledTime: info.when }; },
        async get() { return mode === 'reschedule' ? { ...registration, periodInMinutes: 1 } : registration; } };
    const tabs = { onRemoved: event(), async get(tabId) {
        assert.equal(tabId, id);
        return { url, active: mode === 'wrong-tab-state' };
    } };
    return { name, id, alarms, tabs, run: () => runGuardedAutoArchiveAlarm({ name, targets }, { alarms, tabs }, () => now),
        get registration() { return registration; }, set now(value) { now = value; },
        drained() { assert.equal(alarms.onAlarm.size + tabs.onRemoved.size, 0); } };
}
const dispatchReady = () => new Promise(resolve => setImmediate(resolve));

test('exact positive tab and read-back one-shot must precede the matching native alarm event', async () => {
    const api = alarmApi();
    const result = api.run();
    await dispatchReady();
    api.alarms.onAlarm.emit({ ...api.registration, name: 'an-unrelated-alarm' });
    api.tabs.onRemoved.emit(api.id + 1);
    api.now = api.registration.scheduledTime + 10;
    api.alarms.onAlarm.emit(api.registration);
    assert.deepEqual(await result, { scheduledTime: 102_000, observedTime: 102_010 });
    api.drained();
});

for (const [mode, expected] of [
    ['wrong-tab-state', /not exact and inactive/], ['reschedule', /verify the one-shot alarm registration/]
]) test('the alarm gate rejects ' + mode, async () => {
    const api = alarmApi(mode);
    await assert.rejects(api.run(), expected);
    api.drained();
});

for (const [mode, emit, expected] of [
    ['already closed positive', api => api.tabs.onRemoved.emit(api.id), /closed before the one-shot alarm/],
    ['conflicting repeating alarm', api => api.alarms.onAlarm.emit({ ...api.registration, periodInMinutes: 1 }), /conflicting or early/i],
    ['premature exact event', api => api.alarms.onAlarm.emit(api.registration), /conflicting or early/i],
    ['wrong scheduled time', api => {
        api.now = api.registration.scheduledTime;
        api.alarms.onAlarm.emit({ ...api.registration, scheduledTime: api.registration.scheduledTime - 100 });
    }, /conflicting or early/i]
]) test('the alarm gate rejects ' + mode, async () => {
    const api = alarmApi();
    const rejected = assert.rejects(api.run(), expected);
    await dispatchReady();
    emit(api);
    await rejected;
    api.drained();
});
