import assert from 'node:assert/strict';
import { fixture } from '../unit/today-recovery-fixture.js';
import { SpaceStore } from '../../space-store.js';
import { stageCurrentLayoutAuthority } from '../../current-layout-authority.js';
import { explicitTodayEpochs, explicitTodayOwner } from '../../explicit-today-ownership.js';

// Same synthetic inventory and initial journal in both arms. Chrome callbacks
// are mocked; the SpaceStore initialization, capture, Move and onCreated paths
// are the production implementations. This is not a trace of a prior worker.
const target = 10;
const pinned = [101, 102], today = [103, 104, 105, 106, 107];
const makeTab = (id, index, slug, windowId = target) => ({
    id, index, windowId, url: 'https://fixture.test/' + slug, status: 'complete',
    active: id === 103 || id === 301, groupId: -1, incognito: false, pinned: false, splitViewId: -1
});
function event() {
    const listeners = new Set();
    return { addListener(fn) { listeners.add(fn); }, removeListener(fn) { listeners.delete(fn); },
        async emit(...args) { await Promise.all([...listeners].map(fn => fn(...args))); } };
}
function events() {
    for (const k of ['onCreated','onRemoved','onUpdated','onActivated','onReplaced','onMoved','onDetached','onAttached']) chrome.tabs[k] = event();
    for (const k of ['onUpdated','onRemoved']) chrome.tabGroups[k] = event();
    chrome.storage.onChanged = event();
    chrome.windows.onRemoved = event();
}
const owns = (s, t) => explicitTodayOwner(s, t);
const baseIds = [...pinned, ...today];
const pinKeys = f => pinned.map(id => f.local.pinnedTabStatesById[id].bookmarkId);

async function baseline() {
    const f = fixture();
    f.identity = {epoch:'browser-session-token',generation:'pair-generation-token'};
    f.favorite = {initialize: async()=>{}, reconcile: async()=>{}, ownsTab:()=>false,
        ownershipPersistence: {browserIdentity: async()=>f.identity}};
    const s = f.store; s.favoriteStore = f.favorite;
    s.spaces[0].spaceBookmarks = [...pinned]; s.spaces[0].temporaryTabs = today.slice(0, 3);
    s.spaces[1].spaceBookmarks = []; s.spaces[1].temporaryTabs = [...today.slice(3), 301];
    f.tabs.splice(0, f.tabs.length, ...['same-pin','same-pin','one','two','three','four','five']
        .map((slug, i) => makeTab(baseIds[i], i, slug)), makeTab(301,0,'other-window',20));
    s.restoredRanks = new Map(); s.liveTabs = new Map(f.tabs.map(t=>[t.id,t]));
    f.local.pinnedTabStatesById = Object.fromEntries(pinned.map(id=>[id,{bookmarkId:'bookmark-'+id,pinnedUrl:f.tabs[0].url}]));
    f.local.tabNameOverridesById = {};
    f.nodes.push(...pinned.map(id=>({id:'bookmark-'+id,parentId:'source-root',title:'Saved '+id,url:f.tabs[0].url})));
    const records = s.spaces.flatMap(sp=>sp.temporaryTabs.map(tabId=>({tabId,spaceId:sp.id,section:'temporaryTabs'})));
    await stageCurrentLayoutAuthority(s,records,f.tabs,(await explicitTodayEpochs(s))[0]);
    await s.persist();
    return f;
}
async function reload(f) {
    const s = new SpaceStore(); s.discoverBookmarkSpaces=async()=>false; s.favoriteStore=f.favorite;
    await s.initialize(); return s;
}
async function opened(f,s,id,slug) {
    const t=makeTab(id,Math.max(...f.tabs.filter(t=>t.windowId===target).map(t=>t.index))+1,slug);
    f.tabs.push(t); await chrome.tabs.onCreated.emit(t); await s.chain;
    assert(owns(s,t),'worker observed and committed this specific creation');
    return t;
}

export { target, pinned, today, baseIds, makeTab, baseline, reload, events, opened, pinKeys, owns };
