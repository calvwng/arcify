import assert from 'node:assert/strict';import test from 'node:test';
import {bracket,classify,summarizeAX,subtree,validateIds} from './baseline-bracket.mjs';
const ids=[11,12,13,14,15],hidden=[13,14],url='chrome-extension://abcdefghijklmnopabcdefghijklmnop/sidebar.html',spaceId='s1';
function bm(id) {return id*10;}
const domain=ids.map(id=>({id,backend:[bm(id),bm(id)+1],lightCount:2}));
const goodAX=()=>ids.map(id=>({id,root:bm(id),fullDirect:hidden.includes(id)?[]:[bm(id)],virtual:[],mismatches:[]}));
function state(){
 return {g:12,t:18,overflow:false,gestures:[{t:13,button:0,exact:true,trusted:true}],
   s:{origin:16,spaceId,spaces:[spaceId],url,bookmarkId:'93',ownedHost:true,pinIdentity:100,hostIdentity:101,
     rows:ids.map(id=>({id,count:1,owner:spaceId,nodes:[id,id+20],identity:id,ancestors:[[30,'block','visible',false,false,null]],marked:hidden.includes(id),box:!hidden.includes(id),display:hidden.includes(id)?'none':'flex',visibility:'visible'}))}};
}
function good(){return {ids,hidden,spaceId,url,pre:state(),post:state(),a:['t',url,'f','l',2],b:['t',url,'f','l',2],domain:structuredClone(domain),endDomain:structuredClone(domain),rows:goodAX()};}
const cases=[
 ['stable suppressed',x=>{},'stable-hidden-row-suppressed'],
 ['stable hidden root exposed',x=>x.rows[2].fullDirect.push(130),'stable-hidden-row-exposed'],
 ['stable hidden descendant exposed',x=>x.rows[3].fullDirect.push(141),'stable-hidden-row-exposed'],
 ['virtual AX descendant',x=>x.rows[3].virtual.push('v'),'stable-hidden-row-exposed'],
 ['refuse unresolved bounds',x=>x.post.overflow=true,'trace-overflow'],
 ['before show',x=>{x.pre.gestures=[];x.post.gestures=[]},'invalid-gesture'],
 ['duplicate',x=>{x.pre.gestures.push({...x.pre.gestures[0]});x.post.gestures=structuredClone(x.pre.gestures)},'invalid-gesture'],
 ['not trusted',x=>{x.pre.gestures[0].trusted=false;x.post.gestures=structuredClone(x.pre.gestures)},'invalid-gesture'],
 ['button mismatch',x=>{x.pre.gestures[0].button=1;x.post.gestures=structuredClone(x.pre.gestures)},'invalid-gesture'],
 ['wrong dialog',x=>{x.pre.gestures[0].exact=false;x.post.gestures=structuredClone(x.pre.gestures)},'invalid-gesture'],
 ['same display after observer change',x=>x.post.g++,'unstable'],
 ['logical ID same on replacement',x=>x.post.s.rows[2].identity++,'unstable'],
 ['descendant replaced',x=>x.post.s.rows[2].nodes[1]++,'unstable'],
 ['host replaced',x=>x.post.s.hostIdentity++,'unstable'],
 ['ancestor replaced',x=>x.post.s.rows[2].ancestors[0][0]++,'unstable'],
 ['loader replaced',x=>x.b[3]='different','unstable'],
 ['target changed',x=>x.b[0]='different','unstable'],
 ['document changed',x=>x.b[4]++,'unstable'],
 ['backend only replacement',x=>x.endDomain[2].backend[1]++,'unstable'],
 ['DOM realm changed',x=>x.post.s.origin++,'unstable'],
 ['duplicate row',x=>{x.pre.s.rows[1].count=2;x.post.s=structuredClone(x.pre.s)},'wrong-or-incomplete-scope'],
 ['different owner',x=>{x.pre.s.rows[2].owner='another';x.post.s=structuredClone(x.pre.s)},'wrong-or-incomplete-scope'],
 ['additional active Space',x=>{x.pre.s.spaces.push('s2');x.post.s=structuredClone(x.pre.s)},'wrong-or-incomplete-scope'],
 ['no pinned host',x=>{x.pre.s.ownedHost=false;x.post.s=structuredClone(x.pre.s)},'projection-not-active'],
 ['target CSS absent',x=>{x.pre.s.rows[2].display='flex';x.post.s=structuredClone(x.pre.s)},'projection-not-active'],
 ['control hidden',x=>{x.pre.s.rows[4].box=false;x.post.s=structuredClone(x.pre.s)},'projection-not-active'],
 ['only root evidence, incomplete subtree',x=>{x.domain[1].lightCount--;x.endDomain=structuredClone(x.domain)},'incomplete-subtree'],
 ['full and partial disagree',x=>x.rows[2].mismatches.push(130),'AX-views-disagree'],
 ['no unrelated positive control',x=>x.rows[4].fullDirect=[],'positive-control-not-exposed']
];for(const [name,mutate,expected]of cases)test(name,()=>{const x=good();mutate(x);assert.equal(classify(x),expected);});
const n=(k,{children=[],pseudo=[],extra={}}={})=>({backendNodeId:k,childNodeCount:children.length,children,pseudoElements:pseudo,...extra});
test('pseudo nodes included but not double-counted as light DOM',()=>assert.deepEqual(subtree(n(1,{children:[n(2)],pseudo:[n(3,{extra:{pseudoType:'after'}})]})),{backend:[1,2,3],lightCount:2}));
for(const [label,tree]of [
 ['incomplete',n(1,{extra:{childNodeCount:2}})],['duplicate',n(1,{children:[n(1)]})],['iframe',n(1,{extra:{frameId:'wrong'}})],
 ['shadow boundary',n(1,{extra:{shadowRoots:[{}]}})],['unidentified pseudo',n(1,{pseudo:[n(9)]})],['unbounded',n(1,{children:Array.from({length:193},(_,i)=>n(i+2))})]
])test('refuse '+label,()=>assert.throws(()=>subtree(tree)));
const stateAX=(expose=[])=>{
 const positive=new Set([...ids.filter(x=>!hidden.includes(x)).map(bm),...expose]);
 const ax=k=>({nodeId:'a'+k,backendDOMNodeId:k,ignored:!positive.has(k),childIds:[]});
 const full=domain.flatMap(r=>r.backend.map(ax)).filter(n=>!n.ignored);
 const parti=new Map(domain.flatMap(r=>r.backend.map(k=>[k,[ax(k)]])));
 return {full,parti};
};
test('full, targeted and controls correlate by backend ID, never name',()=>{
 const {full,parti}=stateAX([131]);for(const n of full)n.name={value:'same URL'};
 const out=summarizeAX(full,parti,domain,hidden);assert.deepEqual(out.find(o=>o.id===13).fullDirect,[131]);assert(out.every(o=>o.mismatches.length===0));
});
test('empty targeted results are permitted for absent objects with independently checked controls; missing target query is not',()=>{
 const {full,parti}=stateAX();parti.set(130,[]);assert.equal(summarizeAX(full,parti,domain,hidden)[2].partial[0][1],false);parti.delete(130);assert.throws(()=>summarizeAX(full,parti,domain,hidden));
});
test('mismatched nonempty targeted identity not evidence of exclusion',()=>{const{full,parti}=stateAX();parti.set(131,parti.get(110));assert.throws(()=>summarizeAX(full,parti,domain,hidden));});
test('virtual exposed child linked to ignored row',()=>{
 const {full,parti}=stateAX();full.push({nodeId:'marker',ignored:true,backendDOMNodeId:130,childIds:['virtual']},{nodeId:'virtual',ignored:false,parentId:'marker'});
 assert.deepEqual(summarizeAX(full,parti,domain,hidden)[2].virtual,['virtual']);
});
test('cross-row AX ownership rejected',()=>{const{full,parti}=stateAX();full[0].childIds=[full[1].nodeId];full[1].parentId=full[0].nodeId;assert.throws(()=>summarizeAX(full,parti,domain,hidden));});
test('row id set is not arbitrary',()=>{assert.throws(()=>validateIds([11,11,12,13,14],hidden));assert.throws(()=>validateIds(ids,[13,18]));});
function fake(change) {
 const {full,parti}=stateAX();let readIndex=0,stamp=0,query=0;const effects=[];
 const page={evaluate:async()=>{let s=state();change?.('read',{s,i:readIndex++});return s;}};
 const wire={send:async(method,p)=>{
   effects.push(method);
   if(method==='Target.getTargetInfo')return {targetInfo:{targetId:'t',url}};
   if(method==='Page.getFrameTree')return {frameTree:{frame:{url,id:'f',loaderId:'l'}}};
   if(method==='DOM.getDocument'){stamp++;return {root:{nodeId:1,backendNodeId:2}}}
   if(method==='DOM.querySelectorAll'){const id=Number(p.selector.match(/data-tab-id="(\d+)"/)[1]);query++;
     const result={nodeIds:[id]};change?.('query',{result,stamp,id});return result;}
   if(method==='DOM.describeNode'){const k=bm(p.nodeId),result={node:n(k,{children:[n(k+1)],extra:{attributes:['data-tab-id',String(p.nodeId)]}})};change?.('describe',{result,stamp});return result;}
   if(method==='Accessibility.getFullAXTree'){assert.equal(p.frameId,'f');return {nodes:full};}
   if(method==='Accessibility.getPartialAXTree'){assert.equal(p.fetchRelatives,false);return {nodes:parti.get(p.backendNodeId)};}
   throw Error('Unexpected command '+method);
 }};
 return {page,wire,effects,queries:()=>query};
}
test('end-to-end bracket on mocked protocol, independently mapping both sets of nodes',async()=>{const e=fake();const r=await bracket(e.page,e.wire,{ids,hidden,spaceId,url});
 assert.equal(r.status,'stable-hidden-row-suppressed');assert.equal(e.queries(),10);assert.equal(e.effects.filter(x=>x==='Accessibility.getPartialAXTree').length,7);
});
test('second query losing duplicate is inconclusive',async()=>{const e=fake((op,v)=>{if(op==='query'&&v.stamp===2&&v.id===12)v.result.nodeIds.push(99);});
 const r=await bracket(e.page,e.wire,{ids,hidden,spaceId,url});assert.equal(r.status,'inconclusive');assert.match(r.reason,/duplicate/);});
test('mutation during protocol read never passes',async()=>{const e=fake((op,v)=>{if(op==='read'&&v.i===1)v.s.g++;});const r=await bracket(e.page,e.wire,{ids,hidden,spaceId,url});assert.equal(r.status,'unstable');});

test('ambiguous nonempty partial preserves exact scoped evidence without titles',async()=>{const e=fake(),send=e.wire.send;e.wire.send=async(m,p)=>{
 if(m==='Accessibility.getPartialAXTree'&&p.backendNodeId===130)return {nodes:[{nodeId:'stray',backendDOMNodeId:777,role:{value:'generic'},name:{value:'discard me'},ignored:false}]};return send(m,p);};
 const r=await bracket(e.page,e.wire,{ids,hidden,spaceId,url});assert.equal(r.status,'inconclusive');const raw=r.rawAX.partial.find(([k])=>k===130)[1][0];
 assert.equal(raw.ax,'stray');assert.equal(raw.backend,777);assert.equal(Object.hasOwn(raw,'name'),false);
});
