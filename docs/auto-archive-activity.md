# Automatic Archive activity observations

Automatic Archive is opt-in. A previously unseen inactive Today tab starts a full configured idle interval at its first eligible sweep; no tab is closed just because Arcify lacks a timestamp. The native `lastAccessed` field, where available, can extend the grace period but cannot make an unobserved tab eligible. Activity is serialized and rechecked inside the owning Space operation. A visit, interval change, or disable action before native closure revokes automatic cleanup.

Tab IDs are scoped to the browser session. The `tabLastActivitySessionV1` session-storage map is retained across service-worker suspension, but a fresh browser session or extension reload starts fresh observations. The legacy local `tabLastActivity` map is not migrated, trusted, or deleted: it cannot prove that its numeric ID still denotes the same live tab. Recent-tab ordering uses current-session timestamps and native recency when available, rather than reusing that old map.

An unissued automatic close can be canceled after the archive write. The archive store restores the exact prior history only if the complete post-write list is still the one it confirmed; it does not overwrite an unexpected divergent history. Browser tab closure and storage writes are not atomic. A rejected or uncertain native close is never replayed automatically in the same sweep.

## Changing the interval

Settings and the sidebar Archive both edit whole minutes, including custom values under 15 minutes. Common hour/day choices are available as suggestions. An input draft is not saved while typing; only a valid committed change updates the setting. Clearing the field, entering zero or fractional minutes, or changing a different setting never substitutes a shorter default. This does not change how the scheduler measures inactivity.
