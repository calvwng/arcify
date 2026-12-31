import assert from 'node:assert/strict';

// Inspect only the actual number field's user-agent shadow tree; never pierce a page's unrelated fields.
export function numberParts(host) {
    const parts=new Map(), digits=[];
    function walk(n,path,editing) {
        const attrs=Object.fromEntries(Array.from({length:(n.attributes||[]).length/2},(_,i)=>
            [n.attributes[2*i],n.attributes[2*i+1]]));
        const label=attrs.id || n.pseudoIdentifier || n.nodeName;
        const here=[...path,label];
        const editor=editing;
        parts.set(n.backendNodeId,{path:here,editor});
        if(editor && n.nodeType===3 && n.nodeValue==='7') digits.push(n.backendNodeId);
        const children=n.children || [];
        // Blink 145 appends one anonymous TextControlInnerEditorElement DIV to this read-only viewport.
        const viewport=attrs.id==='editing-view-port' && n.nodeName==='DIV' &&
            children.length===1 && children[0].nodeName==='DIV';
        for(const child of children) walk(child,here,editor || viewport);
    }
    for(const root of host.shadowRoots||[]) if(root.shadowRootType==='user-agent') walk(root,[],false);
    return {parts,digits};
}
export async function measureNumberParts(page, selector) {
    const field=await page.waitForSelector(selector,{visible:true});
    const session=await page.createCDPSession();
    try {
        const center=await field.clickablePoint();
        const {root}=await session.send('DOM.getDocument',{depth:0});
        const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector});
        assert(nodeId>0);
        const {node:host}=await session.send('DOM.describeNode',{nodeId,depth:-1,pierce:true});
        assert.equal(host.nodeName,'INPUT');
        const {parts,digits}=numberParts(host);
        const hit=async p=>{
            const x=Math.round(p.x), y=Math.round(p.y);
            const {backendNodeId}=await session.send('DOM.getNodeForLocation',{x,y,includeUserAgentShadowDOM:true,ignorePointerEventsNone:false});
            return {x,y,path:parts.get(backendNodeId)?.path || (backendNodeId===host.backendNodeId?['host']:['unresolved']),
                editor:parts.get(backendNodeId)?.editor===true,backendNodeId};
        };
        const centerHit=await hit(center);
        let textHit=null, reason='No unique UA editing text node for the exact displayed digit.';
        if(digits.length===1) {
            try {
                const {quads}=await session.send('DOM.getContentQuads',{backendNodeId:digits[0]});
                if(quads.length===1 && quads[0].length===8) {
                    const q=quads[0];
                    const candidate=await hit({x:(q[0]+q[2]+q[4]+q[6])/4,y:(q[1]+q[3]+q[5]+q[7])/4});
                    if(candidate.editor && (candidate.x!==centerHit.x || candidate.y!==centerHit.y)) {
                        textHit=candidate; reason=null;
                    } else reason='Measured digit point is not a distinct, verified editor hit.';
                }
            } catch(error) { reason='Digit box unavailable: '+error.message; }
        }
        return {centerHit,textHit,reason};
    } finally { await session.detach();await field.dispose(); }
}
