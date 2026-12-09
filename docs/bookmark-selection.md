# Select bookmarks and add a batch to Favorites

Arcify can select visible bookmark rows in the current Space and add them to the
shared saved Favorites list with one drag. Your original bookmark records stay in
their folders. This does not import folder contents or move bookmarks.

For live Today tabs, see [Select Today tabs and save a named folder](today-tab-selection.md).
Pinned and Today selections have a section boundary: selecting in one clears the
other, and Shift ranges never combine their different identities.

## Selection

- **Ctrl-click** on Windows/Linux or **Cmd-click** on macOS toggles a bookmark.
- **Shift-click** selects the visible range from the anchor. Ctrl/Cmd+Shift-click
  adds that range to the existing selection.
- An ordinary click still opens or activates the bookmark and clears the selected
  batch. That bookmark becomes the range anchor while its exact saved identity
  remains visible in the same Space/window view. A following Ctrl/Cmd-click on
  another row includes that first bookmark in the batch once. Explicitly
  deselected bookmarks are not re-added by later toggles. Finishing asynchronous opening
  bookkeeping does not reactivate that tab over a newer user tab choice.
- Internal refreshes retain visible selection for the same saved bookmark IDs,
  parents and saved URLs in the same Space/window, including a closed bookmark
  becoming live. A later drag captures the current rows and live bindings.
- Escape or a background click clears selection. Switching Spaces, reloading the
  sidebar, or losing the source context resets it. Leaving focus clears a selected
  batch; a still-valid logical range anchor may remain until its context changes.
- Ranges follow the current displayed order, including visible rows projected from
  a collapsed folder. Hidden descendants are excluded. Folder headers are not
  selected and range selection never expands a folder.
- Close/remove, rename, links and other interactive controls retain their own
  actions rather than toggling the row. A modifier click on an ordinary favicon
  selects without navigating.

Selected rows have visible feedback and an announced count. Dragging a selected
row keeps the whole selection. Dragging an unselected bookmark starts a singleton.
You can select at most **100 bookmarks for one Favorites drop**; larger drops are
refused explicitly, not truncated.

## Collapsed folder contents hint

Hover over a collapsed pinned folder's title or toggle for the immediate saved
item count and up to three labels from the current rendered bookmark snapshot
in its display order. The existing
toggle also exposes the hint as an accessible description, with the folder name
in its action label. A nested folder counts once, not once per descendant; a
saved Split View counts once, regardless of its live panes. Live bookmark rows
shown beneath a collapsed folder do not add to the count. Blank or recognizable address-like
titles use generic labels; bookmark addresses are never used as fallback
labels, and long titles are shortened. Expanded folders and
active rename editors do not show the hint. This is a native browser tooltip
and a text description, not a searchable or interactive preview; hover or focus
alone does not open the folder or change saved state.

## Drag into Favorites

The native drag carries a bookmark count. The insertion line and hover message
show the destination for the ordered batch. Release there to add/reopen the exact
selected bookmark identities in their visible order. Same-URL bookmarks remain
separate Favorites; URL equality is never used to merge them.

New live instances open as inactive native pinned tabs in the source window.
Existing exact instances are reused and keep their existing focus. The saved list
is shared across Spaces/windows, but this drop does not open tabs in other windows
or switch Spaces. Retained icons and the native Ctrl+W pinned-tab confirmation keep
their existing behavior.

Favorites support HTTP and HTTPS bookmarks up to 16,384 URL characters. In a
mixed batch, unsupported links
(such as an extension’s own page) are **skipped**, with each skipped bookmark’s
title and reason shown in the result. Supported bookmarks are added in their
visible order. An all-unsupported batch makes no changes. Skipping does not
delete or change any source bookmark, and does not permit navigation to extension
or browser-internal URLs.

The initial batch destination is **Favorites only**. Dropping a selected batch on
a Space, folder, temporary-tab list or other legacy single-item destination is
rejected. It must not silently move only the physical row being dragged.

## Find and reveal saved links in a folder

Right-click a saved folder header (or focus it and press Shift+F10) and choose
**Find in saved folder…**. The search lists supported saved web links from that
folder and nested folders, in the current saved-pin display order. Type a title,
URL, folder name, or several search terms. Same-URL bookmarks remain separate
results and show their folder path and occurrence order. Unsupported items such
as internal browser pages and saved Split View markers are omitted and counted.
The search stays local; it does not load page content or search live tab URLs.

Choose a result with the mouse, or Tab to it and press Enter. Arcify checks the
exact saved folder and current Space again, expands only the selected folder's
ancestor path, and focuses the existing saved row. **It does not open a page.**
Activate that row separately with a click or Enter if you want to open or focus
the page. Only the explicit reveal changes the normal folder-collapse preference;
it does not move, rename or delete bookmarks, alter Space/tab ownership or
change Favorites. Escape or Close returns to the original folder header when
still current; outside dismissal does not move focus. A changed or ambiguous
folder/Space requires reopening the search; nothing is guessed or retried.

Results are a captured saved-folder snapshot, not a live search index. The first
100 matching results are shown; narrow the query for more. Very large folders
are refused rather than partially mistaken for the complete folder. This is an
explicit search-and-reveal convenience, not an automatic hover preview or direct
one-click page activation. Tests cover exact duplicate identity, stale and
cancelled reads, and native pointer/keyboard reveal; browser results are recorded
separately in CI.

## Changes and partial failures

The selection freezes exact IDs and source context when dragging starts. A changed,
hidden, deleted, moved or rebound source invalidates that frozen drag rather than
silently shrinking the batch. A changed visible view or order, including replacement
rows or unrelated visible additions, also requires a fresh drag; nothing replays
automatically. The background writer checks the entire selection before starting,
then rechecks each source as it processes the batch serially. Missing, moved,
changed, or wrongly bound sources are still errors, including an unsupported
bookmark whose identity changed; they are never converted into URL-type skips.
A stale source found during the whole-selection preflight prevents every write.

Chrome operations are not a transaction. If a later operation fails, completed
entries stay in Favorites and the remaining entries are not attempted. The status
reports completed, failed and unattempted counts. A failed entry can already have
a saved record or an uncertain live-tab result; the operation does not close pages
or delete records to roll back.

If the worker/connection ends before a result arrives, completion is unknown. Check
Favorites before another explicit drop. There is no automatic retry. Exact saved
identities and session receipts protect repeated drops from opening duplicate
instances; an uncertain creation can deliberately block further automatic opening.
Full-browser restart identity limitations remain documented in the
[Favorite lifecycle guide](favorites-drop.md).

## Implementation and verification

The selection is temporary sidebar state, not another workspace database. The
single existing background writer owns saved Favorites and live bindings. This
feature adds no permission or cross-extension protocol requirement; standalone
Arcify and the existing paired Spotlight build remain compatible.

Automated coverage includes real production-module/DOM tests for modifier ranges,
source provenance, collapsed/changed rows, controls, partial failures and uncertain
receipts. The paired Chrome scenario uses genuine Ctrl/Shift mouse input and native
dragging, checks the visible selection/count and insertion-line pixels, and verifies
source bookmarks, exact live IDs, shared ordering and other-window isolation.
Actual browser-run results are recorded in the CI artifact, not implied by unit
checks. Native Helium side-panel layout, macOS Cmd input and OS drag-image appearance
remain separate manual checks.

### Interaction references

Zen's selected-tab drag and Essentials routing, plus Firefox's visible-tab range
selection, were reviewed as interaction references. They operate on browser tabs,
not Arcify bookmark records. Arcify's implementation is independent; no Zen/Firefox
source was copied or adapted. Zen's relevant source is MPL-2.0; its internal APIs
and container restrictions were not treated as extension APIs or Arc parity.

- [Zen selected-tab drag](https://github.com/zen-browser/desktop/blob/f3dbe29d6a94353f13168bfd29e74bf622edf218/src/zen/drag-and-drop/ZenDragAndDrop.js)
- [Zen Essentials routing](https://github.com/zen-browser/desktop/blob/f3dbe29d6a94353f13168bfd29e74bf622edf218/src/zen/tabs/ZenPinnedTabManager.mjs)
- [Zen license](https://github.com/zen-browser/desktop/blob/f3dbe29d6a94353f13168bfd29e74bf622edf218/LICENSE)
- [Firefox selection handlers](https://github.com/mozilla/gecko-dev/blob/master/browser/components/tabbrowser/content/tab.js)

## Dismiss a result message

Use **Dismiss sidebar message** (the × button beside the result) to reclaim the
space below Favorites. It is a normal keyboard-focusable button: Tab to it and
press Enter or Space. Dismissing affects only this sidebar's message; it does not
remove Favorites, change your selected bookmarks, or retry an operation. A new
operation displays its new result, even when its wording matches the dismissed
one. Pending operations and drag previews cannot be dismissed. Canceling a drag
restores any undismissed prior result, including a warning or partial failure.
