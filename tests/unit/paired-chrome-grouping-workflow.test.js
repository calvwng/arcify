import test from 'node:test';
import assert from 'node:assert/strict';
import { readSourceText } from '../source-text.js';

const workflow = readSourceText(new URL('../../.github/workflows/grouping-receipt-diagnostic.yml', import.meta.url));
const ordinary = readSourceText(new URL('../../.github/workflows/paired-extension-smoke.yml', import.meta.url));
const section = (from, to) => {
    const start = workflow.indexOf(from), end = workflow.indexOf(to, start + from.length);
    assert(start >= 0 && end > start);
    return workflow.slice(start, end);
};
const pin = 'c3e4e4d374136e608d447716c0321b32b2aa8cfb';

test('grouping diagnostic is a single manual-only own-fork workflow with read-only checkout, never a normal gate', () => {
    const trigger = section('on:\n', '\npermissions:');
    assert.deepEqual([...trigger.matchAll(/^  (\w+):/gm)].map(x => x[1]), ['workflow_dispatch']);
    assert.deepEqual([...trigger.matchAll(/^      (\w+):/gm)].map(x => x[1]), ['expected_workflow_head', 'expected_arcify_head', 'expected_diagnostic_build_sha256']);
    assert.equal((trigger.match(/required: true/g) || []).length, 3);
    assert.doesNotMatch(trigger, /default:|pull_request|push:|schedule:|workflow_run:|repository_dispatch:/);
    assert.match(workflow, /^permissions:\n  contents: read\n\njobs:\n  grouping-receipt-diagnostic:/m);
    assert.deepEqual([...workflow.slice(workflow.indexOf('jobs:')).matchAll(/^  ([a-z-]+):/gm)].map(x => x[1]), ['grouping-receipt-diagnostic']);
    assert.match(workflow, /if: github\.event_name == 'workflow_dispatch' && github\.repository == 'calvwng\/arcify' && github\.ref == 'refs\/heads\/main'/);
    assert.equal((workflow.match(/persist-credentials: false/g) || []).length, 2);
    assert.match(workflow, /repository: calvwng\/arcify\n          ref: f3575d45633d95880810263c9d6f098e6c9e4a52\n          persist-credentials: false\n          path: arcify/);
    assert.match(workflow, /REVIEWED_DIAGNOSTIC_HEAD: f3575d45633d95880810263c9d6f098e6c9e4a52/);
    assert.match(workflow, /REVIEWED_DIAGNOSTIC_BUILD_SHA256: 5183cb58d6535694a301be83fe084312759f9c0d275d38fd9ebc7015ef92994b/);
    assert.match(workflow, new RegExp('repository: calvwng/arcify-spotlight\\n          ref: ' + pin));
    assert.doesNotMatch(workflow, /continue-on-error:|secrets\.|permissions:\n\s+\w+: write|pull_request_target|actions: write|id-token: write|curl |gh auth|no-sandbox|disable-web-security/);
    assert.doesNotMatch(ordinary, /grouping-receipt-diagnostic|ARCIFY_GROUPING_RECEIPT_DIAGNOSTIC/);
});

test('exact reviewed workflow, source and package inputs are distinct and fail closed before checkout', () => {
    const pre = section('- name: Require exact reviewed workflow', '- name: Check out exact independently reviewed Arcify');
    assert.match(workflow, /ARCIFY_WORKFLOW_HEAD: \$\{\{ inputs\.expected_workflow_head \}\}/);
    assert.match(workflow, /ARCIFY_TEST_HEAD: \$\{\{ inputs\.expected_arcify_head \}\}/);
    assert.match(workflow, /ARCIFY_GROUPING_RECEIPT_BUILD_SHA256: \$\{\{ inputs\.expected_diagnostic_build_sha256 \}\}/);
    assert.doesNotMatch(pre, /\$\{\{/,'Use environment variables rather than shell interpolation of inputs.');
    for (const exact of [
        'set -euo pipefail', 'test "$GITHUB_EVENT_NAME" = workflow_dispatch', 'test "$GITHUB_REPOSITORY" = calvwng/arcify',
        'test "$GITHUB_REF" = refs/heads/main', '[[ "$ARCIFY_WORKFLOW_HEAD" =~ ^[0-9a-f]{40}$ ]]',
        '[[ "$ARCIFY_TEST_HEAD" =~ ^[0-9a-f]{40}$ ]]', '[[ "$ARCIFY_GROUPING_RECEIPT_BUILD_SHA256" =~ ^[0-9a-f]{64}$ ]]',
        'test "$ARCIFY_TEST_HEAD" = "$REVIEWED_DIAGNOSTIC_HEAD"',
        'test "$ARCIFY_GROUPING_RECEIPT_BUILD_SHA256" = "$REVIEWED_DIAGNOSTIC_BUILD_SHA256"',
        'test "$GITHUB_SHA" = "$ARCIFY_WORKFLOW_HEAD"', 'test "$GITHUB_WORKFLOW_SHA" = "$ARCIFY_WORKFLOW_HEAD"',
        'test "$GITHUB_WORKFLOW_REF" = "calvwng/arcify/.github/workflows/grouping-receipt-diagnostic.yml@refs/heads/main"'
    ]) assert(pre.includes(exact), exact);
    assert.doesNotMatch(pre, /git |npm |node |xvfb-run/);
});

test('exact source checkout provenance is verified before dependencies or browser, and is not conflated with workflow SHA', () => {
    const pre = section('- name: Require exact reviewed source', '- name: Install locked dependencies');
    assert.doesNotMatch(pre, /\$\{\{/);
    for (const exact of [
        'set -euo pipefail', 'expected-workflow=%s', 'expected-arcify=%s', 'expected-diagnostic-package=%s',
        'test "$(git -C arcify rev-parse HEAD)" = "$ARCIFY_TEST_HEAD"',
        'test "$(git -C arcify-spotlight rev-parse HEAD)" = "$ARCIFY_SPOTLIGHT_HEAD"',
        'test -f arcify/scripts/paired-chrome-grouping-receipt.mjs',
        'git -C "$repo" ls-tree -r --full-tree HEAD', 'arcify-source-sha256.txt',
        'paired-chrome-little-arc-provenance.mjs record arcify-spotlight "$evidence"'
    ]) assert(pre.includes(exact), exact);
    assert.match(workflow, /PUPPETEER_SKIP_DOWNLOAD: 'true'/);
    assert.match(workflow, /npm ci --prefix arcify\/scripts\/paired-chrome-runtime/);
    assert.match(workflow, /npm test --prefix arcify\/scripts\/paired-chrome-runtime/);
});

test('build proof stays distinct, checks supplied receipt and never weakens the original full browser plan', () => {
    const build = section('- name: Build ordinary and isolated diagnostic packages', '- name: Exercise the original full plan');
    assert.match(workflow, /ARCIFY_PAIRED_RUN_MODE: full/);
    assert.match(build, /npm run build --prefix arcify 2>&1/);
    assert.match(build, /ARCIFY_GROUPING_RECEIPT_DIAGNOSTIC=true npm run build --prefix arcify 2>&1/);
    assert.match(build, /cmp "\$evidence\/arcify-default-before\.txt" "\$evidence\/arcify-default-after\.txt"/);
    assert.match(build, /grep -R -F --include='\*\.js' '__arcifyGroupingDecisionReceiptV1' arcify\/dist; then[\s\S]*?exit 1\n          else\n            test "\$\?" -eq 1/);
    assert.match(build, /sha256sum --check "\$evidence\/arcify-source-sha256\.txt"/);
    assert.match(build, /paired-chrome-little-arc-provenance\.mjs verify arcify-spotlight "\$evidence"/);
    assert.match(build, /const receipt = await groupingDiagnosticBuildReceipt\('\.\/arcify\/dist-grouping-receipt-diagnostic'\);\n          console\.log\(JSON\.stringify\(receipt, null, 2\)\);\n          assert\.equal\(receipt\.sha256, process\.env\.ARCIFY_GROUPING_RECEIPT_BUILD_SHA256\)/);
    assert.doesNotMatch(build, /GITHUB_ENV|ARCIFY_GROUPING_RECEIPT_BUILD_SHA256\s*=|\|\| true/);
    const run = section('- name: Exercise the original full plan', '- name: Upload diagnostic');
    assert.match(run, /ARCIFY_GROUPING_RECEIPT_DIAGNOSTIC: 'true'/);
    assert.match(run, /set -o pipefail\n          xvfb-run --auto-servernum npm run test:paired-chrome -- \.\.\/arcify-spotlight 2>&1 \| tee test-results\/paired-chrome-grouping-receipt-diagnostic\/runner\.log/);
    assert.equal((workflow.match(/xvfb-run/g) || []).length, 1);
    assert.doesNotMatch(run, /retry|\|\| true|ARCIFY_PAIRED_RUN_MODE:/);
    assert.match(workflow, /if: always\(\)\n        uses: actions\/upload-artifact@v4/);
    assert.match(workflow, /name: paired-chrome-grouping-receipt-diagnostic-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
    assert.match(workflow, /path: arcify\/test-results\/paired-chrome-grouping-receipt-diagnostic\//);
});
