import { GROUP_OBSERVATION_TYPE } from './group-projection-observation.js';

const messages = Object.freeze({
    deferred: 'At the time of this check, Arcify’s last grouping pass paused Space-to-Chrome grouping in the checked window to protect restored-tab placement. Spaces are managed separately. Checking status changes nothing.',
    'not-deferred': 'At the time of this check, the last grouping pass in the checked window was not paused for restored tabs. This does not verify that every tab was grouped.',
    unknown: 'No completed grouping check was available for the checked window in this background session.',
    off: 'At the time of this check, Chrome tab group sync is off. Spaces are saved independently.',
    unavailable: 'Grouping status is unavailable for this window.'
});

export function mountGroupProjectionStatus(document, api = chrome, { timeoutMs = 10000 } = {}) {
    const button = document.getElementById('grouping-status-check');
    const output = document.getElementById('grouping-status-result');
    if (!button || !output) return () => {};
    let generation = 0, pending = false, disposed = false, timer;
    const cancel = () => {
        generation++; pending=false; clearTimeout(timer); button.disabled=false;
    };
    const clear = () => { cancel(); output.textContent = ''; };
    const hidden = () => { if (document.visibilityState === 'hidden') clear(); };
    const changed = (changes, area) => { if (area === 'sync' && changes.syncTabGroups) clear(); };
    async function read(event) {
        if (!event.isTrusted || disposed || pending) return;
        const ticket=++generation; pending=true; button.disabled=true;
        output.textContent='Checking this window…';
        timer=setTimeout(()=>{
            if (!disposed && generation===ticket) { cancel(); output.textContent=messages.unavailable; }
        }, timeoutMs);
        try {
            const result=await api.runtime.sendMessage({type:GROUP_OBSERVATION_TYPE});
            if (disposed || generation!==ticket) return;
            output.textContent = result && Object.keys(result).length===1 && typeof result.status==='string'
                && Object.hasOwn(messages,result.status) ? messages[result.status] : messages.unavailable;
        } catch { if (!disposed && generation===ticket) output.textContent=messages.unavailable; }
        finally { if (!disposed && generation===ticket) cancel(); }
    }
    function dispose() {
        disposed=true;clear();button.removeEventListener('click',read);
        document.removeEventListener('visibilitychange',hidden);
        document.defaultView?.removeEventListener('pagehide',dispose);
        api.storage?.onChanged?.removeListener(changed);
    }
    button.addEventListener('click',read);
    document.addEventListener('visibilitychange',hidden);
    document.defaultView?.addEventListener('pagehide',dispose);
    api.storage?.onChanged?.addListener(changed);
    return dispose;
}
