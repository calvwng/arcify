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
            dialog = document.createElement('dialog'); dialog.className = 'split-pin-recovery-dialog';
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
            const direct = review && result.candidates?.length === 1;
            for (const candidate of result.candidates || []) {
                if (direct) {
                    const text = document.createElement('p'); text.id = 'splitFocusPairDescription';
                    text.textContent = candidate.entries.map(t => `Tab ${t.tabId} · ${t.title || t.url} · ${t.url} · position ${t.index + 1}`).join(' + ');
                    dialog.append(text); confirm.setAttribute('aria-describedby',text.id); selected = candidate.candidateToken; confirm.disabled = false;
                    continue;
                }
                const label = document.createElement('label'), radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'splitFocusPair'; radio.value = candidate.candidateToken;
                radio.addEventListener('change',() => { selected = candidate.candidateToken; confirm.disabled = false; }); controls.push(radio);
                label.append(radio,document.createTextNode(candidate.entries.map(t => `Tab ${t.tabId} · ${t.title || t.url} · ${t.url} · position ${t.index + 1}`).join(' + '))); dialog.append(label);
            }
            confirm.addEventListener('click',() => { if (selected) void submit(review ? 'focusExisting' : 'attach',selected); }); dialog.append(confirm);
            if (review) {
                const fresh = document.createElement('button'); fresh.type = 'button'; fresh.dataset.action = 'openNewSplit'; fresh.textContent = 'Open new'; controls.push(fresh);
                fresh.addEventListener('click',() => void submit('openNew',result.openNewToken)); dialog.append(fresh);
            }
            if (result.unlinkToken) {
                const note = document.createElement('p'); note.textContent = 'Removing the link keeps existing panes. The next pin click will check for an existing pair before opening new tabs.'; dialog.append(note);
                const unlink = document.createElement('button'); unlink.type = 'button'; unlink.textContent = 'Remove link; keep panes'; controls.push(unlink);
                unlink.addEventListener('click',() => void submit('unlinkFocus',result.unlinkToken)); dialog.append(unlink);
            }
            const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel'; if (review) cancel.autofocus = true; cancel.addEventListener('click',close); dialog.append(cancel);
            dialog.addEventListener('cancel',e => { e.preventDefault(); close(); }); document.body.append(dialog); dialog.showModal();
        } catch (error) { if (ownsFeedback(openingScope)) showStatus(error.message); }
        finally { busy = false; }
    } };
}
