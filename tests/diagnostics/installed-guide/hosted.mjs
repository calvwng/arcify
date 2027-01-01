import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import puppeteer from '../../../scripts/paired-chrome-runtime/index.mjs';
import {CHROME_EXECUTABLE,inspectInstalledChromeRuntime,inspectChromeProcessRuntime,validateChromeLaunchArguments,
    validateChromeNamespaceSandboxStatus,validateNamespaceLaunchEnvironment} from '../../../scripts/paired-chrome-sandbox.mjs';
import {readDeveloperModeDomState,developerModeStateReady,enableDeveloperModeViaUi,findInstalledExtension} from '../../../scripts/paired-chrome-extensions.mjs';
import {beginGuideTargets,bindGuide} from './guide-targets.mjs';
import {grade} from './grade-guide.mjs';
import {registeredForState, waitForGuideDocument} from './readiness.mjs';

const peer='2a4ac4bc9f23d0630b3ad164cb4f8f8329355fe4',parent='a9ae2ab6788f3787101317eb6c91c75276440e26';
const arm=process.argv[2];
assert(['same-version','upgrade'].includes(arm));
const arc=resolve('dist'),source=resolve('../arcify-spotlight/dist');
const here=resolve('tests/diagnostics/installed-guide'),out=resolve('test-results/installed-guide-'+arm);
const git=(cwd,ref)=>execFileSync('git',['rev-parse',ref],{cwd,encoding:'utf8'}).trim();
assert.equal(git('.', 'HEAD^'),parent);
assert.equal(git(resolve('../arcify-spotlight'),'HEAD'),peer);
const t=()=>performance.timeOrigin+performance.now();
const observer=await readFile(join(here,'observe-tabs.js'),'utf8');
const report={arm,source:git('.','HEAD'),peer,phases:[],devMode:[],workerEvents:[]};
const tmp=await mkdtemp(join(tmpdir(),'paired-guide-')),stage=join(tmp,'staged'),path=join(stage,arm);
await mkdir(out,{recursive:true});
const save=()=>writeFile(join(out,'report.json'),JSON.stringify(report,null,2));
const py=(script,...args)=>execFileSync('python3',[join(here,script),...args],{stdio:'inherit'});
py('verify-arc.py',arc);
py('stage-guide.py','stage',source,stage);
const spotName=JSON.parse(await readFile(join(source,'manifest.json'),'utf8')).name;
const arcManifest=JSON.parse(await readFile(join(arc,'manifest.json'),'utf8'));
const server=createServer((request,response)=>{
    if(!['/source','/sibling'].includes(request.url)){response.writeHead(404);response.end();return;}
    response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    response.end('<!doctype html><title>QA Guide draft</title><label>Draft<textarea></textarea></label>');
});
let browser,cdp,api,manager,spotId,arcId,base;
const drafts=[];
async function wait(read,description) {
    for(let i=0;i<160;i++){const value=await read();if(value)return value;await sleep(100);}
    throw Error('Timed out waiting for '+description);
}
const rawRegistry=async()=>(await cdp.send('Extensions.getExtensions')).extensions;
const manifestCheck=(entries,id,name,version,dir)=>assert.equal(findInstalledExtension(entries,{id,name,version,path:dir}).enabled,true);
const guideUrl=()=> 'chrome-extension://'+spotId+'/installation-onboarding.html';
async function state(version,prior=null,observations=null) {
    return wait(async()=>{
        const sample=registeredForState(await rawRegistry(),{id:spotId,name:spotName,version,path},prior);
        if(observations && observations.at(-1)?.state!==sample.state)
            observations.push({at:t(),state:sample.state});
        const found=sample.ready;
        if(!found)return null;
        const targets=(await cdp.send('Target.getTargets')).targetInfos.filter(x=>x.type==='service_worker' && x.url==='chrome-extension://'+spotId+'/background.js');
        if(targets.length!==1 || targets[0].targetId===prior?.workerGeneration)return null;
        return {id:spotId,version,path:found.path,verifiedFiles:99,workerGeneration:targets[0].targetId};
    },'exact registered version, directory and worker generation');
}
async function readDrafts() {
    const rows=[];
    for(const {page,url,id,value} of drafts){
        const native=await api.evaluate(id=>chrome.tabs.get(id),id);
        assert.equal(native.url,url);
        const actual=await page.$eval('textarea',el=>el.value);
        assert.equal(actual,value);
        rows.push({tab:id,value:actual});
    }
    return rows;
}
async function readAuthority() {
    const keys=['arcifyBridgePeerId','arcifyBridgePairingGeneration'];
    const arcState=await api.evaluate(keys=>chrome.storage.local.get(keys),keys);
    assert(!arcState.arcifyBridgePeerId,'Fresh Arcify profile must remain unpaired.');
    if(!spotId)return {arcify:arcState,spotlight:null};
    const target=browser.targets().find(x=>x.type()==='service_worker' && x.url()==='chrome-extension://'+spotId+'/background.js');
    assert(target,'Original installed Spotlight worker required for read-only authority proof.');
    const session=await target.createCDPSession();
    try {
        const {result,exceptionDetails}=await session.send('Runtime.evaluate',{expression:'chrome.storage.local.get('+JSON.stringify(keys)+')',
            awaitPromise:true,returnByValue:true});
        assert(!exceptionDetails && result.value);
        assert(!result.value.arcifyBridgePeerId,'Spotlight must remain unpaired.');
        return {arcify:arcState,spotlight:result.value};
    } finally {if(!session.detached)await session.detach();}
}
async function changeVersionOrReload(phase,prior,receipt) {
    if(phase==='update')py('stage-guide.py','advance',stage);
    const list=await rawRegistry();
    if(phase==='update' && list.find(x=>x.id===spotId)?.version==='1.0.1'){
        receipt.trigger='automatic changed-version reload';return;
    }
    manifestCheck(list,spotId,spotName,prior.version,path);
    const worker=browser.targets().find(target=>target.type()==='service_worker' &&
        target.url()==='chrome-extension://'+spotId+'/background.js');
    assert(worker,'Original synthetic Spotlight worker must still be live.');
    const session=await worker.createCDPSession();
    try {
        const {targetInfo}=await session.send('Target.getTargetInfo');
        assert.equal(targetInfo.targetId,prior.workerGeneration);
        const call='('+function(id,version) {
            if(chrome.runtime.id!==id || chrome.runtime.getManifest().version!==version) throw Error('Original runtime changed');
            chrome.runtime.reload();
            return {id,version};
        }.toString()+')('+JSON.stringify(spotId)+','+JSON.stringify(prior.version)+')';
        receipt.trigger='one chrome.runtime.reload() from the exact original worker';
        const ack=await session.send('Runtime.evaluate',{expression:call,returnByValue:true});
        assert(!ack.exceptionDetails);
        assert.deepEqual(ack.result.value,{id:spotId,version:prior.version});
    } finally {
        if(!session.detached) await session.detach();
    }
}
async function phase(name,action,prior=null) {
    const r={phase:name,install:{before:prior},drafts:{before:await readDrafts()},authority:{before:await readAuthority()}};
    report.phases.push(r);
    const trace=await beginGuideTargets(browser);
    let armed=false;
    try {
        const first=await api.evaluate(observer);armed=true;
        assert(first.isFocused);
        r.windowId=first.lastFocused;
        r.actionAt=await api.evaluate(()=>performance.timeOrigin+performance.now());
        await action(r);
        r.id=spotId;
        r.registry=[];
        r.install.after=await state('1.0.1',['reload','update'].includes(name)?prior:null,r.registry);
        if(name==='reload')r.guideDocument=null;
        else {
            const target=await browser.waitForTarget(x=>x.type()==='page' && x.url()===guideUrl(),{timeout:16000});
            const page=await target.page();
            r.guideReady=await waitForGuideDocument(page,guideUrl());
            r.guideDocument=await bindGuide(page);assert.equal(r.guideDocument.version,'1.0.1');
        }
        r.settledAt=await api.evaluate(()=>performance.timeOrigin+performance.now());await sleep(5100);
        r.tabs=await api.evaluate(()=>globalThis.__qaGuideTabs.stop());armed=false;
        r.targets=await trace.stop(spotId);
        r.drafts.after=await readDrafts();
        r.authority.after=await readAuthority();
        assert.deepEqual(r.authority.after.arcify,r.authority.before.arcify);
        if(name!=='install')assert.deepEqual(r.authority.after.spotlight,r.authority.before.spotlight);
        grade(r);
        if(['update','reload'].includes(name)) {
            const generations=new Set(report.workerEvents.filter(e=>e.at>=r.actionAt && e.at<=r.targets.end &&
                e.url==='chrome-extension://'+spotId+'/background.js').map(e=>e.target));
            generations.delete(prior.workerGeneration);
            assert.deepEqual([...generations],[r.install.after.workerGeneration],'One replacement worker must be observed.');
        }
        r.result='passed';
    } catch(error) {
        r.error=error.message;
        if(armed)try{r.tabs=await api.evaluate(()=>globalThis.__qaGuideTabs.stop());}catch(e){r.tabReadError=e.message;}
        if(spotId && !r.targets)try{r.targets=await trace.stop(spotId);}catch(e){r.targetReadError=e.message;}
        throw error;
    } finally {await save();}
}
async function closeGuide() {
    const targets=browser.targets().filter(x=>x.type()==='page' && x.url()===guideUrl());
    assert.equal(targets.length,1);const page=await targets[0].page();await page.close();
}
try {
    validateNamespaceLaunchEnvironment(process.env,process.getuid());
    const executable=await puppeteer.executablePath('chrome');assert.equal(executable,CHROME_EXECUTABLE);
    report.runtime=await inspectInstalledChromeRuntime(executable);
    const launch={channel:'chrome',headless:false,pipe:true,enableExtensions:true,userDataDir:join(tmp,'profile'),
        timeout:60000,protocolTimeout:30000,defaultViewport:{width:1280,height:900}};
    validateChromeLaunchArguments(await puppeteer.defaultArgs(launch));browser=await puppeteer.launch(launch);
    assert.equal(browser.process().spawnfile,executable);validateChromeLaunchArguments(browser.process().spawnargs);
    report.process=await inspectChromeProcessRuntime(browser.process().pid);
    cdp=await browser.target().createCDPSession();
    const onWorker=e=>{
        const i=e.targetInfo;
        if(i.type==='service_worker' && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(i.url))
            report.workerEvents.push({target:i.targetId,url:i.url,at:t()});
    };
    cdp.on('Target.targetCreated',onWorker);cdp.on('Target.targetInfoChanged',onWorker);
    await cdp.send('Target.setDiscoverTargets',{discover:true});
    const sandbox=await browser.newPage();await sandbox.goto('chrome://sandbox/');
    await sandbox.waitForFunction(()=>document.querySelector('#sandbox-status tr') && document.querySelector('#evaluation')?.textContent.trim());
    report.sandbox=validateChromeNamespaceSandboxStatus(await sandbox.evaluate(()=>({url:location.href,evaluation:document.querySelector('#evaluation').textContent,
        rows:[...document.querySelectorAll('#sandbox-status tr')].map(tr=>({name:tr.cells[0]?.textContent||'',value:tr.cells[1]?.textContent||''}))})));
    await sandbox.close();
    manager=await browser.newPage();await manager.goto('chrome://extensions/');await manager.bringToFront();
    await enableDeveloperModeViaUi({read:()=>manager.evaluate(readDeveloperModeDomState),record:async d=>report.devMode.push(d),
        click:async()=>{const h=await manager.evaluateHandle(()=>document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode'));
            try {const s=await manager.evaluate(readDeveloperModeDomState);assert(developerModeStateReady(s) && !s.manager.inDevMode);await h.asElement().click();}
            finally {await h.dispose();}}});
    arcId=await browser.installExtension(arc);
    manifestCheck(await rawRegistry(),arcId,arcManifest.name,arcManifest.version,arc);
    const arcWelcome=await browser.waitForTarget(x=>x.type()==='page' && x.url()==='chrome-extension://'+arcId+'/installation-onboarding.html');
    await (await arcWelcome.page()).close();
    api=await browser.newPage();await api.goto('chrome-extension://'+arcId+'/options.html');
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    base='http://127.0.0.1:'+server.address().port;
    for(const name of ['source','sibling']){
        const url=base+'/'+name,value='unsaved-'+arm+'-'+name;
        const page=await browser.newPage();await page.goto(url);await page.type('textarea',value);
        const rows=await api.evaluate(async u=>(await chrome.tabs.query({})).filter(x=>x.url===u),url);
        assert.equal(rows.length,1);drafts.push({page,url,id:rows[0].id,value});
    }
    await manager.bringToFront();
    if(arm==='same-version') {
        await phase('install',async()=>{spotId=await browser.installExtension(path);assert.notEqual(spotId,arcId);});
        await closeGuide();await manager.bringToFront();
        const before=await state('1.0.1');
        await phase('reload',r=>changeVersionOrReload('reload',before,r),before);
        const options=await browser.newPage();await options.goto('chrome-extension://'+spotId+'/options.html');await options.bringToFront();
        const selector='a[href="installation-onboarding.html"][target="_blank"]';
        const original=await options.$eval(selector,a=>({count:document.querySelectorAll('a[href="installation-onboarding.html"][target="_blank"]').length,text:a.textContent.trim()}));
        assert.deepEqual(original,{count:1,text:'Open the Spotlight Setup Guide'});
        await phase('settings',()=>options.click(selector),await state('1.0.1'));
    } else {
        spotId=await browser.installExtension(path);assert.notEqual(spotId,arcId);
        const prior=await state('1.0.0');
        await browser.waitForTarget(x=>x.type()==='page' && x.url()===guideUrl());await closeGuide();await manager.bringToFront();
        await phase('update',r=>changeVersionOrReload('update',prior,r),prior);
    }
    manifestCheck(await rawRegistry(),arcId,arcManifest.name,arcManifest.version,arc);
    report.result='passed';
} catch(error) {
    report.result='failed';report.error=error.stack;process.exitCode=1;
} finally {
    await save();if(browser)await browser.close();if(server.listening)server.close();
}
