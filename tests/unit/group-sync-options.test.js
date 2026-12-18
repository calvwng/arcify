import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import { mountGroupSyncPreference, GROUP_SYNC_KEY } from '../../group-sync-options.js';

const defer=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
function eventTarget(){
    const events=new Map();
    return {addEventListener(type,fn){if(!events.has(type))events.set(type,new Set());events.get(type).add(fn);},
        removeEventListener(type,fn){events.get(type)?.delete(fn);},
        fire(type,event={}){return Promise.all([...events.get(type)||[]].map(fn=>fn(event)));},
        count(type){return events.get(type)?.size||0;}};
}
function documentFixture(){
    const control={...eventTarget(),checked:false,disabled:false};
    const defaultView=eventTarget();
    return {control,defaultView,document:{defaultView,getElementById:id=>id===GROUP_SYNC_KEY?control:null}};
}
function shared(initial={}){
    const values=structuredClone(initial),events=new Set(),writes=[],reads=[],hooks={};
    const emit=(patch,area='sync')=>{
        const changes={};
        for(const [key,value] of Object.entries(patch)){
            changes[key]={oldValue:values[key],newValue:value};
            if(area==='sync'){if(value===undefined)delete values[key];else values[key]=structuredClone(value);}
        }
        for(const listener of events)listener(changes,area);
    };
    const api={storage:{onChanged:{addListener:fn=>events.add(fn),removeListener:fn=>events.delete(fn)},sync:{
        get:async key=>{
            reads.push(key);
            const result=Object.fromEntries((key===null?Object.keys(values):[key]).filter(k=>Object.hasOwn(values,k)).map(k=>[k,structuredClone(values[k])]));
            await hooks.read?.(key,result,reads.length);
            return result;
        },
        set:async patch=>{
            writes.push(structuredClone(patch));
            await hooks.beforeWrite?.(patch,writes.length);
            emit(patch);
            await hooks.afterWrite?.(patch,writes.length);
        }
    }}};
    const mount=()=>{
        const fixture=documentFixture(),notifications=[];
        const controller=mountGroupSyncPreference(fixture.document,api,{notify:(...args)=>notifications.push(args)});
        return {...fixture,controller,notifications,choose(value){assert(!fixture.control.disabled);fixture.control.checked=value;return fixture.control.fire('change');}};
    };
    return {values,events,writes,reads,hooks,api,emit,mount};
}

test('sparse Group Sync defaults to off without creating a storage key',async()=>{
    const f=shared({defaultSpaceName:'Home',unrelated:'keep'}),a=f.mount();
    assert.equal(a.control.disabled,true);await a.controller.ready;
    assert.equal(a.control.disabled,false);assert.equal(a.control.checked,false);
    assert.deepEqual(f.reads,[GROUP_SYNC_KEY]);assert.deepEqual(f.writes,[]);
    assert.deepEqual(f.values,{defaultSpaceName:'Home',unrelated:'keep'});
    a.controller.dispose();assert.equal(f.events.size,0);assert.equal(a.control.count('change'),0);
});
test('newer shared change beats a delayed initial read; key removal updates the idle checkbox',async()=>{
    const f=shared({syncTabGroups:false}),gate=defer();
    f.hooks.read=async()=>gate.promise;
    const a=f.mount();f.emit({syncTabGroups:true});gate.resolve();await a.controller.ready;
    assert.equal(a.control.checked,true);assert.equal(a.control.disabled,false);
    f.emit({syncTabGroups:false},'local');f.emit({debugLoggingEnabled:true});
    assert.equal(a.control.checked,true);
    f.emit({syncTabGroups:undefined});assert.equal(a.control.checked,false);assert.deepEqual(f.writes,[]);
});
test('two open Options controls follow the shared setting and write only the explicit boolean',async()=>{
    const f=shared({syncTabGroups:false,defaultSpaceName:'Work',autoArchiveEnabled:true,autoArchiveIdleMinutes:90,colorOverrides:{blue:'#ffffff'}});
    const a=f.mount(),b=f.mount(),original=structuredClone(f.values);await Promise.all([a.controller.ready,b.controller.ready]);
    await a.choose(true);assert.equal(a.control.checked,true);assert.equal(b.control.checked,true);
    await b.choose(false);assert.equal(a.control.checked,false);assert.equal(b.control.checked,false);
    assert.deepEqual(f.writes,[{syncTabGroups:true},{syncTabGroups:false}]);
    assert.deepEqual(f.values,original);assert.deepEqual(a.notifications,[['saved']]);assert.deepEqual(b.notifications,[['saved']]);
    a.controller.dispose();b.controller.dispose();assert.equal(f.events.size,0);
});
test('rapid native choices serialize this document and never jump backwards on earlier storage observation',async()=>{
    const f=shared({syncTabGroups:false}),firstEntered=defer(),firstGate=defer(),afterFirst=defer(),secondGate=defer();
    f.hooks.beforeWrite=async(_patch,count)=>{
        if(count===1){firstEntered.resolve();await firstGate.promise;}else{afterFirst.resolve();await secondGate.promise;}
    };
    const a=f.mount(),b=f.mount();await Promise.all([a.controller.ready,b.controller.ready]);
    const one=a.choose(true);await firstEntered.promise;const two=a.choose(false);
    assert.deepEqual(f.writes,[{syncTabGroups:true}]);assert.equal(a.control.checked,false);
    firstGate.resolve();await afterFirst.promise;
    assert.equal(a.control.checked,false,'newer local choice must remain visible');
    assert.equal(b.control.checked,true,'other tab reflects actual completed earlier write');
    secondGate.resolve();await Promise.all([one,two,a.controller.whenSaved()]);
    assert.deepEqual(f.writes,[{syncTabGroups:true},{syncTabGroups:false}]);
    assert.equal(a.control.checked,false);assert.equal(b.control.checked,false);assert.deepEqual(a.notifications,[['saved']]);
});
test('competing completed storage update during readback wins instead of a false saved toast',async()=>{
    const f=shared({syncTabGroups:false}),readEntered=defer(),readGate=defer(),a=f.mount();await a.controller.ready;
    f.hooks.read=async()=>{readEntered.resolve();await readGate.promise;};
    const saved=a.choose(true);await readEntered.promise;f.emit({syncTabGroups:false});readGate.resolve();await saved;
    assert.deepEqual(f.writes,[{syncTabGroups:true}]);assert.equal(a.control.checked,false);
    assert.equal(f.values.syncTabGroups,false);assert.deepEqual(a.notifications,[['changed-elsewhere']]);
});
test('rejected one-key write restores the actual shared value and reports failure without retry',async()=>{
    const f=shared({syncTabGroups:false}),a=f.mount();await a.controller.ready;
    const error=Error('unavailable');f.hooks.beforeWrite=async()=>{throw error;};
    await a.choose(true);assert.deepEqual(f.writes,[{syncTabGroups:true}]);assert.equal(f.values.syncTabGroups,false);
    assert.equal(a.control.checked,false);assert.equal(a.control.disabled,false);assert.deepEqual(a.notifications,[['write-error',error]]);
});
test('lost acknowledgment does not attempt compensating writes or report success',async()=>{
    const f=shared({syncTabGroups:false}),a=f.mount();await a.controller.ready;
    const error=Error('lost acknowledgment');f.hooks.afterWrite=async()=>{throw error;};
    await a.choose(true);assert.deepEqual(f.writes,[{syncTabGroups:true}]);assert.equal(f.values.syncTabGroups,true);
    assert.equal(a.control.checked,true);assert.deepEqual(a.notifications,[['write-error',error]]);
});
test('failed readback disables the switch rather than inviting actions against uncertain state',async()=>{
    const f=shared({syncTabGroups:false}),a=f.mount();await a.controller.ready;
    const error=Error('readback failed');f.hooks.read=async()=>{throw error;};
    await a.choose(true);assert.deepEqual(f.writes,[{syncTabGroups:true}]);assert.equal(f.values.syncTabGroups,true);
    assert.equal(a.control.disabled,true);assert.deepEqual(a.notifications,[['write-error',error]]);
    await a.control.fire('change');assert.equal(f.writes.length,1);
});
test('failed initial read disables the switch; a restored cached document obtains a fresh value',async()=>{
    const f=shared({syncTabGroups:true}),error=Error('initial read failed');
    f.hooks.read=async()=>{throw error;};const a=f.mount();await a.controller.ready;
    assert.equal(a.control.disabled,true);assert.deepEqual(a.notifications,[['load-error',error]]);
    await a.control.fire('change');assert.deepEqual(f.writes,[]);
    delete f.hooks.read;
    await a.defaultView.fire('pagehide',{persisted:true});assert.equal(f.events.size,1);
    await a.defaultView.fire('pageshow',{persisted:true});
    // The actual asynchronous read uses the next microtask; await observed render.
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(a.control.checked,true);assert.equal(a.control.disabled,false);
    await a.defaultView.fire('pagehide',{persisted:false});assert.equal(f.events.size,0);
    assert.equal(a.defaultView.count('pageshow'),0);assert.equal(a.control.count('change'),0);
});
test('cached return invalidates an older initial success or failure, even if the shared event was missed',async()=>{
    for(const oldFails of [false,true]){
        const f=shared({syncTabGroups:false}),entered=defer(),gate=defer();
        f.hooks.read=async(_key,_snapshot,count)=>{if(count===1){entered.resolve();await gate.promise;if(oldFails)throw Error('old load failed');}};
        const editor=f.mount();await entered.promise;
        await editor.defaultView.fire('pagehide',{persisted:true});f.values.syncTabGroups=true; // event not delivered while frozen
        await editor.defaultView.fire('pageshow',{persisted:true});
        assert.equal(editor.control.checked,true);assert.equal(editor.control.disabled,false);
        gate.resolve();await editor.controller.ready;
        assert.equal(editor.control.checked,true);assert.equal(editor.control.disabled,false);
        assert.deepEqual(editor.notifications,[]);assert.deepEqual(f.writes,[]);
    }
});
test('cached return during a pending save readback never falsely reports an older successful value',async()=>{
    const f=shared({syncTabGroups:false}),editor=f.mount();await editor.controller.ready;
    const entered=defer(),gate=defer();
    f.hooks.read=async(_key,_snapshot,count)=>{if(count===2){entered.resolve();await gate.promise;}};
    const writing=editor.choose(true);await entered.promise;
    await editor.defaultView.fire('pagehide',{persisted:true});f.values.syncTabGroups=false; // missed while suspended
    gate.resolve();await new Promise(done=>setImmediate(done));
    assert.deepEqual(editor.notifications,[],'a pre-return response cannot announce success');
    await editor.defaultView.fire('pageshow',{persisted:true});await writing;
    assert.equal(editor.control.checked,false);assert.equal(editor.control.disabled,false);
    assert.deepEqual(editor.notifications,[['changed-elsewhere']]);assert.deepEqual(f.writes,[{syncTabGroups:true}]);
});
test('a completed fresh cached-return read releases obsolete pending readback without waiting for it',async()=>{
    const f=shared({syncTabGroups:false}),editor=f.mount();await editor.controller.ready;
    const entered=defer(),gate=defer();let completed=false;
    f.hooks.read=async(_key,_snapshot,count)=>{if(count===2){entered.resolve();await gate.promise;}};
    const writing=editor.choose(true).then(()=>{completed=true;});await entered.promise;
    try{
        await editor.defaultView.fire('pagehide',{persisted:true});f.values.syncTabGroups=false;
        await editor.defaultView.fire('pageshow',{persisted:true});await new Promise(done=>setImmediate(done));
        assert.equal(completed,true,'obsolete unresolved promise must not block current readback or queue');
        assert.equal(editor.control.checked,false);assert.equal(editor.control.disabled,false);
        assert.deepEqual(editor.notifications,[['changed-elsewhere']]);assert.deepEqual(f.writes,[{syncTabGroups:true}]);
    }finally{gate.resolve();await writing;}
});
test('a fresh cached-return readback failure suppresses old success without replaying the write',async()=>{
    const f=shared({syncTabGroups:false}),editor=f.mount();await editor.controller.ready;
    const entered=defer(),gate=defer(),failure=Error('fresh read failed');
    f.hooks.read=async(_key,_snapshot,count)=>{if(count===2){entered.resolve();await gate.promise;}else if(count===3)throw failure;};
    const writing=editor.choose(true);await entered.promise;
    await editor.defaultView.fire('pagehide',{persisted:true});await editor.defaultView.fire('pageshow',{persisted:true});
    gate.resolve();await writing;
    assert.equal(editor.control.disabled,true);assert.deepEqual(editor.notifications,[['write-error',failure]]);
    assert.deepEqual(f.writes,[{syncTabGroups:true}]);
});
test('disposed pending document never issues a later queued choice or stale notification',async()=>{
    const f=shared({syncTabGroups:false}),entered=defer(),gate=defer();
    f.hooks.beforeWrite=async()=>{entered.resolve();await gate.promise;};
    const a=f.mount();await a.controller.ready;
    const one=a.choose(true);await entered.promise;const two=a.choose(false);
    a.controller.dispose();gate.resolve();await Promise.all([one,two]);
    assert.deepEqual(f.writes,[{syncTabGroups:true}]);assert.deepEqual(a.notifications,[]);assert.equal(f.events.size,0);
});


const optionsHtml=readFileSync(new URL('../../options.html',import.meta.url),'utf8');
const groupInitiallyDisabled=/<input[^>]+id="syncTabGroups"[^>]*disabled>/.test(optionsHtml);
const optionsSource=readFileSync(new URL('../../options.js',import.meta.url),'utf8').replace(/^import .*;\s*$/gm,'');
function actualOptionsEditor(f){
    const ids=['startupLauncherEnabled','startupPromptEnabled','autoArchiveEnabled','ordinaryFavoriteTabs','syncTabGroups',
        'invertTabOrder','todayNewTabsAtTop','showAllOpenTabsInCollapsedFolders','debugLoggingEnabled'];
    const elements=Object.fromEntries(ids.map(id=>[id,{...eventTarget(),checked:false,disabled:id===GROUP_SYNC_KEY&&groupInitiallyDisabled}]));
    elements.defaultSpaceName={...eventTarget(),value:'Home',innerHTML:'',appendChild(){}};
    elements.autoArchiveIdleMinutes={...eventTarget(),value:'360',disabled:false,reportValidity:()=>true};
    elements.autoArchiveIdleMinutesContainer={style:{}};
    elements.colorBlue={...eventTarget(),value:'#123456'};
    const reset={...eventTarget(),dataset:{color:'blue'}},view=eventTarget(),timers=new Map(),hooks={};
    let timerId=0;
    const document={...eventTarget(),getElementById:id=>elements[id],querySelectorAll:selector=>selector==='.color-reset-btn'?[reset]:[],
        createElement:()=>({}),documentElement:{dataset:{},style:{}},defaultView:view};
    const context={document,chrome:{...f.api,runtime:{sendMessage:async()=>({success:true})}},mountGroupSyncPreference,
        mountStartupPromptDiagnostic(){},mountRecoveryVisibility(){},mountGroupProjectionStatus(){},mountFavoriteRestartDiagnostics(){},mountSavedLinksInventory(){},
        Utils:{getTodayOrderInverted:async()=>{await hooks.legacyRead?.();return false;},setInvertTabOrder:async enabled=>{await hooks.legacyRead?.();await f.api.storage.sync.set({invertTabOrder:enabled});},getSettings:async()=>{
            const snapshot={defaultSpaceName:'Home',autoArchiveIdleMinutes:360,...structuredClone(f.values)};
            await hooks.settingsRead?.();return snapshot;
        }},
        LocalStorage:{getSpaceNames:async()=>['Home','Work']},DEFAULT_SPACE_COLORS:{blue:'#123456'},
        normalizeColorOverrides:colors=>colors||{},setSpaceColorOverrides(){},
        Logger:{log(){},error(){}},setTimeout(fn,ms){timers.set(++timerId,{fn,ms});return timerId;},clearTimeout:id=>timers.delete(id)};
    runInNewContext(optionsSource,context);
    const open=()=>document.fire('DOMContentLoaded');
    const choose=value=>{assert(!elements.syncTabGroups.disabled);elements.syncTabGroups.checked=value;return elements.syncTabGroups.fire('change');};
    const drainColor=async()=>{for(const [id,t] of timers)if(t.ms===500){timers.delete(id);t.fn();}await new Promise(done=>setImmediate(done));};
    return {elements,hooks,open,choose,reset,drainColor,dispose:()=>view.fire('pagehide',{persisted:false})};
}

for(const initial of [false,true])test('actual stale legacy save cannot overwrite a concurrent explicit Group Sync '+(initial?'opt-out':'opt-in'),async()=>{
    const f=shared({syncTabGroups:initial,autoArchiveEnabled:false,autoArchiveIdleMinutes:1440,unowned:'keep'});
    const stale=actualOptionsEditor(f),fresh=actualOptionsEditor(f);await Promise.all([stale.open(),fresh.open()]);
    assert.equal(stale.elements.syncTabGroups.checked,initial);
    assert.equal(stale.elements.syncTabGroups.count('change'),1,'only the dedicated controller owns the switch');
    const entered=defer(),gate=defer();stale.hooks.legacyRead=async()=>{entered.resolve();await gate.promise;};
    stale.elements.debugLoggingEnabled.checked=true;
    const oldSave=stale.elements.debugLoggingEnabled.fire('change');await entered.promise;
    // The old form's payload was already collected, but its asynchronous
    // legacy-order guard has not let it write. A new actual Settings switch
    // commits now, then the older debug save resumes.
    await fresh.choose(!initial);gate.resolve();await oldSave;
    assert.equal(f.values.syncTabGroups,!initial);assert.equal(stale.elements.syncTabGroups.checked,!initial);
    assert.equal(f.writes.length,2);assert.deepEqual(f.writes[0],{syncTabGroups:!initial});
    assert(!Object.hasOwn(f.writes[1],GROUP_SYNC_KEY));assert.equal(f.writes[1].debugLoggingEnabled,true);
    assert.equal(f.values.autoArchiveEnabled,false);assert.equal(f.values.autoArchiveIdleMinutes,1440);assert.equal(f.values.unowned,'keep');
    await stale.dispose();await fresh.dispose();
});
const prospectiveKeys=['ordinaryFavoriteTabs','invertTabOrder','todayNewTabsAtTop'];
for(const value of [false,true])test('actual delayed stale form cannot replay three prospective preference choices '+String(value),async()=>{
    const initial=Object.fromEntries(prospectiveKeys.map(key=>[key,value]));
    const f=shared({...initial,autoArchiveEnabled:false,autoArchiveIdleMinutes:1440,syncTabGroups:true,unowned:'keep'});
    const stale=actualOptionsEditor(f),fresh=actualOptionsEditor(f);await Promise.all([stale.open(),fresh.open()]);
    const entered=defer(),gate=defer();stale.hooks.legacyRead=async()=>{entered.resolve();await gate.promise;};
    stale.elements.debugLoggingEnabled.checked=true;
    const oldSave=stale.elements.debugLoggingEnabled.fire('change');await entered.promise;
    try {
        for(const key of prospectiveKeys){
            assert.equal(fresh.elements[key].checked,value);
            fresh.elements[key].checked=!value;await fresh.elements[key].fire('change');
        }
    } finally { gate.resolve();await oldSave; }
    assert.deepEqual(Object.fromEntries(prospectiveKeys.map(key=>[key,f.values[key]])),Object.fromEntries(prospectiveKeys.map(key=>[key,!value])),'all three explicit choices must survive stale debug save');
    assert.deepEqual(f.writes.slice(0,3),prospectiveKeys.map(key=>({[key]:!value})));
    assert.equal(f.writes.length,4);assert(prospectiveKeys.every(key=>!Object.hasOwn(f.writes[3],key)));
    assert.equal(f.values.autoArchiveEnabled,false);assert.equal(f.values.autoArchiveIdleMinutes,1440);
    assert.equal(f.values.syncTabGroups,true);assert.equal(f.values.unowned,'keep');
    await stale.dispose();await fresh.dispose();
});
test('legacy Settings edits never materialize absent prospective keys',async()=>{
    const f=shared({unowned:'keep'}),old=actualOptionsEditor(f);await old.open();
    old.elements.defaultSpaceName.value='Work';await old.elements.defaultSpaceName.fire('change');
    old.elements.colorBlue.value='#abcdef';await old.elements.colorBlue.fire('input');await old.drainColor();
    await old.reset.fire('click');await new Promise(done=>setImmediate(done));
    assert.equal(f.writes.length,3);
    assert(f.writes.every(patch=>prospectiveKeys.every(key=>!Object.hasOwn(patch,key))));
    assert(prospectiveKeys.every(key=>!Object.hasOwn(f.values,key)));
    await old.dispose();
});
test('actual legacy default/color/debounce/reset paths never create or overwrite the Group Sync key',async()=>{
    for(const initial of [{},{syncTabGroups:false},{syncTabGroups:true}]){
        const f=shared({...initial,unowned:'keep'}),old=actualOptionsEditor(f);await old.open();
        // Deliberately model an older document whose checkbox has not yet
        // rendered the latest event. No non-group edit owns that stale value.
        old.elements.syncTabGroups.checked=!Boolean(initial.syncTabGroups);
        old.elements.defaultSpaceName.value='Work';await old.elements.defaultSpaceName.fire('change');
        old.elements.colorBlue.value='#abcdef';await old.elements.colorBlue.fire('input');await old.drainColor();
        await old.reset.fire('click');await new Promise(done=>setImmediate(done));
        assert.equal(f.writes.length,3);assert(f.writes.every(patch=>!Object.hasOwn(patch,GROUP_SYNC_KEY)));
        assert.equal(Object.hasOwn(f.values,GROUP_SYNC_KEY),Object.hasOwn(initial,GROUP_SYNC_KEY));
        assert.equal(f.values.syncTabGroups,initial.syncTabGroups);assert.equal(f.values.unowned,'keep');
        await old.dispose();
    }
});
test('actual legacy restore cannot overwrite a newer Group Sync observation while its old settings read waits',async()=>{
    const f=shared({syncTabGroups:false}),editor=actualOptionsEditor(f),entered=defer(),gate=defer();
    editor.hooks.settingsRead=async()=>{entered.resolve();await gate.promise;};
    const opening=editor.open();await entered.promise;
    f.emit({syncTabGroups:true});gate.resolve();await opening;
    assert.equal(editor.elements.syncTabGroups.checked,true);assert.equal(editor.elements.syncTabGroups.disabled,false);
    assert.deepEqual(f.writes,[]);await editor.dispose();
});
test('actual Options switch starts disabled, labelled and retains the existing grouping description',()=>{
    const html=readFileSync(new URL('../../options.html',import.meta.url),'utf8');
    assert.match(html,/<input type="checkbox" id="syncTabGroups"[^>]*role="switch"[^>]*aria-describedby="syncTabGroupsDescription"[^>]*disabled>/);
    assert.match(html,/<label for="syncTabGroups" class="options-label">Sync spaces to Chrome tab groups<\/label>/);
    assert.match(html,/Turning this off leaves existing groups unchanged/);
});
