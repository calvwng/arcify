#!/usr/bin/env python3
"""Read only the expected machine report inside the pinned Actions zip."""
import datetime,hashlib,io,json,pathlib,sys,zipfile
p=pathlib.Path(sys.argv[1]);b=p.read_bytes()
def check(x,why):
    if not x:raise ValueError(why)
check(len(b)==58387 and hashlib.sha256(b).hexdigest()=='6a5335a08c429b0bea8e61772bc64006fe310ac8d402d5eb10f5bde626e251fd','Original artifact mismatch')
z=zipfile.ZipFile(io.BytesIO(b))
r=json.loads(z.read('split-session-result/report.json'))
check(r['status']=='failed' and r['hosted']['runId']=='46361602556' and list(r['runs'])==['baseline'],'Wrong run/result')
check(r['heads']=={'baseline':'26b198c871c7fc1284cc61998360edcbc0c3984e','candidate':'e6274e339ac80e0f293e1114b22c5b600fda6700'},'Wrong heads')
check(r['builds']['baseline']=={'files':62,'digest':'f2c23866e444b71ea747cf56c186458202428bf57d83972fe4e5cf877070bf0e'},'Wrong package')
s=r['runs']['baseline'];o=s['openings'][0]
check(s['chromeSandboxValidated'] and o['context']['contextType']=='SIDE_PANEL' and o['host']['tab'] is None,'Not sandboxed native host')
act,end=s['checkpoints'][-2:];check(act['phase']=='trusted-show-under-pin' and act['trusted'] and end['phase']=='failed','Wrong terminal boundary')
check('at assertAXExposure' in end['stack'] and str(s['fixture']['chosen'][0]) in end['message'] and str(s['fixture']['chosen'][1]) in end['message'],'Wrong original failure')
elapsed=(datetime.datetime.fromisoformat(end['time'])-datetime.datetime.fromisoformat(act['time'])).total_seconds()
check(round(1000*elapsed)==124 and not any('old-target-gone' in str(c) for c in s['checkpoints']),'Original did not stop where expected')
print(json.dumps({'run':r['hosted']['runId'],'baseline':r['heads']['baseline'],'chosen':s['fixture']['chosen'],'deltaFromPostClickCheckpointMs':124,'candidateExecuted':False}))
