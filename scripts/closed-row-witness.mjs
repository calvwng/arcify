// Serializable test-side function; install in the existing sidebar document before page.focus.
export function armClosedRow(selector) {
    const initial=document.querySelector(selector);
    const tokens=new WeakMap();
    let lastToken=0, dropped=0, stopped=false, order=0;
    const events=[];
    function token(n) {
        if(!n || typeof n!=='object') return null;
        if(!tokens.has(n)) tokens.set(n,++lastToken);
        return tokens.get(n);
    }
    function describe(n) {
        return n?{token:token(n),tag:n.tagName??null,bookmark:n.getAttribute?.('data-bookmark-id')??null,
            tab:n.getAttribute?.('data-tab-id')??null,connected:n.isConnected,tabIndex:n.tabIndex??null}:null;
    }
    function view() {
        const matches=document.querySelectorAll(selector);
        return {initial:describe(initial),current:describe(matches[0]),count:matches.length,
            active:describe(document.activeElement),visible:document.visibilityState,focused:document.hasFocus()};
    }
    function record(kind,extra={}) {
        if(events.length>=32){dropped++; return;}
        events.push({order:++order,kind,...view(),...extra});
    }
    const focus=e=>record(e.type,{target:describe(e.target),related:describe(e.relatedTarget)});
    const visibility=()=>record('visibilitychange');
    const windowFocus=e=>{if(e.target===window)record('window-'+e.type);};
    function mutations(changes) {
        for(const c of changes) {
            const touched=[...c.removedNodes].some(n=>n===initial || (initial && n.contains(initial)));
            if(touched) record('original-removed');
            if(!initial || !initial.isConnected || document.querySelector(selector)!==initial) {
                record('selector-changed'); break;
            }
        }
    }
    const mo=new MutationObserver(mutations);
    mo.observe(document,{childList:true,subtree:true});
    document.addEventListener('focusin',focus,true); document.addEventListener('focusout',focus,true);
    document.addEventListener('visibilitychange',visibility,true);
    window.addEventListener('focus',windowFocus); window.addEventListener('blur',windowFocus);
    record('start');
    return {stop(failed,node) {
        if(stopped) return null;
        stopped=true;
        if(failed) mutations(mo.takeRecords());
        mo.disconnect();
        document.removeEventListener('focusin',focus,true); document.removeEventListener('focusout',focus,true);
        document.removeEventListener('visibilitychange',visibility,true);
        window.removeEventListener('focus',windowFocus); window.removeEventListener('blur',windowFocus);
        return failed?{dropped,events,atRead:view(),readToken:token(node)}:null;
    }};
}
