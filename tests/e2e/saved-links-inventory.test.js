import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowserWithExtension, openOptionsPage } from './helpers/extension-helper.js';

const keys = ['persistentFavorites', 'archivedTabs', 'savedSplitRecipesV1', 'inventorySyntheticUnrelated'];
const fixture = {
  persistentFavorites: [
    { id: 'favorite-qa-id-one', title: 'First & original', url: 'https://inventory-qa.invalid/same?q=keep', sourceBookmarkId: null },
    { id: 'favorite-qa-id-two', title: 'Second same address', url: 'https://inventory-qa.invalid/same?q=keep', sourceBookmarkId: null }
  ],
  archivedTabs: [{ entryId: 'archive-qa-id', name: 'Initial archived title', url: 'https://inventory-qa.invalid/archived', spaceId: 'space-qa-id', archivedAt: 1 }],
  savedSplitRecipesV1: [{ id: 'split-qa-id', name: 'Saved pair', pages: [{ title: 'Left', url: 'https://inventory-qa.invalid/left' }, { title: 'Right', url: 'https://inventory-qa.invalid/right' }] }],
  inventorySyntheticUnrelated: { tabId: 'do-not-export-qa-id' }
};
const updatedArchive = [
  { ...fixture.archivedTabs[0], name: 'Updated archived title' },
  { entryId: 'unsupported-qa-id', name: 'Unsupported browser page', url: 'chrome://newtab/', spaceId: 'space-qa-id', archivedAt: 2 }
];

describe('Packaged Options saved-links inventory', () => {
  test('separate trusted prepare/download produce genuine local JSON while selected storage and fixture navigation stay unchanged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arcify-saved-links-e2e-'));
    let browser;
    try {
      const launched = await launchBrowserWithExtension();
      browser = launched.browser;
      // Route only the disposable browser's normal download output to this
      // test-owned path. This is not extension permission or download logic.
      await browser.defaultBrowserContext().setDownloadBehavior({ policy: 'allow', downloadPath: dir });
      const page = await openOptionsPage(browser, launched.extensionId);
      await page.bringToFront();
      await page.waitForFunction(() => chrome.extension.inIncognitoContext === false
        && document.visibilityState === 'visible' && !document.getElementById('saved-links-prepare').disabled);
      await page.evaluate(async data => chrome.storage.local.set(data), fixture);
      const initial = await page.evaluate(() => {
        const prepare = document.getElementById('saved-links-prepare');
        const download = document.getElementById('saved-links-download');
        prepare.click(); download.click(); // deliberately untrusted, no export
        return { disabled: download.disabled, notice: document.getElementById('saved-links-notice').textContent };
      });
      expect(initial).toEqual({ disabled: true, notice: 'No saved links read requested.' });
      expect(await readdir(dir)).toEqual([]);

      await page.click('#saved-links-prepare');
      await page.waitForFunction(() => !document.getElementById('saved-links-download').disabled
        && document.getElementById('saved-links-notice').textContent.includes('Prepared 2 Favorite links, 1 Archive link, and 1 saved Split View.'));
      expect(await readdir(dir)).toEqual([]);
      await page.evaluate(async archive => chrome.storage.local.set({ archivedTabs: archive }), updatedArchive);
      await page.waitForFunction(() => document.getElementById('saved-links-download').disabled
        && document.getElementById('saved-links-notice').textContent.includes('Saved links changed'));
      expect(await readdir(dir)).toEqual([]);

      const before = await page.evaluate(async names => chrome.storage.local.get(names), keys);
      expect(before).toEqual({ ...fixture, archivedTabs: updatedArchive });
      // Observe relevant real events through the actual prepare/download
      // interval, in addition to verifying the final selected values and tabs.
      await page.evaluate(names => {
        const seen = window.inventoryQaEvents = { listChanges: 0, fixtureNavigations: 0 };
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === 'local' && names.some(name => Object.hasOwn(changes, name))) seen.listChanges++;
        });
        const fixturePage = (...urls) => {
          if (urls.some(url => typeof url === 'string' && url.includes('inventory-qa.invalid'))) seen.fixtureNavigations++;
        };
        chrome.tabs.onCreated.addListener(tab => fixturePage(tab.url, tab.pendingUrl));
        chrome.tabs.onUpdated.addListener((_id, info, tab) => fixturePage(info.url, tab.url, tab.pendingUrl));
      }, keys);
      await page.click('#saved-links-prepare');
      await page.waitForFunction(() => !document.getElementById('saved-links-download').disabled
        && document.getElementById('saved-links-notice').textContent.includes('1 unsupported or unreadable entry omitted'));
      expect(await readdir(dir)).toEqual([]);
      // Trusted keyboard action on the real Options control, not a mock Blob
      // or a renderer-created file.
      await page.focus('#saved-links-download');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.getElementById('saved-links-download').disabled
        && document.getElementById('saved-links-notice').textContent.includes('JSON download requested'));

      let name;
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const files = await readdir(dir);
        if (files.length === 1 && /^arcify-saved-links-\d{4}-\d{2}-\d{2}\.json$/.test(files[0])) { name = files[0]; break; }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      expect(name).toBeDefined();
      const json = await readFile(join(dir, name), 'utf8');
      expect(JSON.parse(json)).toEqual({
        schemaVersion: 2, inventoryOnly: true, included: ['favorites','archive','savedSplits'],
        favorites: fixture.persistentFavorites.map(({title,url}) => ({title,url})),
        archive: [{ title: 'Updated archived title', url: updatedArchive[0].url }],
        savedSplits: [{ name: fixture.savedSplitRecipesV1[0].name, pages: fixture.savedSplitRecipesV1[0].pages }],
        omitted: { favorites: 0, archive: 1, savedSplits: 0 }
      });
      expect(json).not.toContain('-qa-id');
      expect(json).not.toContain('Unsupported browser page');
      expect(await page.evaluate(async names => chrome.storage.local.get(names), keys)).toEqual(before);
      expect(await page.evaluate(async () => (await chrome.tabs.query({})).some(tab =>
        [tab.url,tab.pendingUrl].some(url => url?.includes('inventory-qa.invalid'))))).toBe(false);
      expect(await page.evaluate(() => window.inventoryQaEvents)).toEqual({ listChanges: 0, fixtureNavigations: 0 });
      await page.close();
    } finally {
      await browser?.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 60000);

  test('genuine category controls export only selected private lists and invalidate a prepared scope without mutation', async () => {
    const dir=await mkdtemp(join(tmpdir(),'arcify-saved-links-scope-e2e-'));
    let browser;
    try {
      const launched=await launchBrowserWithExtension();browser=launched.browser;
      await browser.defaultBrowserContext().setDownloadBehavior({policy:'allow',downloadPath:dir});
      const page=await openOptionsPage(browser,launched.extensionId);await page.bringToFront();
      await page.waitForFunction(()=>chrome.extension.inIncognitoContext===false&&document.visibilityState==='visible'
        && !document.getElementById('saved-links-prepare').disabled);
      const fields=['favorites','archive','savedSplits'].map(category=>'saved-links-include-'+category);
      expect(await page.evaluate(fields=>fields.map(id=>document.getElementById(id).checked),fields)).toEqual([true,true,true]);
      await page.evaluate(fields=>{
        const seen=window.inventoryScopeEvents={scope:[],listChanges:[],syncChanges:0,fixtureNavigations:0};
        for(const id of fields){
          const element=document.getElementById(id);element.addEventListener('change',event=>{
            seen.scope.push({id,checked:element.checked,trusted:event.isTrusted,exact:event.target===element});
          });
        }
        chrome.storage.onChanged.addListener((changes,area)=>{
          if(area==='sync')seen.syncChanges++;
          if(area==='local')for(const key of ['persistentFavorites','archivedTabs','savedSplitRecipesV1','inventorySyntheticUnrelated']){
            if(Object.hasOwn(changes,key))seen.listChanges.push(key);
          }
        });
        const fixturePage=(...urls)=>{if(urls.some(url=>typeof url==='string'&&url.includes('inventory-qa.invalid')))seen.fixtureNavigations++;};
        chrome.tabs.onCreated.addListener(tab=>fixturePage(tab.url,tab.pendingUrl));
        chrome.tabs.onUpdated.addListener((_id,info,tab)=>fixturePage(info.url,tab.url,tab.pendingUrl));
      },fields);
      // Establish the seed's actual native change receipt before measuring
      // user actions, rather than racing its asynchronous broadcast.
      await page.evaluate(async data=>chrome.storage.local.set(data),fixture);
      await page.waitForFunction(names=>names.every(key=>window.inventoryScopeEvents.listChanges.includes(key)),{polling:50},keys);
      expect(await page.evaluate(async names=>chrome.storage.local.get(names),keys)).toEqual(fixture);
      const syncBefore=await page.evaluate(()=>chrome.storage.sync.get(null));
      await page.evaluate(()=>{window.inventoryScopeEvents.listChanges=[];window.inventoryScopeEvents.syncChanges=0;});
      const click=category=>page.click('#saved-links-include-'+category);
      const prepareSubset=async()=>{
        await page.click('#saved-links-prepare');
        await page.waitForFunction(()=>!document.getElementById('saved-links-download').disabled
          && document.getElementById('saved-links-notice').textContent.includes('Prepared 2 Favorite links and 1 saved Split View. Excluded: Archive links.'));
      };
      await click('archive');await prepareSubset();expect(await readdir(dir)).toEqual([]);
      await click('savedSplits');await page.waitForFunction(()=>document.getElementById('saved-links-download').disabled);
      await click('savedSplits');expect(await page.$eval('#saved-links-download',el=>el.disabled)).toBe(true);
      await click('favorites');await click('savedSplits');
      expect(await page.$eval('#saved-links-prepare',el=>el.disabled)).toBe(true);
      expect(await page.$eval('#saved-links-notice',el=>el.textContent)).toContain('Choose at least one');
      expect(await readdir(dir)).toEqual([]);
      await click('favorites');await click('savedSplits');await prepareSubset();
      expect(await readdir(dir)).toEqual([]);
      await page.evaluate(async archive=>chrome.storage.local.set({archivedTabs:archive}),updatedArchive);
      await page.waitForFunction(()=>window.inventoryScopeEvents.listChanges.includes('archivedTabs'));
      // Only the fixture changed the excluded Archive list. The selected
      // prepared snapshot remains valid and does not include this list.
      expect(await page.$eval('#saved-links-download',el=>el.disabled)).toBe(false);
      const before=await page.evaluate(async names=>chrome.storage.local.get(names),keys);
      expect(before).toEqual({...fixture,archivedTabs:updatedArchive});
      expect(await page.evaluate(()=>window.inventoryScopeEvents.listChanges)).toEqual(['archivedTabs']);
      await page.focus('#saved-links-download');await page.keyboard.press('Enter');
      await page.waitForFunction(()=>document.getElementById('saved-links-download').disabled
        && document.getElementById('saved-links-notice').textContent.includes('JSON download requested'));
      let name;const deadline=Date.now()+10000;
      while(Date.now()<deadline){
        const files=await readdir(dir);
        if(files.length===1&&/^arcify-saved-links-\d{4}-\d{2}-\d{2}\.json$/.test(files[0])){name=files[0];break;}
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      expect(name).toBeDefined();const json=await readFile(join(dir,name),'utf8');
      expect(JSON.parse(json)).toEqual({
        schemaVersion:2,inventoryOnly:true,included:['favorites','savedSplits'],
        favorites:fixture.persistentFavorites.map(({title,url})=>({title,url})),
        savedSplits:[{name:fixture.savedSplitRecipesV1[0].name,pages:fixture.savedSplitRecipesV1[0].pages}],
        omitted:{favorites:0,savedSplits:0}
      });
      expect(json).not.toContain('Updated archived title');expect(json).not.toContain('archive-qa-id');
      expect(json).not.toContain('inventory-qa.invalid/archived');
      expect(await page.evaluate(async names=>chrome.storage.local.get(names),keys)).toEqual(before);
      expect(await page.evaluate(()=>chrome.storage.sync.get(null))).toEqual(syncBefore);
      expect(await page.evaluate(()=>window.inventoryScopeEvents)).toEqual({
        scope:[
          {id:fields[1],checked:false,trusted:true,exact:true},
          {id:fields[2],checked:false,trusted:true,exact:true},
          {id:fields[2],checked:true,trusted:true,exact:true},
          {id:fields[0],checked:false,trusted:true,exact:true},
          {id:fields[2],checked:false,trusted:true,exact:true},
          {id:fields[0],checked:true,trusted:true,exact:true},
          {id:fields[2],checked:true,trusted:true,exact:true}
        ],listChanges:['archivedTabs'],syncChanges:0,fixtureNavigations:0
      });
      expect(await page.evaluate(async ()=>(await chrome.tabs.query({})).some(tab=>
        [tab.url,tab.pendingUrl].some(url=>url?.includes('inventory-qa.invalid'))))).toBe(false);
      await page.close();
    } finally { await browser?.close();await rm(dir,{recursive:true,force:true}); }
  },60000);
});
