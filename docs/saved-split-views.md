# Inline pinned two-page Split Views

**Pin Split View** on either member of a native Today split creates one ordinary
bookmark-backed row in the active Space's Pinned tree. There is no separate saved
splits section. The row uses the existing Rename, Remove Pin, ordering and folder
controls. The bookmark title is the pair's name. Closing the pair keeps its pin;
Remove Pin deliberately removes only the shortcut, not its open pages.

Clicking an intact, witnessed live pair focuses it without duplicating pages.
If a session record still names a tab in this window for this Space and pin,
a changed or dissolved pair requires review even after both pages navigate.
The surviving IDs can prevent an accidental second pair. They cannot authorize
focus, hide Today rows or grant permission to close the tabs.
If the pin has no live witness or advisory focus link, an ordinary click checks
the current window for native pairs that resemble the saved pages. A possible
match opens a review, not more tabs. **Focus existing** sets a session-only link
and activates the exact chosen pair; it does not move the tabs out of Today.
With multiple candidates, none is selected. **Cancel** changes nothing. **Open
new** explicitly creates two new tabs while leaving existing ones untouched.
When no possible match exists, clicking the closed pin reopens it normally.
If a chosen action is accepted but the sidebar cannot finish updating, the
message distinguishes this from an unconfirmed action. Check the existing tabs
or reopen the sidebar before trying again; nothing is retried automatically.
The chooser cannot submit another action while the accepted request's follow-up
callback is still in progress. Attach/Unlink requests enqueue a sidebar refresh;
the notice covers failures of that callback itself, not every later asynchronous
repaint. The ordinary saved-pin review may await its immediate follow-up.
If another action has already shown a newer result, the older Split callback
leaves that message and its Undo control alone. It also skips any late pending-focus notice; this does not replay or undo native tab actions.
If only one saved page matches and its partner is still loading, pending,
unloaded or discarded, review waits for that partner to settle before offering
focus. A settled pair with just one matching page remains unrelated.
Loading or unavailable evidence is not silently treated as absence. Equal URLs
may trigger review but never establish identity or grant ownership.
The row replaces the two Today rows only while the background verifies an exact
normal-window, same-Space, two-member native split witness. A closed member,
changed split, missing receipt or uncertain metadata reveals Today rather than
hiding or closing an unrelated page. Only this browser session can attest to
the live panes. After a full browser restart, use **Focus existing** to confirm
the restored pair. Reused tab IDs, matching URLs, the same Space and even an
identical tab strip cannot establish which pages survived the restart.

**Close Split View** and middle click apply to the two panes shown when the
row was rendered. Arcify checks their tab IDs, URLs, positions, group and split
against the current session record and watches for changes through the last
check before asking the browser to close them. If the row is stale, review
the refreshed pair before trying again. An earlier click cannot close a newly
reopened pair. The browser cannot recall a close request once dispatched.

### When the saved row is active

An outline and `aria-current` identify the saved row when either pane is active.
New session witnesses bind the exact committed pin, recipe, Space folder and two
native tab IDs in left-to-right order. Both panes must still be adjacent in the
same native split and group, each owned by that Space exactly once. An intact
witness survives a worker restart. Older unversioned session witnesses keep
their existing controls without supplying this indicator.

An explicit focus link can also mark the row as active while keeping each pane in
Today. If other tabs arrive or close before this exact pair, both indices may
shift together. Arcify rechecks the same pane IDs, order, group, split, URLs,
Space and saved marker before using the link. It freezes the new positions
during the focus action. A completed page load can refresh the indicator
without another click. These display checks never write a link or move a tab.

A live pair can be reordered or placed in folders within its Space. Moving its
pin (or containing folder) to another Space is currently refused with a clear
close-first message while any witnessed member remains open. This is a safety
limitation, not full live compound-transfer support. Native Bookmark Manager or
Sync edits cannot be intercepted; their changed ownership invalidates the old
presentation witness and reveals its pages in their original Today location.

## Storage, migration and fallback

Recipes still contain only explicit HTTP(S) page URLs/titles and a generated ID.
The new `splitPinsV1` record binds an exact created bookmark ID to a recipe; its
URL is an inert local `saved-split.html` landing page. That URL never authorizes
pair reuse. Native bookmark clicks and unsupported consumers get the inert page,
not an automatic pair. Synced/imported/copied markers without the local record
remain unclaimed. Only normal-window sidebar requests can operate these pins.
Favorites and Spotlight do not gain a new cross-extension split protocol here.

Legacy recipes have no original Space provenance. Migration chooses the first
stable Space ID once and persists its destination, announces it in the existing
status area, and preserves a one-time legacy backup. Migration opens no tabs.
Users can move resulting closed pins normally. Each bookmark creation uses the
shared canonical bookmark writer and a durable intent. Only a returned creation
ID or an explicit recovery choice authorizes association. Known no-write failures remove the intent so later explicit
attempts may retry; an unknown actual create is not retried or adopted by URL.
Independent recipes still migrate, and the status area reports retained failures.
Unconfirmed intents expose the bounded explicit review described below; no
automatic retry or identity inference is performed.

Intentional removal reclaims the recipe and pin record atomically on the next
pin/migration action, so removed pins do not reappear or permanently consume the
100-active-recipe limit. It never deletes live pages. Legacy backup data is kept.
An older build ignores the new metadata and may show an inert/unavailable marker;
restore a compatible backup rather than treating a marker as a normal web page.

## Verification

`node --test tests/unit/split-pin*.test.js tests/unit/saved-splits.test.js
 tests/unit/today-split-ui.test.js tests/unit/sidebar-pin-initialization.test.js`
plus the full unit suite and `npm run build`.

The native paired Chrome fixture exercises the ordinary pin row: focus without
duplication, missing-witness behavior without URL guesses, close retaining its
pin, reopen, and unpin retaining live pages. Helium acceptance remains separate.

## Interrupted creation review

A compact **Review saved pair recovery** button appears only for pending/deferred pin receipts. Opening it does not adopt anything. **Use this bookmark** explicitly associates the selected exact marker (ID, title, Space and folder shown) with the displayed saved pair after fresh validation. Matching URLs alone never confer ownership. Other copied markers are untouched, and recovery neither opens tabs nor reconstructs live witnesses.

If no marker is visible, **Keep recipe for later** retains the recipe and marks its receipt deferred. This releases the global pending-save block without retrying creation; later migration also skips it. The review remains available if a late marker appears. Recipes count toward the existing 100-pair safety limit. Creating a replacement when the old marker is permanently missing remains a separate, unimplemented explicit flow; no uncertain creation is silently replayed.

The first recovery/defer mutation atomically keeps a one-time `splitPinRecoveryBeforeV1` snapshot of pin metadata and recipes. The new deferred phase is not understood by earlier experimental #86 builds; those builds reject this metadata instead of changing it. Rollback after deferral therefore requires a compatible build or a deliberately restored, verified pre-recovery backup. Do not simply downgrade to an earlier #86 build and expect pending/deferred operations to work.

## Dragging live pairs between Pinned and Today

Drag either member of an intact adjacent Today split into a Pinned root or folder
slot to save one named pin. This preserves both original panes and their native
split; ordinary Rename remains optional. The displayed destination order is
validated against the canonical bookmark order before creating the marker.

Drag a live compound pin into Today to remove that saved pin while keeping both
panes open as one adjacent Today block. This is permanent unpinning, not a second
closed shortcut. A closed pin has no Today drop. Another window's surviving
instance blocks this action; close that instance first. The action cannot insert
between another native pair's members. Cross-Space live moves and cold witness
reconstruction remain outside this feature.

These operations recheck exact pane snapshots, ownership, native partition and
destination order. Uncertain bookmark or storage outcomes stop without opening,
closing, or recreating panes. A reported partial result requires refresh, not an
automatic retry. Hosted acceptance uses trusted drag events and verifies current
hit-testing before release; it does not substitute synthetic drops for input.

### Experimental explicit focus link (local reconstructed prototype)

`Attach open Split View…` offers an explicit current native pair in the active
Space/window. No default selection, URL adoption, tab creation, rebuilding or
navigation occurs. It stores a separate `storage.session.splitPinFocusLinksV1`
receipt, not a `splitPinInstancesV1` witness. The pair remains in Today and gets
no saved-pin close/release/move/recovery authority. A normal pin click revalidates
exact IDs, membership, Space, marker and recipe, then activates one exact pane.
It does not prove the pair's historical identity. Only HTTP(S) settled panes are
offered in this bounded prototype.

The advisory link survives service-worker suspension, not a cold browser restart
or extension reload/update. A stale/pending/malformed scoped receipt blocks
silent fresh opening. Review the chooser to reattach, or explicitly remove the
link while keeping the panes. A later ordinary click checks for possible open
pairs again. Existing strong witnesses retain their original behavior.
Chooser capabilities expire in two minutes and on native/bookmark lifecycle
changes; reopening a chooser invalidates older choices in that worker.

The initial split actions use the existing shared SpaceStore queue. Storage and
native tabs are not one atomic transaction. Pending and final receipt readback
plus lifecycle fences detect uncertainty; rollback only replaces the exact
attempted receipt, never a newer scoped link. Lost acknowledgement plus failed
cleanup may leave an advisory record, never ownership or a confirmed-success
claim. Every later focus checks the record again. The initial focus action
requires a matching native acknowledgement and a fresh observation of the same
active pane, with the structural lifecycle generation unchanged. The
verification-only follow-up below does not enter or hold the queue.

An obsolete advisory record ceases vetoing a new explicit choice only after
proof its original tabs left that window, its Space/root disappeared, its exact
marker/recipe disappeared, or its original marker ID is absent. It is not deleted
or adopted by URL. If obsolete scope revives, overlapping links fail closed until
explicit unlink. Same pin instances in different windows remain independent.
This is not automatic inline reattachment or cold-restart recovery.

Focus verification treats well-formed title/favicon-only tab updates as cosmetic,
without relaxing the chooser or attachment fence. Unknown or structural events
fail closed. A loading observation cannot confirm the initial activation. For
a direct saved-pin click from the sidebar only, if activation was acknowledged
and the exact pair is still loading, the sidebar can show a pending notice and
request one read-only confirmation. A loading revision change alone does not
qualify, including an observed loading-to-complete cycle with no pane still
loading after activation.

The follow-up uses a worker-local, one-use token for the same window, Space,
bookmark folder, and pin. It waits about 300 ms outside the shared queue and
only starts proof when the observed queue tail is stable. The ticket has a
1,100 ms deadline from issue. The proof checks the exact pair, active pane,
both panes complete, current Space, marker, recipe, and advisory receipt,
plus the absence of conflicting links or saved ownership. Changes to intent,
the queue, relevant focus or session state, or proof lifecycle observations
can invalidate the result. The sidebar clears only the pending notice it
still owns for that click and view; a late result cannot replace a newer
notice.

If the follow-up cannot confirm, times out, or was never offered, focus remains
unconfirmed; the advisory link is kept. There is no polling for tab completion,
second activation, automatic retry of the action, or fresh-pair fallback.
The confirmation check never changes tabs, bookmarks, or stored links.
