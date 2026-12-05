// Browser-neutral scenario logic; the hosted adapter drives exact production UI and Chrome APIs.
import assert from 'node:assert/strict';

const keep = (row, name) => {
    assert(row?.live && !row.active && row.archiveCount === 0, name + ' must remain inactive and unarchived');
};
const archiveOnce = (row, name) => {
    assert(row && !row.live && row.archiveCount === 1, name + ' must close and leave exactly one recoverable row');
};
const minute = 60_000;

// Serialized into the real Options renderer by Puppeteer. Subscribe before
// arming; the worker's own alarm listener, package and clock are untouched.
export function runGuardedAutoArchiveAlarm({ name, targets }, platform = chrome, now = Date.now) {
    return new Promise((resolve, reject) => {
        const scheduledTime = now() + 2_000;
        let armed = false, finished = false;
        const finish = (error, receipt) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            platform.alarms.onAlarm.removeListener(onAlarm);
            platform.tabs.onRemoved.removeListener(onRemoved);
            if (error) reject(error); else resolve(receipt);
        };
        const onAlarm = alarm => {
            if (alarm.name !== name) return;
            const observedTime = now();
            if (!armed || alarm.scheduledTime !== scheduledTime || alarm.periodInMinutes != null || observedTime < scheduledTime)
                return finish(Error('Conflicting or early auto-archive alarm in the observation window'));
            finish(null, { scheduledTime, observedTime });
        };
        const onRemoved = id => {
            const target = targets.find(target => target.id === id);
            if (target && now() < scheduledTime)
                finish(Error('Positive control closed before the one-shot alarm was due: ' + target.name));
        };
        const timer = setTimeout(() => finish(Error('No precise one-shot alarm event despite real Chrome scheduling')), 40_000);
        platform.alarms.onAlarm.addListener(onAlarm);
        platform.tabs.onRemoved.addListener(onRemoved);
        (async () => {
            for (const target of targets) {
                const tab = await platform.tabs.get(target.id);
                if (tab.url !== target.url || tab.active) throw Error('Positive control not exact and inactive before arming: ' + target.name);
            }
            if (finished) return;
            await platform.alarms.create(name, { when: scheduledTime });
            const readback = await platform.alarms.get(name);
            if (readback?.scheduledTime !== scheduledTime || readback.periodInMinutes != null || now() >= scheduledTime)
                throw Error('Could not verify the one-shot alarm registration before it was due');
            armed = true;
        })().catch(error => finish(error));
    });
}

export async function runObservedAutoArchiveScenario(api) {
    const { createdAt } = await api.setup();
    const initial = await api.observe();
    for (const name of ['grace', 'recent', 'first-control', 'second-control']) keep(initial[name], name);
    assert.equal(initial.grace.stamp, null);
    await api.waitUntil(120_000 + createdAt + 2_000); // real clock; do not fake native lastAccessed
    await api.setInterval(1);
    await api.seedControl('first-control', createdAt);
    const first = await api.sweep(['first-control'], state => Number.isFinite(state.grace?.stamp));
    archiveOnce(first['first-control'], 'first positive control');
    for (const name of ['grace', 'recent', 'second-control']) keep(first[name], name);
    assert(first.grace.stamp > createdAt, 'unseen tab clock starts at the sweep, not at creation');
    await api.record('first-observation', first);

    assert(first.recent.stamp > createdAt, 'the visit candidate also needs a real prior clock');
    await api.waitUntil(Math.max(first.grace.stamp, first.recent.stamp) + minute + 2_000);
    await api.setInterval(2);
    await api.seedControl('second-control', createdAt);
    const longer = await api.sweep(['second-control']);
    archiveOnce(longer['second-control'], 'second positive control');
    for (const name of ['grace', 'recent']) keep(longer[name], name);
    for (const name of ['grace', 'recent']) {
        assert.equal(longer[name].stamp, first[name].stamp, 'settings changes cannot reset an established clock');
        assert(longer.observedAt - first[name].stamp > minute && longer.observedAt - first[name].stamp < 2 * minute,
            'each aged tab must be tested between the old and new interval boundaries');
    }
    await api.record('longer-interval', longer);

    await api.setInterval(1);
    const prior = await api.observe();
    for (const name of ['grace', 'recent']) {
        keep(prior[name], name + ' before the visit');
        assert.equal(prior[name].stamp, first[name].stamp, 'interval decrease must not refresh the clock');
        assert(prior.observedAt - prior[name].stamp > minute, name + ' must be overdue before the visit');
        assert(prior[name].native === null || (Number.isFinite(prior[name].native) && prior.observedAt - prior[name].native > minute),
            name + ' must not already be protected by prior native activity');
    }
    await api.record('overdue-before-visit', prior);
    const refreshed = await api.quickVisit('recent');
    assert(refreshed.recordedAt >= prior.observedAt && refreshed.nativeAt >= prior.observedAt,
        'the native and stored clocks must show a new visit after the overdue observation');
    const short = await api.sweep(['grace']);
    archiveOnce(short.grace, 'idle tab under restored interval');
    keep(short.recent, 'the briefly visited tab');
    assert(short.recent.stamp >= refreshed.recordedAt && short.recent.native >= refreshed.nativeAt
        && short.observedAt - refreshed.recordedAt < minute && short.observedAt - refreshed.nativeAt < minute);
    for (const name of ['first-control', 'second-control']) archiveOnce(short[name], name);
    await api.record('elapsed-after-change-and-quick-visit', short);
}
