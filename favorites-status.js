// Keep a result until the user dismisses it or a newer operation reports one.
// Hover previews are temporary and never consume an undismissed warning.
export function createFavoritesStatus({ document, returnFocus }) {
    const notice = document.getElementById('favoritesDropNotice');
    const message = document.getElementById('favoritesDropStatus');
    const dismiss = document.getElementById('favoritesDropDismiss');
    let result = '', dismissible = true, preview = null, resultRevision = 0;
    function paint() {
        const text = preview || result;
        message.textContent = text;
        notice.hidden = !text;
        dismiss.hidden = !text || !!preview || !dismissible;
    }
    function dismissResult(event) {
        event.stopPropagation();
        if (dismiss.hidden || notice.hidden) return;
        const hadFocus = document.activeElement === dismiss;
        resultRevision++; result = ''; paint();
        if (hadFocus) returnFocus?.()?.focus();
    }
    dismiss.addEventListener('click', dismissResult);
    // A button drag or nested pointer action must not become a bookmark drag.
    dismiss.addEventListener('dragstart', event => { event.preventDefault(); event.stopPropagation(); });
    return {
        // Read-only ownership of the durable result. Hover previews do not
        // supersede it; dismissal and revision-scoped clear/replace do.
        get resultRevision() { return resultRevision; },
        show(text, { preview: isPreview = false, dismissible: canDismiss = true } = {}) {
            if (isPreview) preview = text || null;
            else { resultRevision++; result = text || ''; dismissible = canDismiss; preview = null; }
            paint();
            if (isPreview) return;
            const revision = resultRevision;
            const clear = () => {
                if (revision !== resultRevision) return false;
                const hadFocus = document.activeElement === dismiss;
                resultRevision++; result = ''; paint();
                if (hadFocus) returnFocus?.()?.focus();
                return true;
            };
            clear.replace = text => {
                if (revision !== resultRevision) return false;
                resultRevision++; result = text; dismissible = true; paint();
                return true;
            };
            return clear;
        },
        clearPreview() { preview = null; paint(); }
    };
}
