// A passive receipt for Blink's decision about the scope of the keyboard Select All command.
export function watchSelectionStart(selector) {
    const field=document.querySelector(selector);
    if(!field || field.type!=='number') throw Error('Expected the Archive number input.');
    const events=[];
    let dropped=0, key=null;
    const keydown=e=>{key={key:e.key,ctrl:e.ctrlKey,at:e.timeStamp};};
    const start=e=>{
        if(events.length===24){dropped++;return;}
        events.push({event:e,at:e.timeStamp,whileKey:key?{...key}:null,
            target:e.target===field?'field':e.target===document.body?'body':e.target===document?'document':'other',
            same:field.isConnected && document.querySelector(selector)===field,focused:document.activeElement===field});
    };
    const keyup=()=>{key=null;};
    document.addEventListener('keydown',keydown,true);
    document.addEventListener('keyup',keyup,true);
    document.addEventListener('selectstart',start,{capture:true,passive:true});
    return {stop(){
        document.removeEventListener('keydown',keydown,true);
        document.removeEventListener('keyup',keyup,true);
        document.removeEventListener('selectstart',start,true);
        return {dropped,events:events.map(({event,...rest})=>({...rest,trusted:event.isTrusted,cancelled:event.defaultPrevented}))};
    }};
}
