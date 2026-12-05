// Runs only inside the existing normally sandboxed hosted Chrome lifecycle,
// after its own final assertions. Disposable windows and synthetic URLs only.
import assert from 'node:assert/strict';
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
        const projection=(await chrome.storage.session.get('spaceGroupProjection')).spaceGroupProjection||{};
        const local=await chrome.storage.local.get(['spaces','pinnedTabStatesById','tabNameOverridesById']);
        const tabs=await chrome.tabs.query({}),groups=await chrome.tabGroups.query({});
        const own=tab=>tab.windowId===held.win||tab.windowId===clear.win;
        return {
            tabs:tabs.filter(own).map(t=>[t.id,t.windowId,t.index,t.groupId,t.pinned,t.url]),
            groups:groups.filter(own).map(g=>[g.id,g.windowId,g.title,g.color,g.collapsed]),
            projection,spaces:local.spaces,pins:local.pinnedTabStatesById||{},names:local.tabNameOverridesById||{}
        };
    },setup);
    const status=page=>page.evaluate(async()=>{const r=await chrome.runtime.sendMessage({type:'arcifyWindowGroupingStatus'});return Object.keys(r||{}).length===1?r.status:'malformed';});
    const clicked=async(page,expect,pattern)=>{
        await page.bringToFront();
        await poll(()=>status(page),v=>v===expect,'read-only status '+expect);
        const before=await readState(page);
        await page.click('#grouping-status-check');
        await page.waitForFunction(s=>document.querySelector('#grouping-status-result')?.textContent.includes(s),{},pattern);
        const after=await readState(page);
        assert.deepEqual(after,before,'A status click must not change native groups, order, Space membership, or pin/alias state');
        return {buttonTextObserved:true,noChangeToTabsGroupsSpacesOrPins:true};
    };
    const evidence={syncOff:await clicked(a,'off','tab group sync is off')};await record(evidence);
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
    evidence.held=await clicked(a,'deferred','paused Space-to-Chrome grouping');await record(evidence);
    evidence.clear=await clicked(b,'not-deferred','was not paused for restored tabs');
    const end=await readState(b),held=end.tabs.find(t=>t[0]===setup.held.tab),clear=end.tabs.find(t=>t[0]===setup.clear.tab);
    assert.equal(held[3],-1,'Observed held native tab must remain ungrouped');
    assert(clear[3]>=0,'Unaffected native control tab must actually be grouped');
    assert.equal(end.spaces.filter(s=>s.temporaryTabs.includes(held[0])).length,1);
    assert.equal(end.spaces.filter(s=>s.temporaryTabs.includes(clear[0])).length,1);
    evidence.heldNativeTabUngrouped=true;evidence.controlNativeTabGrouped=true;evidence.realWorkerRestart=true;evidence.syntheticHistoricalInputOnly=true;
    await record(evidence);
}
