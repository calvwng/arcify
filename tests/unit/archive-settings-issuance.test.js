import test from 'node:test';
import assert from 'node:assert/strict';
import { Utils } from '../../utils.js';

for (const [method, key, older, newer] of [
    ['setArchivingEnabled', 'autoArchiveEnabled', true, false],
    ['setArchiveTime', 'autoArchiveIdleMinutes', 60, 1440]
]) test(`sidebar ${key} submits its explicit edit without a stale preliminary read`, async t => {
    let release;
    const delayedRead = new Promise(resolve => { release = resolve; }), writes = [];
    const get = t.mock.method(Utils, 'getSettings', () => delayedRead);
    const previous = globalThis.chrome, saved = { [key]: newer, preserve: 'unrelated' };
    globalThis.chrome = { storage: { sync: { async set(patch) {
        writes.push(structuredClone(patch)); Object.assign(saved, patch);
    } } } };
    try {
        const first = Utils[method](older);
        // A later explicit edit in another page reaches the same sync adapter.
        // Releasing the earlier adapter read must not dispatch a stale write.
        await chrome.storage.sync.set({ [key]: newer });
        release({ [key]: newer }); await first;
        assert.deepEqual(writes, [{ [key]: older }, { [key]: newer }]);
        assert.deepEqual(saved, { [key]: newer, preserve: 'unrelated' });
        assert.equal(get.mock.callCount(), 0);
    } finally { release({}); globalThis.chrome = previous; }
});
