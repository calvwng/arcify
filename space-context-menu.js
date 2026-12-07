import { createContextMenuSession } from './context-menu-session.js';
import { SPACE_ICONS, getSpaceIcon, isSpaceEmoji } from './space-icons.js';
import { SPACE_COLORS, normalizeCustomTint, normalizeSpaceColor } from './space-colors.js';
import { getDocumentSpaceTint } from './sidebar-theme.js';

export const spaceDeleteMessage = space => `Delete Space “${space.name}”? This deletes all saved bookmarks and folders in its backing bookmark subtree and closes its owned tabs across all windows. Shared saved Favorites survive. This cannot be undone in Arcify.`;

// Shared by header and switcher. Every operation carries the clicked stable ID;
// opening a menu or editor never selects a Space or changes its order.
export function createSpaceContextMenu({ document, roots, getSpace, update, newFolder, remove,
    confirm = message => globalThis.confirm(message), report = () => {}, isBusy = () => false, onOpen = () => {}, createCopyAction }) {
    let surface = null, origin = null, targetId = null, kind = null, menuSession = null;
    function restoreFocus() {
        const fallback = [...document.querySelectorAll('#spaceSwitcher button[data-space-id]')].find(button => button.dataset.spaceId === targetId);
        (origin?.isConnected ? origin : fallback)?.focus();
    }
    function close(restore = true) {
        menuSession?.close(); menuSession = null;
        surface?.remove(); surface = null; kind = null;
        if (restore) restoreFocus();
    }
    function current() {
        const space = getSpace(targetId);
        if (!space) throw new Error('This Space no longer exists.');
        return space;
    }
    function button(label, handler, parent, role) {
        const control = document.createElement('button');
        control.type = 'button'; control.textContent = label;
        if (role) control.setAttribute('role', role);
        control.addEventListener('click', handler); parent.appendChild(control);
        return control;
    }
    function dialog(title) {
        close(false); kind = 'dialog';
        surface = document.createElement('div'); surface.className = 'space-editor-backdrop';
        const panel = document.createElement('div'); panel.className = 'space-editor';
        panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
        panel.setAttribute('aria-labelledby', 'spaceEditorTitle');
        const heading = document.createElement('h2'); heading.id = 'spaceEditorTitle'; heading.textContent = title;
        panel.appendChild(heading); surface.appendChild(panel); document.body.appendChild(surface);
        const status = document.createElement('p'); status.className = 'space-editor-status'; status.setAttribute('role', 'alert');
        panel.appendChild(status);
        const localSurface = surface;
        let saving = false;
        async function commit(action) {
            if (saving) return;
            saving = true; status.textContent = '';
            panel.setAttribute('aria-busy', 'true');
            const previousFocus = document.activeElement;
            const controls = [...panel.querySelectorAll('button, input')]; controls.forEach(control => control.disabled = true);
            try {
                current(); await action(targetId);
                if (surface === localSurface) close();
            } catch (error) {
                if (surface === localSurface) status.textContent = error.message;
                else report(error.message);
            } finally {
                saving = false; panel.removeAttribute('aria-busy'); controls.forEach(control => control.disabled = false);
                // Disabling a focused control can move native browser focus to body.
                if (surface === localSurface && !panel.contains(document.activeElement)) {
                    (controls.includes(previousFocus) ? previousFocus : controls[0])?.focus();
                }
            }
        }
        return { panel, status, commit };
    }
    function nameEditor(folder = false) {
        const space = current();
        const { panel, status, commit } = dialog(folder ? `New Folder in ${space.name}` : `Rename ${space.name}`);
        const form = document.createElement('form');
        const label = document.createElement('label'); label.textContent = folder ? 'Folder name' : 'Space name';
        const input = document.createElement('input'); input.type = 'text'; input.required = true; input.maxLength = 256;
        input.value = folder ? 'Untitled' : space.name;
        label.appendChild(input); form.appendChild(label); panel.insertBefore(form, status);
        const save = button(folder ? 'Create Folder' : 'Save', () => {}, form); save.type = 'submit';
        button('Cancel', () => close(), form);
        form.addEventListener('submit', event => {
            event.preventDefault();
            const name = input.value.trim();
            if (!name || name.length > 256) { status.textContent = 'Enter a name between 1 and 256 characters.'; input.focus(); return; }
            void commit(id => folder ? newFolder(id, name) : update(id, { name }));
        });
        input.focus(); input.select?.();
    }
    function picker(icon = false) {
        const space = current();
        const { panel, status, commit } = dialog(`${icon ? 'Change Space Icon' : 'Theme Color'}: ${space.name}`);
        const grid = document.createElement('div'); grid.className = 'space-choice-grid';
        grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', icon ? 'Space icons' : 'Space colors');
        panel.insertBefore(grid, status);
        const choices = icon ? [{ id: null, label: 'No icon', glyph: '∅' }, ...SPACE_ICONS]
            : SPACE_COLORS.map(id => ({ id, label: id[0].toUpperCase() + id.slice(1), glyph: '●' }));
        for (const choice of choices) {
            const selected = icon ? (getSpaceIcon(space.icon)?.id || null) === choice.id : !normalizeCustomTint(space.customTint) && space.color === choice.id;
            const control = button(`${choice.glyph} ${choice.label}`, () => void commit(id => update(id,
                icon ? { icon: choice.id } : { color: choice.id, customTint: null })), grid);
            control.dataset.choice = choice.id || 'none'; control.setAttribute('aria-pressed', String(selected));
            if (!icon) control.style.setProperty('--choice-color', `var(--chrome-${choice.id}-color)`);
        }
        let emojiInput;
        if (!icon) {
            const form = document.createElement('form'); form.className = 'space-tint-form';
            const pickerLabel = document.createElement('label'); pickerLabel.textContent = 'Custom tint';
            const colorInput = document.createElement('input'); colorInput.type = 'color';
            colorInput.value = getDocumentSpaceTint(document, space);
            colorInput.setAttribute('aria-label', 'Pick a custom Space tint');
            pickerLabel.appendChild(colorInput); form.appendChild(pickerLabel);
            const hexLabel = document.createElement('label'); hexLabel.textContent = 'Hex color';
            const hexInput = document.createElement('input'); hexInput.type = 'text'; hexInput.value = colorInput.value;
            hexInput.autocomplete = 'off'; hexInput.spellcheck = false;
            hexInput.setAttribute('aria-describedby', 'spaceTintHint');
            hexLabel.appendChild(hexInput); form.appendChild(hexLabel);
            const hint = document.createElement('p'); hint.id = 'spaceTintHint'; hint.className = 'space-tint-hint';
            hint.textContent = 'Use # plus six hex digits. The tint adapts to Light or Dark appearance. Chrome tab groups keep the named preset color.';
            form.appendChild(hint);
            colorInput.addEventListener('input', () => {
                hexInput.value = colorInput.value; hexInput.removeAttribute('aria-invalid'); status.textContent = '';
            });
            hexInput.addEventListener('input', () => {
                const tint = normalizeCustomTint(hexInput.value.trim());
                if (tint) colorInput.value = tint;
                hexInput.removeAttribute('aria-invalid'); status.textContent = '';
            });
            const save = button('Save custom tint', () => {}, form); save.type = 'submit';
            form.addEventListener('submit', event => {
                event.preventDefault();
                const customTint = normalizeCustomTint(hexInput.value.trim());
                if (!customTint) {
                    hexInput.setAttribute('aria-invalid', 'true');
                    status.textContent = 'Enter a six-digit hex color, such as #8bb3f3.'; hexInput.focus(); return;
                }
                void commit(id => update(id, { customTint }));
            });
            if (normalizeCustomTint(space.customTint)) button(`Reset to ${normalizeSpaceColor(space.color)} preset`,
                () => void commit(id => update(id, { customTint: null })), form);
            panel.insertBefore(form, grid);
        }
        if (icon) {
            const form = document.createElement('form'); form.className = 'space-emoji-form';
            const label = document.createElement('label'); label.textContent = 'Emoji';
            const input = document.createElement('input'); emojiInput = input;
            input.type = 'text'; input.value = getSpaceIcon(space.icon)?.glyph || '';
            input.autocomplete = 'off'; input.spellcheck = false;
            input.setAttribute('aria-describedby', 'spaceEmojiHint');
            // No maxlength, slicing, or input-event rewriting: IME, paste, ZWJ,
            // flags and modifiers must reach validation as complete graphemes.
            label.appendChild(input); form.appendChild(label);
            const hint = document.createElement('p'); hint.id = 'spaceEmojiHint'; hint.className = 'space-emoji-hint';
            hint.textContent = 'Type or paste one emoji using your device’s emoji keyboard. Leave empty to remove the icon.';
            form.appendChild(hint);
            const save = button('Save emoji', () => {}, form); save.type = 'submit';
            let composing = false, compositionKey = false, compositionJustEnded = false;
            input.addEventListener('compositionstart', () => { composing = true; });
            input.addEventListener('compositionend', () => {
                composing = false;
                // Some IMEs end composition before dispatching Enter's submit.
                // Suppress only that event turn, without consuming candidate keys.
                compositionJustEnded = true;
                setTimeout(() => { compositionJustEnded = false; compositionKey = false; }, 0);
            });
            input.addEventListener('keydown', event => {
                compositionKey = composing || compositionJustEnded || event.isComposing || event.keyCode === 229;
                if (compositionKey) event.stopPropagation();
            });
            input.addEventListener('keyup', () => { compositionKey = false; });
            input.addEventListener('input', () => { input.removeAttribute('aria-invalid'); status.textContent = ''; });
            form.addEventListener('submit', event => {
                event.preventDefault();
                if (composing || compositionKey || compositionJustEnded) return;
                const value = input.value.trim();
                if (value && !isSpaceEmoji(value)) {
                    input.setAttribute('aria-invalid', 'true');
                    status.textContent = 'Enter one complete emoji, or leave this field empty to remove the icon.';
                    input.focus(); return;
                }
                void commit(id => update(id, { icon: value || null }));
            });
            panel.insertBefore(form, grid);
        }
        button('Cancel', () => close(), panel);
        (grid.querySelector('[aria-pressed="true"]') || emojiInput || grid.firstElementChild).focus();
    }
    async function deleteTarget() {
        const space = current(), id = targetId;
        close();
        if (confirm(spaceDeleteMessage(space))) await remove(id);
    }
    function open(event, spaceId, trigger) {
        if (isBusy() || !getSpace(spaceId)) return;
        event.preventDefault(); event.stopPropagation();
        onOpen();
        close(false); targetId = spaceId; origin = trigger; kind = 'menu';
        surface = document.createElement('div'); surface.className = 'space-context-menu';
        surface.setAttribute('role', 'menu'); surface.setAttribute('aria-label', `Space options: ${current().name}`);
        const actions = [
            ['Change Space Icon', () => picker(true)], ['Rename', () => nameEditor()],
            ['Theme Color', () => picker()], ['New Folder', () => nameEditor(true)], ['Delete', deleteTarget]
        ];
        for (const [label, action] of actions) button(label, () => {
            try { current(); Promise.resolve(action()).catch(error => { close(); report(error.message); }); }
            catch (error) { close(); report(error.message); }
        }, surface, 'menuitem');
        const localSurface = surface;
        // This read-only clipboard action carries its own immutable clicked
        // identity, not the controller's later mutable target or another menu.
        const chip = trigger?.matches('#spaceSwitcher button[data-space-id]');
        const originCurrent = () => !!trigger?.isConnected && (chip
            ? trigger.dataset.spaceId === spaceId && [...document.querySelectorAll('#spaceSwitcher button[data-space-id]')].filter(row => row.dataset.spaceId === spaceId).length === 1
            : trigger.closest('.space[data-space-id]')?.dataset.spaceId === spaceId && [...document.querySelectorAll('.space[data-space-id]')].filter(row => row.dataset.spaceId === spaceId).length === 1);
        let copyControl;
        const menuOwned = () => surface === localSurface && !!menuSession?.active && localSurface.isConnected
            && origin === trigger && targetId === spaceId;
        const commandCurrent = () => menuOwned() && !!copyControl?.isConnected && localSurface.contains(copyControl) && originCurrent()
            && localSurface.contains(document.activeElement);
        const copyAction = event.isTrusted === true && originCurrent() ? createCopyAction?.(spaceId, commandCurrent) : null;
        if (copyAction) {
            let running = false;
            const control = button('Copy saved Space as Markdown', async event => {
                if (event.isTrusted !== true || running || !commandCurrent() || isBusy()) return;
                running = true;
                // Keep the menu's focus while the exact-copy command checks
                // readiness. Restoring the editable header first would start a
                // new editor session. A dismissal invalidates pending reads.
                try { await copyAction(); }
                finally {
                    // Never retire a newer menu or move focus after dismissal.
                    if (menuOwned()) close(commandCurrent());
                }
            }, localSurface, 'menuitem');
            copyControl = control;
            control.dataset.action = 'copySavedSpaceMarkdown';
            localSurface.insertBefore(control, localSurface.lastElementChild.previousElementSibling);
        }
        menuSession = createContextMenuSession(document, { onEscape: restoreFocus });
        menuSession.onClose(() => { if (surface === localSurface) { surface = null; kind = null; } });
        if (!menuSession.attach(localSurface)) return;
        const rect = trigger.getBoundingClientRect(), size = surface.getBoundingClientRect();
        const view = document.defaultView;
        const x = event.type === 'keydown' ? rect.left : event.clientX;
        const y = event.type === 'keydown' ? rect.bottom : event.clientY;
        surface.style.left = `${Math.max(8, Math.min(x || 0, view.innerWidth - size.width - 8))}px`;
        surface.style.top = `${Math.max(8, Math.min(y || 0, view.innerHeight - size.height - 8))}px`;
        surface.firstElementChild.focus();
    }
    function trigger(event) {
        const chip = event.target.closest?.('#spaceSwitcher button[data-space-id]');
        const header = event.target.closest?.('.space-header');
        const owner = chip || header?.closest('.space[data-space-id]');
        if (!owner) return;
        open(event, owner.dataset.spaceId, chip || header.querySelector('.space-name'));
    }
    for (const root of roots) {
        root.addEventListener('contextmenu', trigger);
        root.addEventListener('keydown', event => {
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) trigger(event);
        });
    }
    document.addEventListener('pointerdown', event => {
        if (!surface || surface.contains(event.target)) return;
        if (kind === 'menu') close(false);
    }, true);
    document.addEventListener('contextmenu', event => { if (surface && !surface.contains(event.target)) close(false); }, true);
    document.addEventListener('keydown', event => {
        if (!surface) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
        const controls = [...surface.querySelectorAll('button:not([disabled]), input:not([disabled])')];
        const index = controls.indexOf(document.activeElement);
        if (kind === 'menu' && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) % controls.length;
            controls[next]?.focus();
        } else if (event.key === 'Tab') {
            if (kind === 'menu') close(false);
            else if (!controls.length || index < 0 || (event.shiftKey && index <= 0) || (!event.shiftKey && index === controls.length - 1)) {
                event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
            }
        }
    });
    document.defaultView.addEventListener('resize', () => { if (kind === 'menu') close(false); });
    return { open, close };
}
