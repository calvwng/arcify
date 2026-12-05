// Disposable diagnostic transformation, never part of the extension source or release.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const f=new URL('../background.js',import.meta.url);
let source=await readFile(f,'utf8');
const gitSha=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0').update(source).digest('hex');
assert.equal(gitSha,'91fcaaab1e38f0581e6409f4489144a1b005632c','wrong composed background source');
for(const [before,after] of [
  [
    "const AUTO_ARCHIVE_ALARM_NAME = 'autoArchiveTabsAlarm';",
    "// Disposable synthetic diagnostic. No Chrome API call, worker listener, timer or await.\nfunction archiveQATrace(stage, data = {}) {\n    try {\n        const channel = new BroadcastChannel('arcify-synthetic-archive-stage-v3');\n        channel.postMessage({ at: Date.now(), stage, ...data });\n        channel.close();\n    } catch {}\n}\nconst AUTO_ARCHIVE_ALARM_NAME = 'autoArchiveTabsAlarm';"
  ],
  [
    "    const now = Date.now();\n\n    try {\n        const activityResult",
    "    const now = Date.now();\n    archiveQATrace('sweep', { now, interval: settings.autoArchiveIdleMinutes });\n\n    try {\n        const activityResult"
  ],
  [
    "        const tabsToArchive = [];",
    "        archiveQATrace('owners-read', {rows: currentSpaces.map(s=>({ id:s.id, today:s.temporaryTabs, saved:s.spaceBookmarks }))});\n        const tabsToArchive = [];"
  ],
  [
    "            if (tab.incognito || isStartupLauncherTab(tab) || spaceStore.isTransientTab(tab)) continue;",
    "            archiveQATrace('enumerated', {id:tab.id, active:!!tab.active, audible:!!tab.audible, pinned:!!tab.pinned, private:!!tab.incognito, launcher:isStartupLauncherTab(tab), transient:spaceStore.isTransientTab(tab), split:tab.splitViewId??null, lastAccessed:tab.lastAccessed??null, stamp:tabActivity[tab.id]??null});\n            if (tab.incognito || isStartupLauncherTab(tab) || spaceStore.isTransientTab(tab)) continue;"
  ],
  [
    "        await seedUnseenActivity(unseen);",
    "        archiveQATrace('eligibility', {unseen:[...unseen], due:tabsToArchive.map(t=>t.id)});\n        await seedUnseenActivity(unseen);"
  ],
  [
    "            await spaceStore.run(async () => {\n                let current;",
    "            archiveQATrace('queued', {id:tab.id});\n            await spaceStore.run(async () => {\n                let current;"
  ],
  [
    "                const currentProtectedIds = new Set(spaceStore.spaces.flatMap(space => space.spaceBookmarks));",
    "                const currentProtectedIds = new Set(spaceStore.spaces.flatMap(space => space.spaceBookmarks));\n                archiveQATrace('queued-state', {id:tab.id, owner:spaceId??null, split:current.splitViewId??null, active:!!current.active, audible:!!current.audible, private:!!current.incognito, sameWindow:current.windowId===tab.windowId, protectedId:currentProtectedIds.has(tab.id)});"
  ],
  [
    "                    if (!isStillIdle(current)) return;",
    "                    archiveQATrace('final-clock', {id:tab.id, changed:guard.changed, recorded:recorded??null, native:current.lastAccessed??null, enabled:latest.autoArchiveEnabled, interval:latest.autoArchiveIdleMinutes, stillIdle:isStillIdle(current)});\n                    if (!isStillIdle(current)) return;"
  ],
  [
    "                    await spaceStore.archiveStore.archiveUnlocked({ tabId: current.id, windowId: current.windowId,",
    "                    archiveQATrace('writer-enter', {id:tab.id});\n                    const qaResult=await spaceStore.archiveStore.archiveUnlocked({ tabId: current.id, windowId: current.windowId,"
  ],
  [
    "                    // Successful native closure already triggers tabs.onRemoved.",
    "                    archiveQATrace('writer-return', {id:tab.id, archived:qaResult?.archived??null, changed:guard.changed});\n                    // Successful native closure already triggers tabs.onRemoved."
  ],
  [
    "        Logger.error(\"Error during auto-archive check:\", error);",
    "        archiveQATrace('sweep-error', {code:error?.code??null, message:String(error?.message??error).slice(0,220)});\n        Logger.error(\"Error during auto-archive check:\", error);"
  ]
]){
    assert.equal(source.split(before).length,2,'expected exactly one site: '+before);
    source=source.replace(before,()=>after);
}
await writeFile(f,source);

const af=new URL('../archive-store.js',import.meta.url);let a=await readFile(af,'utf8');
assert.equal(createHash('sha1').update('blob '+Buffer.byteLength(a)+'\0').update(a).digest('hex'),'c0459dea7dcfc21b0b0d8f77b350593b484c4c56','wrong archive store source');
for(const [before,after] of [
  [
    "export const ARCHIVE_KEY = 'archivedTabs';",
    "const qaArchiveReason=(at,fields={})=>{ try { const c=new BroadcastChannel('arcify-synthetic-archive-stage-v3');c.postMessage({stage:'writer-refusal',at:Date.now(),where:at,...fields});c.close();}catch{} };\nexport const ARCHIVE_KEY = 'archivedTabs';"
  ],
  [
    "            || this.store.spaces.filter(space => space.bookmarkFolderId === bookmarkFolderId).length !== 1) stale();",
    "            || this.store.spaces.filter(space => space.bookmarkFolderId === bookmarkFolderId).length !== 1) {\n            qaArchiveReason('space-identity',{spaceId,bookmarkFolderId,matches:matches.map(s=>[s.id,s.bookmarkFolderId]),folderOwners:this.store.spaces.filter(s=>s.bookmarkFolderId===bookmarkFolderId).map(s=>s.id)}); stale();\n        }"
  ],
  [
    "        if (!nativeId(windowId)) stale();",
    "        if (!nativeId(windowId)) {qaArchiveReason('window-id',{windowId});stale();}"
  ],
  [
    "        if (window?.id !== windowId || window.type !== 'normal' || window.incognito) stale();",
    "        if (window?.id !== windowId || window.type !== 'normal' || window.incognito) {qaArchiveReason('window-type',{windowId,native:window?.id??null,type:window?.type??null,private:!!window?.incognito});stale();}"
  ],
  [
    "        if (roots.length !== 1 || folder.id !== space.bookmarkFolderId || folder.parentId !== roots[0].id) stale();",
    "        if (roots.length !== 1 || folder.id !== space.bookmarkFolderId || folder.parentId !== roots[0].id) {\n            qaArchiveReason('ambiguous-or-wrong-root',{roots:roots.map(r=>r.id),expected:space.bookmarkFolderId,folder:folder.id,parent:folder.parentId});stale();\n        }"
  ],
  [
    "                || this.store.isGlobalTab(tab) || isStartupLauncherTab(tab) || owners.length !== 1 || owners[0].space.id !== spaceId) stale();",
    "                || this.store.isGlobalTab(tab) || isStartupLauncherTab(tab) || owners.length !== 1 || owners[0].space.id !== spaceId) {\n                qaArchiveReason('tab-or-owners',{id:tabId,windowId,nativeId:tab?.id??null,nativeWindow:tab?.windowId??null,sameUrl:tab?.url===url,pending:!!tab?.pendingUrl,pendingSame:tab?.pendingUrl===url,private:!!tab?.incognito,pinned:!!tab?.pinned,global:tab?this.store.isGlobalTab(tab):null,launcher:tab?isStartupLauncherTab(tab):null,expectedSpace:spaceId,owners:owners.map(o=>[o.space.id,o.section])});stale();\n            }"
  ],
  [
    "                || [tab.url, tab.pendingUrl].some(value => value && protectedUrlKeys.has(Utils.getPinnedUrlKey(value))))) stale();",
    "                || [tab.url, tab.pendingUrl].some(value => value && protectedUrlKeys.has(Utils.getPinnedUrlKey(value))))) {\n                qaArchiveReason('auto-protection',{id:tabId,active:!!tab.active,audible:!!tab.audible,section:owners[0]?.section??null,bound:!!bindings[tabId]?.bookmarkId,recovery:!!this.store.favoriteStore?.recovery?.protects(tab),protectedUrl:[tab.url,tab.pendingUrl].some(v=>v&&protectedUrlKeys.has(Utils.getPinnedUrlKey(v)))});stale();\n            }"
  ]
]){
    assert.equal(a.split(before).length,2,'expected exactly one writer site: '+before);
    a=a.replace(before,()=>after);
}
await writeFile(af,a);
