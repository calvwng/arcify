import assert from 'node:assert/strict';

// Start before installing Spotlight, whose runtime ID can be learned after installation.
// Keep only local Guide targets; do not retain origins/URLs for unrelated targets.
export async function beginGuideTargets(browser) {
    const cdp=await browser.target().createCDPSession();
    const start=performance.timeOrigin+performance.now(), events=[];
    const marked=new Map();
    let dropped=0;
    const write=(kind,id,extensionId)=>{
        if(events.length>=128) {dropped++;return;}
        events.push({kind,id,extensionId,at:performance.timeOrigin+performance.now()});
    };
    const note=(kind,info)=>{
        const m=info.type==='page' && /^chrome-extension:\/\/([a-p]{32})\/installation-onboarding\.html$/.exec(info.url);
        if(m) {marked.set(info.targetId,m[1]);write(kind,info.targetId,m[1]);}
    };
    const created=e=>note('created',e.targetInfo);
    const changed=e=>note('changed',e.targetInfo);
    const gone=e=>{if(marked.has(e.targetId))write('destroyed',e.targetId,marked.get(e.targetId));};
    cdp.on('Target.targetCreated',created);
    cdp.on('Target.targetInfoChanged',changed);
    cdp.on('Target.targetDestroyed',gone);
    try {
        await cdp.send('Target.setDiscoverTargets',{discover:true});
        const {targetInfos}=await cdp.send('Target.getTargets');
        for(const info of targetInfos)note('baseline',info);
        return {async stop(id){
            assert.match(id,/^[a-p]{32}$/);
            const {targetInfos:final}=await cdp.send('Target.getTargets');
            for(const info of final)note('final',info);
            const end=performance.timeOrigin+performance.now();
            await cdp.detach();
            const exact=events.filter(e=>e.extensionId===id);
            assert(!exact.some(e=>e.kind==='baseline'),'Guide already existed before this phase.');
            return {start,end,dropped,ids:[...new Set(exact.map(e=>e.id))],events:exact};
        }};
    } catch(e) {await cdp.detach().catch(()=>{});throw e;}
}

export async function bindGuide(page) {
    const cdp=await page.createCDPSession();
    try {
        const {targetInfo}=await cdp.send('Target.getTargetInfo');
        const doc=await page.evaluate(async()=>({
            nativeId:(await chrome.tabs.getCurrent()).id, extensionId:chrome.runtime.id,
            path:location.pathname, href:location.href,version:chrome.runtime.getManifest().version
        }));
        assert.equal(targetInfo.type,'page');
        assert.equal(doc.path,'/installation-onboarding.html');
        assert.equal(doc.href,'chrome-extension://'+doc.extensionId+doc.path);
        assert.equal(targetInfo.url,doc.href);
        return {nativeId:doc.nativeId,extensionId:doc.extensionId,path:doc.path,
            targetId:targetInfo.targetId,version:doc.version};
    } finally {await cdp.detach();}
}
