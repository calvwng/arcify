export class RefreshCoordinator {
    constructor({ readSpaces, adoptSpaces, render, isBusy = () => false, onError = () => {}, delay = 100, maxRetries = 3,
        schedule = (callback, timeout) => globalThis.setTimeout(callback, timeout),
        cancel = timer => globalThis.clearTimeout(timer), now = () => performance.now() }) {
        this.readSpaces = readSpaces;
        this.adoptSpaces = adoptSpaces;
        this.render = render;
        this.isBusy = isBusy;
        this.onError = onError;
        this.delay = delay;
        this.maxRetries = maxRetries;
        this.scheduleFn = schedule;
        this.cancelFn = cancel;
        this.now = now;
        this.promptPending = false;
        this.promptTimer = false;
        this.nextPromptAt = -Infinity;
        this.scheduleToken = 0;
        this.destroyed = false;
        this.bookmarkGeneration = 0;
        this.handledBookmarkGeneration = 0;
        this.spacesGeneration = 0;
        this.handledSpacesGeneration = 0;
        this.activeViewGeneration = 0;
        this.handledActiveViewGeneration = 0;
        this.renderDirty = false;
        this.running = false;
        this.timer = null;
        this.retryCount = 0;
    }

    invalidateBookmarks() {
        this.bookmarkGeneration++;
        this.retryCount = 0;
        this.schedule();
    }

    // A visible saved source row was removed. Expedite only the ordinary
    // authoritative repaint; share the existing prompt cooldown and busy fence.
    invalidateBookmarksPromptly() {
        if (this.destroyed) return;
        // A new pin can arrive during an outstanding failure retry. Keep its
        // dirty generation, but never replace that scheduled retry with a
        // prompt or replenish the retry budget while recovery is in flight.
        if (this.retryCount > 0) {
            if (this.timer !== null || this.running) {
                this.bookmarkGeneration++;
                return;
            }
            this.invalidateBookmarks(); // Exhausted recovery: normal new work.
            return;
        }
        this.promptPending = true;
        this.invalidateBookmarks();
    }

    invalidateSpaces() {
        this.spacesGeneration++;
        this.retryCount = 0;
        this.schedule();
    }

    // Preserve deferred repaint work even when the model was already adopted.
    // Fence any in-flight read/render without treating this as navigation.
    invalidateRender() {
        this.renderDirty = true;
        this.invalidateSpaces();
    }

    invalidateActiveView() {
        this.activeViewGeneration++;
        this.retryCount = 0;
        this.schedule();
    }

    get spacesDirty() {
        return this.spacesGeneration > this.handledSpacesGeneration;
    }

    hasWork() {
        return this.renderDirty || this.spacesDirty || this.bookmarkGeneration > this.handledBookmarkGeneration ||
            this.activeViewGeneration > this.handledActiveViewGeneration;
    }

    // A discarded display can retry promptly once per normal debounce interval.
    // Keep that wake fixed: later invalidations coalesce rather than postpone it.
    retrySupersededRender() {
        if (this.destroyed) return;
        this.promptPending = true;
        this.schedule();
    }

    schedule(delay = this.delay) {
        if (this.destroyed || this.timer !== null && this.promptTimer) return;
        if (this.timer !== null) this.cancelFn(this.timer);
        const token = ++this.scheduleToken;
        this.promptTimer = this.promptPending;
        const wait = this.promptPending ? Math.max(0, this.nextPromptAt - this.now()) : delay;
        this.timer = this.scheduleFn(() => {
            if (this.destroyed || token !== this.scheduleToken) return;
            this.timer = null;
            this.promptTimer = false;
            // A wake consumed during another drain or an editor stays pending
            // until the existing completion/idle hook can safely retry it.
            if (this.promptPending && !this.running && !this.isBusy()) {
                this.promptPending = false;
                this.nextPromptAt = this.now() + Math.max(1, this.delay);
            }
            return this.drain().catch(this.onError);
        }, wait);
    }

    destroy() {
        this.destroyed = true;
        this.scheduleToken++;
        if (this.timer !== null) this.cancelFn(this.timer);
        this.timer = null;
        this.promptTimer = this.promptPending = false;
    }

    retry() {
        this.retryCount = 0;
        this.schedule();
    }

    async drain() {
        if (this.destroyed || this.running) return;
        if (!this.hasWork()) return;
        if (this.isBusy()) return;

        this.running = true;
        const generation = this.bookmarkGeneration;
        const spacesGeneration = this.spacesGeneration;
        const activeViewGeneration = this.activeViewGeneration;
        // A render must not commit or acknowledge work superseded while it awaited
        // storage, bookmark trees, or tabs. Busy work is resumed by its idle hook.
        const isCurrent = () => !this.destroyed && !this.isBusy() && generation === this.bookmarkGeneration &&
            spacesGeneration === this.spacesGeneration && activeViewGeneration === this.activeViewGeneration;
        let failed = false;
        try {
            const next = await this.readSpaces();
            if (!isCurrent()) return;
            const adoption = await this.adoptSpaces(next);
            if (adoption?.completed === false) return;
            this.renderDirty ||= Boolean(typeof adoption === 'object' ? adoption.needsRender : adoption);
            if (!isCurrent()) return;
            if (this.renderDirty || generation > this.handledBookmarkGeneration ||
                activeViewGeneration > this.handledActiveViewGeneration) {
                const renderCompleted = await this.render({ isCurrent,
                    activeViewChanged: activeViewGeneration > this.handledActiveViewGeneration });
                if (renderCompleted === false || !isCurrent()) return;
            }
            this.renderDirty = false;
            this.handledSpacesGeneration = spacesGeneration;
            this.handledBookmarkGeneration = generation;
            this.handledActiveViewGeneration = activeViewGeneration;
            this.retryCount = 0;
        } catch (error) {
            failed = true;
            // A prompt display retry must never bypass failure backoff.
            this.promptPending = this.promptTimer = false;
            if (this.timer !== null) this.cancelFn(this.timer);
            this.timer = null;
            this.scheduleToken++;
            this.onError(error);
            if (this.retryCount < this.maxRetries) {
                const retryDelay = this.delay * (2 ** this.retryCount);
                this.retryCount++;
                this.schedule(retryDelay);
            }
        } finally {
            this.running = false;
            // Include early exits: a queued wake may already have fired during the
            // previous drain and found it running. Never lose that newer work.
            if (!failed && !this.isBusy() && this.hasWork()) this.schedule();
        }
    }
}
