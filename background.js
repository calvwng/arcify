import { switchToSpaceSlot } from './space-shortcuts.js';
import { registerSplitPinMessages } from './split-pins.js';
import { registerGeneralUndoMessages } from './general-undo.js';
import { registerSavedSplitMessages } from './saved-splits.js';
import { registerSelectedTabClose } from './selected-tab-close.js';
import { registerPeek } from './peek.js';
import { registerGroupObservation } from './group-projection-observation.js';
import { registerRecoveryObservation } from './recovery-observation.js';
import { registerSelectedRecoveryDiagnostics } from './selected-recovery-diagnostics.js';
import { selectedRecoveryDiagnosticsEnabled } from './recovery-diagnostics-config.js';
import { summarizeRecoveryObservation } from './recovery-report-adapter.js';
import { registerLittleArcLinkMenu } from './little-arc-link-menu.js';
import { registerLittleArcHeader } from './little-arc-header.js';
import { registerSharedToday } from './shared-today.js';
import { registerTourMessages } from './tour-state.js';
import { registerStartupLauncher } from './startup-launcher.js';
import { registerStartupPrompt } from './startup-prompt.js';
import { isStartupLauncherTab } from './startup-launcher-tab.js';
registerTourMessages();
/**
 * Background Service Worker (Manifest V3) - Core extension orchestrator
 *
 * Purpose: Manages extension lifecycle, message passing, and system integrations
 * Key Functions: Auto-archive system, tab activity tracking, Chrome API access
 * Architecture: Service worker that handles all Chrome API calls and coordinates between content scripts
 *
 * Critical Notes:
 * - Only context with full Chrome API access (tabs, storage, etc.)
 * - Manages tab activity tracking for auto-archive functionality
 * - All content script Chrome API requests must route through here via message passing
 */

import { registerArchiveMessages } from './archive-store.js';
import { SpaceStore, ownerOf } from './space-store.js';
import { registerTodayRecoveryMessages } from './today-recovery-store.js';
import { createFavoriteContinuity } from './favorite-continuity.js';
import { FavoriteStore, registerFavoriteMessages } from './favorite-store.js';
import { registerSpotlightBridge } from './spotlight-bridge.js';
import { isProtectedFavorite } from './favorite-safety.js';
import { registerBookmarkListeners } from './bookmark-events.js';
import { enqueueBookmarkOperation } from './bookmark-writer.js';
import { registerTodayFolderMessages } from './today-folder-store.js';
import { registerTodayMoveMessages } from './today-move-store.js';
import { registerSavedMoveMessages } from './saved-move-store.js';
import { registerSidebarPinOpen } from './sidebar-pin-open.js';
import { registerTabMenuMessages } from './tab-menu-actions.js';
import { registerMoveTabWindowMessages } from './move-tab-new-window.js';
import { registerTodaySplitMessages } from './today-split-action.js';
import { createNativeSplitWriteGuard, hasNativeSplit } from './native-split-safety.js';
import { createLittleArcWindowGeometry } from './little-arc-window-geometry.js';
import {registerDimmingPreferences} from './little-arc-dimming-preferences.js';
import { createTransientWindowStore } from './transient-window-store.js';
import { registerTransientControlMessages } from './transient-window-actions.js';

const spaceStore = new SpaceStore();
const windowGeometry = createLittleArcWindowGeometry({readRecord: token => spaceStore.transientWindows?.geometryRecord(token)});
spaceStore.transientWindows = createTransientWindowStore({geometry:windowGeometry});
registerDimmingPreferences(spaceStore);
registerSharedToday(spaceStore);
registerLittleArcHeader(spaceStore);
registerPeek(spaceStore);
registerLittleArcLinkMenu(spaceStore);
// Observe native identity before ordinary lifecycle handlers queue adoption.
chrome.tabs.onCreated.addListener(tab => spaceStore.transientWindows.observe(tab));
chrome.tabs.onUpdated.addListener((_id, _change, tab) => spaceStore.transientWindows.observe(tab));
chrome.tabs.onDetached?.addListener((id, info) => spaceStore.transientWindows.observe({ id, windowId: info.oldWindowId }));
chrome.windows.onRemoved.addListener(id => {
    spaceStore.transientWindows.observeWindowRemoved(id);
    spaceStore.run(() => spaceStore.transientWindows.flushObservedUnlocked()).catch(console.error);
});
spaceStore.install();
registerTransientControlMessages(spaceStore);
registerStartupLauncher(chrome, { beforeWindowRead: () => spaceStore.transientWindows.initialize(),
    isExcludedWindow: id => spaceStore.isTransientWindow(id) });
registerStartupPrompt(chrome, { prepareWindowEligibility: () => spaceStore.transientWindows.initialize(),
    isExcludedWindow: id => spaceStore.isTransientWindow(id) });
registerArchiveMessages(spaceStore);
registerTodayFolderMessages(spaceStore);
registerTodayMoveMessages(spaceStore);
registerGeneralUndoMessages(spaceStore);
registerTodayRecoveryMessages(spaceStore);
registerSavedMoveMessages(spaceStore);
registerTabMenuMessages(spaceStore);
registerSidebarPinOpen(spaceStore);
registerSelectedTabClose(spaceStore);
registerTodaySplitMessages(spaceStore);
registerSavedSplitMessages(spaceStore);
registerSplitPinMessages(spaceStore);
const favoriteStore = new FavoriteStore(spaceStore, { ownershipPersistence: createFavoriteContinuity({ isTransientTab: tab => spaceStore.isTransientTab(tab),
    isTransientWindow: id => spaceStore.isTransientWindow(id) }) });
favoriteStore.install();
registerFavoriteMessages(favoriteStore);
registerMoveTabWindowMessages(spaceStore, favoriteStore);
const spotlightInvalidation = registerSpotlightBridge(spaceStore);
registerRecoveryObservation(spaceStore, chrome, summarizeRecoveryObservation);
registerGroupObservation(spaceStore, chrome);
if (selectedRecoveryDiagnosticsEnabled) registerSelectedRecoveryDiagnostics(spaceStore, chrome);
registerBookmarkListeners(() => spotlightInvalidation.invalidateAll());
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type !== 'spaceStore') return;
    if (message.action === 'clean' || message.action === 'delete') {
        const ownUrl = chrome.runtime.getURL('');
        const fields = message.action === 'clean' ? ['type', 'action', 'spaceId', 'windowId'] : ['type', 'action', 'spaceId'];
        if (sender?.id !== chrome.runtime.id || sender.url && !sender.url.startsWith(ownUrl)
            || sender.origin && sender.origin !== ownUrl.replace(/\/$/, '')
            || message.action === 'clean' && sender.tab && sender.tab.windowId !== message.windowId) {
            sendResponse({ success: false, code: 'UNAUTHORIZED', error: 'Invalid Space sender.' }); return;
        }
        if (typeof message.spaceId !== 'string' || !message.spaceId || message.spaceId.length > 200
            || Object.keys(message).some(key => !fields.includes(key))
            || message.action === 'clean' && (!Number.isSafeInteger(message.windowId) || message.windowId <= 0)) {
            sendResponse({ success: false, code: 'INVALID_REQUEST', error: 'Invalid Space cleanup request.' }); return;
        }
    }
    spaceStore.dispatch(message).then(spaces => sendResponse({ success: true, spaces }), error => sendResponse({ success: false, error: error.message }));
    return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type !== 'bookmarkOrder') return;
    let beforeWrite;
    try { beforeWrite = createNativeSplitWriteGuard(message.guardTab); }
    catch (error) { sendResponse({ success: false, error: error.message }); return; }
    enqueueBookmarkOperation(message.operation, { beforeWrite }).then(
        result => sendResponse({ success: true, ...result }),
        error => sendResponse({ success: false, error: error.message, code: error.code,
            observedOrders: error.observedOrders, moved: error.moved, createdId: error.createdId })
    );
    return true;
});

import { Utils } from './utils.js';
import { Logger } from './logger.js';
import { copyCurrentTabUrlWithFallback } from './url-copy.js';
import { projectLiveTabTitles } from './tab-title-projection.js';

const AUTO_ARCHIVE_ALARM_NAME = 'autoArchiveTabsAlarm';
// Chrome tab IDs are unique only within a browser session. A durable numeric-ID
// map must never authorize an automatic close after a restart.
const TAB_ACTIVITY_STORAGE_KEY = 'tabLastActivitySessionV1';
const ONBOARDING_VERSION_KEY = 'onboardingVersion';

// Helper to handle async message responses with consistent error handling
function handleAsyncMessage(handler, sendResponse, errorContext, defaultErrorData = {}) {
    (async () => {
        try {
            const result = await handler();
            sendResponse({ success: true, ...result });
        } catch (error) {
            Logger.error(`[Background] Error ${errorContext}:`, error);
            sendResponse({ success: false, error: error.message, ...defaultErrorData });
        }
    })();
    return true; // Indicates async response
}

// Configure Chrome side panel behavior
chrome.sidePanel.setPanelBehavior({
    openPanelOnActionClick: true
}).catch(error => Logger.error(error));

// Listen for extension installation
chrome.runtime.onInstalled.addListener(async (details) => {
    const version = chrome.runtime.getManifest().version;
    const result = await chrome.storage.sync.get(['onboardingCompleted', ONBOARDING_VERSION_KEY]);
    const firstInstall = details.reason === 'install' && !result.onboardingCompleted;
    const newVersion = details.reason === 'update' && result[ONBOARDING_VERSION_KEY] !== version;
    if (firstInstall || newVersion) {
        chrome.tabs.create({ url: 'installation-onboarding.html', active: true });
    }

});

// Listen for messages from the content script (sidebar)
// Do not return a Promise for unrelated messages: it can win the response race
// against the asynchronous space-store handler on Chrome versions with Promise replies.
chrome.runtime.onMessage.addListener(function (request, sender, sendResponse) {
    // Forward the pin toggle command to the sidebar
    if (request.command === "toggleSpacePin") {
        chrome.runtime.sendMessage({ command: "toggleSpacePin", tabId: request.tabId });
    }
});

chrome.commands.onCommand.addListener(async function (command, tab) {
    const directSpace = /^goToSpace([1-5])$/.exec(command);
    if (directSpace) {
        try { await switchToSpaceSlot(spaceStore, Number(directSpace[1]), tab); }
        catch (error) { Logger.warn('Space shortcut could not finish:', error.message); }
        return;
    }
    if (command === "quickPinToggle") {
        // Send a message to the sidebar
        chrome.runtime.sendMessage({ command: "quickPinToggle" });
    } else if (command === "NextTabInSpace") {
        Utils.findActiveSpaceAndTab().then(async ({ space, tab }) => {
            if (space) {
                await Utils.movToNextTabInSpace(tab.id, space);
            }
        });
    }
    else if (command === "PrevTabInSpace") {
        Utils.findActiveSpaceAndTab().then(async ({ space, tab }) => {
            if (space) {
                await Utils.movToPrevTabInSpace(tab.id, space);
            }
        });
        Logger.log("sending");
        // Send a message to the sidebar
        chrome.runtime.sendMessage({ command: "PrevTabInSpace" });
    } else if (command === "copyCurrentUrl") {
        await copyCurrentTabUrlWithFallback();
    }
});

// One worker owns this session-scoped whole-map key. Serialize read/modify/write so a
// baseline or a different tab's activation cannot overwrite a more recent visit.
let activityWrites = Promise.resolve();
const idleGuards = new Set();
const validActivity = value => Number.isFinite(value) && value > 0;
function isPastIdleInterval(tab, recorded, minutes, now) {
    // Native lastAccessed, when available, can only protect a tab, not make an
    // unobserved one eligible. Keep the existing strict threshold.
    const native = validActivity(tab.lastAccessed) ? tab.lastAccessed : 0;
    return validActivity(recorded) && Number.isFinite(minutes) && minutes > 0
        && now - Math.max(recorded, native) > minutes * 60_000;
}

function changeTabActivity(change, canRead) {
    activityWrites = activityWrites.then(async () => {
        if (canRead && !await canRead()) return;
        const activity = (await chrome.storage.session.get(TAB_ACTIVITY_STORAGE_KEY))[TAB_ACTIVITY_STORAGE_KEY] || {};
        if (await change(activity)) await chrome.storage.session.set({ [TAB_ACTIVITY_STORAGE_KEY]: activity });
    }).catch(error => Logger.error('Error updating tab activity:', error));
    return activityWrites;
}

function updateTabLastActivity(tabId) {
    if (!tabId) return;
    // Synchronous: a quick visit followed by a switch away still cancels a
    // pending automatic close, even before its storage write finishes.
    for (const guard of idleGuards) if (guard.tabId === tabId) guard.changed = true;
    return changeTabActivity(activity => {
        activity[tabId] = Date.now();
        return true;
    }, async () => {
        let tab;
        try { tab = await chrome.tabs.get(tabId); } catch { return false; }
        return tab && !tab.incognito;
    });
}

function removeTabLastActivity(tabId) {
    if (!tabId) return;
    return changeTabActivity(activity => {
        if (!Object.hasOwn(activity, tabId)) return false;
        delete activity[tabId];
        return true;
    });
}

function seedUnseenActivity(ids) {
    if (!ids.size) return;
    return changeTabActivity(async activity => {
        // Recheck membership without an extra storage write for each restored
        // tab. A concurrent activation wins; never reset an established clock.
        const tabs = await chrome.tabs.query({ pinned: false });
        const now = Date.now();
        let changed = false;
        for (const tab of tabs) {
            if (ids.has(tab.id) && !tab.incognito && !isStartupLauncherTab(tab)
                && !spaceStore.isTransientTab(tab) && !validActivity(activity[tab.id])) {
                activity[tab.id] = now;
                changed = true;
            }
        }
        return changed;
    });
}

// --- Alarm Creation ---
// Reconcile only the single named scheduler. A settings event arriving while a
// prior read or native alarm operation is pending must leave the newest observed
// configuration in effect, not race a captured older create/clear.
let alarmRequestRevision = 0;
let alarmReconcileTail = Promise.resolve();
function setupAutoArchiveAlarm() {
    const revision = ++alarmRequestRevision;
    const reconcile = async () => {
        try {
            if (revision !== alarmRequestRevision) return;
            const settings = await Utils.getSettings();
            if (revision !== alarmRequestRevision) return;
            if (settings.autoArchiveEnabled && settings.autoArchiveIdleMinutes > 0) {
                const period = Math.max(1, settings.autoArchiveIdleMinutes / 2);
                await chrome.alarms.create(AUTO_ARCHIVE_ALARM_NAME, { periodInMinutes: period });
            } else {
                await chrome.alarms.clear(AUTO_ARCHIVE_ALARM_NAME);
            }
        } catch (error) {
            Logger.error("Error setting up auto-archive alarm:", error);
        }
    };
    // Do not delay or replay editor writes, or change the archive-close fence.
    // Only the worker's own create/clear operations serialize; a later request
    // rereads current settings after the earlier native operation settles.
    alarmReconcileTail = alarmReconcileTail.then(reconcile, reconcile);
    return alarmReconcileTail;
}

// --- Alarm Listener ---
chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === AUTO_ARCHIVE_ALARM_NAME) {
        await runAutoArchiveCheck();
    }
});

// --- Archiving Logic ---
async function runAutoArchiveCheck() {
    const settings = await Utils.getSettings();
    if (!settings.autoArchiveEnabled || settings.autoArchiveIdleMinutes <= 0) {
        return;
    }

    const now = Date.now();

    try {
        const activityResult = await chrome.storage.session.get(TAB_ACTIVITY_STORAGE_KEY);
        const tabActivity = activityResult[TAB_ACTIVITY_STORAGE_KEY] || {};

        // --- Build the protected favorite set from the durable Arcify bookmark tree ---
        // NOTE: space.spaceBookmarks holds ephemeral tab-IDs (not URLs), so the old
        // check here was always empty and never protected favorites from archiving.
        // The Arcify bookmark folder is the durable record of favorites; collect its
        // URLs normalized with the same pinned-URL key the renderer uses (origin+path).
        const protectedUrlKeys = new Set();
        try {
            const arcifyFolder = (await chrome.bookmarks.search({ title: 'Arcify' })).find(node => !node.url);
            if (arcifyFolder) {
                const [subTree] = await chrome.bookmarks.getSubTree(arcifyFolder.id);
                const collectUrls = (node) => {
                    if (!node) return;
                    if (node.url) {
                        protectedUrlKeys.add(Utils.getPinnedUrlKey(node.url));
                    }
                    if (node.children) node.children.forEach(collectUrls);
                };
                collectUrls(subTree);
            }
        } catch (bookmarkError) {
            Logger.warn('Auto-archive: could not read Arcify bookmark tree for protection:', bookmarkError);
            return;
        }

        const currentSpaces = await spaceStore.dispatch({ action: 'get' });
        const protectedIds = new Set(currentSpaces.flatMap(space => space.spaceBookmarks));
        const bindings = await Utils.getPinnedTabStates();

        // Get all non-pinned tabs across all windows
        const tabs = await chrome.tabs.query({ pinned: false });
        const tabsToArchive = [];
        const unseen = new Set();

        for (const tab of tabs) {
            if (tab.incognito || isStartupLauncherTab(tab) || spaceStore.isTransientTab(tab)) continue;
            // Skip audible, active, or recently active tabs
            if (tab.audible || tab.active) {
                await updateTabLastActivity(tab.id); // Update activity for active/audible tabs
                continue;
            }

            // Protect Arcify favorites: never archive a tab whose URL matches a bookmark
            // in the Arcify tree (compared by origin+pathname to tolerate query/hash drift).
            if (isProtectedFavorite(tab, protectedIds, bindings, protectedUrlKeys, favoriteStore)) {
                // Refresh activity so protected favorites aren't re-checked repeatedly.
                await updateTabLastActivity(tab.id);
                continue;
            }

            const lastActivity = tabActivity[tab.id];

            if (!validActivity(lastActivity)) unseen.add(tab.id);
            // A native split is browser-owned. Sending a known split to the
            // writer rejects the entire sweep, starving unrelated Today tabs.
            // Leave an unsettled native destination alone for the same reason.
            else if (!hasNativeSplit(tab) && (!tab.pendingUrl || tab.pendingUrl === tab.url)
                && isPastIdleInterval(tab, lastActivity, settings.autoArchiveIdleMinutes, now)) tabsToArchive.push(tab);
        }
        await seedUnseenActivity(unseen);

        for (const tab of tabsToArchive) {
            await spaceStore.run(async () => {
                let current;
                try { current = await chrome.tabs.get(tab.id); } catch { return; }
                const spaceId = ownerOf(spaceStore.spaces, current.id)?.id;
                const currentProtectedIds = new Set(spaceStore.spaces.flatMap(space => space.spaceBookmarks));
                if (!spaceId || current.windowId !== tab.windowId || current.incognito || current.active || current.audible || hasNativeSplit(current)
                    || current.pendingUrl && current.pendingUrl !== current.url
                    || isStartupLauncherTab(current) || spaceStore.isGlobalTab(current) || spaceStore.isTransientTab(current)
                    || isProtectedFavorite(current, currentProtectedIds, await Utils.getPinnedTabStates(), protectedUrlKeys, favoriteStore)) return;
                const space = spaceStore.spaces.find(space => space.id === spaceId);
                const guard = { tabId: current.id, changed: false };
                idleGuards.add(guard);
                try {
                    await activityWrites;
                    const [latest, stored] = await Promise.all([Utils.getSettings(), chrome.storage.session.get(TAB_ACTIVITY_STORAGE_KEY)]);
                    const recorded = stored[TAB_ACTIVITY_STORAGE_KEY]?.[current.id];
                    const isStillIdle = live => !guard.changed && latest.autoArchiveEnabled
                        && isPastIdleInterval(live, recorded, latest.autoArchiveIdleMinutes, Date.now());
                    if (!isStillIdle(current)) return;
                    await spaceStore.archiveStore.archiveUnlocked({ tabId: current.id, windowId: current.windowId,
                        spaceId, bookmarkFolderId: space.bookmarkFolderId, url: current.url }, { automatic: true, protectedUrlKeys, isStillIdle });
                    // Successful native closure already triggers tabs.onRemoved.
                } finally { idleGuards.delete(guard); }
            });
        }

    } catch (error) {
        Logger.error("Error during auto-archive check:", error);
    }
}

// --- Event Listeners to Track Activity and Setup Alarm ---

// Run setup when the extension is installed or updated
chrome.runtime.onInstalled.addListener(() => {
    setupAutoArchiveAlarm();
    // An enabled alarm establishes missing baselines on its first observation.
});

// Run setup when Chrome starts
chrome.runtime.onStartup.addListener(() => {
    setupAutoArchiveAlarm();
});

// Listen for changes in storage (e.g., settings updated from options page)
chrome.storage.onChanged.addListener((changes, areaName) => {
    // Check if any of the auto-archive settings changed
    const settingsChanged = ['autoArchiveEnabled', 'autoArchiveIdleMinutes'].some(key => key in changes);

    if ((areaName === 'sync' || areaName === 'local') && settingsChanged) {
        setupAutoArchiveAlarm(); // Re-create or clear the alarm based on new settings
    }

    // Revoke only affected work before its next archive write/native close.
    const activity = areaName === 'session' && changes[TAB_ACTIVITY_STORAGE_KEY];
    for (const guard of idleGuards) {
        if ((settingsChanged && (areaName === 'sync' || areaName === 'local'))
            || (activity && activity.oldValue?.[guard.tabId] !== activity.newValue?.[guard.tabId])) guard.changed = true;
    }
});

// Track tab activation
chrome.tabs.onActivated.addListener(async (activeInfo) => {
    await updateTabLastActivity(activeInfo.tabId);
});

// Track tab updates (e.g., audible status changes)
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    // If a tab becomes active (e.g., navigation finishes) or audible, update its timestamp
    if (changeInfo.status === 'complete' || changeInfo.audible !== undefined) {
        if (tab.active || tab.audible) {
            await updateTabLastActivity(tabId);
        }
    }
});

// Clean up timestamp when a tab is closed
chrome.tabs.onRemoved.addListener(async (tabId, removeInfo) => {
    await removeTabLastActivity(tabId);

    // Clean up tab name override for closed tab
    await Utils.removeTabNameOverride(tabId);
});

// Optional: Listen for messages from options page to immediately update alarm
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

    if (message.action === 'updateAutoArchiveSettings') {
        Logger.log("Received message to update auto-archive settings.");
        setupAutoArchiveAlarm();
        sendResponse({ success: true });
        return false; // Synchronous response
    } else if (message.action === 'openNewTab') {
        chrome.tabs.create({ url: message.url });
        sendResponse({ success: true });
        return false; // Synchronous response
    } else if (message.action === 'switchToTab') {
        return handleAsyncMessage(async () => {
            await chrome.tabs.update(message.tabId, { active: true });
            await chrome.windows.update(message.windowId, { focused: true });
            return {};
        }, sendResponse, 'switching to tab');

    } else if (message.action === 'searchTabs') {
        return handleAsyncMessage(async () => {
            const tabs = await spaceStore.run(async () => projectLiveTabTitles((await chrome.tabs.query({})).filter(tab => !tab.incognito), spaceStore.spaces));
            const query = message.query?.toLowerCase() || '';
            const filteredTabs = tabs.filter(tab => {
                if (!tab.title || !tab.url || isStartupLauncherTab(tab)) return false;
                if (!query) return true;
                return tab.title.toLowerCase().includes(query) ||
                    tab.url.toLowerCase().includes(query);
            });
            return { tabs: filteredTabs };
        }, sendResponse, 'searching tabs');

    } else if (message.action === 'getRecentTabs') {
        return handleAsyncMessage(async () => {
            const tabs = await spaceStore.run(async () => projectLiveTabTitles((await chrome.tabs.query({})).filter(tab => !tab.incognito), spaceStore.spaces));
            const storage = await chrome.storage.session.get([TAB_ACTIVITY_STORAGE_KEY]);
            const activityData = storage[TAB_ACTIVITY_STORAGE_KEY] || {};

            const tabsWithActivity = tabs
                .filter(tab => tab.url && tab.title && !isStartupLauncherTab(tab))
                .map(tab => ({ ...tab, lastActivity: Math.max(validActivity(activityData[tab.id]) ? activityData[tab.id] : 0, validActivity(tab.lastAccessed) ? tab.lastAccessed : 0) }))
                .sort((a, b) => (b.lastActivity || 0) - (a.lastActivity || 0))
                .slice(0, message.limit || 5);

            return { tabs: tabsWithActivity };
        }, sendResponse, 'getting recent tabs');

    } else if (message.action === 'searchBookmarks') {
        return handleAsyncMessage(async () => {
            const bookmarks = await chrome.bookmarks.search(message.query);
            return { bookmarks: bookmarks.filter(b => b.url) };
        }, sendResponse, 'searching bookmarks');
        
    } else if (message.action === 'activatePinnedTab') {
        // The original runtime message is already delivered to every extension
        // context, including the sidebar. A second send can duplicate activation.
        sendResponse({ success: true });
        return false; // Synchronous response
    }

    return false; // No async response needed
});
