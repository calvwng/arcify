import { createServer } from 'node:http';
import { launchBrowserWithExtension, createSpace } from './helpers/extension-helper.js';

describe('Exact archive retention across Spaces in a packaged browser', () => {
    let server, browser, url;
    beforeAll(async () => {
        server = createServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<title>Identical archived site</title>');
        });
        await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${server.address().port}/same`;
    });
    afterEach(async () => { await browser?.close(); browser = null; });
    afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

    test('archiving two live tabs with one URL keeps two exact destinations; reopening one leaves its twin intact', async () => {
        const launch = await launchBrowserWithExtension(); browser = launch.browser;
        const page = await createSpace(browser, launch.extensionId, 'Other archive destination');
        await page.waitForFunction(() => !document.querySelector('#addSpaceInputContainer')?.classList.contains('visible'));
        await page.bringToFront();
        const fixture = await page.evaluate(async url => {
            const { success, spaces } = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'get' });
            const { windowId } = await chrome.tabs.getCurrent();
            if (!success || spaces.length !== 2) throw Error('Expected exactly two real Spaces.');
            const targets = [];
            for (const { id: spaceId, bookmarkFolderId } of spaces) {
                const { id: tabId } = await chrome.tabs.create({ windowId, url, active: false });
                targets.push({ tabId, spaceId, bookmarkFolderId, windowId, url });
            }
            return { targets, windowId };
        }, url);
        await page.waitForFunction(async targets => (await Promise.all(targets.map(async ({ tabId, url }) => {
            const tab = await chrome.tabs.get(tabId);
            return !tab.active && !tab.pinned && tab.url === url && !tab.pendingUrl && tab.status === 'complete' && tab.title === 'Identical archived site';
        }))).every(Boolean), { polling: 100 }, fixture.targets);
        // Assign synthetic test tabs through the ordinary owner. No archive
        // records, Space storage, native tab observations or restore IDs are seeded.
        await page.evaluate(async targets => {
            for (const { tabId, spaceId, windowId } of targets) {
                const response = await chrome.runtime.sendMessage({ type: 'spaceStore', action: 'assign', tabId, spaceId, windowId, pinned: false });
                if (!response?.success) throw Error(response?.error || 'Fixture assignment failed');
            }
        }, fixture.targets);
        await page.waitForFunction(async targets => {
            const { spaces = [], archivedTabs = [] } = await chrome.storage.local.get(['spaces', 'archivedTabs']);
            return archivedTabs.length === 0 && targets.every(({ tabId, spaceId }) =>
                spaces.filter(space => space.temporaryTabs.includes(tabId)).length === 1 &&
                spaces.some(space => space.id === spaceId && space.temporaryTabs.includes(tabId)));
        }, { polling: 100 }, fixture.targets);
        const result = await page.evaluate(async ({ targets, windowId }) => {
            const receipts = [];
            for (const target of targets) {
                const response = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'archive', ...target });
                if (!response?.success || response.result?.archived !== true) throw Error(response?.error || 'Archive did not close the exact tab.');
                receipts.push(response.result.entryId);
            }
            const opened = await chrome.tabs.query({ windowId });
            const view = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'view', windowId });
            if (!view.success) throw Error(view.error);
            return { receipts, liveIds: opened.map(tab => tab.id), entries: view.result.entries };
        }, fixture);
        expect(new Set(result.receipts).size).toBe(2);
        expect(result.entries).toHaveLength(2);
        for (const [i, target] of fixture.targets.entries()) {
            expect(result.liveIds).not.toContain(target.tabId);
            expect(result.entries.find(row => row.entry.entryId === result.receipts[i])).toMatchObject({
                entry: { spaceId: target.spaceId, url, name: 'Identical archived site' }, bookmarkFolderId: target.bookmarkFolderId
            });
        }
        const chosen = result.receipts[1], keep = result.entries.find(row => row.entry.entryId === result.receipts[0]).entry;
        const reopened = await page.evaluate(async ({ chosen, windowId }) => {
            const view = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'view', windowId });
            if (!view.success) throw Error(view.error);
            const { entry, bookmarkFolderId } = view.result.entries.find(row => row.entry.entryId === chosen);
            const response = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'reopen', windowId, requestId: crypto.randomUUID(),
                expected: entry, bookmarkFolderId, context: view.result.context });
            if (!response.success) throw Error(response.error);
            return response.result;
        }, { chosen, windowId: fixture.windowId });
        expect(reopened.status).toBe('reopened'); expect(reopened.consumed).toBe(true);
        const final = await page.evaluate(async ({ tabId, url, windowId }) => {
            const { spaces, archivedTabs } = await chrome.storage.local.get(['spaces', 'archivedTabs']);
            const restored = (await chrome.tabs.query({ windowId })).filter(tab => tab.url === url);
            return { archivedTabs, restoredIds: restored.map(tab => tab.id),
                owners: spaces.filter(space => space.temporaryTabs.includes(tabId)).map(space => space.id) };
        }, { tabId: reopened.tabId, windowId: fixture.windowId, url });
        expect(final).toEqual({ archivedTabs: [keep], restoredIds: [reopened.tabId], owners: [fixture.targets[1].spaceId] });
    });

    test('real Archive search leaves exact rows and storage unchanged until explicit same-URL twin restore', async () => {
        const launch = await launchBrowserWithExtension(); browser = launch.browser;
        const page = await createSpace(browser, launch.extensionId, 'Archive search destination');
        await page.waitForFunction(() => !document.querySelector('#addSpaceInputContainer')?.classList.contains('visible') && document.getElementById('newTabBtn')?.disabled === false);
        await page.bringToFront();
        await page.waitForFunction(async () => {
            const active = document.querySelector('.space.active')?.dataset.spaceId;
            const { id: windowId } = await chrome.windows.getCurrent();
            const { activeSpaces = {} } = await chrome.storage.session.get('activeSpaces');
            return active && activeSpaces[windowId] === active && document.visibilityState === 'visible' && document.hasFocus();
        }, { polling: 50 });
        const fixture = await page.evaluate(async url => {
            const { spaces = [] } = await chrome.storage.local.get('spaces');
            const sourceId = document.querySelector('.space.active').dataset.spaceId;
            const source = spaces.find(s => s.id === sourceId), other = spaces.find(s => s.id !== sourceId);
            const { windowId } = await chrome.tabs.getCurrent();
            if (!source || !other || spaces.length !== 2) throw Error('Expected two exact fixture Spaces.');
            await chrome.storage.sync.set({ syncTabGroups: false });
            const records = [
                { name: 'Alpha primary', url, spaceId: source.id },
                { name: 'Alpha twin', url, spaceId: other.id },
                { name: 'Different page', url: url.replace('/same','/other'), spaceId: source.id }
            ];
            const receipts = [];
            for (const entry of records) {
                const response = await chrome.runtime.sendMessage({ type: 'archiveStore', action: 'add', windowId, entry });
                if (!response?.success || !response.result?.added) throw Error('Could not add exact synthetic archive entry.');
                receipts.push(response.result.entry.entryId);
            }
            return { windowId, sourceId, otherId: other.id, receipts, sameUrl: url };
        }, url);
        expect(new Set(fixture.receipts).size).toBe(3);
        await page.bringToFront();
        const toggle = `.space.active[data-space-id="${fixture.sourceId}"] .sidebar-button`;
        const shell = `.space.active[data-space-id="${fixture.sourceId}"] .archived-tabs-popup`;
        const popup = shell + '.visible';
        const input = popup + ' .archive-search-input', status = popup + ' .archive-search-status';
        await page.click(toggle);
        await page.waitForFunction(({ input, status }) => {
            const field = document.querySelector(input);
            return field && !field.disabled && document.querySelector(status)?.textContent === 'Showing 3 of 3 archived tabs.';
        }, { polling: 50 }, { input, status });
        const snapshot = () => page.evaluate(async fixture => ({
            local: await chrome.storage.local.get(['archivedTabs','spaces','pinnedTabStatesById']),
            active: await chrome.storage.session.get('activeSpaces'),
            prefs: await chrome.storage.sync.get(['autoArchiveEnabled','autoArchiveIdleMinutes','syncTabGroups']),
            tabs: (await chrome.tabs.query({})).map(({id,windowId,url,pendingUrl,pinned,active}) => ({id,windowId,url,pendingUrl,pinned,active})),
            selected: document.querySelector('.space.active')?.dataset.spaceId,
        }), fixture);
        const before = await snapshot();
        const rows = () => page.$$eval(popup + ' .archived-item', nodes => nodes.map(n => ({
            id:n.dataset.archiveEntryId, hidden:n.hidden, displayed:getComputedStyle(n).display !== 'none'
        })));
        const original = await rows();
        expect(original.map(r => r.id).sort()).toEqual([...fixture.receipts].sort());
        expect(original.every(r => r.displayed && !r.hidden)).toBe(true);
        await page.evaluate(input => {
            const field = document.querySelector(input), receipts = [];
            const observe = e => { if (e.target === field) receipts.push({ trusted: e.isTrusted }); };
            document.addEventListener('input', observe, true); window.__archiveFilterReceipt = { observe, receipts };
        }, input);
        const search = async text => {
            await page.focus(input); await page.keyboard.down('Control');try { await page.keyboard.press('KeyA'); } finally { await page.keyboard.up('Control'); }
            await page.keyboard.press('Backspace');
            if (text) await page.keyboard.type(text);
        };
        await search('ALPHA same');
        expect(await page.$eval(status, n => n.textContent)).toBe('Showing 2 of 3 archived tabs.');
        expect((await rows()).filter(r=>r.displayed).map(r=>r.id).sort()).toEqual(fixture.receipts.slice(0,2).sort());
        await search('alpha twin');
        expect(await page.$eval(status,n=>n.textContent)).toBe('Showing 1 of 3 archived tabs.');
        await page.keyboard.press('Enter'); // A single filter match is never an action.
        expect((await rows()).filter(r=>r.displayed).map(r=>r.id)).toEqual([fixture.receipts[1]]);
        await search('no matches');
        expect(await page.$eval(status,n=>n.textContent)).toBe('No matching archived tabs.');
        expect((await rows()).every(r=>r.hidden&&!r.displayed)).toBe(true);
        await search('');
        expect(await rows()).toEqual(original);
        const typed = await page.evaluate(() => {
            const r=window.__archiveFilterReceipt;document.removeEventListener('input',r.observe,true);delete window.__archiveFilterReceipt;return r.receipts;
        });
        expect(typed.length).toBeGreaterThan(0);expect(typed.every(r=>r.trusted)).toBe(true);
        expect(await snapshot()).toEqual(before);
        // A populated filter must not remain an invisible keyboard stop after
        // the popup closes. Reopening starts a new, unfiltered render.
        await search('alpha twin');
        await page.click(toggle);
        await page.waitForFunction(shell=>{
            const panel=document.querySelector(shell),field=panel?.querySelector('.archive-search-input'),controls=panel?.querySelector('.archive-search-controls');
            return panel&&!panel.classList.contains('visible')&&field&&controls&&getComputedStyle(controls).display==='none'
                && field.getClientRects().length===0&&document.activeElement!==field;
        },{polling:50},shell);
        await page.click(toggle);
        await page.waitForFunction(({input,status})=>document.querySelector(input)?.value===''&&document.querySelector(status)?.textContent==='Showing 3 of 3 archived tabs.',{polling:50},{input,status});
        expect(await snapshot()).toEqual(before);
        await search('same');
        expect((await rows()).filter(r=>r.displayed).map(r=>r.id).sort()).toEqual(fixture.receipts.slice(0,2).sort());
        const chosen = fixture.receipts[1], restore = popup + ` .archived-item[data-archive-entry-id="${chosen}"]:not([hidden]) .tab-restore`;
        await page.waitForSelector(restore,{visible:true});
        await page.evaluate(restore=>{
            const exact=document.querySelector(restore),receipt=[];
            const observe=e=>receipt.push({trusted:e.isTrusted,exact:exact.contains(e.target)});
            document.addEventListener('click',observe,true);window.__archiveFilterRestore={observe,receipt};
        },restore);
        await page.click(restore);
        expect(await page.evaluate(()=>{
            const r=window.__archiveFilterRestore;document.removeEventListener('click',r.observe,true);delete window.__archiveFilterRestore;return r.receipt;
        })).toEqual([{trusted:true,exact:true}]);
        await page.waitForFunction(async fixture => {
            const {archivedTabs=[],spaces=[]}=await chrome.storage.local.get(['archivedTabs','spaces']);
            const live=(await chrome.tabs.query({windowId:fixture.windowId})).filter(t=>t.url===fixture.sameUrl&&!t.pendingUrl&&t.status==='complete');
            return archivedTabs.length===2 && !archivedTabs.some(e=>e.entryId===fixture.receipts[1]) && live.length===1
                && spaces.filter(s=>s.temporaryTabs.includes(live[0].id)).length===1
                && spaces.some(s=>s.id===fixture.otherId&&s.temporaryTabs.includes(live[0].id));
        },{polling:100},fixture);
        const final = await page.evaluate(async fixture=>{
            const {archivedTabs=[]}=await chrome.storage.local.get('archivedTabs');
            return {entries:archivedTabs.map(e=>e.entryId).sort(),same:(await chrome.tabs.query({windowId:fixture.windowId})).filter(t=>t.url===fixture.sameUrl).length};
        },fixture);
        expect(final).toEqual({entries:[fixture.receipts[0],fixture.receipts[2]].sort(),same:1});
    });
});
