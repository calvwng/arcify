# Native Today grouping after a pairing epoch changes

**Decision:** preserve the restore guard. This is a characterization and a proposal, not an implementation of new projection or restoration rules.

## What failed

In [the first #102 full Chrome job](https://github.com/calvwng/arcify/actions/runs/47552730144/job/145775866137), the sync-off Today Order case deliberately unpaired and re-paired Spotlight. The browser identity recorded before and after that action changed. The target window's prior native-group mappings survived re-pairing but disappeared when the test reloaded Arcify. In the following sync-on case, creating an inactive HTTP tab put the correct ID in canonical Today and in the real sidebar. After 143 observations it still had no native group. Seven older tabs retained their three physical groups. The saved-address action tested by #102 had passed; its temporary tab ID and unique URL do not appear in any of the later persisted cohorts or close records. This is not a test of Windows Helium.

Replaying the complete before, after-action, and final persisted inputs through the unchanged `initializeDurableLayout` and `pendingLayoutWindowIds` at `5efd9c81` yielded the same result at all three boundaries:

- With the current epoch taken from the agreeing continuity journal and receipt: 54 pending cohorts, **zero** current bindings in the target window, five independently witnessed Today members, and two same-URL saved pins. All seven incumbent URLs overlapped non-retired history. Neither the new tab nor any incumbent matched a retired URL.
- With no recovered epoch, projection also stays deferred. Supplying the obsolete browser epoch as a **counterfactual only** admits three old bindings and clears the gate. Never do this in production.
- This is a deterministic replay of captured inputs, not a recording of the failing worker’s heap. A [previous pre-#102 main trace](https://github.com/calvwng/arcify/actions/runs/47277143074/job/144853542675) directly observed a similar pending-overlap decision before the native grouping call. It was a different run and fixture.

Run the reduced regression with `node --test tests/unit/native-projection-pair-epoch.test.js`. Its sealed v4 data uses synthetic IDs and URLs, the actual rank/ownership checkpoint readers, and the actual layout and group decisions. It starts at the projection boundary: canonical placement is an input; the hosted case independently checks creation and the rendered list.

## A future, projection-only design

Do not move or re-epoch an existing history, persist a “current” ordinary cohort to collect a projection ticket, or trust five proven tabs as authority for two neighbors. Even adding a new durable ordinary cohort without touching the original can turn an unambiguous cold restore into two ambiguous choices (covered by the regression). Do not clear candidates, terminal records, precedence edges, or infer ownership from URLs, current group titles, elapsed time or a clean worker log.

A candidate could keep a **worker-local**, window-scoped projection proof, separate from durable restore matching. Before permitting any native group mutation, it must meet all of these conditions:

1. Obtain independent current provenance for *every* eligible tab in the affected window. For Today, require a verified current-epoch placement; for saved pins, require an authenticated same-session live snapshot row plus the exact surviving native tab, bookmark ID and uniquely rooted Space. Two equal URLs are not interchangeable. Reject fallback membership, a snapshot merely re-written from that fallback, absent/unverified pin proof, pending navigation, ambiguous native IDs, recovery/provisional tabs, retired overlap, split/group interference, private or transient windows. A current snapshot from another window must not count.
2. Validate the complete stable window membership and relevant strip geometry before native writes, including authenticated members outside the requested partition, because a group operation can move neighbors. Expire the proof on epoch, worker, window, member or ordering changes. Extension restarts do not inherit a ticket. A newly observed creation needs its **own** exact in-worker event and committed current owner; a post-hoc tab list is not a substitute. Preserve existing native split, focus and group-write fences.
3. Show a positive fresh-incarnation case **and** negative cases for same-URL pins, missing/late/refilled slots, stale epoch, substituted tab, ordering, activation or window change, partial and revoked proof. Record native write counts and verify untouched durable layouts, cold-match results and canonical ownership; another normal window must continue to work independently.

This receipt alone cannot establish complete authenticated pin or new-tab coverage. In particular it does not capture the complete same-session stamp when the tab was first observed. The scoped decision is to leave product behavior unchanged, keep the strict browser assertion, and collect that evidence before implementing a ticket.
