import test from 'node:test';
import assert from 'node:assert/strict';
import { NUMBER_INPUT_ARMS, syntheticNumberPage, classifyNumberArm } from '../../scripts/archive-number-datalist-control.mjs';
const state=(value,focused,events=[],extra={})=>({value,focused,events,same:true,visible:true,enabled:true,badInput:false,dropped:0,...extra});
const eventState={same:true,visible:true,enabled:true,focused:true,trusted:true};
const key=(key,ctrl=false)=>({type:'keydown',key,ctrl,alt:false,meta:false,shift:false,repeat:false,composing:false,...eventState});
const draftKeys=[key('Control',true),key('a',true),key('Backspace')];
const cleared=[...draftKeys,{type:'input',value:'',...eventState}];
const committed=[...cleared,key('Tab'),{type:'change',value:'',...eventState,focused:false}];
const before=state('7',true);

test('comparison contains a complete crossed design and only datalist differs across matched focus route',()=>{
 assert.equal(NUMBER_INPUT_ARMS.length,4); assert.equal(new Set(NUMBER_INPUT_ARMS.map(a=>`${a.datalist}/${a.pointer}`)).size,4);
 const plain=syntheticNumberPage(false), withList=syntheticNumberPage(true);
 assert(!plain.includes('list="presets"')); assert.match(withList,/list="presets"/); assert.match(withList,/<datalist id="presets">/);
 assert.match(plain,/type="number" min="1" step="1" required value="7"/);
 assert.match(withList,/type="number" min="1" step="1" required value="7"/);
});
test('classifies native cleared/commit evidence separately from no editing',()=>{
 assert.equal(classifyNumberArm({before,draft:state('',true,cleared),after:state('',false,committed)}),'cleared-and-committed');
 assert.equal(classifyNumberArm({before,draft:state('7',true,draftKeys),after:state('7',false,[...draftKeys,key('Tab')])}),'no-edit-observed');
});
test('does not accept untrusted input as evidence of editing',()=>{
 const fake=[...draftKeys,{type:'input',trusted:false,value:''}];
 assert.equal(classifyNumberArm({before,draft:state('',true,fake),after:state('',false,[...fake,key('Tab'),{type:'change',trusted:false,value:''}])}),'other-observed-behavior');
});
test('focus loss or missing key precondition remains inconclusive',()=>{
 assert.equal(classifyNumberArm({before,draft:state('7',false,draftKeys),after:state('7',false,[...draftKeys,key('Tab')])}),'inconclusive-control-lost');
 const keys=[key('a',true)]; assert.equal(classifyNumberArm({before,draft:state('7',true,keys),after:state('7',false,[...keys,key('Tab')])}),'inconclusive-input-receipt');
});
test('invalid native precondition and rewritten receipt fail, not a pass',()=>{
 assert.throws(()=>classifyNumberArm({before:state('8',true),draft:state('',true,cleared),after:state('',false,committed)}));
 assert.throws(()=>classifyNumberArm({before,draft:state('',true,cleared),after:state('',false,draftKeys)}));
});

test('final revert or badInput is not falsely classified committed',()=>{
 assert.equal(classifyNumberArm({before,draft:state('',true,cleared),after:state('7',false,committed)}),'other-observed-behavior');
 assert.equal(classifyNumberArm({before,draft:state('',true,cleared,{badInput:true}),after:state('',false,committed)}),'other-observed-behavior');
});
test('Tab-time editing is not classified no-edit and retained focus is separate',()=>{
 const afterKeys=[...draftKeys,key('Tab')];
 assert.equal(classifyNumberArm({before,draft:state('7',true,draftKeys),after:state('7',true,afterKeys)}),'no-edit-focus-retained');
 assert.equal(classifyNumberArm({before,draft:state('7',true,draftKeys),after:state('',false,[...afterKeys,{type:'input',value:'',...eventState}])}),'other-observed-behavior');
});
test('wrong key order, focus, modifiers or dropped events are inconclusive',()=>{
 for(const draft of [[draftKeys[1],draftKeys[0],draftKeys[2]],[draftKeys[0],{...draftKeys[1],meta:true},draftKeys[2]],[draftKeys[0],draftKeys[1],{...draftKeys[2],focused:false}],[draftKeys[0],{...draftKeys[1],alt:undefined},draftKeys[2]]])
  assert.equal(classifyNumberArm({before,draft:state('7',true,draft),after:state('7',false,[...draft,key('Tab')])}),'inconclusive-input-receipt');
 assert.equal(classifyNumberArm({before,draft:state('7',true,draftKeys,{dropped:1}),after:state('7',false,[...draftKeys,key('Tab')],{dropped:1})}),'inconclusive-input-receipt');
});
