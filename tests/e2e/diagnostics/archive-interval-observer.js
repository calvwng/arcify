(() => {
    if (location.protocol !== 'chrome-extension:' || !['/options.html','/sidebar.html'].includes(location.pathname))
        throw Error('Open the disposable extension Options or sidebar document.');
    if (globalThis.__archiveIntervalRead) throw Error('A previous observer is still armed.');
    const selector = location.pathname === '/options.html' ? '#autoArchiveIdleMinutes'
        : '.space.active .archived-tabs-popup.visible .archiving-time-input';
    const nodes = Array.from(document.querySelectorAll(selector));
    const field = nodes[0];
    if (nodes.length !== 1 || field.type !== 'number' || field.disabled || !field.getClientRects().length)
        throw Error('Require one visible, enabled number field.');
    const events = [], limit = 96, reached = new WeakSet();
    let dropped = 0;
    const types = ['pointerdown','focusin','keydown','beforeinput','input','keyup','change','focusout'];
    const relevant = e => e.composedPath().includes(field);
    const capture = e => {
        if (!relevant(e)) return;
        if (events.length >= limit) { dropped++; return; }
        events.push({ref:e,type:e.type,key:e.key ?? null,ctrl:!!e.ctrlKey,meta:!!e.metaKey,
            inputType:e.inputType ?? null,trusted:e.isTrusted,connected:field.isConnected,
            visible:document.visibilityState,docFocused:document.hasFocus(),activeField:document.activeElement===field,
            value:field.value,at:e.timeStamp});
    };
    const bubble = e => { if (relevant(e)) reached.add(e); };
    for (const k of types) {
        document.addEventListener(k,capture,{capture:true,passive:true});
        window.addEventListener(k,bubble,{passive:true});
    }
    const before = field.value;
    globalThis.__archiveIntervalRead = async () => {
        for (const k of types) {
            document.removeEventListener(k,capture,true);
            window.removeEventListener(k,bubble);
        }
        delete globalThis.__archiveIntervalRead;
        const state = await chrome.storage.sync.get(['autoArchiveEnabled','autoArchiveIdleMinutes']);
        const status=field.getAttribute('aria-describedby');
        return {selector,before,after:field.value,same:field.isConnected && document.querySelector(selector)===field,
            stored:state,invalid:field.getAttribute('aria-invalid'),description:status?document.getElementById(status)?.textContent:null,
            dropped,events:events.map(({ref,...r})=>({...r,defaultPreventedAtRead:ref.defaultPrevented,windowBubble:reached.has(ref)}))};
    };
    return {armed:true,selector,before};
})();
