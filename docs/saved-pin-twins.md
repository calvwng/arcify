# When two saved pins open the same address

Saved pins can share a URL while representing different shortcuts or accounts. Arcify keeps an open tab under its exact saved bookmark when it has that bookmark’s ID, even after navigation. Its saved title and normal pin actions remain available.

If several **already-pinned** open tabs or bookmarks could match, startup no longer chooses one by bookmark order, tab order, or a partially matching address. The bookmark rows remain available. Each unassigned open tab stays in **Pinned** as **“[native tab title] · saved pin not identified.”** Selecting that row focuses the existing tab; it does not rename, move, close, or relink anything. Selecting a closed bookmark can open it as a new tab. Ordinary Today tabs are not adopted. Search and Spotlight also use the native page title for an unidentified saved pin. Existing names are not erased, and a same-address Today tab keeps its own alias.

A single eligible legacy pin and a single matching bookmark in the same Space/window can still be associated. Pending destinations count as candidates, and duplicate bookmarks in different folders of the Space count together. This change does not overwrite earlier saved bindings, recover already-lost identity, or make raw bookmark metadata evidence for Chrome group mirroring. Matched status in the broader grouping check is not evidence the original pin identity was known.

### Startup cost

Already-correct pins and ambiguous twins are classified in one bookmark-tree pass. A large first-time restore of distinct, unbound pins can be slower: updating both a bookmark ID and a custom title rechecks the live tree, competing tabs and canonical ownership before and after each write. In a synthetic 160-tab comparison, this worst case required 641 subtree reads; the same fixture needed one when already bound or wholly ambiguous. This is an operation count, not a browser timing. A future optimization must still detect a new duplicate or a change of owner during a write.
