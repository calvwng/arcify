// Disposable diagnostic transformation, never part of the extension source or release.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const f=new URL('../background.js',import.meta.url);
let source=await readFile(f,'utf8');
const gitSha=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0').update(source).digest('hex');
assert.equal(gitSha,'e9951d16ee193241e17eb3b3ffecd6e344310b99','wrong #104 background source');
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
