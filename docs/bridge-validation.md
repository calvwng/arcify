# Bridge validation record

## Reading a paired run

Read the [workflow](../.github/workflows/paired-extension-smoke.yml) and [runner](../scripts/paired-chrome-smoke.mjs) **at the tested Arcify commit**. The standard jobs check out the Spotlight revision required by `PINNED_SPOTLIGHT`; the isolated `little-arc` job checks its own `PINNED_LITTLE_ARC_SPOTLIGHT`. The two pins can match or differ. Neither means “latest Spotlight main.”

In the job’s `report.json`, compare `environment.arcifyHead` and `environment.spotlightHead` with that job’s expected revisions. Check `runMode`, `status` and `summary` for coverage: a focused pass does not cancel a failed full run, and a skipped Little Arc job is not an acceptance result. The dated revisions and browser versions below describe those runs only.

## Verified ordinary-Favorite and Today-selection checkpoint (2026-10-15)

Arcify `536507988e6a9d2b9fdfd05d05ac965e9b82b362` with Spotlight
`019b52718c84c84f785081537534b8902e47946a` passed all **37 full cases** and
**5 focused lifecycle cases** in [paired run 38710340871](https://github.com/calvwng/arcify/actions/runs/38710340871).
The two artifacts contain 117 and 17 screenshots respectively. Independent review
re-ran raw-artifact validators: exact duplicate-pin order, saved sections, aliases,
bindings, Space selection/membership and native group order survive both extension
reloads. One XTEST Ctrl+W closes only the intended ordinary Favorite; an explicit
click reopens one page. Same-profile graceful browser-process restarts retain saved
records, discard unproven live associations and refuse equal-URL adoption.

Both runs verify namespace, PID/network and seccomp sandboxing before and after
restart. Full used installed Chrome 154.0.8037.97; focused used 155.0.8059.39.
[Standard CI](https://github.com/calvwng/arcify/actions/runs/38710340949) and
[legacy E2E](https://github.com/calvwng/arcify/actions/runs/38710340869) also passed.
Local checks passed 1,920 unit tests with one unchanged baseline skip, production
build and both mocked contracts. The full log retains two unspecified missing-resource
console messages; neither affected the audited assertions.

This checkpoint does not establish later menu or Split View features. Their
expanded cases require a new exact-head result. Helium, physical keyboard hardware,
existing user profiles/store-installed builds, arbitrary crashes and browser
session-restore policies remain manual. No host security policy or Chrome sandbox
setting was changed; Developer mode was enabled only in the disposable CI profile.

## Completed search/freshness baseline and logical-state follow-up

The exact pair Arcify `3576654c238160e5b41d006d66ca8a456e75502b` / Spotlight
`23f741b656efad79a6943b74abd946fbab0d5dec` passed all **21 checks** in
[run 38350796537](https://github.com/calvwng/arcify/actions/runs/38350796537), with
39 screenshots. Arcify standard CI (389 passes/one baseline skip and 12 browser
regressions), full E2E (123 tests on each Node 20/22), and Spotlight CI (1,067 tests)
also passed. Independent source and raw-browser/image review approved this pair.

The new cases verify fuzzy sidebar commands above retained web search on both
surfaces, fuzzy workspace names on new-tab, real Enter opening the native panel,
and preserved query/manual selection across live tab removal and a genuine
Spotlight worker restart. Actual browser assertions also prove distinct New Tab
IDs, exact source-helper exclusion and removal/selection behavior; those rows are
below the viewport in images 38–39, so those images are not the identity proof.
All four native-panel images show stable 360×869 active-space rendering, corroborated
by context, source-window event, no-normal-tab, hosting and viewport PNG checks.

The subsequent logical-state fixture keeps all 21 checks and adds group-sync-off
Arcify reorder/membership and bookmark-only workspace metadata updates with zero
observed native tab events. It requires visible Spotlight refresh without typing,
manual selection/query preservation and a distinct Spotlight worker after stop.
The next case also saves an unsupported same-peer extension URL variant as an
ordinary bookmark, verifies it is absent while the real sidebar command and supported
bookmark remain, rejects a stale unsupported choice without tab/URL mutation, and
switches to a legitimate live extension tab by ID. Saved bookmark data remains intact.
These new checks require their own exact-head CI result; do not count the earlier
21-check run as validation of later product changes. See current paired PR results.

The native proof does not establish full browser startup, initial omnibox focus,
Helium behavior or OS shortcuts. No physical browser-tab deduplication is included.

## Unchanged baselines (2026-10-11)

- Arcify `f714c449e1d88236de9bb45de2259abe5bf5be81`: install/build passed;
  **96/96 unit tests passed**. Existing Vite warning: `onboarding-script.js` in
  `onboarding.html` has no `type="module"`; not changed by this integration.
- Spotlight `137ea1bbe503ec00e08da7d81b462e0ed87a82d1`: install/build passed;
  **689 tests passed, 7 failed** across two integration files. These unchanged
  tests raced the unmocked remote autocomplete timeout at 3000 ms. An external
  test-only fetch stub made all 35 tests in the two affected files pass. No
  production autocomplete behavior was changed to hide the baseline failure.
- Confirmed existing Arcify event-order defect: if a pin-change persistence pass
  overlaps a different tab's `onReplaced` event, pruning can remove the old ID before
  the replacement handler transfers ownership. The same reproduction fails against
  the unchanged baseline `space-store.js`. It is retained as an explicitly skipped
  regression, not fixed or counted as a passing bridge case in this PR.
- Node v24.19.0 / npm 11.9.0, Linux cloud VM. Initial install needed a writable npm
  cache (`--cache /tmp/npm-arcify-cache`); this was an environment setup issue.

## Interactive cloud-browser blocker

The supported cloud Chromium browser was inspected. Opening the required
`chrome://extensions/` page was rejected with:

> Browser Use rejected this action due to browser security policy. Reason: The
> browser URL policy blocks this action. Cloud browser cannot visit the requested
> page. The requested URL protocol is not allowed. Allowed protocols: "http:",
> "https:".

The restriction was not bypassed with another automation technology or native
route. **Neither baseline nor integrated unpacked extensions were loaded through this
interactive browser.** The independently provisioned CI results below are separate. The same restriction
prevents extension reload/worker-stop inspection through that route. Automated
mocked checks do not substitute for this missing evidence.

On 2026-10-12 the user reported enabling Developer mode. Selecting the existing,
user-opened Extensions tab still received the same browser-tool URL denial. The
user then reported that manual **Load unpacked** was blocked by browser policy.
No policy, browser flags, alternate local browser, or profile was used to bypass
either restriction.

## Independently provisioned paired CI

The dedicated `Paired extension smoke` workflow uses an independent GitHub-hosted
runner, not the managed interactive cloud browser above. It builds the exact
Arcify PR head and the pinned Spotlight companion revision, then runs
`npm run test:paired-chrome`. The workflow and its generated JSON evidence record
the actual source revisions, Chrome version, extension IDs, and tested cases.
The peer pin must be updated deliberately when a paired source change is tested.

### Full suite and supplemental Favorite lifecycle job

The existing `paired-chrome` job keeps its default full run and original command.
A separate `favorite-lifecycle` job sets
`ARCIFY_PAIRED_RUN_MODE=favorite-lifecycle` and starts its own GitHub-hosted runner
and fresh disposable profile. Both jobs contribute failures to the workflow;
neither depends on, cancels, or suppresses the other. The supplemental job cannot
replace the full-suite result, and does not retry a failed case in the full job's
mutated profile.

The accepted modes are `full` (the default when unset), `favorite-lifecycle`,
[supplemental `native-split`](../tests/NATIVE_SPLIT_CI.md), and
[supplemental `appearance-actions`](appearance-actions-paired-ci.md); any other value
fails. The current full plan requires all **49** cases, preserving the original
cases' order and retaining Move, Today-order, theme, recovery and initial
Spotlight action coverage before Favorite lifecycle receipts:
0–31, 33–35, 37–38, 40–49, 36, then 32. Case 39 remains the distinct native-Split
case; the full suite never substitutes its four-case supplemental job.
The supplemental plan requires exactly **5** cases, in zero-based case-index order
**0, 1, 2, 36, 32**:

- Sandboxed Chrome startup, installation and exact extension identities
- Unpaired rejection and real options-UI pairing
- Local bookmark/tab fixtures and window-scoped snapshots
- The unchanged ordinary-Favorite native Ctrl+W, reopen, global ownership,
  Spotlight switch and witnessed extension-reload assertions
- The unchanged graceful same-profile browser restart, including refusal to
  recover the prior ordinary-Favorite association without a current-session witness

Both modes use the same exact reviewed Spotlight SHA, namespace-sandbox checks,
Developer-mode UI bootstrap, read-only workflow permissions and production builds.
The focused run executes no reduced variant of the two lifecycle cases. It leaves
unrelated full-only cases outside its declared scope rather than marking them as
passing or skipped. Every selected case must pass exactly once in order; skipped,
failed, missing or extra results cannot produce a successful report.

Each JSON report declares `runMode`, `expectedCaseCount`, the exact `expectedCases`
with stable zero-based `caseIndex` values and names, and `executedCaseIndices`.
Full artifacts remain `paired-chrome-<run>-<attempt>`; supplemental artifacts are
`paired-chrome-favorite-lifecycle-<run>-<attempt>` with a separate report/log path.
A five-case success must always be described as supplemental lifecycle coverage,
never a 41-case full-suite pass. Each changed head requires its own complete
GitHub Actions result; local unit/build checks do not establish browser acceptance.

The two Move cases use the actual native Arcify side panel, real context-menu
input, and passive native activation/window-event observations. They require exact
single and multiple Today IDs, duplicate-URL identity, visible-bottom order,
unchanged current Space and content documents, group sync off/on, paired search
invalidation, stale-target rejection, and witnessed extension-reload persistence.
The native-Split job separately rejects Move for actual split members. These
assertions are mandatory; their presence alone is not a passing Chrome result.

The fixture uses Puppeteer's supported unpacked-extension API in an isolated
temporary profile with the browser sandbox and web security intact. It does not
reuse the legacy E2E helper's security-disabling flags. A sandbox or extension
installation-policy failure is a failed/blocked run, never a passing skip or a
reason to relax protections. Do not run this fixture to evade an environment's
extension policy.

The first independent run stopped before extension loading with `No usable
sandbox!` on Ubuntu. Five later existing-setuid-helper attempts stopped before
launch because the runner's `/opt` hierarchy and helper are writable mode 0777,
and the helper lacks setuid. This matches the
[runner image's `/opt` provisioning](https://github.com/actions/runner-images/blob/ubuntu24/20261004.327/images/ubuntu/scripts/build/configure-system.sh#L9-L13).
Those failures exercised no paired behavior; the privileged-helper validator was
not loosened and no helper permissions were repaired.

The approved repair uses Puppeteer's `channel: 'chrome'` with the Ubuntu 24.04
image's **already installed Google Chrome stable**. Chromium documents an existing
Ubuntu AppArmor allowance for that installed browser. `CHROME_DEVEL_SANDBOX` and
executable-path overrides are rejected. Nothing installs or modifies a helper,
changes permissions, edits AppArmor, or changes sysctl settings. The workflow keeps
its automatic PR trigger, read-only contents permission and exact companion pin.

Before launch the fixture records the fixed executable/metadata, installed package
ownership/version/checksum and existing AppArmor profile. Writable `/opt` metadata
is disclosed rather than treated as suitable for a privileged helper: this route
runs an ordinary unprivileged browser and requires its namespace sandbox. Package
checksums establish consistency with the runner installation, not independent
remote signature verification. After launch it checks the actual executable,
package/runtime version agreement, arguments and available process/profile evidence.
Before installing either extension, real `chrome://sandbox` diagnostics must report
**Namespace**, PID namespaces, network namespaces, seccomp-BPF and an adequate
sandbox. SUID-only, missing/unknown/negative or ambiguous evidence fails closed.
Raw diagnostics and screenshots are preserved on failure. No disabled-sandbox or
web-security fallback is allowed.

The installed stable browser version comes from the runner image rather than a
Puppeteer-downloaded Chrome for Testing pin. Each report records image identifiers,
actual browser and Puppeteer versions, both source revisions, and runtime evidence.
The paired job has its own locked Puppeteer Core **25.12.0** under
`scripts/paired-chrome-runtime`, requiring Node >=22.12. It is installed only by
this job; Arcify's root dependencies and legacy Node 20/22 tests remain unchanged.
This version targets Chrome 154 in Puppeteer's supported-browser mapping. Actual
compatibility and extension installation still require a successful run; matching
versions alone are not acceptance evidence. A failure remains a failed run.

See [Chromium's AppArmor guidance](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md),
[Puppeteer's installed-channel option](https://pptr.dev/api/puppeteer.launchoptions)
and [runtime extension installation](https://pptr.dev/guides/chrome-extensions).
The first namespace run established actual sandboxed startup and both extension
identities with Chrome **154.0.8037.97** / Puppeteer **24.37.1**. Subsequent runs
found and corrected fixture input/focus, capture scheduling and debugger-observer
lifecycle issues without changing extension runtime code or security guards.

[Run 38245774262](https://github.com/calvwng/arcify/actions/runs/38245774262), Arcify
`245e0c675e90c3669f50d3511661d6e5322c1fcf` with Spotlight
`63288bebc3c6e01fbc481c8ccb360a06bbf7bec0`, recorded **12 passed, 1 failed,
1 not run, 0 skipped**, with 29 screenshots. Actual passes cover reciprocal
pairing in both orders, multiwindow snapshots/isolation, live-tab overlay selection,
rendered sidebar selection, distinct equal-URL saved pins/titles/reuse, current-tab
URL navigation, empty-space/new-tab/helper flows, group sync off/on, malformed and
unauthorized requests, and genuine worker termination plus duplicate-request
journal replay. Reload destroyed the original view and worker but then waited for
a replacement before sending a normal wake event. The fixture now reconnects via
fresh settings and a real companion Check/Refresh request before requiring that
replacement. Reload and final command checks have not yet passed as a full run.

[Run 38247184764](https://github.com/calvwng/arcify/actions/runs/38247184764) at
`b172596e825ed65df7d3eef0aac962e8b1a59cad` failed earlier: the initial worker
identity evaluation timed out, with Crashpad diagnostics but no recorded target
crash event. It has **0 passed, 1 failed, 13 not run, 0 skipped**. The native
crash/hung-target cause is unconfirmed. The new isolated driver includes
[Puppeteer's worker-script readiness fix](https://github.com/puppeteer/puppeteer/pull/15099),
which waits for script execution before evaluation. This addresses a known timing
hazard, not a proven fix for the native crash. Each identity evaluation also has a
30-second deadline if script readiness never settles. Raw target lifecycle/crash
and existing debugger-session events are now retained; a recorded crash fails the
check. There is no mutation retry or alternate execution context.

[Run 38248990897](https://github.com/calvwng/arcify/actions/runs/38248990897), Arcify
`34703b5df477b700364a8d2cf3a9cd9d09a48e29` with the same pinned Spotlight, used
Core 25.12.0 successfully through the same **12 passed** checks, with **1 failed,
1 not run, 0 skipped**, 26 screenshots and no recorded target crashes. Reload
unloaded Arcify, then Chrome blocked its options URL with `ERR_BLOCKED_BY_CLIENT`.
This is not a complete passing run or proof of the earlier crash's root cause.

Chrome 154's [reload path](https://github.com/chromium/chromium/blob/154.0.8037.97/chrome/browser/extensions/chrome_extension_registrar_delegate.cc#L263-L294)
reconstructs an unpacked extension without its CDP-install marker. Its
[normal Developer-mode requirement](https://github.com/chromium/chromium/blob/154.0.8037.97/chrome/browser/extensions/extension_management.cc#L375-L395)
then applies. This explains the observed behavior at source level; that run did
not directly record the disabled reason.

The approved setup now uses a **real click on Chrome's normal Developer mode
toggle**, only in the fresh disposable GitHub CI profile and before installing
the reviewed pair. It reads the actual Extensions page and waits for Chrome's
profile response to permit unpacked loading; default `policy=false` values do not
count as readiness. Manager, toolbar and toggle/ARIA values must agree, with no
policy/child restriction or disabled control. A denied page, disabled/managed
setting, failed click or failure to converge stops the run. Only one click is
allowed; no private API mutation, profile-file edit, enforcement flag or OS policy
change is used. The enabled/unmanaged UI gets a required screenshot. This does
not change the managed interactive cloud browser or a user's browser/profile.

Read-only `Extensions.getExtensions` evidence records each installed identity,
path, version and enabled state before and after reload. Following the required
old-view/worker destruction proof, the fixture waits for the same extension to
be enabled before opening its fresh options page. It never retries a blocked
navigation, reinstalls the extension, or enables a disabled extension through a
workaround. Runtime identity, reconnection and membership assertions still must
pass. The Developer-mode follow-up requires its own actual CI result.

Intentional real Puppeteer input is foregrounded and visibility-checked; exact
input focus precedes actual key events. Required screenshots remain fatal.
Background sidebar assertions/captures do not activate the sidebar. Only optional
failure-cleanup captures omit hidden/closed pages, recording their state/reason
without changing focus or replacing the original error. These harness changes
still need a complete actual paired run. Browser-free driver tests check the
isolated version and reject environment-derived sandbox disabling.

Worker termination follows [Chrome's documented Puppeteer method](https://developer.chrome.com/docs/extensions/how-to/test/test-serviceworker-termination-with-puppeteer):
release the fixture's worker Network observer, then call `WebWorker.close()`.
Debugger sessions can keep workers alive, so a resolved stop command alone is
not proof of termination. The fixture requires the exact old worker target ID to
disappear from Chrome's raw `Target.getTargets` list and a distinct exact-URL worker
with the correct runtime identity after wake. Replaying the same bridge request
must return the original tab without creating a duplicate. This case is mandatory;
it no longer relies on an optional ServiceWorker-domain capability or a skip.
The separate extension-reload case detaches its worker observers without stopping
the worker, verifies the original raw worker/view are still present, invokes the
real `chrome.runtime.reload()`, and requires original options-context invalidation
plus destruction of the original raw worker target. Fresh settings and a normal
companion request wake the reloaded extension; a distinct worker with exact
runtime identity, connected status, ordered space IDs and the two selected tab
memberships are mandatory. This does not verify every saved-pin binding, and a
worker restart alone cannot pass the reload case.

The job uploads machine-readable results and screenshots, including successful
checkpoints. Read the exact-head run and artifacts linked in the paired PRs for
actual outcomes; adding a fixture does not itself establish a pass. Real Chrome
API setup/inspection, cross-extension message assertions, and visible UI actions
are identified separately. Existing mocked bridge tests remain a separate layer.

CI under a virtual display is not manual acceptance: a `sidebar.html` tab is not Chrome's native
side panel. Command registration is not an OS-level shortcut invocation. Native
side-panel docking/focus, browser-chrome shortcuts, ordinary session restoration,
and any matrix case absent from the generated results remain pending below.

## User-reported local pairing check (2026-10-12)

The user loaded the manual builds in their own Helium browser on Windows (Arcify
`2ef8f9d7a38daf73870b4e0c49321d52da7d4a68`, Spotlight
`05dca262001e09f420efeb2bcd3a86a32a4480f5`). The initial Spotlight screenshot showed
Arcify's `UNAUTHORIZED` response because reciprocal setup was incomplete. The user
reported that saving the Spotlight ID in Arcify, then saving Arcify's ID in
Spotlight, connected successfully. This is a user-reported handshake result, not
an automated paired acceptance run or verification of the full matrix below.

The follow-up improves both settings pages: either side can save first, pending
reciprocal approval is distinct from transport errors, and saved IDs are shown
separately from unsaved edits. No sender validation or explicit two-sided trust
requirement is relaxed. The pinned-row glyph/accessible-label correction retains
existing close-versus-delete handlers. New tests cover these states with mocked
Chrome/DOM APIs; browser interaction for the updated UI remains pending.

## Four-finding regression follow-up

The follow-up regression suite imports the actual sidebar/coordinator, overlay,
bridge client/action router and server modules. DOM implementations and Chrome
APIs are substituted in these tests; they are not paired-browser evidence.
Coverage includes empty/nonempty active-view changes in either event order,
overlapping reads/renders and busy editors/drags; a current-tab search timeout
that leaves the original page intact; repeated launch, pending close teardown and
lost worker tracking; and exact saved-pin title/binding initialization before
membership is published. The wire protocol remains v1.

The paired fixture now also waits for the rendered sidebar's visible space and
selected space chip after Spotlight actions, and verifies saved bookmark titles
after the opened pages load with different document titles. These assertions do
not establish a browser pass until the guarded job actually reaches them.

## Manual acceptance matrix

This is the full acceptance checklist, not a list of CI passes. Consult generated
CI results for the subset exercised automatically; remaining interactive cases
still require a browser where extension installation is permitted.

Use a test profile, both paired builds, two normal windows, at least two spaces
including an empty one, and equal-URL bookmarks in different spaces. Record Chrome
version, extension IDs, both commits, sync setting, screenshots, and actual results.
Repeat relevant cases with Chrome group sync **off** and **on**.

1. Standalone Spotlight: history/bookmarks/top sites/default-engine search,
   suggestions, autocomplete, overlay and new-tab page retain upstream behavior.
2. Pair IDs in both settings. Check clear connected status; test typo/self-ID,
   missing/disabled companion, unpairing, protocol mismatch, and reconnection.
3. Search/select a live tab in another space; assert exactly one existing tab is
   activated, Arcify selects its owner in both logical state and the visible
   sidebar/space chip, and the other window is unchanged.
4. Search/select each of two same-URL bookmarks in different spaces and nested
   folders. Confirm correct bookmark identity, no duplicate live pin after repeated
   selection, and no collision with an ordinary same-URL tab.
   Reopened pins must retain their saved custom row titles after the page loads.
5. Switch to an empty space through Spotlight. It stays empty and selected. Open
   a URL/default-engine search/new tab; it belongs to that selected space only.
6. Open current-tab and new-tab overlays using Alt+L and Alt+T (or configured
   shortcuts). Check focus, keyboard selection, Enter/Escape, close/cancel, repeated
   clicks, and updated results while a slower prior search is still outstanding.
7. Launch from the **+ New Tab** row below Today’s divider in each Arcify sidebar.
   Confirm window targeting/focus, repeated launches keep the overlay open, and
   reopening during close animation or after worker restart stays visible. Normal
   shortcuts still toggle; Ctrl+T stays unchanged. Disconnect the companion and
   confirm one ordinary browser-default new tab in the same Space/window. The row
   stays outside Today’s sortable items in empty Spaces and inverted order.
   A pending request coalesces repeated clicks; ambiguous post-launch failures
   report uncertainty without automatically creating a second tab.
8. Open new tabs from each window while editing/sidebar refresh is pending;
   confirm membership/order and that stale snapshots never erase newer tabs.
9. Reload either extension; refresh existing content-script pages; suspend/stop
   workers; re-open search. Verify fresh handshake/snapshot and unchanged membership.
10. Fully restart Chrome with session restore on, then without restored tabs;
    verify stable spaces/empty spaces and correct per-window restoration within
    Arcify's existing documented duplicate-URL restoration limitations.
11. From a separate, unpaired test extension, send valid-looking and malformed
    requests, wrong versions, unsupported commands, forged window/tab IDs, and
    repeated request IDs. Verify rejection/no state mutation; do not expose a
    website message gateway for this test.
12. Induce a response timeout after an action. Verify visible error, no automatic
    retry/native fallback, fresh state on next search, and no duplicate action when
    the same request ID is delivered again within the same browser session.
    For a current-tab text search, timeout during its fresh snapshot check must
    preserve the original page without navigating it to an intermediate blank URL.

Final automated counts and paired draft PR links are recorded in the PR descriptions.

## Active helper, keyboard isolation, and drop feedback

The paired fixture retains the earlier 23 checks and adds three required cases:
active browser-alias New Tab reuse through concurrent production commands and a
paired launch (same document/query/selection/focus/tab IDs), real overlay typing
on a strict-CSP page with earlier host capture/bubble shortcuts, and real mouse
drags whose before/inside indicators agree with persisted bookmark identities,
parents, and order. The sidebar drag fixture opens `sidebar.html` in an ordinary
tab; it is not native-panel drag evidence. Existing native-panel Enter/click and
warm/cold-worker assertions remain mandatory after the overlay frame change.

These cases require a successful exact-head CI run before being called verified.
Physical OS Ctrl+T dispatch, unobservable omnibox drafts, IME/clipboard behavior,
Helium/native-panel drag geometry, high zoom, long scrolling, and forced-colors
remain manual checks. Reuse never closes a user tab or searches other workspaces
for a helper. See [drop-indicator behavior](sidebar-drop-indicators.md).

## Saved bookmarks into native Favorites

The new required paired case keeps all prior 26 checks. It uses real mouse drags
in an ordinary `sidebar.html` tab, first targeting the empty Favorites strip,
then repeating the same exact saved bookmark and adding a distinct bookmark with
the same URL. Chrome's actual tab API and stored identity must show native pinned,
inactive tabs in the source window, exact-instance reuse, unchanged saved nodes,
unchanged active tab/space and unchanged logical memberships. A folder drag must
show an explanatory rejection without opening or moving anything. Window B remains
protected by the existing whole-step invariant. Required screenshots record hover
feedback and the populated strip beside the retained bookmark rows.

This is native pinned-tab API evidence, not native-side-panel drag geometry.
The new case is pending a successful exact-head CI run; earlier green results do
not validate this repair. No user profile, imported bookmark collection, or bulk
Favorites/Today migration is part of the fixture. `Today Tabs` remains an ordinary
saved folder until the user separately chooses which links to open as temporary
browser tabs; the repair does not infer semantics from imported folder names.

## Explicit Space ordering

A further required paired case drags the last Space chip before the first, checks
the same authoritative ID order in both windows without changing either active
Space or membership, reloads the sidebar document to verify persistence, and
restores the original order through genuine Alt+Shift+ArrowRight keyboard input.
Its ordinary-sidebar-tab screenshots document reorder feedback and the persisted
chip order. This is pending exact-head CI together with the Favorites case, for
28 required checks total; no earlier result is credited to either new case.
Imported folder order seeds a clean store, while established Space order is
retained and newly discovered folders append. The reorder action does not move
bookmark folders or automatically change an existing user's order.

## Persistent Favorites follow-up

The saved Favorites model adds a shared profile-local list with exact per-window
live bindings. Unit/API/DOM tests cover closure, reopen, native unpin, replacement,
window moves and conflicts, worker restart, uncertain writes, concurrent requests,
legacy upgrade receipts, source preservation, explicit removal, and safe sender/
URL validation. The retired native-only writer's 27 safety cases are mapped in
[favorites-drop.md](favorites-drop.md). No user bookmark import or bulk adoption
is performed.

The dedicated real-Chrome fixture retains all original 28 checks and adds:

1. Close an active Favorite through Chrome's native tab API, keep its saved icon,
   reopen by real click, preserve a navigated live instance, open a separate
   instance in another window, explicitly adopt an existing native pin, and remove
   the saved Favorite while keeping known pages and source bookmarks intact.
2. Search and select a closed Favorite with genuine keyboard input while its
   same-title source bookmark remains independent. Native closure then preserves
   the query, manually selected saved identity, and closed result.
3. Gracefully stop the complete Chrome process and launch once with the same
   disposable profile and unchanged security options. Recheck installed runtime,
   actual namespace sandbox, enabled extension identities and normal Developer
   mode. Require the saved list/order/source bookmarks to survive without URL-based
   rebinding, and reopen only through an explicit real click. Observed restored
   native pins remain separate and unchanged.

These new behaviors require a successful exact-head paired run before being called
browser-verified. `chrome.tabs.remove` exercises real native closure and onRemoved;
it does not claim physical Ctrl+W dispatch. Sidebar gestures use an ordinary
sidebar tab, so native-panel drag geometry, Helium behavior, physical shortcuts,
startup omnibox focus, and arbitrary crash/session-restore policies remain manual.
The full-process restart is distinct from the earlier worker-stop and extension-
reload cases. No sandbox, browser policy, or filesystem permissions are weakened.
