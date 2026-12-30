import assert from 'node:assert/strict';
import {numberParts} from './number-hit.mjs';

// Called on the sole displayed "7" in the exact field's Blink editor. Pass its
// own shadow root to avoid retargeting both endpoints onto the outer input.
export function observeDigitRange(selector) {
    const digit = this;
    const root = digit.getRootNode();
    const field = root.host;
    const editor = digit.parentElement;
    if (!field || field !== document.querySelector(selector) || field.type !== 'number' ||
        digit.nodeType !== Node.TEXT_NODE || digit.data !== '7' ||
        editor?.parentElement?.id !== 'editing-view-port') throw Error('Wrong native editor');
    const samples = [];
    let duplicate = false;
    function read(phase) {
        const sample = {phase, same: field.isConnected && field === document.querySelector(selector) &&
            digit.parentElement === editor && digit.isConnected && digit.data === '7',
            focused: document.activeElement === field, value: field.value};
        if (!sample.same || !sample.focused) return sample;
        const [r, ...others] = document.getSelection().getComposedRanges({shadowRoots: [root]});
        if (!r || others.length) return {...sample, scope: 'unresolved'};
        const inEditor = editor.contains(r.startContainer) && editor.contains(r.endContainer);
        if (r.startContainer.getRootNode() !== root || r.endContainer.getRootNode() !== root)
            return {...sample, scope: 'outside-root'};
        const range = document.createRange();
        range.setStart(r.startContainer, r.startOffset);
        range.setEnd(r.endContainer, r.endOffset);
        return {...sample, scope: inEditor ? 'editor' : 'ua-root', collapsed: range.collapsed,
            coversSeven: !range.collapsed && range.comparePoint(digit, 0) === 0 &&
                range.comparePoint(digit, 1) === 0,
            startNode: r.startContainer === digit ? 'digit' : r.startContainer.nodeName,
            endNode: r.endContainer === digit ? 'digit' : r.endContainer.nodeName,
            startOffset: r.startOffset, endOffset: r.endOffset};
    }
    function listen(e) {
        if (!e.isTrusted || e.target !== field) return;
        const afterSelect = e.type === 'keyup' && e.ctrlKey && e.key.toLowerCase() === 'a';
        const beforeDelete = e.type === 'keydown' && !e.ctrlKey && e.key === 'Backspace';
        if (!afterSelect && !beforeDelete) return;
        if (samples.length >= 2) { duplicate = true; return; }
        try { samples.push(read(afterSelect ? 'after-select' : 'before-delete')); }
        catch (error) { samples.push({phase: 'unavailable', error: String(error)}); }
    }
    for (const type of ['keyup', 'keydown']) document.addEventListener(type, listen, {capture:true, passive:true});
    return {stop() {
        for (const type of ['keyup', 'keydown']) document.removeEventListener(type, listen, true);
        return {samples, duplicate};
    }};
}

export async function armDigitRange(page, selector) {
    const session = await page.createCDPSession();
    try {
        const {root} = await session.send('DOM.getDocument', {depth:0});
        const {nodeId} = await session.send('DOM.querySelector', {nodeId:root.nodeId, selector});
        const {node} = await session.send('DOM.describeNode', {nodeId, depth:-1, pierce:true});
        const {digits} = numberParts(node);
        assert.equal(digits.length, 1);
        const {object} = await session.send('DOM.resolveNode', {backendNodeId:digits[0]});
        const {result, exceptionDetails} = await session.send('Runtime.callFunctionOn', {
            objectId:object.objectId, functionDeclaration:observeDigitRange.toString(),
            arguments:[{value:selector}], returnByValue:false
        });
        assert(!exceptionDetails && result.objectId, 'Require the exact digit range observer');
        return async () => {
            try {
                const snapshot = await session.send('Runtime.callFunctionOn', {
                    objectId:result.objectId, functionDeclaration:'function () { return this.stop(); }',
                    returnByValue:true
                });
                assert(!snapshot.exceptionDetails);
                return snapshot.result.value;
            } finally { await session.detach(); }
        };
    } catch (error) { await session.detach(); throw error; }
}
