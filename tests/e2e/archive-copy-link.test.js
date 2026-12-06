import { launchBrowserWithExtension, createSpace } from './helpers/extension-helper.js';

// Fresh disposable browser with synthetic archive entries only. Read the
// clipboard via genuine keyboard paste into a local field; never request
// clipboardRead or inspect the user's profile or clipboard.
test('real archive Copy link by pointer and keyboard does not reopen, navigate or change archive state', async()=>{
    const {browser,extensionId}=await launchBrowserWithExtension();
    try {
        const page=await createSpace(browser,extensionId,'Archive copy alternate');await page.bringToFront();
        await page.waitForFunction(async()=>{
            const active=document.querySelector('.space.active')?.dataset.spaceId;
            const {id:windowId}=await chrome.windows.getCurrent();const {activeSpaces={}}=await chrome.storage.session.get('activeSpaces');
            return active&&activeSpaces[windowId]===active&&document.visibilityState==='visible'&&document.hasFocus();
        },{polling:50});
        const fixture=await page.evaluate(async()=>{
            const {spaces=[]}=await chrome.storage.local.get('spaces');
            const sourceId=document.querySelector('.space.active').dataset.spaceId;
            const other=spaces.find(s=>s.id!==sourceId);if(spaces.length!==2||!other)throw Error('Expected exactly two test Spaces.');
            const {windowId}=await chrome.tabs.getCurrent();await chrome.storage.sync.set({syncTabGroups:false});
            const same='https://arcify-archive-copy-fixture.invalid/same?q=kept#frag',different='http://arcify-archive-copy-fixture.invalid/different?q=two#frag';
            const seed=[{name:'Primary saved',url:same,spaceId:sourceId},{name:'Twin archived',url:same,spaceId:other.id},{name:'Different saved',url:different,spaceId:sourceId}];
            const entries=[];
            for(const entry of seed){const r=await chrome.runtime.sendMessage({type:'archiveStore',action:'add',windowId,entry});if(!r?.success||!r.result?.added)throw Error('Synthetic archive seed failed.');entries.push(r.result.entry);}
            return {windowId,sourceId,entries,same,different};
        });
        await page.bringToFront();
        const toggle=`.space.active[data-space-id="${fixture.sourceId}"] .sidebar-button`,popup=`.space.active[data-space-id="${fixture.sourceId}"] .archived-tabs-popup.visible`;
        const filter=popup+' .archive-search-input',status=popup+' .archive-copy-status';
        await page.click(toggle);await page.waitForFunction(filter=>{const f=document.querySelector(filter);return f&&!f.disabled;},{polling:50},filter);
        const before=()=>page.evaluate(async()=>({local:await chrome.storage.local.get(['archivedTabs','archiveReopenClaims','spaces','pinnedTabStatesById','persistentFavorites']),session:await chrome.storage.session.get('activeSpaces'),
            prefs:await chrome.storage.sync.get(['autoArchiveEnabled','autoArchiveIdleMinutes','syncTabGroups']),selected:document.querySelector('.space.active')?.dataset.spaceId,
            tabs:(await chrome.tabs.query({})).map(({id,windowId,url,pendingUrl,active,pinned})=>({id,windowId,url,pendingUrl,active,pinned})),bookmarks:await chrome.bookmarks.getTree()}));
        const baseline=await before();
        const search=async text=>{await page.focus(filter);await page.keyboard.down('Control');try{await page.keyboard.press('KeyA');}finally{await page.keyboard.up('Control');}await page.keyboard.press('Backspace');if(text)await page.keyboard.type(text);};
        const paste=async expected=>{
            await page.evaluate(()=>{document.getElementById('archiveCopyProbe')?.remove();const t=document.createElement('textarea');t.id='archiveCopyProbe';t.setAttribute('aria-label','Synthetic clipboard probe');Object.assign(t.style,{position:'fixed',bottom:'4px',right:'4px',width:'100px',height:'44px',zIndex:'99999'});document.body.append(t);window.__archiveCopyPaste=[];t.addEventListener('paste',e=>window.__archiveCopyPaste.push({trusted:e.isTrusted,text:e.clipboardData.getData('text/plain')}));});
            await page.focus('#archiveCopyProbe');await page.keyboard.down('Control');try{await page.keyboard.press('KeyV');}finally{await page.keyboard.up('Control');}
            expect(await page.$eval('#archiveCopyProbe',e=>e.value)).toBe(expected);expect(await page.evaluate(()=>window.__archiveCopyPaste)).toEqual([{trusted:true,text:expected}]);
            await page.evaluate(()=>{document.getElementById('archiveCopyProbe').remove();delete window.__archiveCopyPaste;});
        };
        for(const [index,query,key] of [[1,'twin archived',false],[2,'different saved',true]]){
            await search(query);
            const select=popup+` .archived-item[data-archive-entry-id="${fixture.entries[index].entryId}"]:not([hidden]) .tab-archive-copy`;
            await page.waitForSelector(select,{visible:true});
            expect(await page.$$eval(popup+' .archived-item:not([hidden])',r=>r.map(e=>e.dataset.archiveEntryId))).toEqual([fixture.entries[index].entryId]);
            await page.evaluate(select=>{const matches=document.querySelectorAll(select);if(matches.length!==1)throw Error('Copy button is ambiguous.');const button=matches[0],events=[];const cb=e=>events.push({trusted:e.isTrusted,exact:button===e.target||button.contains(e.target)});document.addEventListener('click',cb,true);window.__archiveCopyClick={events,cb};},select);
            if(key){await page.focus(select);expect(await page.evaluate(select=>document.activeElement===document.querySelector(select),select)).toBe(true);await page.keyboard.press('Enter');}
            else await page.click(select);
            const receipt=await page.evaluate(()=>{const r=window.__archiveCopyClick;document.removeEventListener('click',r.cb,true);delete window.__archiveCopyClick;return r.events;});
            expect(receipt).toEqual([{trusted:true,exact:true}]);
            await page.waitForFunction(status=>document.querySelector(status)?.textContent==='Copied archived link.',{polling:50},status);
            await paste(fixture.entries[index].url);
            expect(await before()).toEqual(baseline);
        }
        await search('');
        expect(await page.$$eval(popup+' .archived-item:not([hidden])',r=>r.map(e=>e.dataset.archiveEntryId).sort())).toEqual(fixture.entries.map(e=>e.entryId).sort());
        await page.click(toggle);
        await page.waitForFunction(()=>{const p=document.querySelector('.space.active .archived-tabs-popup'),button=p?.querySelector('.tab-archive-copy');return p&&!p.classList.contains('visible')&&button&&getComputedStyle(button).display==='none'&&button.getClientRects().length===0;},{polling:50});
        expect(await before()).toEqual(baseline);
    }finally{await browser.close();}
});
