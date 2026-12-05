# Migrate saved links from Arc without losing their structure

**Start with a copy.** Keep the original Arc export untouched and open it locally to check its date, source profile(s), Space names and expected links. Use a new, unsynced destination browser profile for your first test. Do not replace an existing profile or change the original Arc data. Browser exports can contain private URLs; keep them local.

## Choose the right input

- Arc's [official export](https://resources.arc.net/hc/en-us/articles/25583851606039-How-Do-I-Export-My-Data-from-Arc) is **Arc Data Export.md**. On Windows, open Arc Settings with Ctrl+, then Advanced → Export Spaces and tabs → Export Data. This is a readable per-Space link list, **not** a bookmarks HTML file or a restorable browser session. Keep a current copy before desktop Arc stops working on December 22, 2026. December 15 is the separate deadline for requesting account data, not the local link-export deadline ([timeline](https://resources.arc.net/hc/en-us/articles/44412972248471-Arc-Sunset-Key-Dates-and-What-to-Expect)).
- If you already have a browser-compatible **bookmarks HTML** export, import a copy through the destination browser's bookmark manager. Otherwise, create the folders and a few representative bookmarks by hand from the Markdown. Arcify itself does not parse the Arc export. Do not assume a third-party conversion preserved titles, hierarchy, duplicates or order: compare the result with the source before adopting it.

## Check Arcify in the disposable profile

1. Install Arcify in that profile and open its sidebar once so it creates its own **Arcify** bookmark root. In the browser's bookmark manager, put a **copy** of one Space's folder directly under that existing root. Don't add another folder named Arcify or a profile wrapper there: direct child folders become Spaces. Keep different source profiles separate if their logins or bookmarks should remain isolated.
2. Open the sidebar, switch to the test Space and expand its folders. With **Show new tabs at the top** off, compare the sequence under each parent, not just total link counts. On an existing setup previously saved Space order is retained; newly discovered Spaces append. Check two bookmarks with different titles but the same URL, a child folder, and an empty folder. Close/reopen the sidebar and compare again.
3. Links in folders named **Favorites** or **Today Tabs** are still saved bookmarks. They should not silently open tabs, create live Today membership, or populate the cross-Space Favorites strip. Explicitly add only the Favorites or live pages you actually want.
4. A links-only export does not restore logins, sessions/forms, live tab identity, saved Split pairings, page state, or Arcify's own local metadata. A successful folder check is not a restart test. Before moving your daily workflow, separately test two windows with duplicate saved URLs, close/reopen a Favorite, and reopen an existing saved Split. Never infer which original tab was restored from its URL alone.

**Acceptance sample:** Put “First” and “Second” at the same URL under one Space, with a nested folder and a third link between them. Add an empty folder, plus a link each under “Favorites” and “Today Tabs”. Pass only if titles, duplicates, parents and sibling order remain intact and no link was opened by discovery. If something differs, stop in the scratch profile; keep the original export and record the first changed path.

## If comparing Dia instead

Dia's [official migration guide](https://resources.arc.net/hc/en-us/articles/44413129117591-Move-from-Arc-to-Dia) describes a **direct Arc import**, not importing the Markdown into Dia. Choose **Import as new profile**, not Replace. Each imported Space becomes a Dia Profile; profiles from the same original Arc profile can share browsing data. The guide describes nested folders becoming separate pinned groups. Dia's [November 12 release](https://www.diabrowser.com/release-notes/1-57-find-your-flow) added native group nesting up to eight levels on Windows and Mac; that does **not** establish what its importer does with older nested Arc folders. Run the same sample and compare parent paths. Dia Markdown export is not proof of a lossless round trip.

## What the repository tests cover

`tests/e2e/migration-bookmark-discovery.test.js` starts at the **post-import boundary**: a synthetic bookmark tree already exists in Chromium. It moves that sample folder into Arcify's root and checks the packaged sidebar after discovery and reload. It does not run Arc's exporter, Chromium's HTML import dialog, Dia, Spotlight, or a native Helium side panel, and does not use a real user's profile.
