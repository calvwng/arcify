# Read a Today group-projection artifact without rerunning Chrome

When a full paired-Chrome job stops at the first sync-on Today creation, look at that job’s own receipt before spending time on another run. This tool is offline. It doesn’t start a browser, read a live profile, or modify a receipt, extension or repository.

1. From that exact GitHub Actions run, obtain the **full paired-chrome** artifact ZIP and its published SHA-256 digest (not the scoped move, archive or early-observer artifact).
2. With Python 3.10+ available, run:

   ```sh
   python scripts/inspect-paired-window-binding.py /path/to/full-artifact.zip --sha256 EXPECTED_64_CHARACTER_HASH
   ```

   Supply the hash from the authenticated listing, not a hash freshly calculated from an untrusted download. A mismatch, unsupported capture, unconfirmed row, or malformed required record produces an `indeterminate` category and exit code 2, **not** zero mappings. Exit code 0 means the reader produced counts, not that the browser run passed.
3. Read `fullRunnerStatus` separately from the `syncOff` and `syncOn` checkpoint outcomes. These report the observed end states of **browser-api-standalone-top**, not every Today or projection operation.

## What its output means

- `oneAdditionalRecordedIdInStoredPairedAndVisibleToday` checks that all original native IDs remain and exactly one additional native ID appears in the same ordinary synthetic window. The final stored/paired/visible Today rows have to agree, including the paired tab’s window, URL, and Space. It does not establish a continuous tab incarnation.
- `nativeGroupedCount` counts tabs whose recorded group ID has a matching native group in that window. `projectionMappingCount` counts the extension’s persisted Space-to-group mappings for that window. Seven tabs can remain visibly grouped even if every persisted mapping has gone. Neither number proves current restore ownership.
- `boundOrdinaryCount` and `boundSubsetCountIncludingRetired` describe records pointing at this native window in the captured layout; `globalRetirementCount` counts the whole checkpoint, not only that window. `signatureMatchingSlotsAndPlacements` requires matching recorded tab IDs, order, native indices, URLs, and pinned states. A matching signature is not an active runtime witness, the proof of a historically intended Space, or permission to rewrite a group.
- Captures are separate, non-atomic observations. Runtime pending/provisional maps and the actual grouping decision are unavailable. Output omits raw IDs, names, URLs, tokens and exception strings. There is no repair mode.

## Reference observations (December 5)

| Full paired head | Sync-off entry: matching ordinary / target subsets / global retirements | Sync-on entry: native grouped / mappings | Sync-on first additional Today tab |
|---|---|---|---|
| [#101, `08c960a0`](https://github.com/calvwng/arcify/actions/runs/47573834473/artifacts/15955971035) | none / 37 / 6 | 7 / 0 | correct visible row; ungrouped |
| [#142, `f2d62ec9`](https://github.com/calvwng/arcify/actions/runs/47579716319/artifacts/15958495671) | none / 37 / 6 | 7 / 0 | correct visible row; ungrouped |
| [earlier #142, `97379467`](https://github.com/calvwng/arcify/actions/runs/47576094172/artifacts/15957130634) | 7 slots, 5 placements / 0 / 0 | 7 / 3 | grouped |
| [#148, `0bfc79b5`](https://github.com/calvwng/arcify/actions/runs/47580493908/artifacts/15958743576) | 7 slots, 5 placements / 0 / 0 | 7 / 3 | grouped |

The negative cases had 45 target subsets by the start of the sync-on case. The positive cases extended their ordinary signature to eight slots / six placements. This shows a pre-existing difference before the late failure. It does **not** establish why one run captured a full layout, or that a failing product can be cleared by rerunning a test.

An independent [one-shot bounded Chrome observer](https://github.com/calvwng/arcify/actions/runs/47582442729/job/145869775406) matched the seven-tab baseline at entry and after genuine native sidebar scrolling, saw an expanded ordinary match during Today selection, then exhausted its sample budget and lost its original document. That job stopped at an unchanged visible-folder geometry check (17/21 earlier cases passed). It did not reach the later menu/Move cases. [Sanitized receipt](https://github.com/calvwng/arcify/actions/runs/47582442729/artifacts/15959470438); no implied repair or retry.

Run synthetic regression tests with `python -m unittest discover -s tests/qa -p test_inspect_paired_window_binding.py`. No third-party package is required.
