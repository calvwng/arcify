// Only report this extension's registered command assignments. Browser and
// operating-system interception can still prevent a reported key from firing.
export const ARCIFY_COMMANDS = Object.freeze([
    '_execute_action', 'quickPinToggle', 'NextTabInSpace', 'PrevTabInSpace',
    'goToSpace1', 'goToSpace2', 'goToSpace3', 'goToSpace4', 'goToSpace5', 'copyCurrentUrl'
]);

export function formatShortcutAssignments(commands) {
    if (!Array.isArray(commands)) throw new Error('Invalid command report');
    return new Map(ARCIFY_COMMANDS.map(name => {
        const matches = commands.filter(command => command?.name === name);
        if (matches.length !== 1 || typeof matches[0].shortcut !== 'string') return [name, 'Not reported'];
        return [name, matches[0].shortcut.trim() || 'Unassigned'];
    }));
}

export function mountShortcutReference(document, browserApi) {
    const details = document.getElementById('shortcutReference');
    const button = document.getElementById('shortcutReferenceRefresh');
    const status = document.getElementById('shortcutReferenceStatus');
    const list = document.getElementById('shortcutAssignments');
    if (!details || !button || !status || !list) return;
    const rows = new Map(ARCIFY_COMMANDS.map(name => [name, list.querySelector(`[data-arcify-command="${name}"]`)]));
    if ([...rows.values()].some(row => !row)) return;
    let generation = 0;
    const setAll = text => { for (const row of rows.values()) row.textContent = text; };
    async function refresh() {
        const current = ++generation;
        setAll('Reading…');
        status.textContent = 'Reading current browser assignments…';
        try {
            const commands = await browserApi.commands.getAll();
            const assignments = formatShortcutAssignments(commands);
            if (current !== generation) return;
            for (const [name, assignment] of assignments) rows.get(name).textContent = assignment;
            status.textContent = 'Assignments read from this browser.';
        } catch {
            if (current !== generation) return;
            setAll('Unavailable');
            status.textContent = 'Could not read assignments. Refresh to try again.';
        }
    }
    details.addEventListener('toggle', () => { if (details.hasAttribute('open')) void refresh(); });
    button.addEventListener('click', () => { void refresh(); });
    if (details.hasAttribute('open')) void refresh();
    return { refresh };
}

// A separate options module so reading shortcuts does not participate in
// settings restoration, form autosave, or archive preference writes.
if (typeof document !== 'undefined' && typeof chrome !== 'undefined') mountShortcutReference(document, chrome);
