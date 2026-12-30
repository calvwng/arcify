import { mountStartupPromptDiagnostic } from './startup-prompt-diagnostic-ui.js';
import { normalizeColorOverrides, DEFAULT_SPACE_COLORS } from './space-colors.js';
import { mountGroupProjectionStatus } from './group-projection-status-ui.js';
import { mountGroupSyncPreference } from './group-sync-options.js';
import { mountRecoveryVisibility } from './recovery-visibility-ui.js';
import { mountFavoriteRestartDiagnostics } from './favorite-restart-diagnostics-ui.js';
import { mountSavedLinksInventory } from './saved-links-inventory.js';
import { setSpaceColorOverrides } from './sidebar-theme.js';
import './spotlight-bridge-options.js';
import './sidebar-appearance-options.js';
/**
 * Options - Extension settings and preferences UI
 * 
 * Purpose: Provides user interface for configuring extension behavior and preferences
 * Key Functions: Auto-archive settings, default space configuration, extension preferences management
 * Architecture: Options page that syncs with chrome.storage for persistent settings
 * 
 * Critical Notes:
 * - Settings are synced across devices via chrome.storage.sync
 * - Auto-archive timing affects background script alarm configuration
 * - Archive settings are observed by the background storage-change listener
 * - Provides real-time feedback for setting changes
 */

import { Utils } from './utils.js';
import { LocalStorage } from './localstorage.js';
import { Logger } from './logger.js';

// Default color values (must be 6-digit hex for color picker compatibility)
const DEFAULT_COLORS = DEFAULT_SPACE_COLORS;

const COLOR_NAMES = Object.keys(DEFAULT_COLORS);

// Helper to get color picker element ID from color name
function getColorPickerId(colorName) {
  return `color${colorName.charAt(0).toUpperCase() + colorName.slice(1)}`;
}

// Helper to safely get checkbox value with default
function getCheckboxValue(element, defaultValue) {
  return element ? element.checked : defaultValue;
}

// Helper to safely set checkbox value with default
function setCheckboxValue(element, value, defaultValue) {
  if (element) {
    element.checked = value !== undefined ? value : defaultValue;
  }
}

// Helper to add event listener if element exists
function addListenerIfExists(elementId, event, handler) {
  const element = document.getElementById(elementId);
  if (element) {
    element.addEventListener(event, handler);
  }
  return element;
}

function updateAutoArchiveIdleMinutesVisibility(forceEnabled) {
  const container = document.getElementById('autoArchiveIdleMinutesContainer');
  const checkbox = document.getElementById('autoArchiveEnabled');
  const input = document.getElementById('autoArchiveIdleMinutes');
  if (!container || !checkbox || !input) return;

  const isEnabled = forceEnabled !== undefined ? Boolean(forceEnabled) : Boolean(checkbox.checked);
  container.style.display = isEnabled ? '' : 'none';
  input.disabled = !isEnabled;
}

// Function to apply color overrides to CSS variables
function applyColorOverrides(colorOverrides) {
  setSpaceColorOverrides(document, colorOverrides);
}

// Function to save options to chrome.storage
async function saveOptions() {
  const defaultSpaceNameSelect = document.getElementById('defaultSpaceName');

  // Collect color overrides (only non-default values)
  const colorOverrides = {};
  COLOR_NAMES.forEach(colorName => {
    const colorPicker = document.getElementById(getColorPickerId(colorName));
    if (colorPicker && colorPicker.value !== DEFAULT_COLORS[colorName]) {
      colorOverrides[colorName] = colorPicker.value;
    }
  });

  const settings = {
    defaultSpaceName: defaultSpaceNameSelect?.value || 'Home',
    startupLauncherEnabled: getCheckboxValue(document.getElementById('startupLauncherEnabled'), false),
    startupPromptEnabled: getCheckboxValue(document.getElementById('startupPromptEnabled'), false),
    showAllOpenTabsInCollapsedFolders: getCheckboxValue(document.getElementById('showAllOpenTabsInCollapsedFolders'), false),
    colorOverrides: Object.keys(colorOverrides).length > 0 ? colorOverrides : null,
    debugLoggingEnabled: getCheckboxValue(document.getElementById('debugLoggingEnabled'), false)
  };

  try {
    // Preserve the existing Today representation initialization. The legacy
    // form no longer owns either saved ordering or prospective placement.
    await Utils.getTodayOrderInverted();
    await chrome.storage.sync.set(settings);
    Logger.log('Settings saved:', settings);

    applyColorOverrides(settings.colorOverrides);
    showToast();
  } catch (error) {
    Logger.error('Error saving settings:', error);
    showToast('Could not save settings. Please try again.');
  }
}

// chrome.storage.onChanged already reconfigures the alarm for these keys.
async function saveArchivePreference(patch) {
  try {
    await chrome.storage.sync.set(patch);
    showToast();
  } catch (error) {
    Logger.error('Could not confirm archive setting:', error);
    showToast('Could not confirm the archive setting. Reload Settings to check.');
  }
}

// These choices affect future Favorite instances, saved display order or
// future Today insertion. An unrelated stale form owns none of them.
async function saveProspectivePreference(key, enabled) {
  if (typeof enabled !== 'boolean' || !['ordinaryFavoriteTabs', 'invertTabOrder', 'todayNewTabsAtTop'].includes(key)) return;
  try {
    // Preserve the existing explicit saved-order setter's representation
    // guard. It freezes the old Today orientation before the new saved flag.
    if (key === 'invertTabOrder') await Utils.setInvertTabOrder(enabled);
    else await chrome.storage.sync.set({ [key]: enabled });
    showToast();
  } catch (error) {
    Logger.error('Could not confirm prospective setting:', error);
    showToast('Could not confirm the setting. Reload Settings to check.');
  }
}

// Function to show toast notification
let toastTimeout;
function showToast(message = 'Settings saved') {
  const toast = document.getElementById('saveToast');
  if (!toast) return;

  toast.querySelector('.toast-message').textContent = message;
  clearTimeout(toastTimeout);
  toast.classList.add('show');

  // Remove show class after 2 seconds
  toastTimeout = setTimeout(() => {
    toast.classList.remove('show');
  }, 2000);
}

// Function to restore options from chrome.storage
async function restoreOptions() {
  await Utils.getTodayOrderInverted();
  const settings = await Utils.getSettings();

  await populateSpacesDropdown(settings.defaultSpaceName);

  // Restore checkbox values
  setCheckboxValue(document.getElementById('startupLauncherEnabled'), settings.startupLauncherEnabled, false);
  setCheckboxValue(document.getElementById('startupPromptEnabled'), settings.startupPromptEnabled, false);
  setCheckboxValue(document.getElementById('autoArchiveEnabled'), settings.autoArchiveEnabled, false);
  setCheckboxValue(document.getElementById('ordinaryFavoriteTabs'), settings.ordinaryFavoriteTabs, false);
  setCheckboxValue(document.getElementById('invertTabOrder'), settings.invertTabOrder, true);
  setCheckboxValue(document.getElementById('todayNewTabsAtTop'), settings.todayNewTabsAtTop, true);
  setCheckboxValue(document.getElementById('showAllOpenTabsInCollapsedFolders'), settings.showAllOpenTabsInCollapsedFolders, false);
  setCheckboxValue(document.getElementById('debugLoggingEnabled'), settings.debugLoggingEnabled, false);

  // Restore number input
  const autoArchiveIdleMinutesInput = document.getElementById('autoArchiveIdleMinutes');
  if (autoArchiveIdleMinutesInput) {
    autoArchiveIdleMinutesInput.value = settings.autoArchiveIdleMinutes;
  }
  updateAutoArchiveIdleMinutesVisibility(settings.autoArchiveEnabled);

  // Restore color overrides
  const colorOverrides = normalizeColorOverrides(settings.colorOverrides);
  COLOR_NAMES.forEach(colorName => {
    const colorPicker = document.getElementById(getColorPickerId(colorName));
    if (colorPicker) {
      colorPicker.value = colorOverrides[colorName] || DEFAULT_COLORS[colorName];
    }
  });

  applyColorOverrides(colorOverrides);
}

// Function to populate the spaces dropdown
async function populateSpacesDropdown(selectedSpaceName) {
  const defaultSpaceNameSelect = document.getElementById('defaultSpaceName');

  try {
    // Get space names using the LocalStorage utility function
    const spaceNames = await LocalStorage.getSpaceNames();

    // Clear existing options
    defaultSpaceNameSelect.innerHTML = '';

    // Add space options
    spaceNames.forEach(spaceName => {
      const option = document.createElement('option');
      option.value = spaceName;
      option.textContent = spaceName;
      defaultSpaceNameSelect.appendChild(option);
    });

    // Only add default "Home" option if no spaces were found
    if (spaceNames.length === 0) {
      const defaultOption = document.createElement('option');
      defaultOption.value = 'Home';
      defaultOption.textContent = 'Home';
      defaultSpaceNameSelect.appendChild(defaultOption);
    }

    // Set the selected value
    defaultSpaceNameSelect.value = spaceNames.includes(selectedSpaceName) ? selectedSpaceName : (spaceNames[0] || 'Home');

  } catch (error) {
    Logger.error('Error loading spaces:', error);
    // Fallback to default option if there's an error
    defaultSpaceNameSelect.innerHTML = '<option value="Home">Home</option>';
    defaultSpaceNameSelect.value = 'Home';
  }
}

// Function to setup advanced options toggle
function setupAdvancedOptions() {
  const toggle = document.getElementById('advancedOptionsToggle');
  const content = document.getElementById('advancedOptionsContent');

  if (toggle && content) {
    toggle.addEventListener('click', () => {
      const isExpanded = content.style.display !== 'none';
      content.style.display = isExpanded ? 'none' : 'block';
      toggle.classList.toggle('expanded', !isExpanded);
      toggle.setAttribute('aria-expanded', String(!isExpanded));
    });
  }

  // Setup color reset buttons
  document.querySelectorAll('.color-reset-btn').forEach(button => {
    button.addEventListener('click', () => {
      const colorName = button.dataset.color;
      const colorPicker = document.getElementById(getColorPickerId(colorName));
      if (colorPicker && DEFAULT_COLORS[colorName]) {
        colorPicker.value = DEFAULT_COLORS[colorName];
        saveOptions();
      }
    });
  });
}

// Debounce function to avoid excessive saves for color pickers
let saveTimeout;
function debouncedSave() {
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => {
    saveOptions();
  }, 500); // Wait 500ms after last change before saving
}

// Function to setup auto-save listeners
function setupAutoSave() {
  // Auto-save for dropdown
  addListenerIfExists('defaultSpaceName', 'change', saveOptions);

  // Auto-save for checkboxes (most just save immediately)
  const checkboxIds = ['startupLauncherEnabled', 'startupPromptEnabled', 'showAllOpenTabsInCollapsedFolders', 'debugLoggingEnabled'];
  checkboxIds.forEach(id => addListenerIfExists(id, 'change', saveOptions));

  // Each explicit preference change captures only its own boolean.
  for (const key of ['ordinaryFavoriteTabs', 'invertTabOrder', 'todayNewTabsAtTop']) {
    const control = addListenerIfExists(key, 'change', () => saveProspectivePreference(key, control.checked));
  }

  // Arcify may also be edited from the sidebar or another Options page.
  // Only an explicit edit owns its archive key. Don't replay either value
  // from this potentially stale form or re-arm the alarm for an unrelated edit.
  const autoArchiveCheckbox = addListenerIfExists('autoArchiveEnabled', 'change', () => {
    const enabled = autoArchiveCheckbox.checked;
    updateAutoArchiveIdleMinutesVisibility(enabled);
    return saveArchivePreference({ autoArchiveEnabled: enabled });
  });

  const interval = addListenerIfExists('autoArchiveIdleMinutes', 'change', () => {
    if (interval.disabled || !interval.reportValidity()) return;
    const minutes = Number(interval.value);
    if (!/^\d+$/.test(interval.value) || !Number.isSafeInteger(minutes) || minutes < 1) {
      showToast('Enter a whole number of minutes. The interval was not saved.');
      return;
    }
    return saveArchivePreference({ autoArchiveIdleMinutes: minutes });
  });

  // Auto-save for color pickers (with debounce)
  COLOR_NAMES.forEach(colorName => {
    addListenerIfExists(getColorPickerId(colorName), 'input', debouncedSave);
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  mountStartupPromptDiagnostic(document, chrome);
  mountRecoveryVisibility(document, chrome);
  mountGroupProjectionStatus(document, chrome);
  mountFavoriteRestartDiagnostics(document, chrome);
  mountSavedLinksInventory(document, chrome);
  setupAdvancedOptions();
  try {
    // Group sync owns only its explicit change and observes shared settings
    // independently of the potentially stale legacy form below.
    mountGroupSyncPreference(document, chrome, { notify(kind, error) {
      if (kind === 'saved') showToast();
      else if (kind === 'changed-elsewhere') showToast('Tab group sync changed elsewhere. The current setting is shown.');
      else {
        Logger.error('Could not confirm tab group sync:', error);
        showToast(kind === 'load-error' ? 'Tab group sync could not load. Reload Settings.' :
          'Could not confirm tab group sync. Reload Settings to check.');
      }
    } });
    await restoreOptions();
    setupAutoSave();
  } catch (error) {
    Logger.error('Could not load settings:', error);
    showToast('Settings could not load. Reload this page before making changes.');
  }
});
