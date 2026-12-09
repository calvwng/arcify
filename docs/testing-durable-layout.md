# Testing durable layouts

Run unit regressions with `npm run test:unit`. The durable-layout, explicit-Today,
diagnostic, transient-window and real-sidebar tests cover mapping ambiguity,
history preservation, current-incarnation ownership, stale asynchronous evidence,
partial startup, write/readback interruption and compatible fallback transitions.

## Packaged native restart fixture

Build the normal extension, install Puppeteer's test browser if needed, then run:

```sh
npm run build
npx puppeteer browsers install chrome
ARCIFY_EXPECT_BOUNDED_MAPPING=true ARCIFY_PACKAGED_LAYOUT_CASE=extra-startup node scripts/disposable-packaged-layout-restart.mjs
```

The fixture uses the unmodified production manifest/background, real runtime Move
receiver, native pins, synthetic localhost pages and real browser process restarts.
It always creates a fresh profile under the OS temporary directory and never
accepts an existing profile or attaches to a running browser. On Windows set the
environment variables using PowerShell. `ARCIFY_DISPOSABLE_BROWSER` optionally
selects an installed compatible Chromium executable; otherwise Puppeteer's browser
is used. Native New Tab aliases are checked for Chrome and Edge.

Available cases: `baseline`, `extra-startup`, `native-newtab`, `own-launcher`,
`interleaved`, `duplicate-mapping`, `partial-startup`, and `navigation`.
Set `ARCIFY_EXPECT_BOUNDED_MAPPING=true` to assert the expected positive or negative
result. Duplicate mappings and changed saved slots must remain unresolved.
The interleaved case removes its extra tab and verifies another full restart.
Partial startup verifies deferral before the missing native tabs arrive.

Some cases pause only the owned fixture worker at shutdown while modifying its
synthetic native tabs; this preserves a confirmed checkpoint for controlled
startup races. No production module is replaced or API stubbed in this fixture.

By default the script inventories `dist`, verifies the complete copied file set and
hashes, and records that input inventory in its fresh temporary directory. An
optional `ARCIFY_PACKAGED_LAYOUT_RECEIPT` can name an external JSON manifest with
`commit` and `artifacts.forward.inventory` entries containing `path` and `sha256`.
`ARCIFY_TEST_SOURCE_REVISION` labels locally inventoried builds. Outputs are
synthetic receipts and owned-process exit results in the temporary directory;
do not commit generated profiles, logs or receipts.

## Source-module fixture

`node scripts/disposable-layout-restart.mjs` uses actual source modules in a small
MV3 fixture. `ARCIFY_LAYOUT_FIXTURE_CASE` selects `baseline`, `pinned-import`,
`pending-grouping`, or `fresh-choice`. This is useful for controlled legacy history
and query-arrival cases, but is distinct from testing the packaged background.
It uses the same browser override and fresh OS-temporary-profile boundary.

Neither fixture establishes behavior for a particular user's history, Helium, or
real Spotlight integration. Preserve those limitations when reporting results.

## Paired extension reload transition

`node scripts/disposable-paired-layout-transition.mjs /path/to/spotlight/dist`
copies the current Arcify package and the supplied exact Spotlight package into
a fresh temporary directory. Set `ARCIFY_DISPOSABLE_BROWSER` as above. It creates
synthetic windows before pairing, uses the real options UIs and Move receiver,
then reloads each extension after detaching its observed worker debugger.
Assertions require repeated same-browser ownership witness equality, complete
cross-window order preservation and normal grouping
of recreated ordinary companion pages. It also disconnects through the real
options UI and requires ordinary New Tab creation into an empty Space from a
stable foreground page. An optional second path selects a prior Arcify package
for a failing-before comparison. Outputs contain only synthetic fixture
state and must not be committed. Its owned browser closes in `finally`, reporting
exit status. It never attaches to an existing browser or uses a user profile.
This causal reproduction complements, but does not replace, the complete hosted
paired Chrome acceptance matrix or manual Helium verification.

## Passive paired Chrome observation: seven-slot fixture

In the ordinary full paired smoke only, `report.json.firstLayoutTransition`
records at most one observation of the known localhost fixture. It begins after
two real bookmark opens have bound the distinct duplicate pin identities. Its
old record must also contain all five expected placed fixture URLs; an earlier
similarly sized record is not a match. The observer uses the already-open Arcify
Settings document, is reinstalled around existing Arcify reloads, and stops
after the group-sync-on Today Move case or on failure. It neither performs a
browser action nor changes a product, fixture, or pass/fail assertion.

- `observed`: the Settings page received the same storage change's old and new
  layout values for the transition from an ordinary record to a context subset.
  Evidence about the saved pin prefix uses only snapshot and stamp values that
  were actually included in that write. A matching ledger digest is not full
  semantic validation. Native inventory and the local continuity receipt are
  separate, later reads; neither proves worker receipt or a restore decision.
- `bracketed-only`: reads of the same salted fixture geometry straddling the
  existing extension reload show ordinary then subset at an advancing revision.
  Only the before/after inventories and whether their binding epochs agree are
  reported. Neither the transition event nor its stamp or validated ledger seal
  was observed. The comparison keys are discarded.
- `not-observed` / `unavailable`: no conclusion. Options documents can disappear
  on reload, storage events may omit unchanged values, and sampling is bounded.
  `receiptCaseIndex` is the active case when evidence reached the harness, not a
  claim that this case caused the change.

The report adds only fixed status words, booleans, and aggregate counts. An
extra localhost page or Arcify extension tab is **not** proof of a disposable
helper. A tab-creation notification seen in Settings is **not** proof the
worker accepted it. Ordinary, long-lived, and unknown pages remain untouched.
This diagnostic does not authorize discarding a history, assigning Spaces,
or retrying a failed test until it passes.
