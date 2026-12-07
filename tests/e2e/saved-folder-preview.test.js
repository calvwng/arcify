import { launchBrowserWithExtension, openSidebar } from './helpers/extension-helper.js';

// Fresh disposable browser only. The test seeds synthetic native bookmarks;
// no fixture address is opened; genuine browser input must target the exact row.
async function exactPointer(page, selector, type, button = 'left') {
    const handle = await page.waitForFunction(async selector => {
        const exact = () => { const rows = document.querySelectorAll(selector); return rows.length === 1 ? rows[0] : null; };
        const row = exact();
        if (!row?.isConnected || document.visibilityState !== 'visible' || !document.hasFocus()) return false;
        row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const measure = () => {
            if (exact() !== row || !row.isConnected) return null;
            const r = row.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
            return r.width > 0 && r.height > 0 && row.contains(document.elementFromPoint(x,y)) ? { x,y,w:r.width,h:r.height } : null;
        };
        const first=measure(); if(!first)return false;
        for(let i=0;i<2;i++){await new Promise(r=>requestAnimationFrame(r));if(JSON.stringify(measure())!==JSON.stringify(first))return false;}
        return first;
    }, { polling: 50 }, selector);
    const point=await handle.jsonValue();await handle.dispose();
    expect(await page.evaluate(({selector,type,point})=>{
        const nodes=document.querySelectorAll(selector),row=nodes.length===1?nodes[0]:null;
        if(!row?.isConnected || !row.contains(document.elementFromPoint(point.x,point.y)))return false;
        const events=[];const observe=e=>events.push({trusted:e.isTrusted,exact:row.contains(e.target),button:e.button});
        document.addEventListener(type,observe,true);window.__folderPreviewPointer={events,observe,type};return true;
    },{selector,type,point})).toBe(true);
    let receipt;
    try { await page.mouse.click(point.x,point.y,{button}); }
    finally { receipt=await page.evaluate(()=>{const r=window.__folderPreviewPointer;document.removeEventListener(r.type,r.observe,true);delete window.__folderPreviewPointer;return r.events;}); }
    expect(receipt).toEqual([{trusted:true,exact:true,button:button==='right'?2:0}]);
}

test('native saved-folder search previews exact duplicates; Escape is inert, pointer and keyboard reveal only the original saved row without opening pages',async()=>{
    const {browser,extensionId}=await launchBrowserWithExtension();
    try {
        const page=await openSidebar(browser,extensionId);await page.bringToFront();
        await page.waitForFunction(async()=>{
            const active=document.querySelector('.space.active')?.dataset.spaceId;
            const {spaces=[]}=await chrome.storage.local.get('spaces');return spaces.some(s=>s.id===active&&s.bookmarkFolderId)&&document.getElementById('newTabBtn')?.disabled===false;
        },{polling:50});
        const fixture=await page.evaluate(async()=>{
            const sourceId=document.querySelector('.space.active').dataset.spaceId,{spaces=[]}=await chrome.storage.local.get('spaces');
            const source=spaces.find(s=>s.id===sourceId),add=(parentId,title,url)=>chrome.bookmarks.create({parentId,title,...(url?{url}:{})});
            await chrome.storage.sync.set({invertTabOrder:false,syncTabGroups:false});
            const root=await add(source.bookmarkFolderId,'Preview fixture'),nested=await add(root.id,'Research'),sibling=await add(root.id,'Unchanged');
            const url='https://arcify-folder-preview.invalid/same',first=await add(root.id,'Same',url),second=await add(nested.id,'Same',url);
            const other=await add(nested.id,'Other','https://arcify-folder-preview.invalid/other');await add(nested.id,'Native','chrome://settings/');
            const keys=[root.id,nested.id,sibling.id].map(id=>'folderCollapsed:'+id);await chrome.storage.local.set(Object.fromEntries(keys.map(key=>[key,true])));
            return {sourceId,sourceRoot:source.bookmarkFolderId,root:root.id,nested:nested.id,sibling:sibling.id,first:first.id,second:second.id,other:other.id,keys,url};
        });
        const shell=`.space.active[data-space-id="${fixture.sourceId}"]`,header=`${shell} .folder[data-bookmark-id="${fixture.root}"] > .folder-header`;
        const menu='#folder-context-menu [data-action="findInSavedFolder"]',panel='.saved-folder-preview',search=`${panel} input[type="search"]`,result=id=>`${panel} button[data-bookmark-id="${id}"]`;
        const row=id=>`${shell} .tab[data-bookmark-id="${id}"]`;
        const snapshot=()=>page.evaluate(async fixture=>({bookmarks:await chrome.bookmarks.getSubTree(fixture.sourceRoot),
            local:await chrome.storage.local.get(['spaces','persistentFavorites','archivedTabs','savedSplitRecipesV1','pinnedTabStatesById']),
            session:await chrome.storage.session.get('activeSpaces'),prefs:await chrome.storage.sync.get(['invertTabOrder','syncTabGroups']),
            tabs:(await chrome.tabs.query({})).map(({id,windowId,url,pendingUrl,pinned,active})=>({id,windowId,url,pendingUrl,pinned,active})),
            selected:document.querySelector('.space.active')?.dataset.spaceId}),fixture);
        const reset=async()=>{
            await page.evaluate(keys=>chrome.storage.local.set(Object.fromEntries(keys.map(key=>[key,true]))),fixture.keys);
            await page.reload({waitUntil:'domcontentloaded'});await page.bringToFront();
            await page.waitForFunction(({header,root,nested,sibling})=>{
                const origin=document.querySelector(header),space=origin?.closest('.space');
                return origin?.isConnected&&[root,nested,sibling].every(id=>space.querySelector(`.folder[data-bookmark-id="${id}"]`)?.classList.contains('collapsed'))
                    &&document.getElementById('newTabBtn')?.disabled===false&&document.visibilityState==='visible'&&document.hasFocus();
            },{polling:50},{header,root:fixture.root,nested:fixture.nested,sibling:fixture.sibling});
        };
        const open=async keyboard=>{
            if(!keyboard){await exactPointer(page,header,'contextmenu','right');await page.waitForSelector(menu,{visible:true});await exactPointer(page,menu,'click');}
            else{
                await page.focus(header);await page.keyboard.down('Shift');try{await page.keyboard.press('F10');}finally{await page.keyboard.up('Shift');}
                await page.waitForSelector(menu,{visible:true});
                for(let i=0;i<6;i++){if(await page.evaluate(menu=>document.activeElement===document.querySelector(menu),menu))break;await page.keyboard.press('ArrowDown');}
                expect(await page.evaluate(menu=>document.activeElement===document.querySelector(menu),menu)).toBe(true);
                await page.evaluate(menu=>{const row=document.querySelector(menu),receipt=[];const observe=e=>{if(e.key==='Enter')receipt.push({trusted:e.isTrusted,exact:e.target===row});};document.addEventListener('keydown',observe,true);window.__folderPreviewKey={receipt,observe};},menu);
                await page.keyboard.press('Enter');
                expect(await page.evaluate(()=>{const r=window.__folderPreviewKey;document.removeEventListener('keydown',r.observe,true);delete window.__folderPreviewKey;return r.receipt;})).toEqual([{trusted:true,exact:true}]);
            }
            await page.waitForSelector(search,{visible:true});expect(await page.evaluate(search=>document.activeElement===document.querySelector(search),search)).toBe(true);
            expect(await page.$$eval(`${panel} button[data-bookmark-id]`,rows=>rows.map(r=>r.dataset.bookmarkId))).toEqual([fixture.second,fixture.other,fixture.first]);
        };
        // Source order is nested folder (with two supported links), then the
        // identical URL saved outside it. All links remain distinct IDs.
        await reset();let before=await snapshot();await open(false);await page.keyboard.type('Same Research');
        expect(await page.$$eval(`${panel} button[data-bookmark-id]`,rows=>rows.map(r=>r.dataset.bookmarkId))).toEqual([fixture.second]);
        await page.keyboard.press('Escape');expect(await page.$(panel)).toBeNull();expect(await page.evaluate(header=>document.activeElement===document.querySelector(header),header)).toBe(true);
        expect(await page.evaluate(keys=>chrome.storage.local.get(keys),fixture.keys)).toEqual(Object.fromEntries(fixture.keys.map(key=>[key,true])));expect(await snapshot()).toEqual(before);
        for(const keyboard of [true,false]){
            await reset();before=await snapshot();await open(keyboard);await page.keyboard.type('Same Research');
            expect(await page.$$eval(`${panel} button[data-bookmark-id]`,rows=>rows.map(r=>r.dataset.bookmarkId))).toEqual([fixture.second]);
            const target=result(fixture.second);
            if(keyboard){
                await page.keyboard.press('Tab');expect(await page.evaluate(target=>document.activeElement===document.querySelector(target),target)).toBe(true);
                await page.evaluate(target=>{const row=document.querySelector(target),receipt=[];const observe=e=>receipt.push({trusted:e.isTrusted,exact:row.contains(e.target)});document.addEventListener('click',observe,true);window.__folderPreviewResult={receipt,observe};},target);
                await page.keyboard.press('Enter');
                expect(await page.evaluate(()=>{const r=window.__folderPreviewResult;document.removeEventListener('click',r.observe,true);delete window.__folderPreviewResult;return r.receipt;})).toEqual([{trusted:true,exact:true}]);
            }else await exactPointer(page,target,'click');
            await page.waitForFunction(async ({panel,row,fixture})=>{
                const nodes=document.querySelectorAll(row),target=nodes.length===1?nodes[0]:null,state=await chrome.storage.local.get(fixture.keys);
                return !document.querySelector(panel)&&target?.isConnected&&document.activeElement===target&&target.closest('.folder')?.dataset.bookmarkId===fixture.nested
                    &&!target.closest('.folder-content.collapsed')&&target.dataset.bookmarkTitle==='Same'&&target.dataset.pinnedUrl===fixture.url
                    &&state[fixture.keys[0]]===false&&state[fixture.keys[1]]===false&&state[fixture.keys[2]]===true;
            },{polling:50},{panel,row:row(fixture.second),fixture});
            expect(await snapshot()).toEqual(before);
            expect((await snapshot()).tabs.some(t=>t.url?.includes('arcify-folder-preview.invalid')||t.pendingUrl?.includes('arcify-folder-preview.invalid'))).toBe(false);
        }
    }finally{await browser.close();}
});
