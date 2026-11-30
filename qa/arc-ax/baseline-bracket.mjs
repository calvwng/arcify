import assert from 'node:assert/strict';
export const LIMIT=192;
export const rowSelector=id=>'.space.active [data-tab-type="temporary"] .tab[data-tab-id="'+id+'"]';
export function validateIds(ids, hidden) {
  assert.equal(ids.length,5); assert.equal(hidden.length,2);
  assert.equal(new Set(ids).size,5); assert.equal(new Set(hidden).size,2);
  assert(ids.every(id=>Number.isSafeInteger(id)&&id>0)); assert(hidden.every(id=>ids.includes(id)));
}
// Self-contained for Puppeteer's page.evaluate. No extension state or DOM writes.
export function installTrace({ids,spaceId,bookmarkId,label}) {
  const key=Symbol.for('arcify.qa.ax-baseline-v2');
  if(globalThis[key])throw Error('A trace is already installed.');
  const all='.space.active [data-tab-type="temporary"] .tab[data-tab-id]';
  const map=new WeakMap();let serial=0,gen=0,overflow=false,frame=0,stop=false;
  const log=[], gestures=[], now=()=>performance.now();
  const ident=n=>{if(!map.has(n))map.set(n,++serial);return map.get(n)};
  const tracked=()=>[...document.querySelectorAll(all)].filter(el=>ids.includes(Number(el.dataset.tabId)));
  const visibility=n=>{const s=getComputedStyle(n);return {display:s.display,visibility:s.visibility,
    box:n.getClientRects().length>0,marked:n.hasAttribute('data-split-presentation-hidden')}};
  const snapshot=()=>{
    const list=tracked(), spaces=[...document.querySelectorAll('.space.active')].map(el=>el.dataset.spaceId);
    const rows=ids.map(id=>{
      const hits=list.filter(el=>el.dataset.tabId===String(id));
      if(hits.length!==1)return {id,count:hits.length};
      const el=hits[0], nodes=[], w=document.createTreeWalker(el,NodeFilter.SHOW_ALL);
      for(let n=el;n;n=w.nextNode()){nodes.push(ident(n));if(nodes.length>192)break;}
      const ancestors=[];for(let p=el.parentElement;p;p=p.parentElement){const st=getComputedStyle(p);ancestors.push([ident(p),st.display,st.visibility,p.hidden,p.hasAttribute('inert'),p.getAttribute('aria-hidden')]);}
      return {id,count:1,ancestors,owner:el.closest('.space')?.dataset.spaceId,identity:ident(el),nodes,...visibility(el)};
    });
    const pins=[...document.querySelectorAll('.space.active .split-pin[data-bookmark-id]')].filter(e=>e.dataset.bookmarkId===bookmarkId);
    const hosts=[...document.querySelectorAll('[data-split-presentation-host]')],h=hosts[0];
    const ownedHost=pins.length===1&&hosts.length===1&&h.parentElement===pins[0]&&h.getClientRects().length>0&&
      getComputedStyle(h).visibility==='visible'&&getComputedStyle(h).display!=='none';
    return {url:location.href,origin:performance.timeOrigin,spaceId,spaces,rows,ownedHost,bookmarkId,
      pinIdentity:pins.length===1?ident(pins[0]):null,hostIdentity:h?ident(h):null};
  };
  const push=(source,meta={})=>{
    if(log.length>=450){overflow=true;return}
    const t=now(),s=snapshot(); log.push({source,t,g:gen,rows:s.rows.map(r=>[r.id,r.count,r.identity,r.marked,r.box,r.display,r.visibility]),...meta});
  };
  const scope=n=>n?.nodeType===1&&
    (n.matches('.space.active, .space.active *')||n.querySelector?.('.space.active')||n.matches('style, link[rel="stylesheet"]'));
  const ingest=recs=>{
    const filtered=recs.filter(r=>{
      const t=r.target.nodeType===1?r.target:r.target.parentElement;
      if(scope(t))return true;
      if(r.type==='childList')return [...r.addedNodes,...r.removedNodes].some(n=>scope(n)||n.matches?.('.space, .space *')||n.querySelector?.('.space'));
      return false;
    });
    if(filtered.length){
      const tokens=node=>[...(node.matches?.('.tab[data-tab-id]')?[node]:[]),...(node.querySelectorAll?.('.tab[data-tab-id]')||[])].filter(n=>ids.includes(Number(n.dataset.tabId))).map(n=>[Number(n.dataset.tabId),ident(n)]);
      const changes=[];
      for(const m of filtered){
        if(m.type==='attributes'&&m.attributeName==='data-split-presentation-hidden'&&ids.includes(Number(m.target.dataset?.tabId)))
          changes.push({op:'marker',row:[Number(m.target.dataset.tabId),ident(m.target)],was:m.oldValue!==null});
        if(m.type==='childList'){for(const k of ['removedNodes','addedNodes']){const list=[...m[k]].flatMap(tokens);if(list.length)changes.push({op:k,list});}}
      }
      if(changes.length>60)overflow=true;
      gen++;push('mutation',{count:filtered.length,attrs:[...new Set(filtered.map(r=>r.attributeName||r.type))].slice(0,16),changes:changes.slice(0,60)});
    }
  };
  const watch=new MutationObserver(ingest);
  watch.observe(document.documentElement,{subtree:true,attributes:true,attributeOldValue:true,childList:true,characterData:true});
  const click=e=>{
    const b=e.target.closest?.('button');
    if(!b||b.textContent.trim()!==label)return;
    const t=now();gestures.push({t,trusted:e.isTrusted,button:e.button,exact:b.closest('dialog.split-pin-recovery-dialog[open]')!==null});
    push('show-gesture');
  };
  document.addEventListener('click',click,true);
  const raf=()=>{if(stop)return;if(gestures.length)push('frame-callback');frame=requestAnimationFrame(raf)};
  frame=requestAnimationFrame(raf);
  const api={read:()=>{ingest(watch.takeRecords());return {g:gen,t:now(),overflow,s:snapshot(),gestures:gestures.slice()};},
    finish:()=>{stop=true;cancelAnimationFrame(frame);ingest(watch.takeRecords());watch.disconnect();
      document.removeEventListener('click',click,true);delete globalThis[key];
      return {log,gestures,overflow,interpretation:'Frame callbacks and observer deliveries do not establish painted frames.'}}};
  globalThis[key]=api; return api.read();
}
const read=page=>page.evaluate(()=>globalThis[Symbol.for('arcify.qa.ax-baseline-v2')].read());
export const finishTrace=page=>page.evaluate(()=>globalThis[Symbol.for('arcify.qa.ax-baseline-v2')].finish());

export function subtree(node) {
  const ids=[],seen=new Set();let lightCount=0;
  const visit=(n,light)=>{
    const id=n.backendNodeId;
    assert(Number.isInteger(id)&&id>0&&!seen.has(id),'Incomplete or duplicate backend DOM identity.');
    assert(!(n.contentDocument||n.frameId||n.shadowRoots?.length||n.templateContent||n.distributedNodes?.length),
      'Unexpected boundary in synthetic Today row; cannot claim a complete subtree.');
    assert.equal(n.childNodeCount??0,(n.children||[]).length,'Incomplete DOM.describeNode subtree.');
    seen.add(id);ids.push(id);if(light)lightCount++;assert(ids.length<=LIMIT,'Oversize subtree.');
    for(const child of n.children||[])visit(child,light);
    for(const pseudo of n.pseudoElements||[]){assert(pseudo.pseudoType,'Unidentified pseudo node.');visit(pseudo,false);}
  };visit(node,true);return {backend:ids,lightCount};
}
async function nativeStamp(wire, url) {
  const [{targetInfo:info},{frameTree:{frame}},{root}]=await Promise.all([
    wire.send('Target.getTargetInfo'),wire.send('Page.getFrameTree'),wire.send('DOM.getDocument',{depth:0})]);
  assert.equal(info.url,url);assert.equal(frame.url,url);assert(!frame.parentId);
  for(const id of [info.targetId,frame.id,frame.loaderId])assert.equal(typeof id==='string'&&id.length>0,true);
  assert(root.nodeId>0&&root.backendNodeId>0);
  return {nodeId:root.nodeId,stamp:[info.targetId,info.url,frame.id,frame.loaderId,root.backendNodeId]};
}
async function domMap(wire,root,ids) {
  return Promise.all(ids.map(async id=>{
    const {nodeIds}=await wire.send('DOM.querySelectorAll',{nodeId:root.nodeId,selector:rowSelector(id)});
    assert.equal(nodeIds.length,1,'Missing or duplicate active Today row.');
    const {node}=await wire.send('DOM.describeNode',{nodeId:nodeIds[0],depth:-1,pierce:false});
    assert.equal((node.attributes||[]).some((name,i,attrs)=>i%2===0&&name==='data-tab-id'&&attrs[i+1]===String(id)),true);
    return {id,...subtree(node)};
  }));
}
// Summarize only this fixture's nodes. Unknown, mismatched, unstable, or late
// observations stay distinguishable from a stable positive or negative bracket.
export function summarizeAX(full,partials,domain,hidden) {
  assert(full.length>0);const fullMap=new Map(),byAX=new Map(),dom=new Set(domain.flatMap(r=>r.backend));
  assert.equal(dom.size,domain.reduce((n,r)=>n+r.backend.length,0),'Overlapping fixture rows');
  for(const x of full){
    assert(typeof x.nodeId==='string'&&typeof x.ignored==='boolean'&&!byAX.has(x.nodeId),'Malformed full AX');
    byAX.set(x.nodeId,x);if(dom.has(x.backendDOMNodeId)){
      if(!fullMap.has(x.backendDOMNodeId))fullMap.set(x.backendDOMNodeId,[]);fullMap.get(x.backendDOMNodeId).push(x);
    }
  }
  return domain.map(({id,backend})=>{
    const want=hidden.includes(id)?backend:[backend[0]],partial=[];
    const fullDirect=backend.filter(k=>(fullMap.get(k)||[]).some(n=>!n.ignored));
    const virtual=new Set(), seen=new Set(), owned=new Set(backend);
    const scan=n=>{
      if(seen.has(n.nodeId))return;seen.add(n.nodeId);
      if(n.backendDOMNodeId&&!owned.has(n.backendDOMNodeId))throw Error('Cross-subtree AX ownership');
      if(!n.backendDOMNodeId&&!n.ignored)virtual.add(n.nodeId);
      for(const k of n.childIds||[]){const child=byAX.get(k);assert(child,'Truncated AX child');assert.equal(child.parentId,n.nodeId);scan(child);}
    };
    for(const k of backend)for(const n of fullMap.get(k)||[])scan(n);
    for(const k of want) {
      const list=partials.get(k);assert(Array.isArray(list),'Missing targeted AX response');
      const matches=list.filter(n=>n.backendDOMNodeId===k);
      assert((!list.length||matches.length>0)&&matches.every(n=>typeof n.ignored==='boolean'),'No exact targeted backend identity; inconclusive.');
      partial.push([k,matches.some(n=>!n.ignored)]);
    }
    const mismatches=partial.filter(([k,exp])=>fullDirect.includes(k)!==exp).map(([k])=>k);
    return {id,root:backend[0],fullDirect,virtual:[...virtual],partial,mismatches};
  });
}
function scopedRaw(full,partial,domain){
  // Preserve identity/role only for this synthetic fixture, even if classification throws.
  const owned=new Set(domain.flatMap(r=>r.backend));
  const slim=n=>({ax:n.nodeId,backend:n.backendDOMNodeId??null,parent:n.parentId??null,ignored:n.ignored,
    role:n.role?.value??null,children:(n.childIds||[]).slice(0,64),reasons:(n.ignoredReasons||[]).map(r=>r.name).slice(0,12)});
  const byId=new Map(full.map(n=>[n.nodeId,n])), chosen=new Set();
  const follow=n=>{if(!n||chosen.has(n)||chosen.size>=1024)return;chosen.add(n);
    for(const k of n.childIds||[]){const child=byId.get(k);if(child&&(!child.backendDOMNodeId||owned.has(child.backendDOMNodeId)))follow(child);}};
  full.filter(n=>owned.has(n.backendDOMNodeId)).forEach(follow);
  return {full:[...chosen].map(slim),fullCount:full.length,partial:partial.map(([k,list])=>[k,list.slice(0,8).map(slim)])};
}
export function classify({pre,post,a,b,domain,endDomain,rows,ids,hidden,url,spaceId}) {
  validateIds(ids,hidden);
  const eq=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
  if(!eq(pre.gestures,post.gestures)||pre.gestures.length!==1||!pre.gestures[0].trusted||pre.gestures[0].button!==0||!pre.gestures[0].exact)
    return 'invalid-gesture';
  if(pre.overflow||post.overflow)return 'trace-overflow';
  if(!eq(a,b)||!eq(pre.s,post.s)||!eq(domain,endDomain)||pre.g!==post.g)return 'unstable';
  const s=pre.s;if(s.url!==url||s.spaceId!==spaceId||!eq(s.spaces,[spaceId])||
    !eq(s.rows.map(r=>r.id),ids)||!s.rows.every(r=>r.count===1&&r.owner===spaceId&&r.nodes.length<=LIMIT))return 'wrong-or-incomplete-scope';
  const complete=s.rows.every((r,i)=>r.nodes.length===domain[i].lightCount);
  if(!complete)return 'incomplete-subtree';
  if(!s.ownedHost||!s.rows.every(r=>hidden.includes(r.id)?r.marked&&r.display==='none'&&!r.box:
    !r.marked&&r.display!=='none'&&r.visibility==='visible'&&r.box))return 'projection-not-active';
  if(rows.some(r=>r.mismatches.length))return 'AX-views-disagree';
  if(!rows.filter(r=>!hidden.includes(r.id)).every(r=>r.fullDirect.includes(r.root)))return 'positive-control-not-exposed';
  return rows.some(r=>hidden.includes(r.id)&&(r.fullDirect.length||r.virtual.length))?'stable-hidden-row-exposed':'stable-hidden-row-suppressed';
}
export async function bracket(page,wire,opts) {
  const {ids,hidden,url,spaceId}=opts;validateIds(ids,hidden);
  let pre,post,a,b,domain,endDomain,rows,rawAX;
  try{
    pre=await read(page);
    const start=await nativeStamp(wire,url);a=start.stamp;domain=await domMap(wire,start,ids);
    const targets=domain.flatMap(r=>hidden.includes(r.id)?r.backend:[r.backend[0]]);
    const [full,partial]=await Promise.all([wire.send('Accessibility.getFullAXTree',{frameId:a[2]}),
      Promise.all(targets.map(async k=>[k,(await wire.send('Accessibility.getPartialAXTree',{backendNodeId:k,fetchRelatives:false})).nodes]))]);
    rawAX=scopedRaw(full.nodes,partial,domain);
    const end=await nativeStamp(wire,url);b=end.stamp;endDomain=await domMap(wire,end,ids);
    post=await read(page);
    rows=summarizeAX(full.nodes,new Map(partial),domain,hidden);
    const status=classify({pre,post,a,b,domain,endDomain,rows,ids,hidden,url,spaceId});
    return {status,pre,post,a,b,domain,endDomain,rows,rawAX};
  }catch(e){return {status:'inconclusive',reason:e.message,pre,post:post||await read(page).catch(()=>null),a,b,domain,endDomain,rows,rawAX};}
}
