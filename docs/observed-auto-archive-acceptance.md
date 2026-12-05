# Observed idle-time acceptance

The packaged fixture is an additional browser gate for the auto-archive candidate, not a replacement for unit tests or evidence from Helium. Run it only on the owned GitHub-hosted Ubuntu 24.04 disposable runner used by the existing sandboxed Chrome fixtures. Keep the stable Chrome sandbox enabled; do not install with special flags, substitute another browser, retry with weaker isolation, or use a normal browser profile. The fixture does not contain workflow dispatch or upload logic.

In a fresh checkout of the exact candidate-plus-QA head, with Node 22.12+ and Chrome from Google's stable package at `/opt/google/chrome/chrome` (the touched scripts and tests never change the candidate package):

```sh
PUPPETEER_SKIP_DOWNLOAD=true npm ci
PUPPETEER_SKIP_DOWNLOAD=true npm ci --prefix scripts/paired-chrome-runtime
node --test tests/unit/packaged-observed-auto-archive-scenario.test.js tests/unit/startup-launcher-background.test.js tests/unit/archive-store.test.js
npm run build
CI=true ARCIFY_TEST_HEAD="$(git rev-parse HEAD)" xvfb-run --auto-servernum node scripts/packaged-observed-auto-archive.mjs
```

`GITHUB_ACTIONS=true` is supplied by the hosted environment. Use a job timeout of at least 8 minutes to allow the real idle clock and normal browser startup. Preserve only `test-results/observed-auto-archive/receipt.json` (require `arcify-observed-auto-archive-v2`), which includes the exact SHA, built package inventory, launch proof, pre-alarm snapshots, observed alarm deliveries, and synthetic outcomes. Do not reuse an old receipt or prebuilt `dist`. The fixture never includes a real user's profile or URLs. The browser, temporary exact copy of `dist`, and its disposable profile are torn down.

### Pass criteria

1. The built extension starts in namespace-sandboxed stable Chrome; the registered package identity and manifest match the copy of `dist` byte-for-byte. Fresh, complete, inactive localhost tabs each belong to exactly one Today Space in the production background.
2. After more than two real minutes of preexisting tab age, the production Options controls save a one-minute interval. Chrome fires the real named one-shot alarm (it replaces the repeating alarm in this test profile). An aged positive control must close and create exactly one archive record. A previously unseen tab with a deliberately stale legacy local timestamp for its numeric ID must remain open and acquire a fresh session activity baseline instead. The obsolete map is not migrated or deleted.
3. Once both new baselines are older than one minute but younger than two, save two minutes in Options. Visit neither test tab yet. The next actual alarm must archive a separate tab old enough under both intervals, while keeping both idle tabs open and unarchived with their original clocks.
4. Restore one minute in Options. First prove both tabs are still live and neither has qualifying recent native or recorded activity. Then activate just one and immediately switch away using Chrome's tab APIs. Fire the actual alarm. The unvisited tab closes and appears exactly once in Archive; its visited peer remains inactive and unarchived, with both new recorded and native activity visible. A prior fresh visit may not explain survival.
5. Verify deterministic fault handling in the alarm integration tests. A longer interval saved after the archive row is written must cancel the still-unissued native close and restore the exact previous history. After a rejected native-close reply, keep one recoverable archive row whether the synthetic native effect did or did not close the tab; do not redispatch within that same sweep. Chrome does not offer deterministic native faults for these two uncertain outcomes, so the test injects them at the mocked native boundary, not into the production package.

Each stage requires the exact positive control to be live, inactive, and unarchived before arming; then read back the one-shot schedule and observe its matching real event. A positive control closed before the alarm is due, a conflicting same-name alarm, a missing or unowned tab, a denied sandbox, or non-green independent CI is not a pass. In a permitted Helium run, repeat the first four checks using only a fresh test profile loaded from the exact artifact, not the daily profile.
