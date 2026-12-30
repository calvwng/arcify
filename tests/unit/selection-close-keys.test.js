import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createBookmarkSelection } from '../../bookmark-selection.js';
import { createTodayTabSelection } from '../../today-tab-selection.js';
import { createSelectedTabClose, installSelectionCloseKeys, createSelectionCloseKeyAction } from '../../selected-tab-close-ui.js';

function fixture() {
    const {document, window} = parseHTML('<html><body><div id="spacesList"><div class="space active" data-space-id="s"><div data-tab-type="pinned"><div class="tab" data-bookmark-id="a" data-tab-id="4" data-url="https://pin.test/"></div><div class="tab" data-bookmark-id="b" data-tab-id="5" data-url="https://pin.test/"></div><div class="tab" data-bookmark-id="closed" data-url="https://closed.test/"></div></div><div data-tab-type="temporary"><div class="tab" data-tab-id="1" data-url="https://same.test/"></div><div class="tab" data-tab-id="2" data-url="https://same.test/"></div><div class="tab" data-tab-id="3" data-url="https://same.test/"><input></div></div></div></div><div class="new-tab-btn-container"></div></body></html>');
    const context = {windowId:10, activeSpaceId:'s', spaces:[{id:'s',bookmarkFolderId:'root',temporaryTabs:[1,2,3],spaceBookmarks:[4,5]}]};
    const bookmark = createBookmarkSelection({document,getContext:()=>context,onGesture:()=>today.clear()});
    const today = createTodayTabSelection({document,getContext:()=>context,onGesture:()=>bookmark.clear()});
    for (const element of document.querySelectorAll('.tab')) { bookmark.register(element); today.register(element); }
    const requests = [], statuses = [];
    const close = createSelectedTabClose({ sendRequest: async request => {
        requests.push(request); return {success:true,completed:request.entries.map(e=>e.tabId),uncertain:false};
    },showStatus: status=>statuses.push(status)});
    installSelectionCloseKeys(document, createSelectionCloseKeyAction({
        bookmarkSelection:bookmark,todaySelection:today,selectedTabClose:close,showStatus:status=>statuses.push(status)
    }));
    const row = id => document.querySelector(typeof id==='number' ? `[data-tab-id="${id}"]` : `[data-bookmark-id="${id}"]`);
    const key = (id,key,props={}) => {
        const e = new window.Event('keydown',{bubbles:true,cancelable:true});
        Object.assign(e,{key,...props});
        (typeof id==='object'?id:row(id)).dispatchEvent(e);
        return e;
    };
    const select = (...ids) => ids.forEach(id=>key(id,' '));
    const ids = () => [...document.querySelectorAll('.today-selected, .bookmark-selected')].map(row=>row.dataset.bookmarkId||Number(row.dataset.tabId));
    return {bookmark,today,requests,statuses,row,key,select,ids};
}
for (const [selected,target] of [[[1,2],3],[[1,2],4],[['a','b'],1],[['a'],5]]) {
    test(`Delete on focus outside ${selected} refuses to close ${target} and preserves selection`,()=>{
        const f=fixture(); f.select(...selected); assert.deepEqual(f.ids(),selected);
        assert.equal(f.key(target,'Delete').defaultPrevented,true);
        assert.deepEqual(f.requests,[]); assert.deepEqual(f.ids(),selected);
        assert.match(f.statuses.at(-1),/Focus a selected row/);
    });
}
test('a removed focused row cannot turn a surviving selection into an unrelated close',()=>{
    const f=fixture(); f.select(1,2);
    f.row(2).remove(); f.today.reconcile(); assert.deepEqual(f.ids(),[1]);
    f.key(3,'Delete'); assert.deepEqual(f.requests,[]); assert.deepEqual(f.ids(),[1]);
});
test('Delete from a selected row closes that exact batch; duplicate URLs are distinct',()=>{
    const f=fixture(); f.select(1,2); f.key(2,'Delete');
    assert.deepEqual(f.requests[0].entries.map(e=>e.tabId),[1,2]);
});
test('selected closed pin can close selected live pin but not remove saved record',()=>{
    const f=fixture(); f.select('a','closed'); f.key('closed','Delete');
    assert.deepEqual(f.requests[0].entries,[{tabId:4,url:'https://pin.test/',bookmarkId:'a',parentId:'root'}]);
});
test('Escape clears selection before intentionally closing a different focused row',()=>{
    const f=fixture(); f.select(1,2); f.key(3,'Escape'); f.key(3,'Delete');
    assert.deepEqual(f.requests[0].entries,[{tabId:3,url:'https://same.test/'}]);
});
test('Ctrl/Cmd+W, editors, repeat, modified and composing Delete remain untouched',()=>{
    const f=fixture(); f.select(1,2);
    for(const [target,key,props] of [[3,'w',{ctrlKey:true}],[3,'w',{metaKey:true}],[f.row(3).querySelector('input'),'Delete',{}],[3,'Delete',{altKey:true}],[3,'Delete',{repeat:true}],[3,'Delete',{isComposing:true}]])
        assert.equal(f.key(target,key,props).defaultPrevented,false);
    assert.deepEqual(f.requests,[]); assert.deepEqual(f.ids(),[1,2]);
});
