# Closing a sidebar selection with the keyboard

Use Tab to focus a row, Space to toggle it in the current selection, or
Shift+Space to add a visible range. Ctrl/Cmd-click and Shift-click also work.

With a selection, focus any selected row and press unmodified Delete to close
the selected live tabs. Saved pins remain saved, and closed pins are ignored.
If keyboard focus leaves that selection (including by Tab navigation or focus
restoration after row removal), Delete refuses rather than silently replacing
the selection and closing an unrelated focused row. Press Escape to clear the
selection, then Delete on the desired row to deliberately close that one tab.
An explicit context-menu action still targets the clicked row or its selection.

Ctrl/Cmd+W remains browser-owned. No native tab highlighting is performed.
See [the earlier Ctrl+W research](ctrl-w-research-deferred.md) for the reasons
the reserved shortcut is not overridden. Live closes still use the existing
worker's validation and are not atomic across the browser and extension.
