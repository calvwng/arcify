# Why a closed Today tab can still matter to group projection

**Status:** mechanism reproduced; no production change, permissions change, or permission to change restore ownership. This is about optional native Chrome tab grouping. A tab being visually ungrouped does not by itself mean Arcify moved or lost it.

## What the two original failing runs establish

The [#101 full report](https://github.com/calvwng/arcify/actions/runs/47573834473/artifacts/15955971035) and [#142 full report](https://github.com/calvwng/arcify/actions/runs/47579716319/artifacts/15958495671) contain a seven-tab checkpoint with the correct native IDs, indices, URLs and five ordinary Today placements. The remaining two tabs are distinct saved pins at the same URL. In both failures the record is a **subset**, not a full-window authority. Two direct precedence edges point away from it:

- The older scroll-related subset was retired on individual-close evidence.
- The other subset contains six tabs: all five surviving Today tabs **and** the exact active fixture tab used in the earlier sync-on Today Move. Its recorded ID and URL match the original Move action. This record places the extra tab in the **source**, not the destination; a newer descendant records the destination. The real UI, canonical state and paired snapshot confirm the move to the destination and retain it across the subsequent extension reload. A historical source is not evidence that the Move failed.

At sync-off entry both reds had two newer five-member records containing the surviving Today tabs. Each of seven subsequent browser/Spotlight creations added another historical choice in the target window. By sync-on entry the newer five-member record pointed to a six-member record containing the earlier sync-off **creation**, distinct from the six-member **Move** history above. The twelve-member record at the end of that creation sequence retained all twelve native IDs through the following reload; before reload the fixture deliberately navigated one source tab to a different committed URL. The final cleanup kept only the five baseline Today tabs and two saved pins in that window.

At the later sync-on entry the three records with matching geometry (seven slots, five, five) all returned `ready` from the ordered-layout evidence function when replayed against the recorded native lists. All three also had 13 current-epoch override witnesses: just five still had their matching live tab and incarnation; the other eight were absent and outside the record's own bound IDs. For the seven-slot record an edge to an already-retired newer choice and the unretired mixed choice also prevent reuse. **A geometry match is not a restore decision.** The separate override/precedence gates remain material. The captured persisted inputs and native state are not atomic and are not a recording of the worker heap.

The [earlier #142 pass](https://github.com/calvwng/arcify/actions/runs/47576094172/artifacts/15957130634) and [#148 pass](https://github.com/calvwng/arcify/actions/runs/47580493908/artifacts/15958743576) performed the same successful Move from source to destination. Their ordinary seven-slot/five-placement record had no newer-choice edge at the compared checkpoints. All four ZIPs were checked against the authenticated Actions SHA-256 records before reading `report.json`. A later [#149 run](https://github.com/calvwng/arcify/actions/runs/47587448496/job/145885704210) failed **earlier**, at native Move projection. It did not capture a durable layout at that point. Its failure cannot be attributed to the above ledger.

## A causal model, with a control

Run `node --test tests/unit/group-history-interleaving.test.js`. Both arms use current production initialization, restore, persistence, tab-event listeners, and the real Move entry point; Chromium APIs and input timing are synthetic. The initial window contains the two distinct equal-URL saved pins and five independently witnessed Today tabs. A second window is held constant.

| Check | Stable warm reload | One unrelated page present only during warm reload |
| --- | --- | --- |
| Original record after reload | Seven slots, still ordinary | Same seven IDs, signature and placements; now marked subset. The unrelated page acquired no witness. |
| After removing that extra and reinitializing | Still ordinary | Still subset: returning to the same geometry does not erase the flag. |
| Observed creation of the future Move target | Extends the same ordinary record to eight slots / six placements | Creates a six-member explicit subset: five old Today tabs plus the new active tab, not either saved pin. The old record now points to it. |
| Later actual Move and close callbacks | Correct destination; original full record returns to seven slots | Correct destination. The source-record predecessor survives both closes because its five other tabs are still live. |

In this model a unique extra native slot during a same-epoch warm initialization is **sufficient** for the first transition: `restoreDurableLayout` maps the old signature inside the larger live window and marks it as a subset. A later creation then takes the explicit-extra path. No pairing rotation or user Move is needed to demote the original record. After a synthetic rotation with no subsequent creation chain, the modeled window is **not** withheld in either arm. The initial mixed history alone is insufficient. This does not prove that a particular hosted run had exactly this timing.

## Repair boundary

- Do not retire the entire mixed cohort because one member closed, disregard newer user choices, globally remove override witnesses, infer ownership from an old epoch, or upgrade an equal-geometry subset to ordinary. The mixed history still covers live members; a later cold startup is a different ownership decision.
- A blanket “keep the full window pending while any extra exists” is not an acceptable fix either: a genuine extra tab may stay open indefinitely and block otherwise legitimate work.
- The smallest informative next observation is the **first persisted ordinary-to-subset transition**, plus whether the extra tab had a genuine current creation and whether its tab ID/owning Space was independently proved. A safe future prevention or worker-local projection proof must check every affected member (including any distinct saved pins), the latest epoch and native window, while keeping unrelated windows and cold restore unchanged.
