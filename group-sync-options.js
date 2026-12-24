// The shared boolean has its own user intent. Never serialize it from an
// unrelated Options control: another open Settings tab may already change it.
export const GROUP_SYNC_KEY = 'syncTabGroups';

export function mountGroupSyncPreference(document, api = chrome, { notify=()=>{} } = {}) {
    const control=document.getElementById(GROUP_SYNC_KEY);
    if(!control)return null;
    let disposed=false, available=false, revision=0, observed, desired;
    let pending=0, queue=Promise.resolve(), latestRead, loadRevision=0;
    let suspended=false, resume;
    const render=()=>{
        if(disposed)return;
        control.disabled=!available||suspended;
        control.checked=pending ? desired : Boolean(observed);
    };
    const changed=(changes,area)=>{
        if(disposed||area!=='sync'||!Object.hasOwn(changes,GROUP_SYNC_KEY))return;
        revision++;
        observed=changes[GROUP_SYNC_KEY].newValue;
        // A completed earlier local save must not jump a pending later choice
        // backwards. When the queue settles, show actual shared storage.
        if(!pending)render();
    };
    const requestRead=()=>{
        const atRevision=revision,previous=latestRead;
        let supersede;const superseded=new Promise(done=>{supersede=done;});
        const read={superseded,supersede,promise:(async()=>{
            try{return {state:await api.storage.sync.get(GROUP_SYNC_KEY),atRevision};}
            catch(error){return {failed:true,error};}
        })()};
        latestRead=read;previous?.supersede();
        return read;
    };
    const waitResumed=async()=>{
        while(suspended&&!disposed)await resume.promise;
        return !disposed;
    };
    const finishLatest=async(read,complete)=>{
        // A cached page can miss storage events. A fresh pageshow read
        // supersedes every older initial/readback promise, including errors.
        // Await that existing newer observation; do not replay any write.
        for(;;){
            const result=await Promise.race([read.promise,read.superseded.then(()=>null)]);
            if(disposed){complete({disposed:true});return;}
            if(suspended){await waitResumed();read=latestRead;continue;}
            if(read!==latestRead){read=latestRead;continue;}
            if(!result)continue;
            if(!result.failed&&result.atRevision===revision)observed=result.state[GROUP_SYNC_KEY];
            // Render/notify synchronously with the current-generation check:
            // another pagehide/read must not slip into a Promise continuation.
            complete(result);
            return;
        }
    };
    const load=async read=>{
        const ticket=++loadRevision;
        if(!read){if(suspended)await waitResumed();if(disposed)return;read=requestRead();}
        await finishLatest(read,result=>{
            if(disposed||ticket!==loadRevision)return;
            available=!result.failed;
            if(result.failed&&!pending)notify('load-error',result.error);
            render();
        });
    };
    const save=()=>{
        if(disposed||!available||suspended){render();return queue;}
        const enabled=Boolean(control.checked);
        desired=enabled;pending++;
        const write=async()=>{
            if(disposed){pending--;return;}
            let error;
            try{await api.storage.sync.set({[GROUP_SYNC_KEY]:enabled});}
            catch(failure){error=failure;}
            // Read back even after a rejected set: do not guess whether a
            // write committed or undo another page's actual setting.
            if(suspended)await waitResumed();
            if(disposed){pending--;return;}
            await finishLatest(requestRead(),result=>{
                pending--;
                if(disposed)return;
                available=!result.failed;
                if(pending)return;
                render();
                if(error||result.failed)notify('write-error',error||result.error);
                else if(observed!==enabled)notify('changed-elsewhere');
                else notify('saved');
            });
        };
        // Serialize this document's captured explicit choices in input order.
        // Other documents compete only through this one shared boolean;
        // their completed storage updates remain authoritative observations.
        queue=queue.then(write,write);
        return queue;
    };
    function dispose(){
        if(disposed)return;
        disposed=true;suspended=false;resume?.resolve();latestRead?.supersede();
        control.removeEventListener('change',save);
        api.storage.onChanged.removeListener(changed);
        document.defaultView?.removeEventListener('pagehide',pagehide);
        document.defaultView?.removeEventListener('pageshow',pageshow);
    }
    const pagehide=event=>{
        if(!event.persisted){dispose();return;}
        if(suspended||disposed)return;
        suspended=true;available=false;
        let resolve;const promise=new Promise(done=>{resolve=done;});resume={promise,resolve};render();
    };
    const pageshow=event=>{
        if(!event.persisted||disposed)return;
        available=false;render();
        // Establish the fresh generation before releasing any older awaiters.
        const read=requestRead();
        suspended=false;resume?.resolve();resume=null;
        return load(read);
    };
    render();
    // Observe before the first asynchronous read so a stale initial snapshot
    // cannot overwrite a newer cross-document change.
    api.storage.onChanged.addListener(changed);
    control.addEventListener('change',save);
    document.defaultView?.addEventListener('pagehide',pagehide);
    document.defaultView?.addEventListener('pageshow',pageshow);
    return {ready:load(),whenSaved:()=>queue,dispose};
}
