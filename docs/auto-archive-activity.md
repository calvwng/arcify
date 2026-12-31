# Automatic Archive activity observations

Automatic Archive is opt-in. A previously unseen inactive Today tab starts a full configured idle interval at its first eligible sweep; no tab is closed just because Arcify lacks a timestamp. The native `lastAccessed` field, where available, can extend the grace period but cannot make an unobserved tab eligible. Activity is serialized and rechecked inside the owning Space operation. A visit, interval change, or disable action before native closure revokes automatic cleanup.

Automatic cleanup leaves a tab open when its address cannot be reopened from Archive, including the built-in New Tab page. A skipped page does not prevent other eligible tabs from being archived. Explicit manual archiving is unchanged.

Tab IDs are scoped to the browser session. The `tabLastActivitySessionV1` session-storage map is retained across service-worker suspension, but a fresh browser session or extension reload starts fresh observations. The legacy local `tabLastActivity` map is not migrated, trusted, or deleted: it cannot prove that its numeric ID still denotes the same live tab. Recent-tab ordering uses current-session timestamps and native recency when available, rather than reusing that old map.

An unissued automatic close can be canceled after the archive write. The archive store restores the exact prior history only if the complete post-write list is still the one it confirmed; it does not overwrite an unexpected divergent history. Browser tab closure and storage writes are not atomic. A rejected or uncertain native close is never replayed automatically in the same sweep.

## Alarm reconciliation

Within the living background worker, settings events request reconciliation of only the named automatic-archive timer. Obsolete requests skip their reads or writes; a new request that arrives during an issued timer operation waits for its settlement and rereads actual settings. This does not serialize or delay the user's editor writes, nor change the per-tab idle/ownership guards. Timer reconciliation is not durable transaction ordering across worker restarts. Browser API operations must settle, and automatic sweeps continue to independently recheck current opt-in, interval and tab identity.

## Changing the idle interval

Both Settings and the sidebar Archive use positive whole minutes. The sidebar also offers common hour/day durations as suggestions. Editing text, clearing the field, or entering an invalid value does not authorize any storage write; a valid committed change updates only the interval key. The opt-in switch remains independent. An unconfirmed save asks you to reopen Archive and check the stored value rather than automatically repeating it. A new editor displays the stored value without rounding it to hours.

This is a configuration-input guarantee, not a new scheduler or cross-device ordering guarantee.
