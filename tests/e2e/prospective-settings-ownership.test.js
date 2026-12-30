import { launchBrowserWithExtension, openOptionsPage } from './helpers/extension-helper.js';

const KEYS=['ordinaryFavoriteTabs','invertTabOrder','todayNewTabsAtTop'];
const PROTECTED=[...KEYS,'syncTabGroups','autoArchiveEnabled','autoArchiveIdleMinutes'];
const ownValues=(values,keys)=>Object.fromEntries(keys.filter(key=>Object.hasOwn(values,key)).map(key=>[key,values[key]]));

test('explicit prospective Settings switches write only their own keys and survive an unrelated edit in an older document',async()=>{
    const {browser,extensionId}=await launchBrowserWithExtension();
    try {
        const fresh=await openOptionsPage(browser,extensionId);
        const stale=await openOptionsPage(browser,extensionId);
        const ready=page=>page.waitForFunction(async()=>{
            const representation=(await chrome.storage.local.get('todayOrderRepresentation')).todayOrderRepresentation;
            return Boolean(document.getElementById('defaultSpaceName')?.value)
                && /^\d+$/.test(document.getElementById('autoArchiveIdleMinutes')?.value??'')
                && !document.getElementById('syncTabGroups')?.disabled
                && representation?.version===1 && typeof representation.inverted==='boolean';
        },{polling:50});
        await Promise.all([ready(fresh),ready(stale)]);
        const identity=page=>page.evaluate(async()=>{
            const tab=await chrome.tabs.getCurrent();
            if(!tab||tab.url!==chrome.runtime.getURL('options.html')||tab.incognito!==false)
                throw new Error('Expected an ordinary disposable Settings document');
            return {id:tab.id,windowId:tab.windowId,url:tab.url,timeOrigin:performance.timeOrigin};
        });
        const docs=await Promise.all([identity(fresh),identity(stale)]);
        expect(docs[0].id).not.toBe(docs[1].id);
        const read=()=>fresh.evaluate(()=>chrome.storage.sync.get(null));
        const representation=()=>fresh.evaluate(async()=>(await chrome.storage.local.get('todayOrderRepresentation')).todayOrderRepresentation);
        const oldRepresentation=await representation();
        const initial=await fresh.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,document.getElementById(key).checked])),KEYS);
        expect(await stale.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,document.getElementById(key).checked])),KEYS)).toEqual(initial);
        const clickExact=async(page,key,desired)=>{
            await page.bringToFront();
            await page.evaluate(key=>{
                const control=document.getElementById(key);
                if(!control||control.disabled||control.type!=='checkbox')throw Error('Expected exact enabled checkbox');
                if(globalThis.__prospectiveChange)throw Error('Prior passive receipt still active');
                const trace=[];
                const record=event=>{if(event.target===control)trace.push({checked:control.checked,trusted:event.isTrusted});};
                control.addEventListener('change',record,true);
                globalThis.__prospectiveChange={control,trace,record};
            },key);
            await page.click('label.toggle-label[for="'+key+'"]');
            await page.waitForFunction(async({key,desired})=>(await chrome.storage.sync.get(key))[key]===desired,{polling:50},{key,desired});
            const trace=await page.evaluate(()=>{
                const {control,trace,record}=globalThis.__prospectiveChange;
                control.removeEventListener('change',record,true);delete globalThis.__prospectiveChange;return trace;
            });
            expect(trace).toEqual([{checked:desired,trusted:true}]);
        };
        let expected=await read();
        for(const key of KEYS){
            await clickExact(fresh,key,!initial[key]);
            expected={...expected,[key]:!initial[key]};
            expect(await read()).toEqual(expected);
            expect(await representation()).toEqual(oldRepresentation);
        }
        // Use the exact older, unreloaded document: its three prospective
        // controls must genuinely still show the now-stale original choices.
        expect(await stale.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,document.getElementById(key).checked])),KEYS)).toEqual(initial);
        await stale.bringToFront();
        const advanced=await stale.$eval('#advancedOptionsToggle',el=>el.getAttribute('aria-expanded'));
        if(advanced!=='true')await stale.click('#advancedOptionsToggle');
        await stale.waitForSelector('label.toggle-label[for="debugLoggingEnabled"]',{visible:true});
        const debug=await stale.$eval('#debugLoggingEnabled',el=>el.checked);
        await clickExact(stale,'debugLoggingEnabled',!debug);
        expect(ownValues(await read(),PROTECTED)).toEqual(ownValues(expected,PROTECTED));
        expect(await representation()).toEqual(oldRepresentation);
        expect(await Promise.all([identity(fresh),identity(stale)])).toEqual(docs);
        // Exact second-direction explicit writes still work on the same UI.
        expected=await read();
        for(const key of KEYS){
            await clickExact(fresh,key,initial[key]);
            expected={...expected,[key]:initial[key]};
            expect(await read()).toEqual(expected);
            expect(await representation()).toEqual(oldRepresentation);
        }
    } finally {await browser.close();}
});
