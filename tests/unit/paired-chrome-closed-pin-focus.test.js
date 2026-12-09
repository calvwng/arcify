import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { beginClosedPinFocusReceipt, finishClosedPinFocusReceipt } from '../../scripts/paired-chrome-closed-pin-focus.mjs';

function fixture() {
    const { document, window } = parseHTML('<html><body><div class="space active"><div id="target" role="treeitem" tabindex="0" class="tab bookmark-only" data-bookmark-id="13"><button>Child</button></div><div id="other" class="tab" data-tab-id="14"></div></div></body></html>');
    let active = document.body, focused = true;
    Object.defineProperty(document, 'activeElement', { get: () => active });
    Object.defineProperty(document, 'visibilityState', { value: 'visible' });
    document.hasFocus = () => focused;
    window.getComputedStyle = node => ({ display: node.style.display || 'block', visibility: node.style.visibility || 'visible' });
    const target = document.getElementById('target'), selector = '.space.active .tab[data-bookmark-id="13"]';
    const geometry = element => element.getBoundingClientRect = () => ({ width: 220, height: 32 }); geometry(target);
    const context = { document, window, MutationObserver: window.MutationObserver, performance: { now: () => 7 } };
    const start = () => runInNewContext(`(${beginClosedPinFocusReceipt.toString()})(${JSON.stringify(selector)})`, context);
    const finish = () => runInNewContext(`(${finishClosedPinFocusReceipt.toString()})()`, context);
    const fire = (type, subject, related = null) => {
        const event = new window.Event(type, { bubbles: true }); Object.assign(event, { isTrusted: false, relatedTarget: related });
        subject.dispatchEvent(event);
    };
    return { document, window, context, target, start, finish, geometry, fire,
        setActive: value => active = value, setFocused: value => focused = value };
}

test('passive closed-pin observer leaves DOM and focus unchanged; distinguishes one exact row', () => {
    const f = fixture(), before = f.document.toString(); const start = f.start();
    assert.equal(f.document.toString(), before); assert.equal(f.document.activeElement, f.document.body);
    assert.equal(start.active, 'body'); assert.equal(start.matchCount, 1); assert.equal(start.sameOriginal, true);
    assert.equal(start.targetClosed, true); assert.equal(start.targetHasNativeTab, false);
    assert.equal(start.targetRole, 'treeitem'); assert.equal(start.bounds.height, 32);
    assert.equal(f.finish().after.sameOriginal, true); assert.equal(f.finish(), null);
});

test('captures previously focused row detaching then replacement losing focus', () => {
    const f=fixture(); f.start(); f.setActive(f.target); f.fire('focusin',f.target,f.document.body);
    const replacement=f.target.cloneNode(true); f.geometry(replacement); f.target.replaceWith(replacement);
    f.setActive(f.document.body);
    const result=f.finish();
    assert.equal(result.before.active,'body'); assert.equal(result.after.originalConnected,false);
    assert.equal(result.after.matchCount,1); assert.equal(result.after.sameOriginal,false);
    assert.equal(result.after.active,'body');
    assert(result.events.some(event=>event.type==='focusin'&&event.target==='original-row'&&!event.trusted));
    assert(result.events.some(event=>event.type==='row-mutation'&&event.originalRemoved>0&&event.exactTargetAdded>0));
});

test('distinguishes wrong focus, duplicated matching rows and non-focusable geometry without repairing them', () => {
    const f=fixture(); f.start(); const other=f.document.getElementById('other'); f.setActive(other); f.fire('focusin',other);
    const duplicate=f.target.cloneNode(true); f.geometry(duplicate); f.target.after(duplicate); f.setFocused(false);
    const result=f.finish(); assert.equal(result.after.matchCount,2); assert.equal(result.after.targetConnected,false);
    assert.equal(result.after.active,'other-live-row'); assert.equal(result.after.focused,false);
    assert.equal(result.after.targetRole,null); assert.equal(f.document.querySelectorAll('[data-bookmark-id="13"]').length,2);
});

test('receipt reports overflow and cleans event listeners after read', () => {
    const f=fixture(); f.start();
    for(let i=0;i<80;i++)f.fire('focusin',f.target);
    const handle=f.context.__pairedClosedPinFocusReceipt; const out=f.finish();
    assert.equal(out.events.length,64); assert.equal(out.dropped,16);
    f.fire('focusin',f.target); assert.equal(handle.stop().events.length,64); assert.equal(handle.stop().dropped,16);
    assert.equal(f.context.__pairedClosedPinFocusReceipt,undefined);
});

test('never silently replaces an already active observation', () => {
    const f=fixture(); f.start(); assert.throws(f.start,/already active/); assert(f.finish());
});

test('partial observer setup failure unregisters listeners and never leaves global receipt',()=>{
    const f=fixture(); let added=0,removed=0,disconnect=0;
    for(const target of [f.document,f.window]){
        const add=target.addEventListener.bind(target), remove=target.removeEventListener.bind(target);
        target.addEventListener=(...args)=>{added++;return add(...args);};
        target.removeEventListener=(...args)=>{removed++;return remove(...args);};
    }
    f.context.MutationObserver=class { observe(){throw Error('observer failed');} disconnect(){disconnect++;} };
    assert.throws(f.start,/observer failed/); assert.equal(disconnect,1); assert.equal(removed,added);
    assert.equal(f.context.__pairedClosedPinFocusReceipt,undefined);
});

test('focus and mutation events avoid layout reads between endpoint samples',()=>{
    const f=fixture(); let reads=0; const rect=f.target.getBoundingClientRect;
    f.target.getBoundingClientRect=()=>{reads++;return rect();};
    f.start(); assert.equal(reads,1); f.fire('focusin',f.target); f.fire('focusout',f.target);
    assert.equal(reads,1); f.finish(); assert.equal(reads,2);
});

const script=readFileSync(new URL('../../scripts/paired-chrome-tab-menu.mjs',import.meta.url),'utf8');
test('keeps the original one-shot focus equality, no waits or input added, optional evidence non-gating',()=>{
    const start=script.indexOf('let observed = false, equalityPassed = false, failed = false, receipt = null;');
    const end=script.indexOf("await sidebar.page.waitForSelector('#tab-context-menu', { visible: true });",start);
    const body=script.slice(start,end);
    assert.equal((body.match(/await sidebar\.page\.focus\(editorOrigin\)/g)||[]).length,1);
    const equality=body.indexOf('assert(await sidebar.page.$eval(editorOrigin, node => document.activeElement === node))');
    assert(equality>0);
    const nativeKey=body.indexOf("await sidebar.page.keyboard.down('Shift');",equality);
    assert(nativeKey>equality);
    assert.doesNotMatch(body.slice(equality,nativeKey),/await.+(?:evaluate|checkpoint)|structuredClone|record\(/);
    assert.match(body,/try \{ await sidebar\.page\.keyboard\.press\('F10'\); \} finally \{ await sidebar\.page\.keyboard\.up\('Shift'\); \}/);
    assert.match(body,/catch \(error\) \{ failed = true; throw error; \}/);
    assert.doesNotMatch(body,/waitFor|\.click\(/);
    assert.match(body,/if \(failed\) await checkpoint/);
    assert.match(body,/else evidence\.checkpoints\.push/);
    assert.match(body,/catch \{ \/\* Optional evidence cannot replace the original focus assertion\. \*\/ \}/);
});
