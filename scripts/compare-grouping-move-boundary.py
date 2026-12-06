"""Offline comparison of six digest-pinned *synthetic CI* artifacts; no browser or writes."""
import hashlib
import io
import json
from pathlib import Path
import sys
from typing import NamedTuple
from zipfile import ZipFile

# Key the labels to original Actions digests, never a caller-supplied filename.
KNOWN = {
    "1503563eba67e937434c0a5111aab0d8fc5313c8acb702e8e11b7aac7e1ffc1d": "#159 early",
    "90174e852a0c7006eb17efaeb7841c8907bbdfdf0e88a4285d8b312db5c7d2cb": "#180 early",
    "c113e0a434631bfa0e344e6f04ebfea8ddf6223dc6b221154565474b8d03164f": "#162 early",
    "ef0b8f5ad726104fcc2fd7ee4bdd308eea5907c060ecb162e3647bee506d00ba": "#170 green",
    "981de7a988a1de85d118343cf3ebb41511e54fd48b3a111f31c6d484bae69807": "#159 later",
    "64e4086a99abbf789b82a70c3f34e568062162b4a7883e41d062f9f35c0de9c1": "#142 later",
}

def require(value):
    if not value:
        raise ValueError("Invariant failed")

def one(rows):
    value, = rows
    return value

def load(path):
    # Hash and then parse the same bytes; never extract a file or trust its path.
    with Path(path).open("rb") as f:
        data = f.read(32 * 1024 * 1024 + 1)
    require(0 < len(data) <= 32 * 1024 * 1024)
    digest = hashlib.sha256(data).hexdigest()
    label = KNOWN[digest]
    with ZipFile(io.BytesIO(data)) as z:
        item = one(i for i in z.infolist() if i.filename == "report.json")
        require(0 < item.file_size <= 128 * 1024 * 1024)
        return label, json.loads(z.read(item))

class Projection(NamedTuple):
    mappings: int
    tabs: int
    grouped: int
    groups: int
    members: int
    members_grouped: int
    members_in_destination: int

def observe(s, window, destination):
    tabs = {t["id"]: t for t in s["tabs"] if t["windowId"] == window}
    require(len(tabs) == sum(t["windowId"] == window for t in s["tabs"]))
    groups = {g["id"] for g in s["groups"] if g["windowId"] == window}
    owner = one(sp for sp in s["spaces"] if sp["id"] == destination)
    members = [tabs[i] for i in owner["spaceBookmarks"] + owner["temporaryTabs"] if i in tabs]
    mapped = s["projection"].get(f"{destination}:{window}")
    require(mapped is None or mapped in groups)
    maps = sum(k.endswith(f":{window}") for k in s["projection"])
    return Projection(maps, len(tabs), sum(t["groupId"] >= 0 for t in tabs.values()), len(groups),
            len(members), sum(t["groupId"] >= 0 for t in members),
            sum(mapped is not None and t["groupId"] == mapped for t in members))

def compare(report):
    fixture = report["fixture"]
    window = fixture["windowA"]
    off, on = report["todayMoveSyncOff"], report["todayMoveSyncOn"]
    require(off["groupSync"] is False and on["groupSync"] is True)
    prior = one(c["after"] for c in off["checkpoints"] if c["phase"] == "witnessed-extension-reload")
    cancel = one(c for c in on["checkpoints"] if c["phase"] == "destination-choice-cancelled")
    before = cancel["after"]
    source = before["activeSpaceId"]
    base = f'{fixture["base"]}/today-move/{on["nonce"]}'
    destination_ids = {one(t["id"] for t in before["tabs"] if t["windowId"] == window and
                           t["url"] == f"{base}/destination-{suffix}") for suffix in ("one", "two")}
    dst = one(sp["id"] for sp in before["spaces"] if destination_ids <= set(sp["temporaryTabs"]))
    require(dst != source and dst != fixture["spaces"]["empty"])
    positive = [c for c in on["checkpoints"] if c["phase"] == "active-single-moved"]
    if positive:
        final = one(positive)["after"]
        move = "passed"
    else:
        prefix = "Timed out waiting for exact identity/order move and settled native projection; last observation: "
        require(report["failure"]["message"].startswith(prefix))
        final = json.loads(report["failure"]["message"][len(prefix):])
        move = "timed out"
    active_url = f"{base}/active"
    active = one(t for t in before["tabs"] if t["windowId"] == window and t["active"] and t["url"] == active_url)
    for s, owner, expected in ((before, source, destination_ids), (final, dst, destination_ids | {active["id"]})):
        tab = one(t for t in s["tabs"] if t["id"] == active["id"])
        require(tab["windowId"] == window and tab["url"] == active_url and not tab["pinned"] and tab["active"])
        require(one(sp["id"] for sp in s["spaces"] if tab["id"] in sp["temporaryTabs"]) == owner)
        require(s["snapshot"]["windowId"] == window)
        require(one(t["spaceId"] for t in s["snapshot"]["tabs"] if t["id"] == tab["id"]) == owner)
        ids_here = {t["id"] for t in s["tabs"] if t["windowId"] == window}
        dest = one(sp for sp in s["spaces"] if sp["id"] == dst)
        members = [i for i in dest["spaceBookmarks"] + dest["temporaryTabs"] if i in ids_here]
        require(sorted(members) == sorted(expected))
        for i in destination_ids:
            row = one(t for t in s["tabs"] if t["id"] == i)
            require(row["windowId"] == window and not row["pinned"] and
                    row["url"] in (f"{base}/destination-one", f"{base}/destination-two"))
            require(one(sp["id"] for sp in s["spaces"] if i in sp["temporaryTabs"] + sp["spaceBookmarks"]) == dst)
            require(one(t["spaceId"] for t in s["snapshot"]["tabs"] if t["id"] == i) == dst)
    # Cancellation itself did not alter this native evidence.
    require(observe(cancel["before"], window, dst) == observe(before, window, dst))
    others = lambda s: {k: v for k, v in s["projection"].items() if not k.endswith(f":{window}")}
    require(others(before) == others(final))
    require(len({k.rsplit(":", 1)[-1] for k in others(before)}) == 2)
    return move, observe(prior, window, dst), observe(before, window, dst), observe(final, window, dst)

def stored_counts(report):
    timeout = report["todayMoveSyncOn"]["moveProjectionTimeout"]
    require(timeout["scope"] == "confirmed-move-projection-timeout" and timeout["atomic"] is False and
            timeout["runtimeProjectionDecision"] == "not-observed" and timeout["identityAndOwnershipMatched"] is True)
    layout = timeout["storedLayout"]
    require(layout["status"] == "validated" and layout["version"] == 4)
    fields = {"targetHistory": ("ordinary", "contextSubset", "explicitChoice", "retired"),
              "edgesFromTarget": ("toUnretired", "toRetired"),
              "matchedSlots": ("source", "destination", "other", "unplaced")}
    values = []
    for section, keys in fields.items():
        require(set(layout[section]) == set(keys))
        for key in keys:
            count = layout[section][key]
            require(type(count) is int and count >= 0)
            values.append(count)
    return values

def main(files):
    require(len(files) == len(KNOWN))
    results = {}
    counts = None
    for path in files:
        label, report = load(path)
        require(label not in results)
        results[label] = compare(report)
        if label == "#159 early":
            counts = stored_counts(report)
        del report
    print("Receipt     First Move   Prior sync-off (mapped Spaces; grouped tabs)   Before / after Move (mapped Spaces; any group / destination group / destination members)")
    for label in KNOWN.values():
        move, prior, before, after = results[label]
        def destination(s):
            return f"{s.mappings}; {s.members_grouped}/{s.members_in_destination}/{s.members}"
        print(f"{label:11} {move:12} {prior.mappings}; {prior.grouped}/{prior.tabs}   "
              f"{destination(before)}  ->  {destination(after)}")
    print("#159 early, separate persisted-layout sample: history (ordinary/subset/explicit/retired); "
          "outgoing edges (unretired/retired); matched slots (source/destination/other/unplaced)")
    print(" / ".join(map(str, counts[:4])), ";", " / ".join(map(str, counts[4:6])), ";", " / ".join(map(str, counts[6:])))

if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception:
        # Unknown inputs and detailed reports never spill identifiers/paths/URLs.
        print("Grouping comparison refused an input or failed an invariant.", file=sys.stderr)
        sys.exit(1)
