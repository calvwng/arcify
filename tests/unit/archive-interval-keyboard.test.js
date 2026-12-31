import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { beginArchiveIntervalObservation, readArchiveIntervalObservation, assertArchiveIntervalKeyboardReceipt, enterArchiveInterval } from '../e2e/helpers/archive-interval-keyboard.js';

const event = (type, value, more={}) => ({ type, value, trusted:true, same:true, focused:true,
    key:null, ctrl:false, alt:false, meta:false, shift:false, repeat:false, composing:false, inputType:null, ...more });
function fixture(expected='', original='7') {
    const before={value:original,same:true,focused:true};
    const events=[event('keydown',original,{key:'Control',ctrl:true}),event('keydown',original,{key:'a',ctrl:true}),
        event('keydown',original,{key:'Backspace'}),event('input','',{inputType:'deleteContentBackward'})];
    if(expected) { events.push(event('keydown','',{key:expected[0]}),event('input',expected,{inputType:'insertText'})); }
    const draft={original,value:expected,same:true,focused:true,visible:true,enabled:true,events};
    const committed={...draft,focused:false,events:[...events,event('keydown',expected,{key:'Tab'}),event('change',expected,{focused:false})]};
    return {before,draft,committed,expected};
}
const check = x => assertArchiveIntervalKeyboardReceipt(x.before,x.draft,x.committed,x.expected);
test('genuine empty, fractional and valid replacements require exact input and blur commit',()=>{
    for(const [expected,original] of [['','7'],['1.5',''],['61','1.5']]) assert.doesNotThrow(()=>check(fixture(expected,original)));
});
for(const [name,mutate] of [
    ['synthetic key',x=>x.committed.events[1].trusted=false],
    ['missing real input',x=>{x.draft.events=x.draft.events.filter(e=>e.type!=='input');x.committed.events=x.committed.events.filter(e=>e.type!=='input');}],
    ['missing real change',x=>x.committed.events.pop()],
    ['duplicate commit',x=>x.committed.events.push(x.committed.events.at(-1))],
    ['wrong exact draft',x=>x.draft.value='9'],
    ['wrong final value',x=>x.committed.value='9'],
    ['replaced element',x=>x.committed.same=false],
    ['lost foreground',x=>x.draft.visible=false],
    ['missing focus before blur',x=>x.draft.focused=false],
    ['did not blur',x=>x.committed.focused=true],
    ['modified Tab',x=>x.committed.events.at(-2).ctrl=true],
    ['premature commit',x=>{x.draft.events.push(event('change',''));x.committed.events.splice(x.draft.events.length-1,0,event('change',''));}],
    ['unchanged prior value',x=>x.before.value=x.expected]
]) test('reject '+name,()=>{const x=structuredClone(fixture());mutate(x);assert.throws(()=>check(x));});

function fakePage(expected, fault=null) {
    const x=fixture(expected), calls=[], reports=[];
    const page={async click(selector){calls.push(['click',selector]);},
        async evaluate(fn,...args){calls.push(['evaluate',fn.name,...args]);if(fn===beginArchiveIntervalObservation)return x.before;
            if(args[0]?.finish)return x.committed;return x.draft;},
        keyboard:{async down(key){calls.push(['down',key]);},async up(key){calls.push(['up',key]);},
            async press(key){calls.push(['press',key]);if(key==='Backspace'&&fault)throw fault;},
            async type(value){calls.push(['type',value]);}}};
    const report=(...args)=>reports.push(args);
    return {x,page,calls,reports,report};
}
test('helper dispatches exactly one genuine Ctrl+A/Backspace/typed value/Tab, never DOM assignment',async()=>{
    for(const value of ['', '1.5']) {
        const p=fakePage(value); await enterArchiveInterval(p.page,'#field',value,p.report);
        assert.deepEqual(p.calls,[['click','#field'],['evaluate','beginArchiveIntervalObservation','#field'],['down','Control'],
            ['press','KeyA'],['up','Control'],['press','Backspace'],...(value?[['type',value]]:[]),
            ['evaluate','readArchiveIntervalObservation'],['press','Tab'],['evaluate','readArchiveIntervalObservation',{finish:true}]]);
        assert.equal(p.reports.length,1);assert.equal(JSON.parse(p.reports[0][1]).expected,value);
    }
});
test('input failure retains original error, closes observation and never retries or commits',async()=>{
    const failure=Error('original key failure'),p=fakePage('',failure);
    await assert.rejects(enterArchiveInterval(p.page,'#field','',p.report),e=>e===failure);
    assert.equal(p.calls.filter(c=>c[0]==='press'&&c[1]==='Backspace').length,1);
    assert(!p.calls.some(c=>c[0]==='press'&&c[1]==='Tab'));
    assert.deepEqual(p.calls.at(-1),['evaluate','readArchiveIntervalObservation',{finish:true}]);
    assert.equal(JSON.parse(p.reports[0][1]).error,failure.message);
});

test('passive observer records only exact attached number field, target and trusted input; removes listeners',()=>{
    const input={value:'7',type:'number',disabled:false,isConnected:true,getBoundingClientRect:()=>({width:100,height:20})};
    const listeners=new Map(),document={activeElement:input,visibilityState:'visible',hasFocus:()=>true,
        querySelectorAll:()=>[input],querySelector:()=>input,addEventListener:(type,listener)=>listeners.set(type,listener),removeEventListener:(type,listener)=>{assert.equal(listeners.get(type),listener);listeners.delete(type);}};
    const context={document};
    const begin=runInNewContext(`(${beginArchiveIntervalObservation.toString()})`,context),read=runInNewContext(`(${readArchiveIntervalObservation.toString()})`,context);
    assert.equal(begin('#field').value,'7');
    listeners.get('input')({type:'input',target:{},isTrusted:true});
    input.value='';listeners.get('input')({type:'input',target:input,isTrusted:true,inputType:'deleteContentBackward'});
    const draft=read();assert.equal(draft.events.length,1);assert.equal(draft.events[0].trusted,true);assert.equal(draft.events[0].same,true);
    document.activeElement={};listeners.get('change')({type:'change',target:input,isTrusted:true});
    assert.equal(read({finish:true}).events.length,2);assert.equal(listeners.size,0);
});
