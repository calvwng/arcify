import { isSplitPinUrl } from './split-pin-identity.js';
import { getSpaceTabs, spaceRequest } from './space-client.js';
import { PIN_REPLACEMENTS_KEY, readPinReplacementVetoes } from './saved-pin-replacement-veto.js';
import { observeStartupPinInputs, planStartupPins, startupSavedBookmarks } from './startup-saved-pin-bindings.js';
/**
 * Bookmark Utils - Consolidated bookmark operations for Arcify Chrome Extension
 * 
 * Purpose: Centralized utilities for all bookmark-related operations to eliminate code duplication
 * Key Functions: Arcify folder management, recursive traversal, URL matching, bookmark operations
 * Architecture: Static utility class with consistent error handling and Chrome API abstraction
 * 
 * Critical Notes:
 * - Uses robust 3-method fallback approach for finding Arcify folder
 * - Provides unified recursive traversal with flexible options
 * - Centralizes URL matching logic with normalization
 * - Ensures consistent error handling across all bookmark operations
 * - Does not handle folder creation - defers to LocalStorage for that functionality
 */

import { Logger } from './logger.js';
import { getSpaceBookmarkFolder } from './space-bookmarks.js';

function requestPinOpen(request) {
    return new Promise((resolve, reject) => {
        const port = chrome.runtime.connect({ name: 'openSidebarPin' });
        port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            reject(new Error('The sidebar lost its connection. Check Pinned before trying again.'));
        });
        port.onMessage.addListener(response => {
            if (response?.success) resolve(response);
            else reject(new Error(response?.error || 'Could not open the saved pin.'));
            port.disconnect();
        });
        port.postMessage(request);
    });
}

export const BookmarkUtils = {

    /**
     * Robust method to find the Arcify folder in Chrome bookmarks
     * Uses 3-method fallback approach for maximum reliability across browsers/locales
     * @returns {Promise<Object|null>} The Arcify folder object or null if not found
     */
    async findArcifyFolder() {
        try {
            // Method 1: Try the standard search first (most common case)
            const searchResults = await chrome.bookmarks.search({ title: 'Arcify' });
            const arcifyViaSearch = searchResults?.find(result => !result.url);
            if (arcifyViaSearch) {
                Logger.log('[BookmarkUtils] Found Arcify folder via search:', arcifyViaSearch.id);
                return arcifyViaSearch;
            }

            // Method 2: Traverse the bookmark tree manually
            const rootChildren = await chrome.bookmarks.getChildren('0');
            for (const rootFolder of rootChildren) {
                try {
                    const children = await chrome.bookmarks.getChildren(rootFolder.id);
                    const arcifyFolder = children.find(child => child.title === 'Arcify' && !child.url);
                    if (arcifyFolder) {
                        Logger.log('[BookmarkUtils] Found Arcify folder in', rootFolder.title);
                        return arcifyFolder;
                    }
                } catch {
                    continue;
                }
            }

            // Method 3: Check "Other Bookmarks" specifically (handles locale variations)
            const otherBookmarksFolder = rootChildren.find(folder =>
                folder.id === '2' ||
                folder.title.toLowerCase().includes('other') ||
                folder.title.toLowerCase().includes('bookmark')
            );

            if (otherBookmarksFolder) {
                try {
                    const children = await chrome.bookmarks.getChildren(otherBookmarksFolder.id);
                    const arcifyFolder = children.find(child => child.title === 'Arcify' && !child.url);
                    if (arcifyFolder) {
                        Logger.log('[BookmarkUtils] Found Arcify folder in Other Bookmarks');
                        return arcifyFolder;
                    }
                } catch {
                    // Ignore error
                }
            }

            Logger.log('[BookmarkUtils] Arcify folder not found');
            return null;

        } catch (error) {
            Logger.error('[BookmarkUtils] Error in findArcifyFolder:', error);
            return null;
        }
    },


    /**
     * Recursively get all bookmarks from a folder and its subfolders
     * @param {string|Object} folderOrId - ID of the folder or the folder node itself
     * @param {Object} options - Options for filtering and processing
     * @param {boolean} options.includeTabIds - Whether to include tab IDs for matching tabs
     * @param {string} options.spaceId - Space ID to match tabs against (if includeTabIds is true)
     * @returns {Promise<Array>} Array of bookmark objects
     */
    async getBookmarksFromFolderRecursive(folderOrId, options = {}) {
        const { includeTabIds = false, spaceId = null } = options;
        const bookmarks = [];

        let folderNode;
        if (typeof folderOrId === 'string') {
            const tree = await chrome.bookmarks.getSubTree(folderOrId);
            folderNode = tree[0];
        } else {
            folderNode = folderOrId;
        }

        const items = folderNode.children || [];

        // Get tabs once if needed for matching
        let tabs = [];
        if (includeTabIds && spaceId !== null) {
            tabs = await getSpaceTabs(spaceId);
        }

        for (const item of items) {
            if (item.url) {
                // This is a bookmark
                const bookmarkData = {
                    id: item.id,
                    title: item.title,
                    url: item.url
                };

                // Add tab ID if requested and found
                if (includeTabIds && tabs.length > 0) {
                    const matchingTab = tabs.find(t => t.url === item.url);
                    if (matchingTab) {
                        bookmarkData.tabId = matchingTab.id;
                    }
                }

                bookmarks.push(bookmarkData);
            } else {
                // This is a folder, recursively get bookmarks
                const subBookmarks = await this.getBookmarksFromFolderRecursive(item, options);
                bookmarks.push(...subBookmarks);
            }
        }

        return bookmarks;
    },

    /**
     * Open bookmark as active tab, handling all UI updates and data management
     * @param {Object} bookmarkData - Bookmark data object
     * @param {string} bookmarkData.url - Bookmark URL
     * @param {string} bookmarkData.title - Bookmark title
     * @param {string} bookmarkData.spaceName - Space name the bookmark belongs to
     * @param {string} targetSpaceId - Space ID to open the tab in
     * @param {HTMLElement} replaceElement - DOM element to replace with active tab element (optional)
     * @param {Object} context - Context object with required functions and data
     * @returns {Object} The created Chrome tab object
     */
    async openBookmarkAsTab(bookmarkData, targetSpaceId, replaceElement = null, context, isPinned) {
        if (isSplitPinUrl(bookmarkData.url)) throw new Error('Open this Split View from its pinned row in the Arcify sidebar.');
        const { spaces, currentWindow, createTabElement, activateTabInDOM, Utils } = context;
        const windowId = currentWindow.id;
        let newTab;
        if (isPinned) {
            const space = spaces.find(s => s.id === targetSpaceId);
            const response = await requestPinOpen({
                windowId, spaceId: targetSpaceId, bookmarkFolderId: space?.bookmarkFolderId,
                bookmarkId: bookmarkData.bookmarkId, url: bookmarkData.url
            });
            newTab = response.tab;
            // An assignment can be superseded while this reply travels.
            // The caller refreshes the panel and its patch base together.
            if (response.aliasFailed) context.reportPinError?.('The saved pin opened, but its custom tab name could not be confirmed.');
        } else {
            newTab = await chrome.tabs.create({ url: bookmarkData.url, active: true, windowId });
            if (bookmarkData.title && newTab.title !== bookmarkData.title)
                await Utils.setTabNameOverride(newTab.id, bookmarkData.url, bookmarkData.title);
            const assigned = await spaceRequest('assign', { tabId: newTab.id, spaceId: targetSpaceId,
                pinned: isPinned, newTodayTab: true });
            // Preserve the worker's exact Today order, including concurrent rows.
            spaces.splice(0, spaces.length, ...assigned);
        }

        // Replace bookmark-only element with active tab element if provided
        if (replaceElement && createTabElement) {
            const activeTabData = {
                id: newTab.id,
                title: bookmarkData.title,
                url: bookmarkData.url,
                favIconUrl: newTab.favIconUrl,
                spaceName: bookmarkData.spaceName,
                pinnedUrl: bookmarkData.url,
                bookmarkId: bookmarkData.bookmarkId || null
            };
            const activeTabElement = await createTabElement(activeTabData, true, false);
            replaceElement.replaceWith(activeTabElement);
        }

        // Creation already performed the requested activation. Bookkeeping
        // can outlast a newer user tab choice; never activate the new tab again.
        // Paint only the actual current source-window tab after row replacement.
        if (activateTabInDOM) {
            try {
                const [activeTab] = await chrome.tabs.query({ active: true, windowId: currentWindow.id });
                activateTabInDOM(activeTab?.id ?? null);
            } catch (error) {
                // An unavailable observation grants no fallback focus/highlight.
                Logger.warn('[BookmarkUtils] Could not refresh active tab highlight:', error);
            }
        }

        Logger.log('[BookmarkUtils] Successfully opened bookmark as tab:', newTab.id);
        return newTab;
    },

    /**
     * Match tabs with bookmarks in a folder and return tab IDs
     * Processes the whole bookmark subtree before confirming any startup association
     * @param {Object} folder - Bookmark folder object
     * @param {string} spaceId - Space ID to match against
     * @param {Function} setTabNameOverride - Function to set tab name overrides
     * @param {Function} setPinnedTabState - Function to persist tab->bookmark binding
     * @param {Set} claimedTabIds - Tab IDs already bound to a bookmark in this run (shared across recursion)
     * @returns {Promise<Array>} Array of tab IDs that match bookmarks
     */
    async matchTabsWithBookmarks(folder, spaceId, setTabNameOverride = null, setPinnedTabState = null, claimedTabIds = null, getUrlKey = null, windowId = null) {
        const claimed = claimedTabIds || new Set(), fence=observeStartupPinInputs(windowId);
        try {
            const read = async () => {
                fence.check();
                const [native,session,local]=await Promise.all([chrome.tabs.query({}),
                    chrome.storage.session?.get(['spaceSession', PIN_REPLACEMENTS_KEY]),
                    chrome.storage.local.get(['spaces','pinnedTabStatesById','tabNameOverridesById'])]);
                const spaces=local.spaces||[], owners=spaces.filter(s=>s.id===spaceId);
                if(owners.length!==1||(owners[0].bookmarkFolderId&&owners[0].bookmarkFolderId!==folder.id))
                    throw Error('Saved Space changed. No new associations were confirmed.');
                const root=owners[0].bookmarkFolderId?await getSpaceBookmarkFolder(owners[0]):folder;
                if(folder.parentId!=null&&root.parentId!==folder.parentId)throw Error('Saved Space root changed.');
                const bookmarks=await startupSavedBookmarks(root), ids=new Set(owners[0].spaceBookmarks);
                const tabs=native.filter(t=>ids.has(t.id)&&!t.incognito&&!t.pinned&&(windowId===null||t.windowId===windowId));
                const candidateIds=new Set(tabs.map(t=>t.id)), counts=new Map();
                for(const space of spaces)for(const list of [space.spaceBookmarks,space.temporaryTabs])
                    for(const id of list||[])if(candidateIds.has(id))counts.set(id,(counts.get(id)||0)+1);
                if(tabs.some(t=>counts.get(t.id)!==1))throw Error('Saved tab ownership changed or is ambiguous.');
                fence.check();
                const replacements=readPinReplacementVetoes(session);
                const blockedBookmarks=new Set([...replacements.values()].filter(pin=>pin.spaceId===spaceId&&
                    (windowId===null||pin.windowId===windowId)).map(pin=>pin.bookmarkId));
                return {bookmarks,tabs,spaces,replacements,blockedBookmarks,states:local.pinnedTabStatesById||{},names:local.tabNameOverridesById||{},claimed,key:getUrlKey||undefined};
            };
            const initial=await read(),{matches,retained}=planStartupPins(initial),keep=new Set(retained);
            const layout=rows=>(rows||[]).map(s=>[s.id,s.bookmarkFolderId,s.spaceBookmarks,s.temporaryTabs]);
            for(const {tab,mark,kind} of matches) {
                const validate=async(forAlias=false)=>{
                    const fresh=await read(), observed=fresh.states, binding=observed[tab.id]?.bookmarkId;
                    if((kind==='exact'||forAlias&&setPinnedTabState)?binding!==mark.id:binding&&binding!==mark.id)
                        throw Error('Saved pin binding changed during recovery.');
                    if(kind==='legacy'&&binding) {
                        // The binding just written cannot validate itself. Before
                        // writing, keep any prior saved URL as contrary evidence.
                        fresh.states={...fresh.states};delete fresh.states[tab.id];
                    }
                    const next=planStartupPins(fresh).matches.find(m=>m.kind===kind&&m.tab.id===tab.id&&m.mark.id===mark.id);
                    if(!next||next.tab.windowId!==tab.windowId||next.tab.url!==tab.url||next.mark.url!==mark.url||next.mark.title!==mark.title)
                        throw Error('Saved tab or bookmark changed or became ambiguous.');
                    // A canonical membership or matching candidate may change during async tree reads.
                    // Verify the final snapshot without mistaking last-focus or our own alias write for a role change.
                    const final=await chrome.storage.local.get(['spaces','pinnedTabStatesById']);
                    if(JSON.stringify(layout(final.spaces))!==JSON.stringify(layout(fresh.spaces))
                        ||fresh.tabs.some(t=>{
                            const current=final.pinnedTabStatesById?.[t.id], prior=observed[t.id];
                            return (current?.bookmarkId||null)!==(prior?.bookmarkId||null)
                                || (current?.pinnedUrl||null)!==(prior?.pinnedUrl||null);
                        }))
                        throw Error('Saved tab ownership changed during recovery.');
                    fence.check();
                };
                const previous=initial.states[tab.id], previousName=initial.names[tab.id];
                // A healthy exact pin already has both fields. Avoid a traversal
                // or an idempotent storage setter per tab on normal sidebar open.
                if(setPinnedTabState&&!(previous?.bookmarkId===mark.id&&previous.pinnedUrl===mark.url)) {
                    await setPinnedTabState(tab.id,{pinnedUrl:mark.url,bookmarkId:mark.id},
                        {onlyIfUnboundOrMatching:true,beforeWrite:()=>validate(false)});
                }
                if(tab.url&&mark.title&&mark.title!==tab.title&&setTabNameOverride
                    &&!(previousName?.name===mark.title&&previousName.originalDomain===new URL(tab.url).hostname)) {
                    await setTabNameOverride(tab.id,tab.url,mark.title,{beforeWrite:()=>validate(true)});
                }
                keep.add(tab.id);
            }
            fence.check();
            if(claimedTabIds)for(const id of keep)claimedTabIds.add(id);
            // These are retained membership IDs, NOT proof of bookmark identity.
            return [...keep];
        } finally { fence.stop(); }
    },

    /**
     * Check if a bookmark is under the Arcify folder hierarchy
     * @param {Object} bookmark - Bookmark object
     * @param {string} arcifyFolderId - Arcify folder ID
     * @returns {boolean} True if bookmark is under Arcify folder
     */
    isUnderArcifyFolder(bookmark, arcifyFolderId) {
        // Simple heuristic: check if the bookmark's parent path includes the Arcify folder
        // This is a simplified check - for a more robust solution, we'd need to traverse up the parent chain
        return bookmark.parentId && (bookmark.parentId === arcifyFolderId ||
            bookmark.parentId.startsWith(arcifyFolderId));
    },

    /**
     * Get bookmarks data with Arcify folder exclusion
     * @param {string} query - Search query
     * @returns {Promise<Array>} Filtered bookmarks array
     */
    async getBookmarksData(query) {
        try {
            const bookmarks = await chrome.bookmarks.search(query);

            // Get Arcify folder to exclude its bookmarks from regular bookmark search
            let arcifyFolderId = null;
            try {
                const arcifyFolder = await this.findArcifyFolder();
                if (arcifyFolder) {
                    arcifyFolderId = arcifyFolder.id;
                }
            } catch (error) {
                // Ignore error if Arcify folder doesn't exist
            }

            // Filter out Arcify bookmarks and keep only bookmarks with URLs
            const filteredBookmarks = bookmarks.filter(bookmark => {
                if (!bookmark.url) return false;

                // Exclude bookmarks that are under Arcify folder
                if (arcifyFolderId && this.isUnderArcifyFolder(bookmark, arcifyFolderId)) {
                    return false;
                }

                return true;
            });

            return filteredBookmarks;
        } catch (error) {
            Logger.error('[BookmarkUtils] Error getting bookmarks:', error);
            return [];
        }
    }
};
