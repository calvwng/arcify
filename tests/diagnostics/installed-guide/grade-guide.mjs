import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

// Grade one uninterrupted action, without invoking a browser API.
export function grade(r) {
    const {phase, id, windowId, tabs, targets, install, drafts} = r;
    assert(['install','update','reload','settings'].includes(phase));
    assert.match(id, /^[a-p]{32}$/);
    assert(Number.isInteger(windowId) && windowId >= 0);
    assert(Number.isFinite(tabs.origin) && tabs.origin > 0);
    assert.equal(tabs.dropped, 0);
    assert.equal(targets.dropped, 0);
    assert.equal(install.after.id, id);
    assert.equal(install.after.version, '1.0.1');
    assert.equal(install.after.verifiedFiles, 99);
    assert(install.after.path);
    if (phase === 'install') assert.equal(install.before, null);
    else {
        assert.equal(install.before.id, id);
        assert.equal(install.before.path, install.after.path);
        assert.equal(install.before.verifiedFiles, 99);
        assert.equal(install.before.version, phase === 'update' ? '1.0.0' : '1.0.1');
        if (phase !== 'settings') {
            assert(install.before.workerGeneration && install.after.workerGeneration);
            assert.notEqual(install.before.workerGeneration,install.after.workerGeneration);
        }
    }
    for (const snap of [tabs.initial,tabs.final]) {
        assert.equal(snap.lastFocused, windowId);
        assert.equal(snap.isFocused,true);
        assert.equal(new Set(snap.tabs.map(t=>t.id)).size,snap.tabs.length);
    }
    assert(Number.isFinite(targets.start) && Number.isFinite(targets.end));
    assert(targets.start <= tabs.initial.at && targets.end >= tabs.final.at);
    assert(Number.isFinite(r.actionAt) && r.actionAt >= tabs.initial.at);
    assert(Number.isFinite(r.settledAt) && r.settledAt >= r.actionAt);
    assert(tabs.final.at - r.settledAt >= 5000);
    assert(tabs.rows.every(e=>Number.isFinite(e.at) && e.at >= tabs.initial.at && e.at <= tabs.final.at));
    assert(tabs.rows.every((e,i,a)=>!i || e.at>=a[i-1].at));
    const before=tabs.initial.tabs, after=tabs.final.tabs;
    const old=new Set(before.map(t=>t.id));
    const guide=t=>t.guide===id || t.pendingGuide===id;
    assert(!before.some(guide));
    assert(tabs.rows.every(e => e.kind !== 'windowFocus' || e.id===windowId));
    const active=xs=>xs.filter(t=>t.window===windowId && t.active).map(t=>t.id);
    assert.equal(active(before).length,1);
    const order=xs=>xs.slice().sort((a,b)=>a.window-b.window || a.index-b.index).map(t=>[t.window,t.id]);
    assert.deepEqual(order(after.filter(t=>old.has(t.id))),order(before));
    const newTabs=after.filter(t=>!old.has(t.id));
    const expected=phase==='reload'?0:1;
    assert.equal(newTabs.length,expected);
    assert(!tabs.rows.some(e=>e.kind==='removed'));
    const creates=tabs.rows.filter(e=>e.kind==='created');
    assert.deepEqual(creates.map(e=>e.id),newTabs.map(t=>t.id));
    assert(creates.every(e=>e.at>=r.actionAt));
    const guides=newTabs.filter(guide);
    assert.equal(guides.length,expected);
    // targets.ids contains every distinct exact Guide target through its entire lifetime.
    assert(targets.ids.every(i=>typeof i==='string' && i.length>0));
    assert.equal(new Set(targets.ids).size,targets.ids.length);
    assert.equal(targets.ids.length,expected);
    const acts=tabs.rows.filter(e=>e.kind==='activated');
    if (expected) {
        const [g]=guides;
        assert.equal(g.window,windowId);
        assert.equal(g.guide,id);
        assert.equal(r.guideDocument.nativeId,g.id);
        assert.equal(r.guideDocument.targetId,targets.ids[0]);
        assert.equal(r.guideDocument.extensionId,id);
        assert.equal(r.guideDocument.path,'/installation-onboarding.html');
        if (phase==='update') {
            assert.equal(creates[0].active,false);
            assert(!g.active);
            assert(tabs.rows.filter(e=>e.id===g.id && e.kind==='updated').every(e=>e.active===false));
        } else {
            assert(g.active && (creates[0].active || acts.some(e=>e.id===g.id)));
            assert.deepEqual(active(after),[g.id]);
        }
    } else assert.equal(r.guideDocument,null);
    if (['update','reload'].includes(phase)) {
        assert.deepEqual(active(after),active(before));
        assert(acts.every(e=>e.window===windowId && e.id===active(before)[0]));
    } else assert(acts.every(e=>e.window===windowId && e.id===guides[0].id));
    assert(Array.isArray(drafts.before) && drafts.before.length===2);
    assert.equal(new Set(drafts.before.map(d=>d.tab)).size,2);
    assert.equal(new Set(drafts.before.map(d=>d.value)).size,2);
    assert(drafts.before.every(d=>old.has(d.tab) && typeof d.value==='string' && d.value.length));
    assert.deepEqual(drafts.after,drafts.before);
    return phase;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
    const reports=JSON.parse(readFileSync(process.argv[2],'utf8'));
    assert.deepEqual(reports.map(grade),['install','reload','settings','update']);
    console.log('Four Guide lifecycle receipts passed.');
}
