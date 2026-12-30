import test from 'node:test';
import assert from 'node:assert/strict';
import { createArchivedLinkCopy, exactArchivedLink, isCopyableArchivedLink } from '../../archive-copy-link.js';

const saved = (entryId = 'one', spaceId = 's', url = 'https://example.test/a?q=kept#fragment') => ({ entryId, spaceId, url, name: 'Saved title', archivedAt: 123, unknown: { b: 2, a: [1, 2] } });
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function native() {
    const listeners = new Set();
    return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn), emit: (...args) => { for (const fn of [...listeners]) fn(...args); }, count: () => listeners.size };
}
function dom() {
    const listeners = new Map();
    return { addEventListener: (event, fn) => { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event).add(fn); },
        removeEventListener: (event, fn) => listeners.get(event)?.delete(fn),
        emit: (event, value = {}) => { for (const fn of [...(listeners.get(event) || [])]) fn(value); },
        count: () => [...listeners.values()].reduce((sum, list) => sum + list.size, 0) };
}
function fixture() {
    const document = Object.assign(dom(), { defaultView: dom(), visibilityState: 'visible', hidden: false, hasFocus: () => state.focused });
    const state = { current: true, focused: true, window: { id: 10, type: 'normal', focused: true, incognito: false }, entries: [saved(), saved('two', 'other')] };
    const observed = [], status = [], copies = [];
    const api = { extension: { inIncognitoContext: false }, storage: { onChanged: native(), local: { get: async key => { observed.push(['get', key]); return { archivedTabs: state.entries }; } } },
        windows: { getCurrent: async args => { observed.push(['window', args]); return state.window; }, onFocusChanged: native(), onRemoved: native() } };
    const create = (copy = async value => copies.push(value)) => createArchivedLinkCopy({ api, document, copy });
    const input = { expected: saved(), windowId: 10, current: () => state.current, status: text => status.push(text), trusted: true };
    const remaining = () => api.storage.onChanged.count()+api.windows.onFocusChanged.count()+(api.windows.onRemoved?.count()||0)+document.count()+document.defaultView.count();
    return { api, document, state, observed, status, copies, create, input, remaining };
}

test('only complete noncredentialed web addresses are copyable; preserve exact archived spelling', () => {
    for (const url of ['http://example.test/', 'https://Example.test/a?x=1#y', 'HTTPS://example.test/%20']) assert(isCopyableArchivedLink(url));
    for (const url of [null,'','https:/bad','https://',' https://example.test/', 'https://example.test/a b','https://example.test/\n','https://example.test/\\a','https://user@example.test/','https://user:pass@example.test/','chrome://settings/','about:blank','file:///tmp/x','javascript:alert(1)','https://example.test/'+ 'x'.repeat(16384)]) assert.equal(isCopyableArchivedLink(url),false);
    const one = saved(), twin = saved('two','other');
    assert.equal(exactArchivedLink([twin,one],one),one.url);
    assert.equal(exactArchivedLink([twin,one],twin),twin.url);
    assert.equal(exactArchivedLink([one],{...one,unknown:{a:[1,2],b:2}}),one.url);
});
test('same URL, changed fields, ambiguous ID, malformed and legacy records never substitute the exact archived row', () => {
    const one=saved();
    for(const entries of [null,{},[],[saved('two','other')],[one,{...one,name:'Another'}],[{...one,name:'changed'}],[{...one,spaceId:'other'}], [{...one,url:'https://example.test/different'}],[{...one,unknown:{a:[1],b:2}}],[{...one,entryId:undefined}],[one,null]])assert.equal(exactArchivedLink(entries,one),null);
    assert.equal(exactArchivedLink([one],{...one,entryId:undefined}),null);
});
test('copy exact archived record once by direct read, even if former Space no longer exists; no write, send or restore API required', async()=>{
    const f=fixture();await f.create()(f.input);
    assert.deepEqual(f.copies,[f.input.expected.url]);assert.deepEqual(f.status,['Copied archived link.']);
    assert.deepEqual(f.observed,[['window',{populate:false}],['get','archivedTabs']]);assert.equal(f.remaining(),0);
});
test('stale row, untrusted event, invalid focus, incognito and malformed current window reject before clipboard',async()=>{
    for(const mutation of [f=>{f.state.entries=[saved('two','other')];},f=>{f.state.entries=[{...saved(),name:'changed'}];},f=>{f.input.trusted=false;},f=>{f.state.current=false;},f=>{f.state.focused=false;},f=>{f.document.hidden=true;},f=>{f.api.extension.inIncognitoContext=true;},f=>{f.state.window.id=11;},f=>{f.state.window.incognito=true;},f=>{f.state.window.focused=false;},f=>{f.state.window.type='popup';}]){
        const f=fixture();mutation(f);await f.create()(f.input);assert.deepEqual(f.copies,[]);assert.equal(f.remaining(),0);
    }
});
test('archive changes, newer genuine input, row removal and focus-away-back during read invalidate sticky receipt; unrelated storage does not',async()=>{
    for(const invalidate of [f=>f.api.storage.onChanged.emit({archivedTabs:{oldValue:[saved()],newValue:[saved('two')]}},'local'),f=>{f.api.windows.onFocusChanged.emit(99);f.api.windows.onFocusChanged.emit(10);},f=>f.api.windows.onRemoved.emit(10),f=>f.document.defaultView.emit('blur'),f=>f.document.defaultView.emit('pagehide'),f=>{f.document.visibilityState='hidden';f.document.emit('visibilitychange');f.document.visibilityState='visible';},f=>f.document.emit('pointerdown',{isTrusted:true}),f=>f.document.emit('keydown',{isTrusted:true}),f=>f.document.emit('input',{isTrusted:true}),f=>{f.state.current=false;}]){
        const f=fixture(),read=deferred();f.api.storage.local.get=()=>read.promise;
        const action=f.create()(f.input);await tick();invalidate(f);read.resolve({archivedTabs:f.state.entries});await action;
        assert.deepEqual(f.copies,[]);assert.equal(f.remaining(),0);
    }
    const f=fixture(),read=deferred();f.api.storage.local.get=()=>read.promise;const action=f.create()(f.input);await tick();
    f.api.storage.onChanged.emit({other:{}},'local');f.api.storage.onChanged.emit({archivedTabs:{}},'sync');f.document.emit('keydown',{isTrusted:false});
    read.resolve({archivedTabs:f.state.entries});await action;assert.deepEqual(f.copies,[f.input.expected.url]);assert.equal(f.remaining(),0);
});
test('rejected clipboard never replays; later explicit copy can succeed',async()=>{
    const f=fixture();let calls=0;const action=f.create(async url=>{calls++;f.copies.push(url);if(calls===1)throw Error('clipboard unavailable');});
    await action(f.input);assert.equal(calls,1);assert.match(f.status[0],/could not confirm.*nothing was retried/i);assert.equal(f.remaining(),0);
    await action({...f.input,expected:saved('two','other')});assert.equal(calls,2);assert.equal(f.status[1],'Copied archived link.');assert.equal(f.remaining(),0);
});
test('newer different-link request during native write is visibly refused and cannot inherit earlier success or failure',async()=>{
    for(const rejects of [false,true]){
        const f=fixture(),write=deferred(),other=saved('other','other','https://example.test/other');f.state.entries.push(other);
        let calls=0;const action=f.create(async url=>{calls++;f.copies.push(url);if(calls===1){await write.promise;if(rejects)throw Error('clipboard unavailable');}});
        const first=action(f.input);await tick();await action({...f.input,expected:other});
        assert.equal(calls,1);assert.match(f.status[0],/This link was not copied/);assert.match(f.status[0],/Choose Copy again/);
        write.resolve();await first;assert.equal(calls,1);assert.deepEqual(f.copies,[f.input.expected.url]);assert.equal(f.status.length,1);assert.equal(f.remaining(),0);
        await action({...f.input,expected:other});assert.equal(calls,2);assert.deepEqual(f.copies,[f.input.expected.url,other.url]);assert.equal(f.status[1],'Copied archived link.');assert.equal(f.remaining(),0);
    }
});
test('newer trusted assistive activation while older read is pending cancels the older unissued copy without relying on pointer/key precursor',async()=>{
    const f=fixture(),read=deferred(),other=saved('other','other','https://example.test/other');f.state.entries.push(other);f.api.storage.local.get=()=>read.promise;
    const action=f.create(),first=action(f.input);await tick();await action({...f.input,expected:other});assert.match(f.status[0],/This link was not copied/);
    read.resolve({archivedTabs:f.state.entries});await first;assert.deepEqual(f.copies,[]);assert.equal(f.status.length,1);assert.equal(f.remaining(),0);
    await action({...f.input,expected:other});assert.deepEqual(f.copies,[other.url]);assert.equal(f.status[1],'Copied archived link.');
});
test('missing observer API, native registration throw or storage read rejection cleanly refuse',async()=>{
    for(const fail of [f=>{delete f.api.windows.onRemoved;},f=>{f.api.windows.onFocusChanged.addListener=()=>{throw Error('observer failed');};},f=>{f.api.storage.local.get=async()=>{throw Error('read failed');};}]){
        const f=fixture();fail(f);await f.create()(f.input);assert.deepEqual(f.copies,[]);assert.match(f.status[0],/Nothing was copied/);assert.equal(f.remaining(),0);
    }
});
