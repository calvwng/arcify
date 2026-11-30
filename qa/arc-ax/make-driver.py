#!/usr/bin/env python3
"""Generate a new baseline-only executable beside this package, never in the product checkout.
Requires exact materialized candidate runner input, untouched. No network or browser launch."""
import hashlib, pathlib, sys, subprocess
D=pathlib.Path(__file__).resolve().parent
SOURCE='5e5c27c2d9a28a91f38950d5946b015334cd0afd1d17cc8b225ed34ac4b74e88'
HEAD='e6274e339ac80e0f293e1114b22c5b600fda6700'
TREE='d1721cc17b66c51feddbafccb9eb4f3249223bfb'
def build(root):
    root=pathlib.Path(root).resolve()
    def git(*args): return subprocess.check_output(['git','-C',str(root),*args],text=True).strip()
    if git('rev-parse','HEAD')!=HEAD or git('rev-parse','HEAD^{tree}')!=TREE or git('status','--porcelain'):raise SystemExit('Wrong or dirty driver checkout')
    base=root/'scripts';p=base/'paired-chrome-split-session-gate.mjs';raw=p.read_bytes()
    if hashlib.sha256(raw).hexdigest()!=SOURCE:raise SystemExit('Wrong harness bytes')
    s=raw.decode('utf-8')
    def one(needle,repl):
        nonlocal s
        if s.count(needle)!=1: raise ValueError('Wrong anchor: '+needle[:75])
        s=s.replace(needle,repl)
    one("const SESSION =", "const {installTrace,finishTrace,bracket}=await import("+repr((D/'baseline-bracket.mjs').as_uri())+");\nconst SESSION =")
    begin=s.index("            await checkpoint('trusted-show-under-pin'")
    end=s.index("        const terminate = async label =>",begin)
    end2=s.index("    } catch (error) {\n        primaryError = error;",end)
    # No active invocation of old AX/worker/candidate path. Leave honest test-only origin checks.
    s=s[:begin]+"""            const ids=[...original,...chosen,decoy], hidden=chosen, url=panel.evidence.url, spaceId=route.spaceId;
            const currentHost=async()=>{
                const ev=panel.evidence,state=await panelState(api);
                const context=assertNativeSidebarEvidence(state.contexts,state.events,ev.expectation);
                assert.equal(context.documentId,ev.context.documentId);
                const targetMatches=browser.targets().filter(t=>t.url()===url);
                assert.equal(targetMatches.length,1);assert.equal(targetMatches[0],panel.page.target());
                assert.equal(await api.evaluate(async url=>(await chrome.tabs.query({})).filter(t=>t.url===url).length,url),0);
                assert.deepEqual(await panel.page.evaluate(async()=>({tab:await chrome.tabs.getCurrent()||null,windowId:(await chrome.windows.getCurrent()).id})),ev.host);
            };
            await currentHost();
            const wire=await panel.page.target().createCDPSession();let traceOn=false;
            const samples=run.axSamples=[];
            try{
                await wire.send('DOM.enable',{includeWhitespace:'all'});await wire.send('Page.enable');await wire.send('Accessibility.enable');
                await panel.page.evaluate(installTrace,{ids,spaceId,bookmarkId:route.bookmarkId,label:'Show this pair under the pin'});traceOn=true;
                const gesture = await clickProof(panel.page,pairButtons,'Show exact second pair under pin',{text:'Show this pair under the pin'});
                // Sample first, before storage/list reads or Node-side report writes. Do not wait for a green state.
                samples.push(await bracket(panel.page,wire,{ids,hidden,url,spaceId}));
                await checkpoint('trusted-show-under-pin',gesture);
                const observed = await authorization({shown:true,selected:chosen.includes(activeTabId),persisted:false});
                assert(observed.token,'Advisory baseline link must exist.');
                samples.push(await bracket(panel.page,wire,{ids,hidden,url,spaceId}));await save();
                // Fixed post-gesture sample windows; record actual times, do not equate to frame paints.
                for(const offset of [160,350,700]){
                  await panel.page.evaluate(async off=>{const {gestures}=globalThis[Symbol.for('arcify.qa.ax-baseline-v2')].read();
                    if(gestures.length!==1)throw Error('Expected exactly one trusted Show');const delay=gestures[0].t+off-performance.now();
                    if(delay>0)await new Promise(r=>setTimeout(r,delay));},offset);
                  samples.push(await bracket(panel.page,wire,{ids,hidden,url,spaceId}));await save();
                }
                await currentHost();assertNoNativeMutation(pristine,await readState(api,pages,route),await nativeEventsSince(api,events));
            }finally{
                try {if(traceOn)run.trace=await finishTrace(panel.page);} finally {await wire.detach();await save();}
            }
            assert.equal(run.trace.gestures.length,1);assert.equal(samples.length,5);
            const t=run.trace.gestures[0].t;
            run.bracketWindows=samples.map(x=>({status:x.status,fromMs:x.pre?.t-t,toMs:x.post?.t-t}));
            run.scope='Observation only. Not a worker restart, candidate, Helium, screen-reader speech or paint result.';
            await checkpoint('baseline-observations-retained',{statuses:samples.map(x=>x.status)});
        };
        await show(version);
        assertNoTargetCrashes(run.targetEvents);assert.deepEqual(run.diagnostics,[]);stopObserve();
"""+s[end2:]
    begin=s.index('async function main([baselineRoot, candidateRoot, output]) {')
    s=s[:begin]+"""async function main([baselineRoot, output]) {
    assertHosted(process.env); // Fail closed in local, production or unmanaged contexts.
    assert(baselineRoot && output,'baseline root and fresh output directory required');
    const root=await realpath(baselineRoot);
    assert.equal(git(root,'rev-parse','HEAD'),RED_HEAD);
    assert.equal(git(root,'rev-parse','HEAD^{tree}'),'b05c9410e0ff6d258c021bc127e5b64c78256203');
    assert.equal(git(root,'status','--porcelain'),'');
    const runtime=new URL('./paired-chrome-runtime/node_modules/puppeteer-core/package.json',import.meta.url);
    assert.equal(JSON.parse(await readFile(runtime,'utf8')).version,'25.12.0');
    const {default:puppeteer}=await import('./paired-chrome-runtime/index.mjs');
    const out=resolve(output);await mkdir(out);
    const report={schemaVersion:2,baseline:RED_HEAD,status:'incomplete',run:{},runId:process.env.GITHUB_RUN_ID};
    const save=()=>writeFile(join(out,'report.json'),JSON.stringify(report,null,2)+'\\n');
    const server=createServer((q,r)=>{if(!serveNativeSplitFixture(q,r)){r.writeHead(404);r.end('Not a test document');}});
    try{
        const build=execFileSync('npm',['run','build'],{cwd:root,encoding:'utf8',timeout:180000});
        await writeFile(join(out,'baseline-build.log'),build);report.build=await packagedDigest(join(root,'dist'));
        assert.deepEqual(report.build,{files:62,digest:'f2c23866e444b71ea747cf56c186458202428bf57d83972fe4e5cf877070bf0e'},'Baseline package must match the validated hosted artifact');
        assert.equal(git(root,'status','--porcelain'),'');await save();
        await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
        await runRevision({puppeteer,root,base:'http://127.0.0.1:'+server.address().port,out,kind:'baseline',run:report.run,save});
        report.status='observations-recorded'; // NEVER a behavioral pass, even for all suppressed samples.
    }catch(e){report.error=e.message;throw e;}
    finally{if(server.listening)await new Promise(done=>server.close(done));await save();}
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main(process.argv.slice(2));
"""
    for anchor in ["from './","new URL('./","await import('./"]:
        s=s.replace(anchor,anchor[:-2]+base.as_uri()+'/')
    return s
if __name__=='__main__':
    if len(sys.argv)!=3:raise SystemExit('usage: make-driver.py EXACT_DRIVER_SOURCE NEW_OUTPUT.mjs')
    with pathlib.Path(sys.argv[2]).open('x',encoding='utf-8') as f:f.write(build(sys.argv[1]))
