#!/usr/bin/env python3
"""Read a local, digest-pinned FULL paired-Chrome Actions ZIP and print counts only."""
import argparse
import hashlib
import json
import io
import math
import os
import re
import stat
import sys
import zipfile
from urllib.parse import urlsplit

MAX_ZIP = 128 * 1024 * 1024
MAX_REPORT = 128 * 1024 * 1024
PHASE = "browser-api-standalone-top"


class Unknown(Exception):
    """Only a fixed category may leave the process; never include input or a path."""


def need(ok, reason):
    if not ok:
        raise Unknown(reason)


def number(x):
    return type(x) is int and 0 <= x <= 2**53-1


def positive(x):
    return number(x) and x > 0


def fixture_origin(value):
    if type(value) is not str:
        return False
    try:
        u = urlsplit(value)
        return (u.scheme, u.hostname, u.port) if u.scheme in ("http", "https") and u.hostname in ("127.0.0.1", "localhost", "::1") and not u.username and not u.password else False
    except ValueError:
        return False


def unique_dict(pairs):
    out = {}
    for k, v in pairs:
        need(k not in out, "duplicate-json-key")
        out[k] = v
    return out


def sha(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def load_receipt(path, expected):
    need(type(expected) is str and re.fullmatch("[0-9a-f]{64}", expected), "invalid-expected-digest")
    with os.fdopen(os.open(path,os.O_RDONLY|getattr(os,"O_NONBLOCK",0)), "rb") as f:
        st=os.fstat(f.fileno())
        need(stat.S_ISREG(st.st_mode) and 0 < st.st_size <= MAX_ZIP, "unsupported-archive")
        raw=f.read(MAX_ZIP+1)
    need(len(raw)==st.st_size and hashlib.sha256(raw).hexdigest()==expected, "archive-digest-mismatch")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        entries=[i for i in archive.infolist() if i.filename=="report.json"]
        need(len(entries)==1 and not entries[0].is_dir() and not entries[0].flag_bits & 1 and
             0 < entries[0].file_size <= MAX_REPORT, "ambiguous-or-oversized-report")
        with archive.open(entries[0]) as r:
            data=r.read(MAX_REPORT+1)
        need(len(data)==entries[0].file_size,"incomplete-report")
    # Read only the exact root member, never extract paths, and parse the bytes whose digest was checked.
    def parse_float(value):
        out=float(value);need(math.isfinite(out),"nonfinite-json-number");return out
    return json.loads(data,object_pairs_hook=unique_dict,parse_float=parse_float,parse_constant=lambda _:need(False,"nonfinite-json-number"))



def state(value, win, origin):
    need(all(positive(w["id"]) for w in value["windows"]),"invalid-native-window")
    windows = [w for w in value["windows"] if w["id"] == win]
    need(len(windows) == 1 and windows[0]["type"] == "normal" and windows[0]["incognito"] is False, "not-normal-fixture-window")
    need(all(positive(t["id"]) and positive(t["windowId"]) for t in value["tabs"]),"invalid-native-tab-id")
    tabs = [t for t in value["tabs"] if t["windowId"] == win]
    ids = [t["id"] for t in tabs]
    need(len({t["id"] for t in value["tabs"]})==len(value["tabs"]) and len({t["index"] for t in tabs})==len(tabs) and tabs and len(ids) == len(set(ids)) and all(positive(t["id"]) and t["pinned"] is False and t["incognito"] is False
        and t["status"]=="complete" and type(t["splitViewId"]) is int and t["splitViewId"]==-1 and fixture_origin(t["url"])==origin and t.get("pendingUrl") in (None, "", t["url"]) and isinstance(t["groupId"],int)
        and type(t["groupId"]) is not bool and t["groupId"] >= -1 and number(t["index"]) for t in tabs), "incomplete-native-fixture")
    groups = [g["id"] for g in value["groups"] if g["windowId"] == win]
    need(len(groups) == len(set(groups)) and all(number(g) for g in groups) and all(t["groupId"] == -1 or t["groupId"] in groups for t in tabs), "unconfirmed-native-group")
    projection = value["projection"]
    need(type(projection) is dict and all(isinstance(k,str) and re.fullmatch("[^:]+:[1-9][0-9]*",k) and number(v) for k,v in projection.items()), "invalid-projection-map")
    owned = [v for k,v in projection.items() if k.rsplit(":",1)[-1] == str(win)]
    need(all(g in groups for g in owned), "stale-or-unresolved-projection-map")
    return {t["id"]:t for t in tabs}, {"nativeTabCount":len(tabs), "nativeGroupedCount":sum(t["groupId"] >= 0 for t in tabs),
        "projectionMappingCount":len(owned)}


def layout(receipt, win, tabs):
    need(type(receipt["schemaVersion"]) is int and receipt["schemaVersion"] == 1 and receipt["source"] == "persisted-inputs-only" and receipt["complete"] is True
        and receipt["atomic"] is False and number(receipt["truncated"]) and receipt["truncated"] == 0 and number(receipt["unknownFields"]) and receipt["unknownFields"] == 0, "incomplete-layout-capture")
    env = receipt["data"]["local"]["spaceDurableTodayLayout"]
    need(env["present"] is True, "absent-layout")
    l = env["value"]
    need(type(l["version"]) is int and l["version"] in (1,2,3,4) and number(l["revision"]) and type(l["cohorts"]) is list and len(l["cohorts"]) <= 1000, "unsupported-layout")
    keys = ["revision","cohorts","snapshotProof"] + (["retirements"] if l["version"] == 4 else [])
    need(l["fingerprint"] == sha({k:l[k] for k in keys}), "layout-fingerprint-mismatch")
    ret = l.get("retirements", [])
    need(type(ret) is list and len(ret) <= 1000 and len({r["cohortId"] for r in ret}) == len(ret) and all(r.get("reason")=="observed-individual-close" for r in ret), "unsupported-retirement")
    need((l["version"]==4 and len(ret)>0) or (l["version"]<4 and "retirements" not in l),"unexpected-retirement-format")
    retired={r["cohortId"] for r in ret}
    all_cohorts=l["cohorts"]
    token=lambda t:type(t) is str and 0<len(t)<=16384
    def epoch(e):
        return type(e) is dict and token(e.get("epoch")) and (e.get("kind")=="session" and set(e)=={"kind","epoch"} or
            e.get("kind")=="browser" and set(e)=={"kind","epoch","generation"} and token(e.get("generation")))
    def cohort(c):
        need(token(c["id"]) and type(c["signature"]) is list and 0<len(c["signature"])<=10000 and type(c["placements"]) is list,
             "invalid-cohort")
        sig=c["signature"];places=c["placements"];idx={x["index"] for x in sig}
        need(len(idx)==len(sig) and all(number(t["index"]) and token(t["url"]) and type(t["pinned"]) is bool for t in sig)
            and len({x["index"] for x in places})==len(places) and all(number(x["index"]) and x["index"] in idx and
            token(x["spaceId"]) and token(x["bookmarkFolderId"]) and number(x["order"]) for x in places),"invalid-layout-slots")
        b=c["binding"]
        need(b is None or positive(b["windowId"]) and epoch(b["epoch"]) and type(b["tabIds"]) is list and len(b["tabIds"])==len(sig)
            and len(set(b["tabIds"]))==len(sig) and all(positive(i) for i in b["tabIds"]),"invalid-bound-cohort")
        need(("contextSubset" not in c or c["contextSubset"] is True) and
            ("explicitOnly" not in c and "choiceRevision" not in c or c.get("explicitOnly") is True and positive(c.get("choiceRevision")) and c["choiceRevision"]<=l["revision"]),
            "invalid-cohort-flags")
        need(type(c["overrides"]) is list and len(c["overrides"])<=10000 and all(positive(x["tabId"]) and token(x["incarnation"]) and epoch(x["epoch"]) for x in c["overrides"]),"invalid-cohort-overrides")
        links=c.get("blockedBy",[])
        need(type(links) is list and len(links)<=1000 and len(set(links))==len(links) and all(token(v) for v in links),"invalid-cohort-links")
    for c in all_cohorts:cohort(c)
    by_id={c["id"]:c for c in all_cohorts}
    need(len(by_id)==len(all_cohorts) and all(all(n in by_id and c.get("choiceRevision",0)<by_id[n].get("choiceRevision",0)<=l["revision"] for n in c.get("blockedBy",[])) for c in all_cohorts),"invalid-cohort-identity")
    for r in ret:
        c=by_id.get(r["cohortId"]);need(c and c.get("contextSubset") is True and c["binding"] and set(r)=={"reason","cohortId","revision","closed","cohortFingerprint"}
             and positive(r["revision"]) and r["revision"]<=l["revision"] and r["cohortFingerprint"]==sha(c),"invalid-retirement-witness")
        closed=r["closed"];b=c["binding"]
        need(type(closed) is list and len(closed)==len(b["tabIds"]),"invalid-retirement-witness")
        for i,x in enumerate(closed):
            w=x["witness"];need(set(x)=={"index","tabId","witness"} and positive(x["tabId"]) and number(x["index"]) and x["tabId"]==b["tabIds"][i] and x["index"]==c["signature"][i]["index"]
                and set(w)=={"version","incarnation","transaction","spaceId","bookmarkFolderId","windowId","epoch"}
                and type(w["version"]) is int and w["version"]==1 and positive(w["windowId"]) and w["windowId"]==b["windowId"] and w["epoch"]==b["epoch"] and
                all(token(w[t]) for t in ("incarnation","transaction","spaceId","bookmarkFolderId")),"invalid-retirement-witness")
    bound = [c for c in all_cohorts if (c.get("binding") or {}).get("windowId") == win]
    ordinary = [c for c in bound if c["id"] not in retired and "contextSubset" not in c and "explicitOnly" not in c]
    exact = []
    native = sorted(tabs.values(), key=lambda t:t["index"])
    for c in ordinary:
        if c["binding"]["tabIds"] == [t["id"] for t in native] and c["signature"] == [
                {"index":t["index"],"url":t["url"],"pinned":t["pinned"]} for t in native]:
            exact.append([len(c["signature"]),len(c["placements"])])
    return {"boundOrdinaryCount":len(ordinary), "signatureMatchingSlotsAndPlacements":exact,
            "boundSubsetCountIncludingRetired":sum(c.get("contextSubset") is True for c in bound),"globalRetirementCount":len(ret)}


def segment(report, label, win):
    data=report[label]
    need(data["groupSync"] is (label=="todayOrderSyncOn"), "wrong-sync-scope")
    records=[c for c in data["checkpoints"] if c.get("phase")==PHASE and "outcome" in c]
    need(len(records)==1,"missing-or-ambiguous-creation-checkpoint")
    cp=records[0];need(cp["source"]=="passive-creation-diagnostic" and cp["outcome"] in ("passed","failed")
        and positive(cp["observations"]) and cp["last"]["passed"] is (cp["outcome"]=="passed"),"inconsistent-creation-outcome")
    before=cp["before"]; after=cp["last"]["state"]
    base=report["fixture"]["base"];origin=fixture_origin(base)
    b,native_before=state(before,win,origin);a,native_after=state(after,win,origin)
    need(set(b).issubset(a) and len(a)==len(b)+1,"not-single-native-addition")
    new_id=(set(a)-set(b)).pop()
    nonce=data["nonce"];need(type(nonce) is str and re.fullmatch("[a-f0-9]{32}",nonce) and
        a[new_id]["url"]==base+"/today-order/"+nonce+"/source","different-synthetic-creation")
    active = after["snapshot"]["activeSpaceId"]
    need(type(after["snapshot"]["tabs"]) is list and all(positive(t["id"]) and positive(t["windowId"]) for t in after["snapshot"]["tabs"]),
         "malformed-paired-tab-id")
    def ids(a):return type(a) is list and all(positive(v) for v in a)
    need(all(ids(s["temporaryTabs"]) and ids(s["spaceBookmarks"]) for s in after["spaces"]) and
         all(ids(s["temporaryTabIds"]) and ids(s["pinnedTabIds"]) for s in after["snapshot"]["spaces"]) and
         ids(after["rendered"]["ids"]) and type(after["rendered"]["visible"]) is list and all(type(v) is bool for v in after["rendered"]["visible"]),
         "malformed-visibility-or-row-id")
    paired_rows=[t for t in after["snapshot"]["tabs"] if t["id"]==new_id]
    need(len(paired_rows)==1 and paired_rows[0]["windowId"]==win and paired_rows[0]["spaceId"]==active and
        paired_rows[0]["url"]==a[new_id]["url"] and paired_rows[0]["pinned"] is False,"different-paired-row")
    need(positive(after["snapshot"]["windowId"]) and after["snapshot"]["windowId"]==win and after["rendered"]["spaceId"]==active,"mismatched-rendered-space")
    stored=[s for s in after["spaces"] if s["id"]==active]; paired=[s for s in after["snapshot"]["spaces"] if s["id"]==active]
    need(len(stored)==len(paired)==1 and stored[0]["bookmarkFolderId"]==paired[0]["bookmarkFolderId"] and len(after["rendered"]["ids"])==len(after["rendered"]["visible"]),"ambiguous-active-row")
    need(sum(s["temporaryTabs"].count(new_id)+s["spaceBookmarks"].count(new_id) for s in after["spaces"])==1 and
         stored[0]["temporaryTabs"].count(new_id)==1 and paired[0]["temporaryTabIds"].count(new_id)==1 and
         sum(s["temporaryTabIds"].count(new_id)+s["pinnedTabIds"].count(new_id) for s in after["snapshot"]["spaces"])==1 and
         after["rendered"]["ids"].count(new_id)==1 and after["rendered"]["visible"][after["rendered"]["ids"].index(new_id)] is True,
         "new-row-not-unique-and-visible")
    return {"outcome":cp["outcome"],"observations":cp["observations"],"oneAdditionalRecordedIdInStoredPairedAndVisibleToday":True,
        "additionalIdGroupedInNativeObservation":a[new_id]["groupId"]>=0,"before":{**native_before,**layout(cp["inputsBefore"],win,b)},
        "after":{**native_after,**layout(cp["inputsAfter"],win,a)}}


def summarize(report):
    e=report["environment"];need(report["runMode"]=="full" and number(report["expectedCaseCount"]) and report["expectedCaseCount"]==49 and e["githubActions"] is True
        and re.fullmatch("[0-9a-f]{40}",e["arcifyHead"]) and re.fullmatch("[0-9a-f]{40}",e["spotlightHead"]),"unsupported-run")
    need(report["status"] in ("passed","failed"),"unfinished-run")
    w=report["fixture"]["windowA"];need(positive(w) and fixture_origin(report["fixture"]["base"]),"not-synthetic-fixture")
    return {"schemaVersion":1,"scope":"Separate non-atomic recorded endpoints. ID/URL/signature equality is not continuous identity, restore authority or cause.",
        "arcifyHead":e["arcifyHead"],"spotlightHead":e["spotlightHead"],"fullRunnerStatus":report["status"],
        "syncOff":segment(report,"todayOrderSyncOff",w),"syncOn":segment(report,"todayOrderSyncOn",w)}


def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("artifact");p.add_argument("--sha256",required=True,help="Expected SHA-256 from the authenticated GitHub Actions artifact record")
    args=p.parse_args(argv)
    try:
        result=summarize(load_receipt(args.artifact,args.sha256))
    except Unknown as exc:
        print(json.dumps({"outcome":"indeterminate","reason":exc.args[0]}));return 2
    except (OSError,ValueError,TypeError,KeyError,IndexError,AttributeError,RecursionError,zipfile.BadZipFile,RuntimeError,OverflowError):
        print('{"outcome":"indeterminate","reason":"malformed-or-unreadable-receipt"}');return 2
    print(json.dumps(result,indent=2));return 0


if __name__=="__main__":
    sys.exit(main())
