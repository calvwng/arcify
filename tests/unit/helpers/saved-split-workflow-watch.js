import assert from 'node:assert/strict';

// Exact inverse of just the reviewed additive Split UI watch paths. The
// original event and job receipts remain unchanged and still reject any other
// trigger/security/job drift.
export const savedSplitWatchPaths = Object.freeze([
    'split-pin-*-ui.js',
    'split-focus-confirmation-ui.js',
    'split-active-indicator.js',
    'tests/unit/split-pin-*-ui.test.js',
    'tests/unit/split-focus-confirmation-ui.test.js',
    'tests/unit/split-active-indicator.test.js',
    'docs/saved-split-views.md'
]);
const line = value => "      - '" + value + "'\n";
const preceding = line('native-split-safety.js');
export function originalSavedSplitWatchBytes(text) {
    const paths = text.indexOf('    paths:\n'), jobs = text.indexOf('jobs:');
    assert(paths >= 0 && jobs > paths, 'The reviewed trigger paths belong to the workflow header.');
    for (const value of savedSplitWatchPaths) {
        const added = line(value);
        assert.equal(text.split(added).length - 1, 1, 'Exactly one reviewed saved-Split watch path: ' + value);
        assert(text.indexOf(added) > paths && text.indexOf(added) < jobs,
            'Saved-Split watch paths belong only to the trigger header.');
    }
    const block = savedSplitWatchPaths.map(line).join('');
    assert(text.includes(preceding + block), 'Saved-Split watch paths retain exact reviewed order and insertion point.');
    return text.replace(preceding + block, preceding);
}
