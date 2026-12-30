// Runs only inside the existing normally sandboxed hosted Chrome lifecycle,
// after its own final assertions. Disposable windows and synthetic URLs only.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { sealDurableLayout, readDurableLayout } from '../durable-today-layout.js';

export async function checkPackagedGroupingStatus({ browser, control, extensionId, base, poll, record }) {
    const options = `chrome-extension://${extensionId}/options.html`;
    const setup = await control.evaluate(async base => {
        await chrome.storage.sync.set({syncTabGroups:false});
        const held = await chrome.windows.create({url:base+'/grouping-status/held',focused:false});
        const clear = await chrome.windows.create({url:base+'/grouping-status/clear',focused:false});
        return {held:{win:held.id,tab:held.tabs[0].id},clear:{win:clear.id,tab:clear.tabs[0].id}};
    },base);
    const reporter = async win => {
        const page = await browser.newPage();
        await page.goto(options);
        await page.evaluate(async win => {
            const tab=await chrome.tabs.getCurrent();
            await chrome.tabs.move(tab.id,{windowId:win,index:-1});
            if ((await chrome.tabs.getCurrent()).windowId!==win) throw Error('Options tab not in its requested synthetic window');
        },win);
        await page.waitForSelector('#grouping-status-check');
        return page;
    };
    const a=await reporter(setup.held.win), b=await reporter(setup.clear.win);
    const readState=page=>page.evaluate(async ({held,clear})=>{
        const session=await chrome.storage.session.get(['spaceGroupProjection','spaceGroupSplitDeferrals','spaceSession','activeSpaces','spaceRestoreQueue','spaceWindowKeys','spaceRestoreWindowKeys','restoredTabRanks','spaceRecoveryCandidates']);
        const local=await chrome.storage.local.get(['spaces','pinnedTabStatesById','tabNameOverridesById','spaceDurableTodayLayout','spaceTabSnapshot','spaceRankCheckpoint','spaceWindowSnapshot','spaceExplicitTodayCheckpoint','spaceContinuityStamp']);
        const tabs=await chrome.tabs.query({}),groups=await chrome.tabGroups.query({});
        const own=tab=>tab.windowId===held.win||tab.windowId===clear.win;
        return {
            tabs:tabs.filter(own).map(t=>[t.id,t.windowId,t.index,t.groupId,t.pinned,t.url]),
            groups:groups.filter(own).map(g=>[g.id,g.windowId,g.title,g.color,g.collapsed]),
            local,session,sync:(await chrome.storage.sync.get('syncTabGroups')).syncTabGroups,spaces:local.spaces
        };
    },setup);
    const status=page=>page.evaluate(async()=>{const r=await chrome.runtime.sendMessage({type:'arcifyWindowGroupingStatus'});return Object.keys(r||{}).length===1?r.status:'malformed';});
    const evidence={},digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
    const clicked=async(page,win,expect,pattern,phase)=>{
        await page.evaluate(async({win,options})=>{
            const t=await chrome.tabs.getCurrent();
            if(t?.windowId!==win||t.url!==options||t.incognito)throw Error('Unexpected Options sender');
            await chrome.tabs.update(t.id,{active:true});await chrome.windows.update(win,{focused:true});
        },{win,options});
        await page.bringToFront();
        const source=()=>page.evaluate(async({win,options})=>{
            const t=await chrome.tabs.getCurrent(),w=await chrome.windows.get(win);
            const [active]=await chrome.tabs.query({windowId:win,active:true});
            return t?.windowId===win&&t.url===options&&t.incognito===false&&w.type==='normal'&&w.incognito===false
                &&w.focused===true&&active?.id===t.id&&document.visibilityState==='visible'?{windowId:win,tabId:t.id}:null;
        },{win,options});
        const sender=await poll(source,s=>Boolean(s),phase+' focused Options sender');
        // Fixture preparation only. A queued prior synthetic activation must not
        // be confused with a write by the single status click below.
        await page.evaluate(async()=>{const r=await chrome.runtime.sendMessage({type:'spaceStore',action:'get'});if(!r?.success)throw Error('Space queue barrier failed');});
        let since=0,previous=null,observations=0;
        const pre=await poll(async()=>({source:await source(),status:await status(page),state:await readState(page)}),v=>{
            observations++;if(!isDeepStrictEqual(v.source,sender)||v.status!==expect){previous=null;since=0;return false;}
            if(!previous||!isDeepStrictEqual(v,previous)){previous=v;since=Date.now();return false;}
            return Date.now()-since>=600;
        },phase+' stable focused baseline before one click');
        const stage={expectedStatus:expect,sender,quietMs:Date.now()-since,observations,beforeDigest:digest(pre.state)};
        evidence[phase]=stage;await record(evidence);
        if (phase==='syncOff') {
            // A single real Tab from the native switch must reach the check;
            // Enter must request the result, not toggle the setting or navigate.
            await page.waitForSelector('#syncTabGroups:not([disabled])');
            await page.focus('#syncTabGroups');
            assert.equal(await page.evaluate(()=>document.activeElement?.id),'syncTabGroups');
            await page.keyboard.press('Tab');
            assert.equal(await page.evaluate(()=>document.activeElement?.id),'grouping-status-check');
            await page.keyboard.press('Enter');
            stage.input='Tab from switch, Enter';
        } else {
            await page.click('#grouping-status-check');
            stage.input='pointer';
        }
        await page.waitForFunction(s=>document.querySelector('#grouping-status-result')?.textContent.includes(s),{},pattern);
        const after=await readState(page);
        stage.afterDigest=digest(after);stage.senderAfter=await source();stage.text=await page.$eval('#grouping-status-result',e=>e.textContent);
        if(!isDeepStrictEqual(after,pre.state)){stage.syntheticBefore=pre.state;stage.syntheticAfter=after;}
        await record(evidence);
        assert.deepEqual(stage.senderAfter,sender,'Options context changed');
        assert.deepEqual(after,pre.state,'A status click must not change tabs, groups, Space membership, settings or durable recovery state');
        stage.buttonTextObserved=true;stage.noChangeToTabsGroupsSpacesOrPins=true;return stage;
    };
    await clicked(a,setup.held.win,'off','tab group sync is off','syncOff');await record(evidence);
    // Establish real current Space ownership before providing only ambiguous
    // historical INPUT. Never inject a receipt or substitute a product method.
    const baseline=await poll(()=>control.evaluate(async ids=>{
        const r=await chrome.runtime.sendMessage({type:'spaceStore',action:'get'});
        if(!r.success)throw Error(r.error);
        const tab=await chrome.tabs.get(ids.held.tab), clear=await chrome.tabs.get(ids.clear.tab);
        return {tab,clear,spaces:r.spaces};
    },setup),s=>s.tab.url===base+'/grouping-status/held'&&!s.tab.pendingUrl
        &&s.clear.url===base+'/grouping-status/clear'&&!s.clear.pendingUrl
        &&[s.tab.id,s.clear.id].every(id=>s.spaces.filter(sp=>sp.temporaryTabs.includes(id)).length===1),'settled native Space membership');
    const owner=baseline.spaces.find(s=>s.temporaryTabs.includes(baseline.tab.id));
    const history={id:'grouping-status-incomplete-history',signature:[
        {index:baseline.tab.index,url:baseline.tab.url,pinned:false},
        {index:baseline.tab.index+1,url:base+'/grouping-status/missing-historical-anchor',pinned:false}
    ],placements:[{index:baseline.tab.index,spaceId:owner.id,bookmarkFolderId:owner.bookmarkFolderId,order:0}],binding:null,overrides:[]};
    const seed=await sealDurableLayout(1,[history]);assert(await readDurableLayout(seed));
    await control.evaluate(seed=>chrome.storage.local.set({spaceDurableTodayLayout:seed}),seed);
    const old=await browser.waitForTarget(t=>t.type()==='service_worker'&&t.url()===`chrome-extension://${extensionId}/background.js`);
    await (await old.worker()).close();await poll(()=>browser.targets().includes(old),present=>!present,'old fixture worker exit');
    const observed=await control.evaluate(async()=>{
        const r=await chrome.runtime.sendMessage({type:'spaceStore',action:'get'});if(!r.success)throw Error(r.error);
        return (await chrome.storage.local.get('spaceDurableTodayLayout')).spaceDurableTodayLayout;
    });
    assert(await readDurableLayout(observed));
    const stillHistorical=observed.cohorts.find(c=>c.id===history.id);
    assert.deepEqual({...stillHistorical,overrides:[]},history,'Unbound historical precondition must survive a real worker restart');
    await control.evaluate(()=>chrome.storage.sync.set({syncTabGroups:true}));
    await clicked(a,setup.held.win,'deferred','paused Space-to-Chrome grouping','held');await record(evidence);
    await clicked(b,setup.clear.win,'not-deferred','was not paused for restored tabs','clear');
    // A real, already-checked Settings tab now changes windows. The transfer
    // is fixture setup, not part of either no-write click comparison.
    const transfer=await b.evaluate(async({from,to,options})=>{
        const documentStart=performance.timeOrigin;
        const before=await chrome.tabs.getCurrent();
        if(before?.url!==options||before.incognito!==false||before.windowId!==from||
            !document.querySelector('#grouping-status-result')?.textContent.includes('was not paused for restored tabs'))
            throw Error('Transfer must start with the visible control-window result');
        const moved=await chrome.tabs.move(before.id,{windowId:to,index:-1});
        if(moved?.id!==before.id||moved.windowId!==to)throw Error('Real Settings tab did not transfer');
        return {id:before.id,documentStart};
    },{from:setup.clear.win,to:setup.held.win,options});
    // The receiving window may not be active; don't use animation frames
    // to poll the moved document or activate it to manufacture an invalidation.
    const cleared=await poll(()=>b.evaluate(async ({id,win,options})=>{
        const tab=await chrome.tabs.getCurrent();
        return {atTarget:tab?.id===id && tab.windowId===win && tab.url===options,
            blank:document.querySelector('#grouping-status-result')?.textContent==='',
            documentStart:performance.timeOrigin};
    },{id:transfer.id,win:setup.held.win,options}),value=>value.atTarget&&value.blank,
        'same checked tab cleared its result after a real transfer');
    assert.equal(cleared.documentStart,transfer.documentStart,'A reload is not evidence that a live Options document invalidated its result');
    evidence.transferredSettingsTab={clearedBeforeNewCheck:true,sameDocument:true};
    await record(evidence);
    await clicked(b,setup.held.win,'deferred','paused Space-to-Chrome grouping','afterTransfer');
    const end=await readState(b),held=end.tabs.find(t=>t[0]===setup.held.tab),clear=end.tabs.find(t=>t[0]===setup.clear.tab);
    assert.equal(held[3],-1,'Observed held native tab must remain ungrouped');
    assert(clear[3]>=0,'Unaffected native control tab must actually be grouped');
    assert.equal(end.spaces.filter(s=>s.temporaryTabs.includes(held[0])).length,1);
    assert.equal(end.spaces.filter(s=>s.temporaryTabs.includes(clear[0])).length,1);
    evidence.heldNativeTabUngrouped=true;evidence.controlNativeTabGrouped=true;evidence.realWorkerRestart=true;evidence.syntheticHistoricalInputOnly=true;
    await record(evidence);
}
