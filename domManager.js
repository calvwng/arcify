import { applySpaceTheme } from './sidebar-theme.js';
import { placeNewTabRow } from './sidebar-new-tab.js';
import { appendTodayMovePicker } from './today-space-move-ui.js';
import { appendSavedMovePicker } from './saved-space-move-ui.js';
import { createContextMenuSession } from './context-menu-session.js';
import { firstUnusedColor } from './space-colors.js';
import { assertNotNativeSplit } from './native-split-safety.js';
import { createArchivedLinkCopy, isCopyableArchivedLink } from './archive-copy-link.js';
/**
 * DOMManager - Sidebar DOM manipulation and UI component management
 * 
 * Purpose: Handles dynamic DOM creation, updates, and event handling for sidebar interface
 * Key Functions: Space/tab DOM rendering, context menus, input dialogs, drag-and-drop visual feedback
 * Architecture: Collection of utility functions for DOM manipulation and UI state management
 * 
 * Critical Notes:
 * - Separates DOM manipulation logic from business logic in sidebar.js
 * - Handles complex UI interactions like drag-and-drop visual feedback
 * - Manages context menus and modal dialogs for user interactions
 * - Provides reusable UI components for consistent user experience
 */

import { Utils } from './utils.js';
import { RESTORE_ICON } from './icons.js';
import { Logger } from './logger.js';

// DOM Elements
const spacesList = document.getElementById('spacesList');
const spaceSwitcher = document.getElementById('spaceSwitcher');
const addSpaceBtn = document.getElementById('addSpaceBtn');
const newTabBtn = document.getElementById('newTabBtn');
const spaceTemplate = document.getElementById('spaceTemplate');

export function setupDOMElements(createNewSpace, getSpaces = () => []) {
    // Mouse-wheel scroll support for the space chip strip.
    //
    // Why this handler exists: the strip has `overflow-x: auto`, so trackpad
    // horizontal swipes already scroll it natively (with momentum). But a
    // standard vertical mouse wheel has no horizontal axis, so users with a
    // mouse couldn't scroll the chips at all. This handler translates vertical
    // wheel ticks into horizontal scrollLeft to fix that.
    //
    // Why it used to break chip scrolling: a later "swipe gesture" feature
    // added a wheel listener on #sidebar-container that switches the active
    // space whenever |deltaX| > 25. Because the chip strip lives inside
    // #sidebar-container, every wheel event here also bubbled into that
    // handler. Result: horizontal trackpad swipes that were meant to scroll
    // the chips would instead switch spaces mid-gesture, and the original
    // version of this handler (which preventDefault'd everything and only
    // read deltaY) killed native momentum and ignored deltaX, making
    // trackpad scroll feel slow and unpredictable.
    //
    // Two guards make the fix robust:
    //   1. If the gesture is primarily horizontal, do nothing — let the
    //      browser's native overflow-x scrolling handle it (this keeps
    //      momentum and the correct direction on trackpads).
    //   2. Always stopPropagation so the outer space-switch handler never
    //      sees chip-strip gestures, regardless of axis.
    spaceSwitcher.addEventListener('wheel', (event) => {
        if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
            event.stopPropagation();
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        spaceSwitcher.scrollLeft += event.deltaY;
    }, { passive: false });

    // Add event listeners for buttons
    addSpaceBtn.addEventListener('click', () => {
        const inputContainer = document.getElementById('addSpaceInputContainer');
        const spaceNameInput = document.getElementById('newSpaceName');
        const isInputVisible = inputContainer.classList.contains('visible');

        // Toggle visibility classes
        inputContainer.classList.toggle('visible');
        addSpaceBtn.setAttribute('aria-expanded', String(!isInputVisible));
        addSpaceBtn.classList.toggle('active');

        // Toggle space switcher visibility
        if (isInputVisible) {
            spaceSwitcher.style.opacity = '1';
            spaceSwitcher.style.visibility = 'visible';
        } else {
            spaceNameInput.value = '';
            document.getElementById('createSpaceBtn').disabled = true;
            const select = document.getElementById('spaceColor');
            const palette = [...select.options].map(option => option.value);
            select.value = firstUnusedColor(getSpaces(), palette);
            document.querySelectorAll('#createSpaceColorSwatch .color-swatch').forEach(swatch => {
                swatch.classList.toggle('selected', swatch.dataset.color === select.value);
            });
            spaceSwitcher.style.opacity = '0';
            spaceSwitcher.style.visibility = 'hidden';
            spaceNameInput.focus();
        }
    });

    document.getElementById('createSpaceBtn').addEventListener('click', createNewSpace);

    const createSpaceColorSwatch = document.getElementById('createSpaceColorSwatch');
    createSpaceColorSwatch.addEventListener('click', (e) => {
        if (e.target.classList.contains('color-swatch')) {
            const colorPicker = document.getElementById('createSpaceColorSwatch');
            const select = document.getElementById('spaceColor');
            const color = e.target.dataset.color;

            // Update selected swatch
            colorPicker.querySelectorAll('.color-swatch').forEach(swatch => {
                swatch.classList.remove('selected');
            });
            e.target.classList.add('selected');

            // Update hidden select value
            select.value = color;

            // Trigger change event on select
            const event = new Event('change');
            select.dispatchEvent(event);
        }
    });

    // Initialize selected swatches
    document.querySelectorAll('.space-color-select').forEach(select => {
        const colorPicker = select.nextElementSibling;
        const currentColor = select.value;
        const swatch = colorPicker.querySelector(`[data-color="${currentColor}"]`);
        if (swatch) {
            swatch.classList.add('selected');
        }
    });

    // Add input validation for new space name
    document.getElementById('newSpaceName').addEventListener('input', (e) => {
        const createSpaceBtn = document.getElementById('createSpaceBtn');
        createSpaceBtn.disabled = !e.target.value.trim();
    });
}

export function showSpaceNameInput() {
    const addSpaceBtn = document.getElementById('addSpaceBtn');
    const addSpaceInputContainer = document.getElementById('addSpaceInputContainer');

    addSpaceBtn.classList.toggle('active');
    addSpaceInputContainer.classList.toggle('visible');
    addSpaceBtn.setAttribute('aria-expanded', String(addSpaceInputContainer.classList.contains('visible')));
    const errorPopup = document.createElement('div');
    errorPopup.className = 'error-popup';
    errorPopup.textContent = 'A space with this name already exists';
    const inputContainer = document.getElementById('addSpaceInputContainer');
    inputContainer.appendChild(errorPopup);

    // Remove the error message after 3 seconds
    setTimeout(() => {
        errorPopup.remove();
    }, 3000);
    return;
}

export function activateTabInDOM(tabId) {
    clearAllActiveStates();
    if (!Number.isSafeInteger(tabId) || tabId <= 0) return;

    // Limit candidates before checking visibility. Cached Spaces, closed
    // bookmarks, drag previews and inactive folder projections cannot win.
    const live = `[data-tab-id="${tabId}"]`;
    const scope = '#spacesList > .space.active';
    const rows = document.querySelectorAll([
        `${scope} .tab${live}:not(.bookmark-only)`,
        `${scope} .unresolved-saved-pin[data-unresolved-tab-id="${tabId}"]`,
        `#pinnedFavicons .pinned-favicon${live}:not(.favorite-closed)`
    ].join(', '));
    for (const row of rows) {
        if (row.closest('[hidden], [inert], [aria-hidden="true"], .space-content.hidden, .folder-content.collapsed, .pinned-tabs.collapsed')) continue;
        const collapsed = row.closest('.folder-collapsed-tabs');
        if (collapsed && !collapsed.parentElement?.classList.contains('collapsed')) continue;
        let visible = true;
        for (let node = row; node; node = node.parentElement) {
            if (node.style?.display === 'none' || node.style?.visibility === 'hidden') { visible = false; break; }
        }
        if (!visible) continue;
        if (row.classList.contains('unresolved-saved-pin')) row.setAttribute('aria-current', 'true');
        else row.classList.add('active');
        break;
    }
}

export function activateSpaceInDOM(spaceId, spaces, updateSpaceSwitcher, { restoreFocus = document.activeElement === newTabBtn && document.hasFocus?.() !== false } = {}) {
    // Show/hide space containers
    document.querySelectorAll('.space').forEach(s => {
        const isActive = s.dataset.spaceId === String(spaceId);
        s.classList.toggle('active', isActive);
        s.style.display = isActive ? 'flex' : 'none';
    });

    placeNewTabRow(newTabBtn, getSpaceElement(spaceId), { restoreFocus });

    // Get space color and update sidebar container background
    const space = spaces.find(s => s.id === spaceId);
    if (space) {
        applySpaceTheme(document, space);
    }

    // Update space switcher
    updateSpaceSwitcher();
}

let activeTabContextMenuCleanup = null;

export function closeTabContextMenu() { activeTabContextMenuCleanup?.(); }

export function showTabContextMenu(x, y, tab, isPinned, isBookmarkOnly, tabElement, closeTab, spaces, moveTabToSpace, setActiveSpace, allBookmarkSpaceFolders, createSpaceFromInactive, onReplaceBookmarkUrlWithCurrent = null, onAddToFavorites = null, todaySelection = null, tabActions = null, splitActions = null, menuSession = null, savedMove = null) {
    activeTabContextMenuCleanup?.();
    const session = menuSession || createContextMenuSession(document, { onEscape: () => {
        if (splitActions?.keyboard && tabElement.isConnected) tabElement.focus();
    } });
    if (!session.active) return;
    // Remove any existing context menus
    const existingMenu = document.getElementById('tab-context-menu');
    if (existingMenu) {
        existingMenu.remove();
    }

    const contextMenu = document.createElement('div');
    contextMenu.id = 'tab-context-menu';
    contextMenu.className = 'context-menu'; // Reuse general context menu styling
    contextMenu.setAttribute('role', 'menu');
    contextMenu.style.position = 'fixed';
    contextMenu.style.left = `${x}px`;
    contextMenu.style.top = `${y}px`;

    const multiple = Math.max(todaySelection?.count || 1, tabActions?.selectionCount || 1) > 1;
    const addAction = (label, callback, action) => {
        if (typeof callback !== 'function') return;
        const item = document.createElement('div'); item.className = 'context-menu-item';
        item.textContent = label; item.dataset.action = action; item.setAttribute('role', 'menuitem'); item.tabIndex = 0;
        item.addEventListener('click', () => {
            if (!session.active || !contextMenu.contains(item)) return;
            // Transfer focus before removing the menu; refresh then restores the
            // same live row identity without overriding later user focus.
            if (['createSplitView', 'endSplitView', 'saveSplitView', 'savePickedPinsAsSplit', 'attachSplitView', 'rename', 'editUrl', 'copySavedUrl'].includes(action) && contextMenu.contains(document.activeElement) && tabElement.isConnected) tabElement.focus({ preventScroll: true });
            if (action === "savePickedPinsAsSplit") { try { void callback(); } finally { closeMenu(); } }
            else { closeMenu(); void callback(); }
        }, { once: true });
        item.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); item.click(); } });
        contextMenu.append(item);
    };
    if (splitActions) {
        addAction('Create Split View', splitActions.create, 'createSplitView');
        addAction('Save as Split View', splitActions.savePickedPins, 'savePickedPinsAsSplit');
        addAction('End Split View', splitActions.end, 'endSplitView');
        addAction('Pin Split View', splitActions.save, 'saveSplitView');
        addAction('Attach open Split View…', splitActions.attach, 'attachSplitView');
        if (splitActions.hint) {
            const hint = document.createElement('div'); hint.className = 'context-menu-hint today-split-menu-hint';
            hint.dataset.action = 'splitViewHint'; hint.setAttribute('aria-disabled', 'true'); hint.textContent = splitActions.hint;
            contextMenu.append(hint);
        }
    }
    if (multiple && !todaySelection) {
        const hint = document.createElement('div'); hint.className = 'context-menu-item'; hint.setAttribute('aria-disabled', 'true');
        hint.textContent = 'Select one pin to edit it. Move selected pins to another Space, or drag them to Favorites.'; contextMenu.append(hint);
    }
    if (!multiple && tabActions) {
        addAction('Copy Link', tabActions.copyLink, 'copyLink');
        if (isPinned && !isBookmarkOnly) addAction('Copy Saved URL', tabActions.copySavedUrl, 'copySavedUrl');
        addAction('Rename…', tabActions.rename, 'rename');
        addAction('Edit Pinned URL…', tabActions.editUrl, 'editUrl');
        addAction('Open saved URL in a new tab', tabActions.openSavedAddress, 'openSavedAddress');
        addAction(tabActions.muted ? 'Unmute Tab' : 'Mute Tab', tabActions.mute, 'mute');
        addAction('Duplicate Tab', tabActions.duplicate, 'duplicate');
        addAction('Move to New Window', tabActions.moveToNewWindow, 'moveToNewWindow');
    }
    if (multiple) {
        const hint = document.createElement('div'); hint.className = 'context-menu-hint';
        hint.textContent = 'Select one live tab to move to a new window.'; contextMenu.append(hint);
    }
    // --- Menu Items ---
    if (todaySelection) {
        const save = document.createElement('div');
        save.className = 'context-menu-item'; save.id = 'saveTodayTabsInNewFolder';
        save.textContent = `Save ${todaySelection.count} tab${todaySelection.count === 1 ? '' : 's'} in new pinned folder…`;
        save.setAttribute('role', 'menuitem'); save.tabIndex = 0;
        const activate = () => { if (!session.active || !contextMenu.contains(save)) return; closeMenu(); void todaySelection.save(); };
        save.addEventListener('click', activate, { once: true });
        save.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); save.click(); }
        });
        contextMenu.append(save);
        if (todaySelection.moveHint) {
            const hint = document.createElement('div'); hint.className = 'context-menu-hint';
            hint.dataset.action = 'todayMoveHint'; hint.setAttribute('aria-disabled', 'true'); hint.textContent = todaySelection.moveHint;
            contextMenu.append(hint);
        }
        appendTodayMovePicker({ document, menu: contextMenu, actions: todaySelection.move, close: closeMenu,
            active: () => session.active, reposition: () => Utils.adjustMenuPosition(contextMenu, x, y) });
    }

    // Only show these options for actual tabs that are part of a space
    if (!isBookmarkOnly && !multiple) {
        const addToFavoritesOption = document.createElement('div');
        addToFavoritesOption.className = 'context-menu-item';
        addToFavoritesOption.textContent = 'Add to Favorites';
        addToFavoritesOption.addEventListener('click', async () => {
            if (!session.active || !contextMenu.contains(addToFavoritesOption)) return;
            if (typeof onAddToFavorites === 'function') await onAddToFavorites();
            closeMenu();
        });
        contextMenu.appendChild(addToFavoritesOption);

        const pinInSpaceOption = document.createElement('div');
        pinInSpaceOption.className = 'context-menu-item';
        pinInSpaceOption.textContent = isPinned ? 'Remove Pin' : 'Pin Tab';
        pinInSpaceOption.addEventListener('click', async () => {
            if (!session.active || !contextMenu.contains(pinInSpaceOption)) return;
            closeMenu();
            try {
                assertNotNativeSplit(await chrome.tabs.get(tab.id));
                if (isPinned && tabActions?.removePin) await tabActions.removePin();
                else await chrome.runtime.sendMessage({ command: 'toggleSpacePin', tabId: tab.id });
            } catch (error) { (tabActions?.report || Logger.warn)(error.message); }
        });
        contextMenu.appendChild(pinInSpaceOption);

        // Arc-like: allow updating the underlying space bookmark URL to the current tab URL.
        if (isPinned && typeof onReplaceBookmarkUrlWithCurrent === 'function') {
            const replaceBookmarkUrlOption = document.createElement('div');
            replaceBookmarkUrlOption.className = 'context-menu-item';
            replaceBookmarkUrlOption.textContent = 'Use Current URL for Pin';
            replaceBookmarkUrlOption.dataset.action = 'useCurrentUrl';
            replaceBookmarkUrlOption.setAttribute('role', 'menuitem');
            replaceBookmarkUrlOption.tabIndex = 0;
            let replacing = false, keyboardRequest = false;
            replaceBookmarkUrlOption.addEventListener('click', async () => {
                if (replacing || !session.active || !contextMenu.contains(replaceBookmarkUrlOption)) return;
                replacing = true;
                const fromKeyboard = keyboardRequest;
                keyboardRequest = false;
                try {
                    await onReplaceBookmarkUrlWithCurrent(tab, tabElement);
                } catch (e) {
                    Logger.warn('[ContextMenu] Failed to replace bookmark URL with current URL:', e);
                } finally {
                    // Restore only the still-connected menu's exact keyboard
                    // origin, never a replacement row or a later focus owner.
                    if (fromKeyboard && session.active && document.activeElement === replaceBookmarkUrlOption && tabElement.isConnected) {
                        tabElement.focus({ preventScroll: true });
                    }
                    closeMenu();
                }
            });
            replaceBookmarkUrlOption.addEventListener('keydown', event => {
                if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
                    event.shiftKey || !['Enter', ' '].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.repeat || replacing || !session.active || !contextMenu.contains(replaceBookmarkUrlOption)) return;
                keyboardRequest = true;
                replaceBookmarkUrlOption.click();
            });
            contextMenu.appendChild(replaceBookmarkUrlOption);
        }

    }

    // Closed and live saved pins share the exact-bookmark batch writer. Never
    // fall back to the old URL-based live-tab move or create an inactive Space.
    if (isPinned || isBookmarkOnly) appendSavedMovePicker({ document, menu: contextMenu, actions: savedMove, close: closeMenu,
        active: () => session.active, reposition: () => Utils.adjustMenuPosition(contextMenu, x, y) });

    // Capture the rendered owner before async menu work; later native moves
    // must not silently change which Space the archive action targets.
    const archiveOwner = (spaces || []).find(space => String(space.id) === tabElement.closest('.space')?.dataset.spaceId);
    const archiveSource = archiveOwner ? { id: archiveOwner.id, bookmarkFolderId: archiveOwner.bookmarkFolderId } : null;
    // Archive Tab (Only for active tabs)
    if (!isBookmarkOnly && !multiple) {
        const archiveOption = document.createElement('div');
        archiveOption.className = 'context-menu-item';
        archiveOption.textContent = 'Archive Tab';
        archiveOption.setAttribute('role', 'menuitem');
        archiveOption.tabIndex = 0;
        archiveOption.addEventListener('keydown', event => {
            if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
                event.shiftKey || !['Enter', ' '].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) archiveOption.click();
        });
        archiveOption.addEventListener('click', async () => {
            if (!session.active || !contextMenu.contains(archiveOption) || archiveOption.hasAttribute('aria-disabled')) return;
            archiveOption.setAttribute('aria-disabled', 'true');
            try {
                await Utils.archiveTab(tab.id, tab, archiveSource);
                closeMenu();
            } catch (error) {
                archiveOption.removeAttribute('aria-disabled');
                (tabActions?.report || Logger.warn)(error.message);
            }
        });
        contextMenu.appendChild(archiveOption);
    }

    if (tabActions?.closeSelection) {
        const close = tabActions.closeSelection;
        const option = document.createElement('div');
        option.className = 'context-menu-item'; option.dataset.action = 'closeSelectedTabs';
        option.setAttribute('role', 'menuitem'); option.tabIndex = 0;
        option.textContent = close.count === 1 ? (isPinned ? 'Close Tab (Keep Pin)' : 'Close Tab') : `Close ${close.count} Tabs (Keep Saved Pins)`;
        option.addEventListener('click', () => {
            if (!session.active || !contextMenu.contains(option)) return;
            try { void close.close(); } finally { closeMenu(); }
        });
        option.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); option.click(); }
        });
        contextMenu.append(option);
    }
    // A closed pin remains an explicit Remove Pin action, never a batch close.
    if (!multiple && !tabActions?.closeSelection) {
        const closeOption = document.createElement('div');
        closeOption.className = 'context-menu-item';
        closeOption.textContent = isBookmarkOnly ? 'Remove Pin' : isPinned ? 'Close Tab (Keep Pin)' : 'Close Tab';
        closeOption.addEventListener('click', () => {
            if (!session.active || !contextMenu.contains(closeOption)) return;
            if (isBookmarkOnly && tabActions?.removePin) void tabActions.removePin();
            else closeTab(tabElement, tab, isPinned, isBookmarkOnly);
            closeMenu();
        });
        contextMenu.appendChild(closeOption);
    }

    // --- Add to DOM and setup closing ---
    session.attach(contextMenu);

    // Adjust position to keep within viewport
    Utils.adjustMenuPosition(contextMenu, x, y);
    // Move menus freeze exact row identities. Hold incidental re-renders
    // until this interaction finishes; the writer still checks live native state.
    const finishInteraction = splitActions?.beginInteraction?.();
    session.onClose(() => {
        if (activeTabContextMenuCleanup === closeMenu) activeTabContextMenuCleanup = null;
        finishInteraction?.();
    });
    if (splitActions?.keyboard) contextMenu.querySelector('[role="menuitem"]')?.focus();
    contextMenu.addEventListener('keydown', event => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const items = [...contextMenu.querySelectorAll('[role="menuitem"]')];
        if (!items.length) return;
        event.preventDefault();
        const index = items.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
            (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
        items[next].focus();
    });

    function closeMenu() { session.close(); }
    activeTabContextMenuCleanup = closeMenu;
}

// Each Space owns a separate physical popup. A close/reopen can start a new
// read while the previous settings, archive view, or post-restore read is pending.
const archivePopupRenders = new WeakMap(), archiveCopyByDocument = new WeakMap();

// Sidebar Space metadata is presentation only. Only show a current name when the
// archived descriptor's Space and folder identify one sidebar Space. Never use
// this index to authorize a reopen or change the archived entry sent to the store.
function archiveSpaceLabels(spaces) {
    const byId = new Map(), seenFolders = new Set(), sharedFolders = new Set(), nameCounts = new Map();
    const ordered = Array.isArray(spaces) ? spaces : [];
    // This is the same ordered Space list the switcher renders. Positions are
    // temporary display hints for repeated names, never operation identifiers.
    for (const [index, space] of ordered.entries()) {
        if (!space) continue;
        const name = typeof space.name === 'string' ? space.name.trim() : '';
        if (name) {
            const key = name.toLowerCase();
            nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
        }
        if (typeof space.id === 'string' && space.id) {
            byId.set(space.id, byId.has(space.id) ? null : { folder: space.bookmarkFolderId, name, position: index + 1 });
        }
        if (seenFolders.has(space.bookmarkFolderId)) sharedFolders.add(space.bookmarkFolderId);
        seenFolders.add(space.bookmarkFolderId);
    }
    return (spaceId, folderId) => {
        const row = byId.get(spaceId);
        if (typeof folderId !== 'string' || !folderId || !row?.name || row.folder !== folderId || sharedFolders.has(folderId)) return null;
        return { name: row.name, position: nameCounts.get(row.name.toLowerCase()) === 1 ? null : row.position };
    };
}

export async function showArchivedTabsPopup(activeSpaceId, getSpaces = () => []) {
    const spaceElement = document.querySelector(`[data-space-id="${activeSpaceId}"]`);
    const popup = spaceElement.querySelector('.archived-tabs-popup');
    const list = popup.querySelector('.archived-tabs-list');
    const message = popup.querySelector('.no-archived-tabs-message');
    const render = {};
    archivePopupRenders.set(popup, render);
    const current = () => popup.isConnected && archivePopupRenders.get(popup) === render;
    list.innerHTML = '';
    popup.querySelector('.archive-search-controls')?.remove();
    popup.querySelector('.archive-copy-status')?.remove();
    const copyStatus = document.createElement('p');
    copyStatus.className = 'archive-copy-status';
    copyStatus.setAttribute('role', 'status');
    copyStatus.setAttribute('aria-live', 'polite');
    popup.insertBefore(copyStatus, list);
    // A document shares one clipboard operation across all physical popups.
    if (!archiveCopyByDocument.has(document)) archiveCopyByDocument.set(document, createArchivedLinkCopy({ api: chrome, document }));
    const copyArchivedLink = archiveCopyByDocument.get(document);

    // --- Archiving Controls ---
    let controls = popup.querySelector('.archiving-controls');
    if (!controls) {
        controls = document.createElement('div');
        controls.className = 'archiving-controls';
        popup.insertBefore(controls, list);
    } else {
        controls.innerHTML = '';
    }

    // Fetch current settings
    const settings = await Utils.getSettings();
    if (!current()) return;
    const archivingEnabled = settings.autoArchiveEnabled;
    const archiveTime = settings.autoArchiveIdleMinutes;

    // Toggle (styled)
    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'archiving-toggle-label';
    const toggleWrapper = document.createElement('span');
    toggleWrapper.className = 'archiving-toggle';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.setAttribute('role', 'switch');
    toggle.checked = archivingEnabled;
    const slider = document.createElement('span');
    slider.className = 'archiving-toggle-slider';
    toggleWrapper.appendChild(toggle);
    toggleWrapper.appendChild(slider);
    toggleLabel.appendChild(toggleWrapper);
    toggleLabel.appendChild(document.createTextNode('Auto-archive inactive tabs'));
    controls.appendChild(toggleLabel);

    // Keep the exact stored unit across both editors. A draft (especially an
    // emptied field) is not permission to shorten the cleanup interval.
    const timeContainer = document.createElement('div');
    timeContainer.className = 'archiving-time-container';
    const timeInput = document.createElement('input');
    timeInput.type = 'number';
    timeInput.min = '1';
    timeInput.step = '1';
    timeInput.required = true;
    timeInput.value = String(archiveTime ?? '');
    timeInput.className = 'archiving-time-input';
    timeInput.setAttribute('aria-label', 'Auto-archive inactivity interval in minutes');
    timeInput.disabled = !archivingEnabled;
    const controlsId = crypto.randomUUID();
    const suggestions = document.createElement('datalist');
    suggestions.id = 'archive-minute-presets-' + controlsId;
    for (const [minutes, label] of [[60, '1 hour'], [360, '6 hours'], [720, '12 hours'], [1440, '1 day'],
        [4320, '3 days'], [10080, '1 week'], [43200, '30 days']]) {
        const option = document.createElement('option');
        option.value = String(minutes);
        option.label = label;
        suggestions.appendChild(option);
    }
    timeInput.setAttribute('list', suggestions.id);
    const unit = document.createElement('span');
    unit.textContent = 'min';
    timeContainer.appendChild(timeInput);
    timeContainer.appendChild(unit);
    timeContainer.appendChild(suggestions);
    controls.appendChild(timeContainer);
    const status = document.createElement('div');
    status.className = 'archive-interval-status';
    status.id = 'archive-minute-status-' + controlsId;
    status.setAttribute('role', 'status');
    timeInput.setAttribute('aria-describedby', status.id);
    controls.appendChild(status);
    let intervalAttempt = 0;
    const clearIntervalStatus = () => {
        status.textContent = '';
        timeInput.removeAttribute('aria-invalid');
    };

    // Filter only the current rendered archive rows. The query is never sent
    // to the worker, persisted or used as an entry identity or restore target.
    const searchControls = document.createElement('div');
    searchControls.className = 'archive-search-controls';
    const searchLabel = document.createElement('label');
    searchLabel.className = 'archive-search-label';
    searchLabel.textContent = 'Search archived tabs';
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'archive-search-input';
    searchInput.placeholder = 'Title or address';
    searchInput.autocomplete = 'off';
    searchInput.spellcheck = false;
    searchInput.maxLength = 1024;
    searchInput.disabled = true;
    searchLabel.appendChild(searchInput);
    searchControls.appendChild(searchLabel);
    const searchStatus = document.createElement('p');
    searchStatus.className = 'archive-search-status';
    searchStatus.setAttribute('role', 'status');
    searchStatus.setAttribute('aria-live', 'polite');
    searchControls.appendChild(searchStatus);
    popup.insertBefore(searchControls, list);
    const searchableRows = new Map();
    function applyArchiveFilter() {
        if (!current() || !searchInput.isConnected) return;
        const tokens = searchInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
        let visible = 0, total = 0;
        for (const [item, fields] of searchableRows) {
            if (!item.isConnected || !list.contains(item)) continue;
            total++;
            item.hidden = !tokens.every(token => fields.some(field => field.includes(token)));
            if (!item.hidden) visible++;
        }
        searchInput.disabled = total === 0;
        searchStatus.textContent = !total ? '' : !visible ? 'No matching archived tabs.'
            : `Showing ${visible} of ${total} archived ${total === 1 ? 'tab' : 'tabs'}.`;
    }
    searchInput.addEventListener('input', applyArchiveFilter);
    // Enter in a search field is not a restore gesture, even with one match.
    searchInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); }
    });

    // Event listeners
    toggle.addEventListener('change', async (e) => {
        if (!current()) return;
        const enabled = toggle.checked;
        timeInput.disabled = !enabled;
        await Utils.setArchivingEnabled(enabled);
    });
    // Typing alone cannot clear the last committed feedback: a draft that
    // returns to its focus-start value may never produce a native change event.
    timeInput.addEventListener('change', async () => {
        if (!current() || timeInput.disabled) return;
        const attempt = ++intervalAttempt;
        const raw = timeInput.value;
        const minutes = Number(raw);
        if (!/^\d+$/.test(raw) || !Number.isSafeInteger(minutes) || minutes < 1) {
            timeInput.setAttribute('aria-invalid', 'true');
            status.textContent = 'Enter whole minutes (at least 1). Edit not saved.';
            return;
        }
        clearIntervalStatus();
        timeInput.value = String(minutes);
        try {
            // Issue immediately; waiting behind an older completion would let
            // this edit overwrite a newer commit in another Options document.
            await Utils.setArchiveTime(minutes);
        } catch {
            if (current() && attempt === intervalAttempt) {
                status.textContent = 'Could not confirm interval. Reopen Archive to check.';
            }
        }
    });

    // --- End Archiving Controls ---

    // Manual archives remain restorable even when automatic cleanup is off.
    message.style.display = 'block';
    const currentWindow = await chrome.windows.getCurrent();
    if (!current()) return;
    let archiveView = await Utils.getArchiveView(currentWindow.id);
    if (!current()) return;
    const allArchived = archiveView.entries;
    if (allArchived.length === 0) {
        message.textContent = 'No archived tabs.';
        list.style.display = 'none';
    } else {
        message.textContent = '';
        list.style.display = 'block';
        const originalSpace = archiveSpaceLabels(getSpaces());
        allArchived.forEach(({ entry: archivedTab, bookmarkFolderId }) => {
            const item = document.createElement('div');
            item.className = 'tab archived-item';
            item.dataset.archiveEntryId = archivedTab.entryId;
            const title = typeof archivedTab.name === 'string' && archivedTab.name.trim() ? archivedTab.name : (archivedTab.url || 'Archived tab');
            const space = originalSpace(archivedTab.spaceId, bookmarkFolderId);
            // Put duplicate-name positions before potentially long titles so a
            // narrow sidebar need not show the entire row to distinguish them.
            const spaceLabel = space?.position ? `Original Space #${space.position}: ${space.name}`
                : `Original Space: ${space?.name || 'unknown'}`;
            const restoreTo = space?.position ? `sidebar Space ${space.position}: ${space.name}` : space?.name;
            item.title = `${title}\n${archivedTab.url}\n${spaceLabel}\nArchived: ${new Date(archivedTab.archivedAt).toLocaleString()}`;

            const favicon = document.createElement('img');
            favicon.src = Utils.getFaviconUrl(archivedTab.url);
            favicon.className = 'tab-favicon';
            favicon.onerror = () => { favicon.src = 'assets/default_icon.png'; };

            const details = document.createElement('div');
            details.className = 'tab-details';
            const titleSpan = document.createElement('span');
            titleSpan.className = 'tab-title-display';
            titleSpan.textContent = title;
            details.appendChild(titleSpan);
            const destination = document.createElement('span');
            destination.className = 'tab-domain-display archive-space-label';
            destination.textContent = spaceLabel;
            details.appendChild(destination);

            const restoreButton = document.createElement('button');
            restoreButton.innerHTML = RESTORE_ICON;
            restoreButton.className = 'tab-restore';
            restoreButton.type = 'button';
            restoreButton.setAttribute('aria-label', restoreTo
                ? `Restore ${title} to ${restoreTo}` : `Restore ${title} (original Space unknown)`);
            restoreButton.style.marginLeft = 'auto';
            let restoring = false;
            const requestId = crypto.randomUUID();
            item.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (restoring || !current() || !item.isConnected || !list.contains(item) || item.hidden) return;
                restoring = true; restoreButton.disabled = true;
                try {
                    const result = await Utils.restoreArchivedTab(archivedTab, { windowId: currentWindow.id,
                        context: archiveView.context, bookmarkFolderId, requestId });
                    if (!result?.consumed) throw new Error('Reopening could not be confirmed. The entry is retained.');
                    if (!current() || !list.contains(item)) return;
                    item.remove();
                    searchableRows.delete(item);
                    applyArchiveFilter();
                    try { archiveView = await Utils.getArchiveView(currentWindow.id); } catch { /* A later click fails safely until refreshed. */ }
                    if (!current()) return;
                    message.textContent = result.warning || (list.children.length === 0 ? 'No archived tabs.' : '');
                    message.style.display = 'block';
                    if (list.children.length === 0) list.style.display = 'none';
                } catch (error) {
                    if (!current() || !list.contains(item)) return;
                    message.textContent = error.message;
                    message.style.display = 'block';
                } finally { restoring = false; restoreButton.disabled = false; }
            });

            item.appendChild(favicon);
            item.appendChild(details);
            item.appendChild(restoreButton);
            if (isCopyableArchivedLink(archivedTab.url)) {
                const copyButton = document.createElement('button');
                copyButton.type = 'button';
                copyButton.className = 'tab-archive-copy';
                copyButton.textContent = 'Copy';
                copyButton.setAttribute('aria-label', `Copy archived link for ${title}. ${spaceLabel}`);
                if (title !== archivedTab.url) copyButton.setAttribute('aria-description', archivedTab.url);
                copyButton.title = 'Copy archived link without reopening';
                const expected = structuredClone(archivedTab);
                const rowCurrent = () => current() && popup.classList.contains('visible') && spaceElement.classList.contains('active')
                    && item.isConnected && list.contains(item) && !item.hidden && !restoring && copyButton.isConnected;
                copyButton.addEventListener('click', e => {
                    // This is not a restore gesture, even on keyboard activation.
                    e.preventDefault(); e.stopPropagation();
                    if (!e.isTrusted || !rowCurrent()) return;
                    copyStatus.textContent = '';
                    void copyArchivedLink({ expected, windowId: currentWindow.id, current: rowCurrent, trusted: true,
                        status: text => { if (rowCurrent()) copyStatus.textContent = text; } });
                });
                item.appendChild(copyButton);
            }
            list.appendChild(item);
            searchableRows.set(item, [archivedTab.name, archivedTab.url].map(value => typeof value === 'string' ? value.toLowerCase() : ''));
        });
    }
    applyArchiveFilter();
}

// Toast notification for URL copy success
export function showUrlCopyToast() {
    const toast = document.getElementById('urlCopyToast');
    if (!toast) return;

    // Clear any existing timeout
    if (toast.hideTimeout) {
        clearTimeout(toast.hideTimeout);
    }

    // Show the toast
    toast.classList.add('show');

    // Hide the toast after 2 seconds
    toast.hideTimeout = setTimeout(() => {
        toast.classList.remove('show');
        toast.hideTimeout = null;
    }, 2000);
}

export function setupQuickPinListener(moveTabToSpace, moveTabToPinned, moveTabToTemp, currentActiveSpaceId, setActiveSpaceFunc, activatePinnedTabByURL, report = message => Logger.warn(message)) {
    chrome.runtime.onMessage.addListener(function (request, sender, sendResponse) {
        if (request.command === "quickPinToggle" || request.command === "toggleSpacePin") {
            Logger.log(`[QuickPin] Received command: ${request.command}`, { request });
            chrome.storage.local.get('spaces', function (result) {
                const spaces = result.spaces || [];
                Logger.log("[QuickPin] Loaded spaces from storage:", spaces);

                const getTabAndToggle = async (tabToToggle) => {
                    const sidebarWindow = await chrome.windows.getCurrent();
                    if (tabToToggle?.windowId !== sidebarWindow.id) return;
                    if (!tabToToggle) {
                        Logger.error("[QuickPin] No tab found to toggle.");
                        return;
                    }
                    Logger.log("[QuickPin] Toggling pin state for tab:", tabToToggle);

                    const spaceWithTempTab = spaces.find(space =>
                        space.temporaryTabs.includes(tabToToggle.id)
                    );

                    if (spaceWithTempTab) {
                        Logger.log(`[QuickPin] Tab ${tabToToggle.id} is a temporary tab in space "${spaceWithTempTab.name}". Pinning it.`);
                        await moveTabToPinned(spaceWithTempTab, tabToToggle);
                    } else {
                        const spaceWithBookmark = spaces.find(space =>
                            space.spaceBookmarks.includes(tabToToggle.id)
                        );

                        if (spaceWithBookmark) {
                            Logger.log(`[QuickPin] Tab ${tabToToggle.id} is a bookmarked tab in space "${spaceWithBookmark.name}". Unpinning it.`);
                            await moveTabToTemp(spaceWithBookmark, tabToToggle);
                        } else {
                            Logger.warn(`[QuickPin] Tab ${tabToToggle.id} not found in any space as temporary or bookmarked.`);
                        }
                    }
                };

                if (request.command === "quickPinToggle") {
                    Logger.log("[QuickPin] Handling quickPinToggle for active tab.");
                    chrome.tabs.query({ active: true, lastFocusedWindow: true }, function (tabs) {
                        void getTabAndToggle(tabs[0]).catch(error => report(error.message));
                    });
                } else if (request.command === "toggleSpacePin" && request.tabId) {
                    Logger.log(`[QuickPin] Handling toggleSpacePin for tabId: ${request.tabId}`);
                    chrome.tabs.get(request.tabId, function (tab) {
                        void getTabAndToggle(tab).catch(error => report(error.message));
                    });
                }
            });
        } else if (request.command === "copyCurrentUrl") {
            // SIDEBAR FALLBACK: Handle URL copy when sidebar is focused
            Logger.log(`[URLCopy] Sidebar fallback - copying URL: ${request.url}`);

            // Use clipboard API to copy the URL
            if (navigator.clipboard && request.url) {
                navigator.clipboard.writeText(request.url).then(() => {
                    Logger.log(`[URLCopy] Sidebar fallback succeeded: ${request.url}`);
                    showUrlCopyToast(); // Show success toast
                    sendResponse({ success: true });
                }).catch(err => {
                    Logger.error("[URLCopy] Sidebar fallback failed:", err);
                    sendResponse({ success: false, error: err.message });
                });
            } else {
                Logger.error("[URLCopy] Sidebar fallback failed: navigator.clipboard not available or no URL");
                sendResponse({ success: false, error: "Clipboard API not available" });
            }
            return true; // Indicate async response
        } else if (request.action === "urlCopySuccess") {
            // Show toast when URL copy succeeds via script injection
            Logger.log("[URLCopy] Received success message from background script");
            showUrlCopyToast();
            sendResponse({ success: true });
            return false; // Synchronous response
        } else if (request.action === "activatePinnedTab") {
            Logger.log("[Sidebar] Activating pinned tab:", request);

            // Hidden Spaces now have shells only. Await a current rendered view;
            // the initial currentActiveSpaceId argument is not a live selection.
            // Switching here must not activate an unrelated last-used tab.
            void (async () => {
                if (!request.spaceId || await setActiveSpaceFunc(request.spaceId, false) !== true) {
                    throw new Error('The selected Space changed or is still loading. Choose the pin again.');
                }
                await activatePinnedTabByURL(request.bookmarkUrl, request.spaceId, request.spaceName, request.bookmarkId || null);
            })().catch(error => report(error.message));
        }
    });
}

// ============================================================================
// Unified Drag Helper Functions
// ============================================================================

/**
 * Unified function to find the element to insert after during drag-and-drop.
 * Replaces getDragAfterElementSwitcher, getDragAfterElement, and getDragAfterElementFavicon.
 *
 * @param {HTMLElement} container - The container element
 * @param {number} position - The mouse position (clientX for horizontal, clientY for vertical)
 * @param {Object} options - Configuration options
 * @param {string} options.axis - 'x' for horizontal, 'y' for vertical (default: 'y')
 * @param {string} options.selector - CSS selector for draggable elements
 * @param {string} options.placeholderSelector - CSS selector for placeholder element
 * @returns {HTMLElement|null} - The element to insert after, or null
 */
export function getDragAfterElement(container, position, options = {}) {
    const { axis = 'y', selector, placeholderSelector } = options;
    const draggableElements = [...container.querySelectorAll(selector)];

    // If no draggable elements exist, return the placeholder as a reference for empty containers
    if (draggableElements.length === 0) {
        return placeholderSelector ? container.querySelector(placeholderSelector) : null;
    }

    return draggableElements.reduce((closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = axis === 'x'
            ? position - box.left - box.width / 2
            : position - box.top - box.height / 2;

        if (offset < 0 && offset > closest.offset) {
            return { offset, element: child };
        }
        return closest;
    }, { offset: Number.NEGATIVE_INFINITY }).element;
}

// ============================================================================
// Container Query Helpers
// ============================================================================

/**
 * Get a space element by its ID
 * @param {number|string} spaceId - The space ID
 * @returns {HTMLElement|null}
 */
export function getSpaceElement(spaceId) {
    return document.querySelector(`[data-space-id="${spaceId}"]`);
}

/**
 * Get both pinned and temporary containers for a space element
 * @param {HTMLElement} spaceElement - The space element
 * @returns {{pinned: HTMLElement|null, temp: HTMLElement|null}}
 */
export function getContainers(spaceElement) {
    return {
        pinned: spaceElement?.querySelector('[data-tab-type="pinned"]') ?? null,
        temp: spaceElement?.querySelector('[data-tab-type="temporary"]') ?? null
    };
}

/**
 * Get a tab element by its ID
 * @param {number|string} tabId - The tab ID
 * @returns {HTMLElement|null}
 */
export function getTabElement(tabId) {
    return document.querySelector(`[data-tab-id="${tabId}"]`);
}

/**
 * Get pinned container for a space element
 * @param {HTMLElement} spaceElement - The space element
 * @returns {HTMLElement|null}
 */
export function getPinnedContainer(spaceElement) {
    return spaceElement?.querySelector('[data-tab-type="pinned"]') ?? null;
}

/**
 * Get temporary container for a space element
 * @param {HTMLElement} spaceElement - The space element
 * @returns {HTMLElement|null}
 */
export function getTempContainer(spaceElement) {
    return spaceElement?.querySelector('[data-tab-type="temporary"]') ?? null;
}

// ============================================================================
// Active State Management
// ============================================================================

/**
 * Clear active state from all tabs and pinned favicons
 */
export function clearAllActiveStates() {
    document.querySelectorAll('.tab.active, .pinned-favicon.active')
        .forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.unresolved-saved-pin[aria-current]')
        .forEach(el => el.removeAttribute('aria-current'));
}

// ============================================================================
// Drop Indicator Functions
// ============================================================================

/**
 * Hide all drop indicators in the document
 */
export function hideAllDropIndicators() {
    document.querySelectorAll('.drop-indicator-horizontal, .drop-indicator-vertical').forEach(element => {
        element.classList.remove('drop-indicator-horizontal', 'drop-indicator-vertical', 'above', 'below', 'left', 'right');
    });
}

/**
 * Show a drop indicator on the target element
 * @param {HTMLElement} targetElement - The element to show the indicator on
 * @param {string} position - Position: 'above', 'below', 'left', or 'right'
 * @param {boolean} isHorizontal - True for horizontal layout (favicons), false for vertical (tabs)
 */
export function showDropIndicator(targetElement, position, isHorizontal = false) {
    // First, hide all existing indicators
    hideAllDropIndicators();

    if (!targetElement) return;

    if (isHorizontal) {
        // For horizontal favicons (left/right positioning)
        targetElement.classList.add('drop-indicator-vertical');
        targetElement.classList.add(position); // 'left' or 'right'
    } else {
        // For vertical sidebar tabs (above/below positioning)
        targetElement.classList.add('drop-indicator-horizontal');
        targetElement.classList.add(position); // 'above' or 'below'
    }
}

/**
 * Get the drop position relative to an element
 * @param {HTMLElement} element - The target element
 * @param {number} clientX - Mouse X position
 * @param {number} clientY - Mouse Y position
 * @param {boolean} isHorizontal - True for horizontal layout, false for vertical
 * @returns {string|null} - Position: 'above', 'below', 'left', 'right', or null
 */
export function getDropPosition(element, clientX, clientY, isHorizontal = false) {
    if (!element) return null;

    const rect = element.getBoundingClientRect();

    if (isHorizontal) {
        // For horizontal favicons, use X position to determine left/right
        const centerX = rect.left + rect.width / 2;
        return clientX < centerX ? 'left' : 'right';
    } else {
        // For vertical tabs, use Y position to determine above/below
        const centerY = rect.top + rect.height / 2;
        return clientY < centerY ? 'above' : 'below';
    }
}

/**
 * Handle empty container drops consistently
 * @param {HTMLElement} container - The container element
 * @param {HTMLElement} draggingElement - The element being dragged
 * @param {HTMLElement} placeholder - The placeholder element
 * @returns {boolean} - True if handled successfully
 */
export function handleEmptyContainerDrop(container, draggingElement, placeholder) {
    if (!container || !draggingElement || !placeholder) return false;

    // Append element to container
    container.appendChild(draggingElement);

    // Hide placeholder appropriately based on type
    if (placeholder.classList.contains('pinned-placeholder-container')) {
        // For favorites area - use display none
        placeholder.style.display = 'none';
    } else if (placeholder.classList.contains('tab-placeholder')) {
        // For space containers - use hidden class
        placeholder.classList.add('hidden');
    }

    Logger.log('Handled empty container drop, hiding placeholder');
    return true;
}
