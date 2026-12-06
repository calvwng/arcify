import { launchBrowserWithExtension, openSidebar } from './helpers/extension-helper.js';

// Fresh disposable browser only. The test seeds synthetic native bookmarks;
// no fixture address is opened and clipboard content never comes from a user.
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
        document.addEventListener(type,observe,true);window.__folderCopyPointer={events,observe,type};return true;
    },{selector,type,point})).toBe(true);
    let receipt;
    try { await page.mouse.click(point.x,point.y,{button}); }
    finally { receipt=await page.evaluate(()=>{const r=window.__folderCopyPointer;document.removeEventListener(r.type,r.observe,true);delete window.__folderCopyPointer;return r.events;}); }
    expect(receipt).toEqual([{trusted:true,exact:true,button:button==='right'?2:0}]);
}

test.each(['urls','markdown'])('real folder menu copies exact saved %s by mouse and keyboard in displayed order, without mutation or navigation', async(format)=>{
    const {browser,extensionId}=await launchBrowserWithExtension();
    try {
        const page=await openSidebar(browser,extensionId);await page.bringToFront();
        await page.waitForFunction(async()=>{
            const active=document.querySelector('.space.active')?.dataset.spaceId;
            const {spaces=[]}=await chrome.storage.local.get('spaces');return spaces.some(s=>s.id===active&&s.bookmarkFolderId);
        },{polling:50});
        const fixture=await page.evaluate(async()=>{
            const active=document.querySelector('.space.active').dataset.spaceId;
            const {spaces=[]}=await chrome.storage.local.get('spaces');const source=spaces.find(s=>s.id===active);
            const roots=(await chrome.bookmarks.search({title:'Arcify'})).filter(b=>!b.url&&b.title==='Arcify');
            if(roots.length!==1)throw Error('Expected the one existing Arcify root.');
            await chrome.storage.sync.set({invertTabOrder:false,syncTabGroups:false});
            const add=(parentId,title,url)=>chrome.bookmarks.create({parentId,title,...(url?{url}:{})});
            const folder=await add(source.bookmarkFolderId,'Copy all fixture');
            const one='https://arcify-copy-fixture.invalid/one(saved)?q=kept&copy;=literal#fragment',two='https://arcify-copy-fixture.invalid/two',three='http://arcify-copy-fixture.invalid/three';
            await add(folder.id,'First [saved]',one);const nested=await add(folder.id,'Nested');
            await add(nested.id,'Other',two);await add(nested.id,'Repeated *address*',one);
            await add(nested.id,'Unsupported native page','chrome://settings/');
            await add(folder.id,'Last',three);await add(folder.id,'Empty');
            return {folderId:folder.id,sourceId:source.id,sourceRoot:source.bookmarkFolderId,expected:[one,two,one,three]};
        });
        const header=`.space.active[data-space-id="${fixture.sourceId}"] .folder[data-bookmark-id="${fixture.folderId}"] > .folder-header`;
        const item=format==='markdown'?'#folder-context-menu [data-action="copyAllFolderLinksAsMarkdown"]':'#folder-context-menu [data-action="copyAllFolderLinks"]';
        const markdownExpected=[
            String.raw`- [First \[saved\]](<https://arcify-copy-fixture.invalid/one(saved)?q=kept\&copy;=literal#fragment>)`,
            '- [Other](<https://arcify-copy-fixture.invalid/two>)',
            String.raw`- [Repeated \*address\*](<https://arcify-copy-fixture.invalid/one(saved)?q=kept\&copy;=literal#fragment>)`,
            '- [Last](<http://arcify-copy-fixture.invalid/three>)'
        ];
        const snapshot=()=>page.evaluate(async fixture=>{
            const local=await chrome.storage.local.get(['persistentFavorites','archivedTabs','savedSplitRecipesV1','pinnedTabStatesById','spaces']);
            return {bookmarks:await chrome.bookmarks.getSubTree(fixture.sourceRoot),local,
                session:await chrome.storage.session.get('activeSpaces'),
                tabs:(await chrome.tabs.query({})).map(({id,windowId,url,pendingUrl,pinned,active})=>({id,windowId,url,pendingUrl,pinned,active})),
                selected:document.querySelector('.space.active')?.dataset.spaceId};
        },fixture);
        for(const inverted of [false,true]){
            if(inverted)await page.evaluate(()=>chrome.storage.sync.set({invertTabOrder:true}));
            await page.reload({waitUntil:'domcontentloaded'});await page.bringToFront();
            await page.waitForFunction(({header,inverted})=>{
                const row=document.querySelector(header),section=row?.closest('[data-tab-type="pinned"]');
                return row?.isConnected&&section?.dataset.savedOrderInverted===String(inverted)&&document.visibilityState==='visible';
            },{polling:50},{header,inverted});
            const before=await snapshot();
            if(!inverted){
                await exactPointer(page,header,'contextmenu','right');await page.waitForSelector(item,{visible:true});
                await exactPointer(page,item,'click');
            }else{
                await page.focus(header);await page.keyboard.down('Shift');try{await page.keyboard.press('F10');}finally{await page.keyboard.up('Shift');}
                await page.waitForSelector(item,{visible:true});
                // The real context menu focuses its first item. Move using real keys.
                for(let step=0;step<4;step++){
                    if(await page.evaluate(item=>document.activeElement===document.querySelector(item),item))break;
                    await page.keyboard.press('ArrowDown');
                }
                expect(await page.evaluate(item=>document.activeElement===document.querySelector(item),item)).toBe(true);
                await page.evaluate(item=>{const row=document.querySelector(item),receipt=[];const observe=e=>{if(e.key==='Enter')receipt.push({trusted:e.isTrusted,exact:e.target===row});};document.addEventListener('keydown',observe,true);window.__folderCopyKey={observe,receipt};},item);
                await page.keyboard.press('Enter');
                expect(await page.evaluate(()=>{const r=window.__folderCopyKey;document.removeEventListener('keydown',r.observe,true);delete window.__folderCopyKey;return r.receipt;})).toEqual([{trusted:true,exact:true}]);
            }
            const notice=format==='markdown'?'Copied 4 web links as Markdown. Skipped 1 unsupported saved item.':'Copied 4 web links. Skipped 1 unsupported saved item.';
            await page.waitForFunction(notice=>document.getElementById('favoritesDropNotice')?.textContent.includes(notice),{polling:50},notice);
            expect(await page.$(item)).toBeNull();
            // Paste into an actual multiline synthetic field through genuine
            // native keyboard input; no clipboardRead permission or mock API.
            await page.evaluate(()=>{
                const textarea=document.createElement('textarea');textarea.id='folderCopyProbe';textarea.setAttribute('aria-label','Synthetic clipboard probe');
                Object.assign(textarea.style,{position:'fixed',bottom:'4px',right:'4px',width:'120px',height:'64px',zIndex:'99999'});document.body.append(textarea);
                window.__folderCopyPaste=[];textarea.addEventListener('paste',e=>window.__folderCopyPaste.push({trusted:e.isTrusted,text:e.clipboardData.getData('text/plain')}));
            });
            await page.focus('#folderCopyProbe');await page.keyboard.down('Control');try{await page.keyboard.press('KeyV');}finally{await page.keyboard.up('Control');}
            const expected=format==='markdown'?markdownExpected:fixture.expected;
            const text=(inverted?[...expected].reverse():expected).join('\n');
            expect(await page.$eval('#folderCopyProbe',el=>el.value)).toBe(text);
            expect(await page.evaluate(()=>window.__folderCopyPaste)).toEqual([{trusted:true,text}]);
            const after=await snapshot();expect(after).toEqual(before);
            expect(after.tabs.some(t=>t.url?.includes('arcify-copy-fixture.invalid')||t.pendingUrl?.includes('arcify-copy-fixture.invalid'))).toBe(false);
        }
    }finally{await browser.close();}
});
