// Run in an independent, already-installed Arcify Options document in a disposable QA profile.
(() => {
    if (location.href !== chrome.runtime.getURL('options.html') ||
        chrome.runtime.getManifest().name !== 'Arcify: Arc like vertical tab spaces' ||
        globalThis.__qaGuideTabs) throw Error('Require an unarmed, independent Arcify Options document.');
    const rows = [], subscriptions = [], limit = 256;
    let dropped = 0;
    const origin = performance.timeOrigin;
    function write(kind, fields) {
        if (rows.length >= limit) { dropped++; return; }
        rows.push({at: performance.timeOrigin+performance.now(), kind, ...fields});
    }
    function guide(value) {
        if (typeof value !== 'string') return null;
        return /^chrome-extension:\/\/([a-p]{32})\/installation-onboarding\.html$/.exec(value)?.[1] || null;
    }
    function reduced(t) {
        return {id:t.id,window:t.windowId,index:t.index,active:t.active,
            guide:guide(t.url),pendingGuide:guide(t.pendingUrl)};
    }
    function watch(event, fn) {
        event.addListener(fn);
        subscriptions.push(() => event.removeListener(fn));
    }
    async function snapshot() {
        const tabs=(await chrome.tabs.query({})).map(reduced);
        const focused=await chrome.windows.getLastFocused();
        return {at:performance.timeOrigin+performance.now(),tabs, lastFocused:focused.id, isFocused:focused.focused};
    }
    try {
        watch(chrome.tabs.onCreated, t=>write('created',reduced(t)));
        watch(chrome.tabs.onUpdated, (id,change,t)=>{
            if ('url' in change || 'status' in change) write('updated',{...reduced(t),status:change.status || null});
        });
        watch(chrome.tabs.onRemoved, (id,info)=>write('removed',{id,window:info.windowId}));
        watch(chrome.tabs.onActivated, x=>write('activated',{id:x.tabId,window:x.windowId}));
        watch(chrome.windows.onFocusChanged, id=>write('windowFocus',{id}));
        function detach() {
            for (const remove of subscriptions.splice(0)) remove();
            delete globalThis.__qaGuideTabs;
        }
        const start=snapshot().catch(e=>{detach();throw e;});
        globalThis.__qaGuideTabs={
            snapshot,
            stop:async()=>{
                try {
                    const final=await snapshot();
                    return {origin,initial:await start,final,dropped,rows:[...rows]};
                } finally { detach(); }
            }
        };
        return start;
    } catch (e) {
        for (const remove of subscriptions) remove();
        delete globalThis.__qaGuideTabs;
        throw e;
    }
})();
