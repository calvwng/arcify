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

Run the opt-in historical characterization from the repository root:

```sh
node --test tests/research/group-history-interleaving.test.js
```

These assertions describe the sticky/subset history observed in this investigation, not a desired future release invariant. A safe prevention can make this characterization fail without causing a regression. Default unit CI separately checks the synthetic inventory's observable non-guessing, saved-pin and Today membership, successful Move/close, and cross-window isolation (`node --test tests/unit/group-history-interleaving.test.js`); it does not require the old subset/precedence shape to persist.

Both arms use current production initialization, restore, persistence, tab-event listeners, and the real Move entry point; Chromium APIs and input timing are synthetic. The initial window contains the two distinct equal-URL saved pins and five independently witnessed Today tabs. A second window is held constant.

| Check | Stable warm reload | One unrelated page present only during warm reload |
| --- | --- | --- |
| Original record after reload | Seven slots, still ordinary | Same seven IDs, signature and placements; now marked subset. The unrelated page acquired no witness. |
| After removing that extra and reinitializing | Still ordinary | Still subset: returning to the same geometry does not erase the flag. |
| Observed creation of the future Move target | Extends the same ordinary record to eight slots / six placements | Creates a six-member explicit subset: five old Today tabs plus the new active tab, not either saved pin. The old record now points to it. |
| Later actual Move and close callbacks | Correct destination; original full record returns to seven slots | Correct destination. The source-record predecessor survives both closes because its five other tabs are still live. |

In this model a unique extra native slot during a same-epoch warm initialization is **sufficient** for the first transition: `restoreDurableLayout` maps the old signature inside the larger live window and marks it as a subset. A later creation then takes the explicit-extra path. No pairing rotation or user Move is needed to demote the original record. After a synthetic rotation with no subsequent creation chain, the modeled window is **not** withheld in either arm. The initial mixed history alone is insufficient. This does not prove that a particular hosted run had exactly this timing.

## What happens if just the historical ledger changes?

We compared the sealed ledgers on either side of the seven sync-off creations without editing any recorded choice, override or retirement. Within each original run, the early and late target window had the same seven native IDs, committed URLs, indices, two saved-pin bindings, and five Today memberships/order. The browser identity epoch and generation changed between the observations.

The offline replay calls the production explicit-witness restoration, layout initialization, layout restoration and native-group deferral predicate against disposable in-memory API responses. “Identity” means the **whole** witnessed prefix/rank checkpoint and the receipt-matched epoch, not the epoch token alone. Each cell was tested twice, with the early and late native/canonical readback; exchanging those readbacks made no difference.

| Recorded sequence | Early identity + early ledger | Early identity + late ledger | Late identity + early ledger | Late identity + late ledger |
| --- | --- | --- | --- | --- |
| #101 failed; #142 failed | Allow | Allow | Allow | **Defer** |
| #142 passed; #148 passed | Allow | Allow | Allow | Allow |

All 32 endpoint runs retained canonical membership, all restored explicit witnesses and availability of both other windows. “Allow” means **not reserved by the layout guard**, not that Chrome executed a grouping call. The original artifacts separately record the actual browser outcomes.

The intermediate controls matter. Holding the final, shortened window and late identity fixed, the pre-creation ledger allowed in all four runs; a ledger captured immediately after the **first** creation deferred in all four, as did the other intervening distinct ledgers. At the intermediate point the extra fixture tab was still legitimately part of the recorded history, so replaying it against the already-shortened window is **not** itself evidence of a defect. The divergence comes after cleanup/identity turnover: the green runs regain an ordinary, current seven-slot record while the red runs keep the mixed lineage. In the red first-creation comparison, the previously usable five-placement record has acquired a direct edge to a six-member creation record; its override list is still empty at that point. The final red endpoint also has the separate 13-override obstacle described above.

**Limit of the comparison:** Early identity with late ledger (and vice versa) intentionally combines individually valid inputs whose rank fingerprints do **not** match. These are counterfactual predicate tests **after** canonical membership has been supplied, not complete recovery snapshots or safe state migrations. Even matched-time captures are not atomic or a dump of the running worker. The model assumes the matching receipt identity is accepted, has no worker-only pending creations/close observations or extra peer replay, and never applies a historical bundle to a real profile. Nothing here warrants reusing an old epoch or deleting history.

For reproduction, download the four original artifacts linked above and run:

```sh
node scripts/replay-group-history-checkpoints.mjs red-101.zip green-142.zip red-142.zip green-148.zip
```

The script accepts them in any order, checks each ZIP against its registered SHA-256, refuses other inputs, and never downloads, starts Chrome or writes storage. It checks 32 endpoint combinations and nine distinct interim/initial ledgers per run.

The CLI prints only a comparison table on success and a generic error on failure; it does not print local file paths or assertion diffs. The ZIPs are local inputs, not repository fixtures. Actions artifacts expire according to their retention window and may require authorized GitHub access while available. If an original has expired and no authorized, digest-matching local copy remains, this exact comparison cannot be reproduced; a newly generated ZIP or a real browser profile is not a substitute. Even these disposable test receipts can include full tab URLs, bookmark contents, browser/session identifiers and other detailed storage evidence. Do not commit or republish the ZIPs, extracted reports, or raw assertion failures; retain originals only in an appropriate authorized local workspace. Share the sanitized aggregate comparison and public artifact references/digests instead.

**Holdout:** After freezing the four-run comparison, the same predicates were applied to the [#159 failing artifact](https://github.com/calvwng/arcify/actions/runs/47587618055/artifacts/15961706082). Its failure was already known; what was not used to fit the comparison was its eight-cell pattern. All eight combinations followed the red pattern, with no change to membership, restored witnesses or the other windows. Its seven-slot record had only **one** blocking direct newer choice, an unretired six-slot record; a retired direct edge is not necessary. Add the original #159 ZIP as a fifth argument to reproduce. This is a check on a separate run, not a blind prediction of its failure or an estimate of failure frequency.

The #149 and [#162](https://github.com/calvwng/arcify/actions/runs/47589316276/job/145891693899) 38/49 failures occurred *before* this scenario. Offline replay confirms both had one moved, ungrouped tab and no native destination mapping. Neither captured the sealed layout at that point. [The separate diagnostic](https://github.com/calvwng/arcify/pull/170) captures counts only if that particular failure recurs.

## The native grouping gap precedes the confirmed Move

In the first natural failure with [the #170 diagnostic enabled](https://github.com/calvwng/arcify/actions/runs/47616473627/artifacts/15972994578), the real single-tab Move put the *same* tab in the destination Space in Arcify and the authenticated Spotlight snapshot. It still had no native group. The later, separately sampled, sealed v4 ledger had zero ordinary records bound to that window, one non-choice subset, 20 unretired explicit-choice records and 19 retired records. **None of the unretired window-bound records matched both the moved tab’s ID and URL**, not even as an unplaced slot. Fifteen outgoing links led to unretired choices and 13 to retired choices. An edge count does not show which guard ran; none of these counts is a current ownership verdict.

The native readback at the earlier Cancel checkpoint narrows *when* these six original runs diverged:

| Same stage in each recording | First Move timed out: [#162](https://github.com/calvwng/arcify/actions/runs/47589316276/artifacts/15962027443), [#180](https://github.com/calvwng/arcify/actions/runs/47599481228/artifacts/15966436506), [#159](https://github.com/calvwng/arcify/actions/runs/47616473627/artifacts/15972994578) | First Move passed: [#170](https://github.com/calvwng/arcify/actions/runs/47601670379/artifacts/15967468407), [earlier #159](https://github.com/calvwng/arcify/actions/runs/47587618055/artifacts/15961706082), [earlier #142](https://github.com/calvwng/arcify/actions/runs/47579716319/artifacts/15958495671) |
| --- | --- | --- |
| At the end of the previous sync-off reload | 0 Space mappings in the target window; 5 of 14 native tabs in existing groups | Same |
| Next sync-on, before confirming any Move | 0 mappings; neither existing destination tab in any native group | 4 mappings; both existing destination tabs already in their Space’s group |
| After the confirmed Move | 0 mappings; none of the 3 destination tabs in any native group | 4 mappings; all 3 in the destination group |

A Space mapping is Arcify’s recorded link between a Space and a native group in one window. Zero mappings does **not** mean Chrome had no groups. The two other windows retained their mappings across the positive Move in all six runs. Two of the Move-pass controls failed *later*, at Today creation; they are controls for the first Move, not green full runs. These selected reports do not estimate frequency.

The other windows are a useful control **across setup**, not just across the positive Move. The sync-off read had zero recorded mappings in all three normal windows. By the sync-on Cancel check, both other windows had acquired one mapping apiece in every recording. Each pointed to a real native group with the exact members of its mapped Space in native strip order. The number of real, grouped tabs in the affected window differed sharply:

| Affected window, sync-off reload → sync-on Cancel | Early Move timeout (3 recordings) | Move passed (3 recordings) |
| --- | --- | --- |
| Native groups | Same three IDs and member sets at both snapshots | Three old IDs absent; four differently numbered mapped groups |
| Native tabs grouped | 5 of 14 → 5 of 16 | 5 of 14 → 16 of 16 |
| Seven surviving tabs with the same ID, window and committed URL | Five still in the same group ID; two still ungrouped | All seven in different group assignments; neither formerly ungrouped tab remained ungrouped |

This rules out “no window had been projected by Cancel,” not a transient global delay or any specific worker decision. The target already had three real native groups and no mapping just *before* its prior witnessed reload in all six recordings. The before/after snapshots do not prove uninterrupted native group lifetime, which code wrote a mapping, or who originally created those groups. Do not infer Space ownership from a reused ID or a group’s name.

The useful bracket is **between the last sync-off reload and the next sync-on Cancel checkpoint**, not inside the confirmed Move. That interval includes closing the previous fixture, restoring settings, enabling sync, creating new fixture pages and pins, and selecting the source. These data do not identify which event diverged or establish that the historical ledger caused it. The Options status applies to its own window; in the latest #159 run the existing Options tabs belonged to another window. Opening or moving Settings after failure would change the window we are trying to measure. Leave the native acceptance gate and restore safeguards unchanged.

To compare these six SHA-256-allowlisted ZIPs in any order, run `python3 scripts/compare-grouping-move-boundary.py <six-original-zip-paths>`. The script needs no network, browser, or extension, never extracts to disk, and prints aggregate counts only. Use the original authorized artifacts; do not publish raw ZIPs, report JSON, tab URLs or identifiers. If a digest-matching original is unavailable after expiry, this exact comparison cannot be rerun.

## Repair boundary

- Do not retire the entire mixed cohort because one member closed, disregard newer user choices, globally remove override witnesses, infer ownership from an old epoch, or upgrade an equal-geometry subset to ordinary. The mixed history still covers live members; a later cold startup is a different ownership decision.
- A blanket “keep the full window pending while any extra exists” is not an acceptable fix either: a genuine extra tab may stay open indefinitely and block otherwise legitimate work.
- The smallest informative next observation is the **first persisted ordinary-to-subset transition**, plus whether the extra tab had a genuine current creation and whether its tab ID/owning Space was independently proved. A safe future prevention or worker-local projection proof must check every affected member (including any distinct saved pins), the latest epoch and native window, while keeping unrelated windows and cold restore unchanged.
