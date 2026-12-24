// As with the existing Back to Pinned URL affordance, benign query/fragment
// updates do not make the tab "away". The separate saved-address command is limited to noncredentialed HTTP(S).
export function canUseSavedPinAddress(currentUrl, savedUrl) {
    const key = value => {
        if (typeof value !== 'string' || value.length > 16384 || /[\u0000-\u0020\u007f]/.test(value)) return null;
        try {
            const url = new URL(value);
            return /^https?:\/\//i.test(value) && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
                ? url.origin + url.pathname : null;
        } catch { return null; }
    };
    const current = key(currentUrl), saved = key(savedUrl);
    return Boolean(current && saved && current !== saved);
}
