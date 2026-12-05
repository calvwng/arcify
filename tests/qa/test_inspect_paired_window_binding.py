"""Offline synthetic reader tests. Python stdlib only; no browser or external fixtures."""
import contextlib
import copy
import hashlib
import importlib.util
import io
import json
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path

SCRIPT=Path(__file__).resolve().parents[2]/"scripts/inspect-paired-window-binding.py"
spec=importlib.util.spec_from_file_location("binding_reader",SCRIPT); m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
BASE="http://127.0.0.1:44551"; NONCE="b"*32
def tab(i,group=-1):
    return dict(id=i,windowId=30,index=i-1,url=BASE+("/before" if i==1 else "/today-order/"+NONCE+"/source"),
        pendingUrl=None,pinned=False,incognito=False,groupId=group,status="complete",splitViewId=-1)
def snapshot(ts):
    ids=[n["id"] for n in ts];urls=[t["url"] for t in ts]
    vals=dict(windows=[dict(id=30,type="normal",incognito=False)],tabs=ts,
        groups=[{"id":11,"windowId":30}] if any(t["groupId"]==11 for t in ts) else [],
        projection={"s:30":11} if any(t["groupId"]==11 for t in ts) else {},
        spaces=[dict(id="s",bookmarkFolderId="b",temporaryTabs=ids[:],spaceBookmarks=[])],
        snapshot=dict(windowId=30,activeSpaceId="s",tabs=[dict(id=i,windowId=30,url=u,spaceId="s",pinned=False) for i,u in zip(ids,urls)],
        spaces=[dict(id="s",bookmarkFolderId="b",temporaryTabIds=ids[:],pinnedTabIds=[])]),
        rendered=dict(spaceId="s",ids=ids[:],visible=[True]*len(ids)))
    return vals
def receipt(state,subset=False):
    sig=[{k:t[k] for k in ("index","url","pinned")} for t in state["tabs"]]
    c=dict(id="private-record-name",signature=sig,placements=[dict(index=t["index"],spaceId="s",bookmarkFolderId="b",order=t["index"]) for t in sig],
        binding=dict(epoch={"kind":"session","epoch":"private-epoch"},windowId=30,tabIds=[t["id"] for t in state["tabs"]]),overrides=[])
    if subset:c["contextSubset"]=True
    value=dict(revision=1,snapshotProof=None,cohorts=[c])
    value=dict(version=3,**value,fingerprint=m.sha(value))
    return dict(schemaVersion=1,source="persisted-inputs-only",complete=True,atomic=False,truncated=0,unknownFields=0,data={"local":{"spaceDurableTodayLayout":{"present":True,"value":value}}})
def report(fail):
    r=dict(runMode="full",expectedCaseCount=49,status="failed" if fail else "passed",
        environment=dict(githubActions=True,arcifyHead="a"*40,spotlightHead="b"*40),fixture=dict(windowA=30,base=BASE))
    for on in (False,True):
        before=snapshot([tab(1,11)]); after=snapshot([tab(1,11),tab(2,11 if on and not fail else -1)])
        cp=dict(phase=m.PHASE,source="passive-creation-diagnostic",outcome="failed" if fail and on else "passed",observations=7 if fail and on else 2,
            before=before,last={"state":after,"passed":not(fail and on)},inputsBefore=receipt(before,subset=fail),inputsAfter=receipt(after,subset=fail))
        r["todayOrderSyncOn" if on else "todayOrderSyncOff"]=dict(groupSync=on,nonce=NONCE,checkpoints=[cp])
    return r
def on(r):return r["todayOrderSyncOn"]["checkpoints"][0]
def before_layout(cp):return cp["inputsBefore"]["data"]["local"]["spaceDurableTodayLayout"]["value"]
def reseal(l):l["fingerprint"]=m.sha({k:l[k] for k in ["revision","cohorts","snapshotProof"]+(["retirements"] if l["version"]==4 else [])})

class ReaderTests(unittest.TestCase):
    def test_positive_exact_signature_and_group(self):
        s=m.summarize(report(False));self.assertEqual(s["syncOn"]["before"]["signatureMatchingSlotsAndPlacements"],[[1,1]])
        self.assertEqual(s["syncOn"]["after"]["signatureMatchingSlotsAndPlacements"],[[2,2]])
        self.assertTrue(s["syncOn"]["additionalIdGroupedInNativeObservation"]);self.assertFalse(s["syncOff"]["additionalIdGroupedInNativeObservation"])
        self.assertTrue(s["syncOn"]["oneAdditionalRecordedIdInStoredPairedAndVisibleToday"])
        self.assertNotRegex(json.dumps(s),r"44551|private-record|private-epoch|127\.0\.0\.1|before.*http")
    def test_negative_is_an_observation_not_a_pass_or_repair(self):
        s=m.summarize(report(True));self.assertEqual(s["syncOn"]["outcome"],"failed")
        self.assertEqual(s["syncOn"]["after"]["signatureMatchingSlotsAndPlacements"],[]);self.assertEqual(s["syncOn"]["before"]["boundSubsetCountIncludingRetired"],1)
        self.assertFalse(s["syncOn"]["additionalIdGroupedInNativeObservation"])
    def test_begin_end_signature_difference_is_not_absence(self):
        r=report(False);l=before_layout(on(r));l["cohorts"][0]["signature"][0]["pinned"]=True;reseal(l)
        before=m.summarize(r)["syncOn"]["before"];self.assertEqual(before["boundOrdinaryCount"],1);self.assertEqual(before["signatureMatchingSlotsAndPlacements"],[])
    def test_missing_untrusted_or_inconsistent_state_is_unknown(self):
        for change in [
            lambda c: c["last"]["state"]["tabs"][1].update(index=0),lambda c:c["last"]["state"]["tabs"][1].update(status="loading"),
            lambda c:c["last"]["state"]["tabs"][1].update(splitViewId=7),lambda c:c["last"]["state"]["tabs"][1].update(incognito=True),
            lambda c:c["last"]["state"]["tabs"][1].update(url="http://127.0.0.1:33000/today-order/"+NONCE+"/source"),
            lambda c:c["last"]["state"]["tabs"][1].update(url=BASE+"/unrelated"),
            lambda c:c["last"]["state"]["tabs"][0].update(id=2**53),
            lambda c:c["last"]["state"]["snapshot"]["tabs"][1].update(id=2.0),
            lambda c:c["last"]["state"]["spaces"][0]["temporaryTabs"].__setitem__(1,2.0),
            lambda c:c["last"]["state"]["rendered"]["ids"].__setitem__(1,2.0),
            lambda c:c["last"]["state"]["rendered"]["visible"].__setitem__(0,1),
            lambda c:c["inputsBefore"].update(schemaVersion=True),lambda c:before_layout(c).update(version=True),
            lambda c:c["last"]["state"].update(projection={"s:30":999}),lambda c:c["last"]["state"]["snapshot"]["tabs"][1].update(spaceId="wrong"),
            lambda c:c["last"]["state"]["snapshot"]["tabs"][1].update(url=BASE+"/different"),lambda c:c["last"]["state"]["snapshot"]["spaces"][0].update(bookmarkFolderId="wrong"),
            lambda c:c["last"]["state"]["spaces"][0]["spaceBookmarks"].append(2),lambda c:c["last"]["state"]["rendered"]["visible"].__setitem__(1,False),
            lambda c:c["last"]["state"]["snapshot"]["spaces"][0]["temporaryTabIds"].append(2),lambda c:c["inputsBefore"].update(truncated=1),
            lambda c:c["inputsBefore"].update(atomic=True),lambda c:before_layout(c).update(fingerprint="0"*64),lambda c:c.update(observations=0),
        ]:
            with self.subTest(change=change):
                r=report(False);change(on(r))
                with self.assertRaises(m.Unknown):m.summarize(r)
    def test_rehashed_malformed_layout_is_unknown_not_zero(self):
        for bad in [
            lambda l:l["cohorts"][0].update(contextSubset=False),lambda l:l["cohorts"][0]["signature"][0].update(pinned=0),
            lambda l:l["cohorts"][0]["signature"][0].update(index=-1),lambda l:l["cohorts"][0]["placements"][0].update(index=99),
            lambda l:l["cohorts"][0].update(explicitOnly=True,choiceRevision=2),lambda l:l["cohorts"][0]["binding"].update(epoch={"kind":"typo"}),
            lambda l:l["cohorts"][0].update(blockedBy=["absent"]),lambda l:l.update(version=4,retirements=[]),
        ]:
            r=report(True);l=before_layout(on(r));bad(l);reseal(l)
            with self.subTest(bad=bad),self.assertRaises(m.Unknown):m.summarize(r)
    def test_corrupt_v4_retirement_is_unknown(self):
        r=report(True);l=before_layout(on(r));c=l["cohorts"][0];l.update(version=4,retirements=[dict(reason="observed-individual-close",cohortId=c["id"],
            revision=1,cohortFingerprint=m.sha(c),closed=[dict(index=0,tabId=1,witness={"version":1,"incarnation":"a","transaction":"b","spaceId":"s","bookmarkFolderId":"b","windowId":30,"epoch":c["binding"]["epoch"]})])])
        reseal(l);self.assertEqual(m.summarize(r)["syncOn"]["before"]["globalRetirementCount"],1)
        l["retirements"][0]["closed"][0]["witness"]["windowId"]=31;reseal(l)
        with self.assertRaises(m.Unknown):m.summarize(r)
    def test_wrong_mode_and_duplicate_phase_rejected(self):
        r=report(False);r["runMode"]="early-authority"
        with self.assertRaises(m.Unknown):m.summarize(r)
        r=report(True);r["todayOrderSyncOn"]["checkpoints"]*=2
        with self.assertRaises(m.Unknown):m.summarize(r)
    def test_zip_root_only_digest_and_no_extraction(self):
        with tempfile.TemporaryDirectory() as path:
            archive=Path(path)/"test.zip"
            with zipfile.ZipFile(archive,"w") as z:
                z.writestr("report.json",json.dumps(report(False)));z.writestr("../would-be-written","untouched")
            expected=hashlib.sha256(archive.read_bytes()).hexdigest();self.assertEqual(m.load_receipt(archive,expected)["runMode"],"full")
            self.assertEqual([p.name for p in Path(path).iterdir()],["test.zip"])
            with self.assertRaisesRegex(m.Unknown,"archive-digest-mismatch"):m.load_receipt(archive,"0"*64)
            with warnings.catch_warnings(),zipfile.ZipFile(archive,"a") as z:
                warnings.simplefilter("ignore");z.writestr("report.json","{}")
            with self.assertRaisesRegex(m.Unknown,"ambiguous-or-oversized-report"):m.load_receipt(archive,hashlib.sha256(archive.read_bytes()).hexdigest())
    def test_errors_do_not_disclose_input_names_or_data(self):
        with tempfile.TemporaryDirectory() as path:
            archive=Path(path)/"privately-labeled.zip"
            for payload in ['{"private":1,"private":2}','{"private":NaN}','{"private":1e9999}']:
                with zipfile.ZipFile(archive,"w") as z:z.writestr("report.json",payload)
                capture=io.StringIO()
                with contextlib.redirect_stdout(capture):status=m.main([str(archive),"--sha256",hashlib.sha256(archive.read_bytes()).hexdigest()])
                self.assertEqual(status,2);self.assertNotIn("private",capture.getvalue());self.assertEqual(json.loads(capture.getvalue())["outcome"],"indeterminate")

if __name__=="__main__":unittest.main()
