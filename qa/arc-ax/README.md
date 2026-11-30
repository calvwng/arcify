# Arcify baseline-only accessibility diagnostic v2

This is a **fresh test-only reconstruction**, not the missing older probe. No product/workflow edits, permission changes, candidate execution, worker lifecycle manipulation or release actions are included in this patch.

## Why this check
Hosted run [46361602556](https://github.com/calvwng/arcify/actions/runs/46361602556), attempted actual native Side Panel, failed in the old test's row accessibility read, 124 ms after a post-click checkpoint. Its earlier CSS read was separate. The restarted worker and the product candidate were never reached. Exact test trace ZIP 15350437404 is pinned by SHA-256 below; the verified baseline package has 62 files. Local model replay shows the actual baseline renderer can reveal old rows while clearing, replace the row nodes, and hide the new nodes, even when the logical tab IDs remain unchanged. This is a possible explanation, not native proof or evidence about painted frames or speech.

## Reproduction requirements
Use only the already reviewed, unchanged materialization for corrected wrapper tree 1b0d43373be1632edb0a8e51662e53cbc4b7cc5a (published a13f8e204484fb5dd557f66e39edf56957278142). Check:
* driver e6274e339ac80e0f293e1114b22c5b600fda6700, tree d1721cc17b66c51feddbafccb9eb4f3249223bfb
* control 26b198c871c7fc1284cc61998360edcbc0c3984e, tree b05c9410e0ff6d258c021bc127e5b64c78256203
* original harness SHA-256 5e5c27c2d9a28a91f38950d5946b015334cd0afd1d17cc8b225ed34ac4b74e88
* original ZIP SHA-256 6a5335a08c429b0bea8e61772bc64006fe310ac8d402d5eb10f5bde626e251fd
* baseline pack digest f2c23866e444b71ea747cf56c186458202428bf57d83972fe4e5cf877070bf0e

From the directory containing these files, using an empty output path outside source checkouts:
1. `python3 verify-source-report.py ORIGINAL_ARTIFACT.zip` rechecks the original evidence.
2. `python3 make-driver.py EXACT_DRIVER_DIR NEW_PREVIEW.mjs`; `node --check NEW_PREVIEW.mjs`. Driver requires clean reviewed input, rewrites only test runner logic and points static/locked driver imports to that checkout. The generated preview contains absolute input paths, not portable bytes.
3. `ARC_AX_BASELINE=EXACT_BASELINE_DIR ARC_AX_LINKEDOM=LINKEDOM_ESM_INDEX node --test bracket.test.mjs dom-trace.test.mjs`: observation classifier, mocked protocol and synthetic source DOM replay. SVG/pseudo-generated decoration is counted separately from light DOM. Unexpected shadow/iframe/distributed ownership or missing IDs are inconclusive.
4. For a **separately authorized hosted** native observation only, provision the same reviewed runner and locked dependencies. Use `xvfb-run --auto-servernum node NEW_PREVIEW.mjs EXACT_BASELINE_DIR FRESH_OUTPUT`. Original hosted/sandbox/install checks remain; do not spoof those or substitute Chromium/Helium/EVOO. Script has no publish mechanism and cannot create a hosted run. It builds, installs and observes only the exact baseline. Any probe perturbation is part of the observation.

## Read the result
A genuine trusted click on “Show this pair under the pin” in the real SIDE_PANEL opens the observations. The prearmed in-panel observer records one exact trusted click, relevant marker/removal/replacement mutations, and animation-frame callbacks with monotonic timing. Each bracket compares both endpoints' selected Space, unique logical rows, direct host ownership, exact target/frame/loader/document identity, DOM backend nodes, light-tree incarnation IDs, CSS, a scoped mutation generation, full AX tree and targeted partial AX results, with three unrelated visible native controls. The first bracket precedes the legacy list/storage reads. Subsequent samples follow those reads and predetermined 160/350/700-ms offsets; actual start/end times are retained even when the probe itself takes longer. No polling for a green sample.

* Stable exposed: evidence about the exact measured instant(s), including a directly mapped hidden descendant or connected, exposed virtual AX child.
* Stable suppressed: applies only to that bracket. If it is late, do not apply it retrospectively to the original 124-ms interval. A later green observation does not erase an earlier red or unstable sample.
* Unstable, inactive projection, inconsistent AX views, missing positive control or inconclusive: do not call either product behavior verified. Inspect retained timeline, DOM/backend incarnations and original read boundary.
* An observation-only report with 5 samples is **not a passing acceptance test**. None of this establishes AT speech, every painted frame, worker restart, candidate behavior, or Helium.
