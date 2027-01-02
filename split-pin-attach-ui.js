export function createSplitPinAttachUI({document,sendRequest,context,refresh,showStatus,getFeedbackScope}) {
    let dialog, busy = false;
    const closeDialog = () => { dialog?.close(); dialog?.remove(); dialog = null; };
    const close = () => { if (!busy) closeDialog(); };
    return { async open(bookmarkId, review = null) {
        if (dialog || busy) return;
        busy = true;
        const captured = review ? {...review.route} : {...context(),bookmarkId};
        const sameRoute = () => {
            const view = context();
            return ['windowId','spaceId','bookmarkFolderId'].every(k => view[k] === captured[k]);
        };
        const isCurrent = () => !review || review.current() && sameRoute();
        const ownsFeedback = scope => getFeedbackScope() === scope && sameRoute() && (!review || review.current());
        const openingScope = getFeedbackScope();
        const request = async (action,extra={}) => {
            const r = await sendRequest({type:'splitPinAction',action,...captured,...extra});
            if (!r?.success) throw new Error(r?.error || 'Not confirmed. Close and reopen to review.');
            return r;
        };
        try {
            const result = review ? review.result : await request('attachCandidates');
            if (!isCurrent()) return;
            dialog = document.createElement('dialog'); dialog.className = 'split-pin-recovery-dialog split-pin-attach-dialog';
            const title = document.createElement('h2'); title.textContent = review ? 'Open saved Split View' : 'Attach open Split View'; title.id = 'splitPinAttachTitle'; dialog.setAttribute('aria-labelledby',title.id); dialog.append(title);
            const help = document.createElement('p'); help.textContent = review ? 'A similar Split View may already be open. Focus an existing pair without moving its tabs from Today, or open two new tabs from the saved pin.' : 'Choose the exact current pair for focus only. This does not prove restored identity. Both panes stay in Today; saved reopening URLs stay unchanged. No tabs will open or move.'; help.id = 'splitPinAttachHelp'; dialog.setAttribute('aria-describedby',help.id); dialog.append(help);
            const status = document.createElement('p'); status.setAttribute('role','status'); dialog.append(status);
            let selected, submitted = false;
            if (review && result.unavailable) {
                const note = document.createElement('p');
                note.textContent = 'Some possible matches cannot be verified yet. Cancel and try again after the tabs settle, or explicitly open a new pair.';
                dialog.append(note);
            }
            const confirm = document.createElement('button'); confirm.type = 'button'; confirm.textContent = review ? 'Focus existing' : 'Link selected pair for focus'; confirm.disabled = true;
            const controls = [];
            const submit = async (action,token) => {
                if (busy || submitted) return; submitted = true; busy = true; controls.forEach(c => c.disabled = true); confirm.disabled = true;
                const feedbackScope = getFeedbackScope();
                const report = message => {
                    // Another sidebar result may now own the shared message
                    // and its Undo button, even on the very same Space.
                    if (ownsFeedback(feedbackScope)) showStatus(message);
                };
                let result;
                try {
                    if (!isCurrent()) throw new Error('The pin or Space changed. Cancel and reopen the saved pin.');
                    result = await request(action,{candidateToken:token,...(action === 'focusExisting' ? {deferFocusConfirmation:true} : {})});
                } catch (error) {
                    // The write might be uncertain. Keep the old dialog available
                    // for the error and Cancel, but never retry its submitted token.
                    status.textContent = error.message;
                    busy = false;
                    return;
                }

                // The request succeeded. Remove the dialog without releasing
                // the guard until the follow-up settles. A follow-up error must
                // not be written into the detached dialog or presented as a
                // failed mutation: in particular, another Open new can duplicate
                // the pair that was already requested.
                const message = action === 'attach'
                    ? 'Pair linked for focus only. Both panes remain in Today.'
                    : 'Link removed; panes kept. The next pin click will check for an existing pair.';
                try {
                    closeDialog();
                    if (review) { await review.done(result, () => ownsFeedback(feedbackScope)); return; }
                    await refresh();
                    report(message);
                } catch {
                    report(review
                        ? action === 'focusExisting'
                            ? 'The request to focus the existing pair was accepted, but the sidebar could not finish updating. Check which tab is focused before trying again. Nothing was retried.'
                            : 'The request to open a new pair was accepted, but the sidebar could not finish updating. Check the current tabs before opening another pair. Nothing was retried.'
                        : message + ' The sidebar could not refresh. Reopen it to check the result. Nothing was retried.');
                } finally { busy = false; }
            };
            const candidates = result.candidates || [];
            const direct = review && candidates.length === 1;
            // Keep every exact ID and position visible. Long title/address text can
            // fit one line in the compact card, with a separate keyboard-operable
            // disclosure for the complete values. Disclosure never selects a pair.
            const list = document.createElement(direct ? 'div' : 'fieldset');
            list.className = 'split-pin-choice-list';
            if (!direct && candidates.length) {
                const legend = document.createElement('legend'); legend.textContent = 'Choose an open pair'; list.append(legend);
            }
            if (candidates.length) dialog.append(list);
            for (const [index,candidate] of candidates.entries()) {
                const card = document.createElement('div'); card.className = 'split-pin-choice-card';
                const label = document.createElement(direct ? 'div' : 'label'); label.className = 'split-pin-choice-option';
                const summary = document.createElement('span'); summary.className = 'split-pin-choice-summary';
                const heading = document.createElement('strong'); heading.textContent = `Pair ${index + 1}`; summary.append(heading);
                const details = document.createElement('details'); details.className = 'split-pin-choice-details';
                const disclosure = document.createElement('summary'); disclosure.textContent = 'Full titles and URLs'; disclosure.setAttribute('aria-label', `Full titles and URLs for pair ${index + 1}`); details.append(disclosure);
                for (const t of candidate.entries) {
                    const row = document.createElement('span'); row.className = 'split-pin-choice-pane';
                    const identity = document.createElement('small'); identity.className = 'split-pin-choice-identity'; identity.textContent = `Tab ${t.tabId} · position ${t.index + 1}`;
                    const title = document.createElement('span'); title.className = 'split-pin-choice-title'; title.textContent = t.title || t.url; title.title = title.textContent;
                    row.append(identity,title);
                    if (t.title && t.title !== t.url) {
                        const url = document.createElement('small'); url.className = 'split-pin-choice-url'; url.textContent = t.url; url.title = t.url; row.append(url);
                    }
                    summary.append(row);
                    const full = document.createElement('p');
                    const fullIdentity = document.createElement('strong'); fullIdentity.textContent = identity.textContent;
                    const fullTitle = document.createElement('span'); fullTitle.textContent = title.textContent;
                    full.append(fullIdentity,fullTitle);
                    if (t.title && t.title !== t.url) {
                        const fullUrl = document.createElement('span'); fullUrl.textContent = t.url; full.append(fullUrl);
                    }
                    details.append(full);
                }
                if (direct) {
                    summary.id = 'splitFocusPairDescription';
                    confirm.setAttribute('aria-describedby',summary.id); selected = candidate.candidateToken; confirm.disabled = false;
                } else {
                    const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'splitFocusPair'; radio.value = candidate.candidateToken;
                    radio.addEventListener('change',() => { selected = candidate.candidateToken; confirm.disabled = false; }); controls.push(radio);
                    label.append(radio);
                }
                label.append(summary); card.append(label,details); list.append(card);
            }
            const actions = document.createElement('div'); actions.className = 'split-pin-choice-actions';
            confirm.addEventListener('click',() => { if (selected) void submit(review ? 'focusExisting' : 'attach',selected); }); actions.append(confirm);
            if (review) {
                const fresh = document.createElement('button'); fresh.type = 'button'; fresh.dataset.action = 'openNewSplit'; fresh.textContent = 'Open new'; controls.push(fresh);
                fresh.addEventListener('click',() => void submit('openNew',result.openNewToken)); actions.append(fresh);
            }
            if (result.unlinkToken) {
                const note = document.createElement('p'); note.textContent = 'Removing the link keeps existing panes. The next pin click will check for an existing pair before opening new tabs.'; dialog.append(note);
                const unlink = document.createElement('button'); unlink.type = 'button'; unlink.textContent = 'Remove link; keep panes'; controls.push(unlink);
                unlink.addEventListener('click',() => void submit('unlinkFocus',result.unlinkToken)); actions.append(unlink);
            }
            const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel'; if (review) cancel.autofocus = true; cancel.addEventListener('click',close); actions.append(cancel); dialog.append(actions);
            dialog.addEventListener('cancel',e => { e.preventDefault(); close(); }); document.body.append(dialog); dialog.showModal();
        } catch (error) { if (ownsFeedback(openingScope)) showStatus(error.message); }
        finally { busy = false; }
    } };
}
