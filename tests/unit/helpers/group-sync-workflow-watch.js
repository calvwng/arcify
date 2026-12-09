import assert from 'node:assert/strict';

// Exact inverse for the two reviewed Group Sync watch paths only.
export const groupSyncWatchPaths=['group-sync-options.js','tests/unit/group-sync-options.test.js'];
export function originalGroupSyncWatchBytes(text){
    const prefix="      - 'scripts/paired-chrome-space-theme.mjs'\n",paths=text.indexOf('    paths:\n'),jobs=text.indexOf('jobs:');
    const block=groupSyncWatchPaths.map(path=>"      - '"+path+"'\n").join('');
    for(const path of groupSyncWatchPaths){
        const line="      - '"+path+"'\n";
        assert.equal(text.split(line).length-1,1,'Exactly one reviewed Group Sync watch path: '+path);
        assert(text.indexOf(line)>paths&&text.indexOf(line)<jobs,'Group Sync watch belongs only to the trigger header.');
    }
    assert(text.includes(prefix+block),'Group Sync watch block retains its reviewed order and insertion point.');
    return text.replace(prefix+block,prefix);
}
