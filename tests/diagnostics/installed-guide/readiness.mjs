import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {findInstalledExtension} from '../../../scripts/paired-chrome-extensions.mjs';

// A reload can expose its old version or a disabled item. Only the expected
// enabled version may enter the independent replacement-worker check.
export function registeredForState(entries, expected, prior) {
    const matches = entries.filter(item => item.id === expected.id);
    if (matches.length === 0) return {state: 'absent', ready: null};
    const version = matches[0].version;
    if (version !== expected.version) {
        assert(prior && prior.id === expected.id && prior.path === expected.path
            && version === prior.version, 'Unexpected version or predecessor');
    }
    const item = findInstalledExtension(entries, {...expected, version});
    if (!item.enabled && !prior) throw Error('Installed extension is disabled outside a reload');
    if (version !== expected.version || !item.enabled) {
        return {state: version + (item.enabled ? ':old' : ':disabled'), ready: null};
    }
    return {state: version + ':enabled', ready: item};
}

// The expected document may be inactive. Drive the same readyState predicate
// from the host clock without activating the tab or relying on its paint loop.
export async function waitForGuideDocument(page, url, clock = {
    now: () => performance.now(), sleep
}) {
    const deadline = clock.now() + 30000;
    let reads = 0;
    while (clock.now() < deadline) {
        const sample = await page.evaluate(() => ({url: location.href, state: document.readyState}));
        reads++;
        assert.equal(sample.url, url, 'The exact Guide document changed');
        if (sample.state === 'complete' && clock.now() < deadline) return {reads, state: sample.state};
        assert(['loading','interactive','complete'].includes(sample.state));
        await clock.sleep(100);
    }
    throw Error('Exact Guide document did not reach complete in 30 seconds');
}
