import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {createSplitPinAttachUI} from '../../split-pin-attach-ui.js';
import {createFavoritesStatus} from '../../favorites-status.js';
import {createGeneralUndoUI} from '../../general-undo-ui.js';
const settle=()=>new Promise(r=>setImmediate(r));
function fixture(mutate=async()=>({success:true}), {refresh=async()=>{}} = {}) {
 const {document,window}=parseHTML('<html><body></body></html>');const create=document.createElement.bind(document);
 document.createElement=tag=>{const e=create(tag);if(tag==='dialog'){e.showModal=()=>{};e.close=()=>{};}return e;};
 const calls=[],statuses=[],context={windowId:10,spaceId:'s',bookmarkFolderId:'root'};
 const ui=createSplitPinAttachUI({document,context:()=>context,getFeedbackScope:()=>0,refresh,showStatus:message=>statuses.push(message),sendRequest:async r=>{calls.push(r);return r.action==='attachCandidates'?{success:true,unlinkToken:'unlink',candidates:[1,2].map(n=>({candidateToken:`token${n}`,entries:[{tabId:n*2,url:'https://same.test',index:n,title:'Same'},{tabId:n*2+1,url:'https://other.test',index:n+1}]}))}:mutate(r);}});
 return {document,window,calls,statuses,context,ui,button:text=>[...document.querySelectorAll('button')].find(b=>b.textContent===text)};
}
test('no default selection; duplicate labels retain exact IDs; explicit frozen token once',async()=>{
 const f=fixture();await f.ui.open('pin');const radios=[...f.document.querySelectorAll('input')];assert.equal(radios.length,2);assert.ok(radios.every(r=>!r.checked));assert.equal(f.button('Link selected pair for focus').disabled,true);
 assert.match(f.document.body.textContent,/Tab 4/);f.context.spaceId='changed';radios[1].dispatchEvent(new f.window.Event('change'));f.button('Link selected pair for focus').click();f.button('Link selected pair for focus').click();await settle();
 assert.equal(f.calls.length,2);assert.equal(f.calls[1].candidateToken,'token2');assert.equal(f.calls[1].spaceId,'s');assert.equal(f.document.querySelector('dialog'),null);
});
test('Cancel and Escape cause no mutation',async()=>{const f=fixture();await f.ui.open('pin');f.button('Cancel').click();assert.equal(f.calls.length,1);await f.ui.open('pin');f.document.querySelector('dialog').dispatchEvent(new f.window.Event('cancel'));assert.equal(f.calls.length,2);assert.equal(f.document.querySelector('dialog'),null);});
test('uncertain write cannot be retried from old dialog; cancel still works',async()=>{const f=fixture(async()=>{throw Error('uncertain');});await f.ui.open('pin');f.document.querySelector('input').dispatchEvent(new f.window.Event('change'));const b=f.button('Link selected pair for focus');b.click();await settle();b.click();await settle();assert.equal(f.calls.length,2);assert.match(f.document.querySelector('[role=status]').textContent,/uncertain/);f.button('Cancel').click();assert.equal(f.document.querySelector('dialog'),null);});
test('unlink is explicit and separate from activation',async()=>{const f=fixture();await f.ui.open('pin');f.button('Remove link; keep panes').click();await settle();assert.equal(f.calls[1].action,'unlinkFocus');assert.equal(f.calls[1].candidateToken,'unlink');assert.equal(f.calls.length,2);});

test('dialog name and existing scope warning stay associated through Escape and reopen',async()=>{
 const f=fixture();
 for(let pass=0;pass<2;pass++){
  await f.ui.open('pin');
  const dialog=f.document.querySelector('dialog');
  const title=f.document.getElementById(dialog.getAttribute('aria-labelledby'));
  const help=f.document.getElementById(dialog.getAttribute('aria-describedby'));
  assert.equal(title.textContent,'Attach open Split View');
  assert.ok(help&&dialog.contains(help));
  assert.equal(help.textContent,'Choose the exact current pair for focus only. This does not prove restored identity. Both panes stay in Today; saved reopening URLs stay unchanged. No tabs will open or move.');
  assert.equal(f.document.querySelectorAll('#'+help.id).length,1);
  dialog.dispatchEvent(new f.window.Event('cancel'));
  assert.equal(f.document.getElementById(help.id),null);
 }
 assert.deepEqual(f.calls.map(r=>r.action),['attachCandidates','attachCandidates']);
});

function ordinary(f,count=1,current=()=>true){
 const route={...f.context,bookmarkId:'pin'},results=[];
 const result={openReview:true,candidates:Array.from({length:count},(_,i)=>({candidateToken:'c'+i,entries:[{tabId:10+i,index:i,url:'https://same.test'}]})),openNewToken:'new',unavailable:!count};
 return {route,results,open:()=>f.ui.open('pin',{route,result,current,done:r=>results.push(r)})};
}
test('one exact possible pair can be focused in one explicit click; no extra activate or implicit open',async()=>{
 const f=fixture();const o=ordinary(f);await o.open();assert.equal(f.calls.length,0);assert.equal(f.button('Cancel').autofocus,true);
 assert.match(f.document.getElementById(f.button('Focus existing').getAttribute('aria-describedby')).textContent,/Tab 10/);
 f.button('Focus existing').click();await settle();assert.deepEqual(f.calls,[{type:'splitPinAction',action:'focusExisting',...o.route,candidateToken:'c0',deferFocusConfirmation:true}]);assert.equal(o.results.length,1);
});
test('ambiguous pairs have no default; Escape and Cancel issue no mutation; Open new sends one token',async()=>{
 const f=fixture(),o=ordinary(f,2);await o.open();assert.equal(f.button('Focus existing').disabled,true);f.button('Cancel').click();await o.open();
 f.document.querySelector('dialog').dispatchEvent(new f.window.Event('cancel'));assert.equal(f.calls.length,0);
 await o.open();const b=f.button('Open new');b.click();b.click();await settle();assert.deepEqual(f.calls,[{type:'splitPinAction',action:'openNew',...o.route,candidateToken:'new'}]);
});
test('uncertain match leaves only explicit new or cancel; lost route rejects the old dialog',async()=>{
 const f=fixture(),o=ordinary(f,0);await o.open();assert.equal(f.button('Focus existing').disabled,true);f.context.spaceId='other';
 f.button('Open new').click();await settle();assert.equal(f.calls.length,0);assert.match(f.document.querySelector('[role=status]').textContent,/Space changed/);
});
test('stale visibility/Space generation cannot show a late ordinary review or submit after an ABA',async()=>{
 const f=fixture();let generation=5;const o=ordinary(f,1,()=>generation===5);
 generation++;await o.open();assert.equal(f.document.querySelector('dialog'),null);
 const live=ordinary(f,1,()=>generation===6);await live.open();generation+=2;f.button('Focus existing').click();await settle();assert.equal(f.calls.length,0);assert.match(f.document.querySelector('[role=status]').textContent,/changed/);
});

for(const action of ['attach','unlinkFocus','focusExisting','openNew'])test(`confirmed ${action} followed by a failed sidebar update reports outcome outside the closed dialog`,async()=>{
 const f=fixture(async()=>({success:true}),{refresh:async()=>{throw Error('sidebar refresh failed')}});
 const matched=action==='focusExisting'||action==='openNew';
 if(matched){
  const route={...f.context,bookmarkId:'pin'}, result={openReview:true,candidates:[{candidateToken:'c0',entries:[{tabId:1,index:0,url:'https://same.test'}]}],openNewToken:'new'};
  await f.ui.open('pin',{route,result,current:()=>true,done:async()=>{throw Error('sidebar follow-up failed')}});
 }else await f.ui.open('pin');
 if(action==='attach')f.document.querySelector('input').dispatchEvent(new f.window.Event('change'));
 const button=f.button({attach:'Link selected pair for focus',unlinkFocus:'Remove link; keep panes',focusExisting:'Focus existing',openNew:'Open new'}[action]);
 button.click();button.click();await settle();
 assert.equal(f.document.querySelector('dialog'),null);
 assert.equal(f.calls.filter(r=>r.action===action).length,1);
 assert.match(f.statuses.at(-1),/accepted|Pair linked|Link removed/);
 if(action==='focusExisting')assert.match(f.statuses.at(-1),/Check which tab is focused/);
 if(action==='openNew')assert.match(f.statuses.at(-1),/before opening another pair/);
 assert.match(f.statuses.at(-1),/sidebar/i);
 assert.match(f.statuses.at(-1),/Nothing was retried/);
});

test('a confirmed attach blocks reopening before its follow-up settles, but a fresh review can open after',async()=>{
 let finish;const f=fixture(async()=>({success:true}),{refresh:()=>new Promise(resolve=>{finish=resolve})});
 await f.ui.open('pin');f.document.querySelector('input').dispatchEvent(new f.window.Event('change'));
 f.button('Link selected pair for focus').click();await settle();assert.equal(f.document.querySelector('dialog'),null);
 await f.ui.open('pin');assert.equal(f.calls.length,2);assert.equal(f.document.querySelector('dialog'),null);
 finish();await settle();
 await f.ui.open('pin');assert.equal(f.calls.length,3);assert.ok(f.document.querySelector('dialog'));f.button('Cancel').click();
});

test('unconfirmed request stays a dialog error with no success notice or refresh',async()=>{
 let refreshed=0;const f=fixture(async()=>({success:false,error:'Not confirmed'}),{refresh:async()=>{refreshed++}});
 await f.ui.open('pin');f.document.querySelector('input').dispatchEvent(new f.window.Event('change'));
 f.button('Link selected pair for focus').click();await settle();
 assert.equal(refreshed,0);assert.deepEqual(f.statuses,[]);assert.match(f.document.querySelector('[role=status]').textContent,/Not confirmed/);
 f.button('Cancel').click();assert.equal(f.document.querySelector('dialog'),null);
});


for (const phase of ['request', 'refresh']) {
  for (const mode of ['newer-undo', 'newer-dismissed', 'route-aba', 'still-current']) {
    test(`accepted Open new cannot overwrite newer feedback: ${phase} / ${mode}`, async () => {
      const {document} = parseHTML('<html><body><div id="favoritesDropNotice"><span id="favoritesDropStatus"></span><button id="favoritesDropDismiss"></button></div></body></html>');
      const create = document.createElement.bind(document);
      document.createElement = tag => { const el=create(tag); if(tag==='dialog'){el.showModal=()=>{};el.close=()=>{};} return el; };
      const status = createFavoritesStatus({document});
      const undoRequests = [], splitRequests = [];
      const undo = createGeneralUndoUI({document,getWindowId:()=>10,refresh:async()=>{},showStatus:report,
        sendRequest:async req=>{undoRequests.push(req);return {success:true};}});
      function report(text) { undo.clear(); return status.show(text); }
      const route = {windowId:10,spaceId:'s',bookmarkFolderId:'root',bookmarkId:'pin'};
      let resolveRequest, rejectRefresh, viewGeneration=0;
      const ui = createSplitPinAttachUI({document,context:()=>route,refresh:async()=>{},showStatus:report,
        getFeedbackScope:()=>`${viewGeneration}:${status.resultRevision}`,
        sendRequest:req=>{splitRequests.push(req);return new Promise(resolve=>{resolveRequest=resolve;});}});
      await ui.open('pin',{route,result:{candidates:[],openNewToken:'once'},current:()=>true,
        done:()=>new Promise((_,reject)=>{rejectRefresh=reject;})});
      document.querySelector('[data-action=openNewSplit]').click();
      if (phase==='refresh') { resolveRequest({success:true}); await settle(); }
      if (mode.startsWith('newer')) {
        report('Moved 1 tab to Today.'); undo.offer('newer-token');
        if(mode==='newer-dismissed') document.getElementById('favoritesDropDismiss').click();
      } else if (mode==='route-aba') viewGeneration+=2;
      if (phase==='request') { resolveRequest({success:true}); await settle(); }
      assert.equal(document.querySelector('dialog'),null);
      rejectRefresh(Error('delayed sidebar failure'));await settle();
      assert.deepEqual(splitRequests.map(({action,candidateToken})=>[action,candidateToken]),[['openNew','once']]);
      const text = document.getElementById('favoritesDropStatus').textContent;
      if(mode==='still-current') assert.match(text,/accepted.*Check the current tabs/);
      else if(mode==='newer-undo') {
        assert.equal(text,'Moved 1 tab to Today.');
        assert.equal(document.getElementById('generalUndo').hidden,false);
        document.getElementById('generalUndo').click();await settle();
        assert.deepEqual(undoRequests,[{type:'undoGeneralAction',token:'newer-token',windowId:10}]);
      } else assert.equal(text,'');
    });
  }
}

test('compact chooser keeps same-address pair witnesses visible and full text available without selecting a radio',async()=>{
 const f=fixture(),route={...f.context,bookmarkId:'pin'};
 const title='<img src=x onerror=alert(1)> '+ 'Long title '.repeat(30);
 const url='https://same.test/'+ 'very-long-address'.repeat(30);
 const entries=[{tabId:1987654321,index:2,title,url},{tabId:1987654322,index:3,title:'',url}];
 const candidates=[{candidateToken:'a',entries},{candidateToken:'b',entries:entries.map(e=>({...e,tabId:e.tabId+4,index:e.index+2}))}];
 await f.ui.open('pin',{route,result:{candidates,openNewToken:'new'},current:()=>true,done:()=>{}});
 const cards=[...f.document.querySelectorAll('.split-pin-choice-card')];
 const radios=[...f.document.querySelectorAll('input[type=radio]')];
 const confirm=f.button('Focus existing');
 assert.equal(cards.length,2);assert.ok(radios.every(r=>!r.checked));assert.equal(confirm.disabled,true);
 assert.deepEqual(cards.map(c=>[...c.querySelectorAll('.split-pin-choice-identity')].map(n=>n.textContent)),
  [['Tab 1987654321 · position 3','Tab 1987654322 · position 4'],['Tab 1987654325 · position 5','Tab 1987654326 · position 6']]);
 for(const [index,card] of cards.entries()){
  const details=card.querySelector('details');
  assert.equal(details.parentElement,card);assert.equal(details.hasAttribute('open'),false);
  assert.equal(details.querySelector('summary').getAttribute('aria-label'),'Full titles and URLs for pair '+(index+1));
  assert.equal(card.querySelector('.split-pin-choice-title').textContent,title);
  assert.equal(card.querySelector('.split-pin-choice-url').textContent,url);
  assert.equal(card.querySelectorAll('.split-pin-choice-url').length,1,'URL fallback is not duplicated');
  assert.equal(details.querySelectorAll('p').length,2);
  assert.ok(details.textContent.includes(title));assert.ok(details.textContent.includes(url));
  assert.equal(card.querySelector('img'),null,'untrusted text stays literal');
  details.querySelector('summary').click();assert.equal(confirm.disabled,true);assert.ok(radios.every(r=>!r.checked));assert.equal(f.calls.length,0);
 }
 radios[1].dispatchEvent(new f.window.Event('change'));confirm.click();confirm.click();await settle();
 assert.deepEqual(f.calls,[{type:'splitPinAction',action:'focusExisting',...route,candidateToken:'b',deferFocusConfirmation:true}]);
});
