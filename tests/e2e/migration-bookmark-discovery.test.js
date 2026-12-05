import { launchBrowserWithExtension, openSidebar } from './helpers/extension-helper.js';

// Start AFTER a browser import: Chrome owns these synthetic bookmark IDs.
// No access to a user profile, external URL, Arc export, or Dia is needed.
describe('Migration of an existing bookmark tree into the Arcify sidebar', () => {
  let browser, extensionId;
  beforeAll(async () => ({ browser, extensionId } = await launchBrowserWithExtension()));
  afterAll(async () => { await browser?.close(); });

  test('discovery and sidebar reload preserve hierarchy, empty folders, equal URLs and explicit-only runtime ownership', async () => {
    const page = await openSidebar(browser, extensionId);
    const fixture = await page.evaluate(async () => {
      const roots = (await chrome.bookmarks.search({ title: 'Arcify' })).filter(b => !b.url && b.title === 'Arcify');
      if (roots.length !== 1) throw Error('Expected exactly one existing Arcify bookmark root');
      const root = roots[0];
      await chrome.storage.sync.set({ invertTabOrder: false });
      const space = await chrome.bookmarks.create({ parentId: root.parentId, title: 'Migration rehearsal' });
      const expected = [];
      async function add(parentId, title, url) {
        const b = await chrome.bookmarks.create({ parentId, title, ...(url ? { url } : {}) });
        expected.push({ id: b.id, parent: parentId, title, url: url || null });
        return b.id;
      }
      const same = 'https://arcify-migration.invalid/shared';
      await add(space.id, 'First & original', same);
      const projects = await add(space.id, 'Projects');
      const sub = await add(projects, 'Nested');
      await add(sub, 'Third', 'https://arcify-migration.invalid/third');
      await add(projects, 'Empty');
      await add(space.id, 'Second, same address', same);
      const favorites = await add(space.id, 'Favorites');
      await add(favorites, 'Saved favorite link', 'https://arcify-migration.invalid/favorite');
      const today = await add(space.id, 'Today Tabs');
      await add(today, 'Saved today link', 'https://arcify-migration.invalid/today');
      const beforeFavorites = (await chrome.storage.local.get('persistentFavorites')).persistentFavorites ?? [];
      await chrome.bookmarks.move(space.id, { parentId: root.id });
      return { folder: space.id, expected, beforeFavorites };
    });
    let savedSpaceId;
    for (let pass = 0; pass < 2; pass++) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(async folder => {
        const { spaces = [] } = await chrome.storage.local.get('spaces');
        const ours = spaces.find(s => s.bookmarkFolderId === folder);
        return ours && [...document.querySelectorAll('#spaceSwitcher button[data-space-id]')]
          .some(button => button.dataset.spaceId === ours.id);
      }, {}, fixture.folder);
      const spaceId = await page.evaluate(async folder =>
        (await chrome.storage.local.get('spaces')).spaces.find(s => s.bookmarkFolderId === folder).id, fixture.folder);
      if (pass === 0) savedSpaceId = spaceId;
      expect(spaceId).toBe(savedSpaceId);
      await page.click(`#spaceSwitcher button[data-space-id="${spaceId}"]`);
      const section = `.space.active[data-space-id="${spaceId}"] [data-tab-type="pinned"]`;
      await page.waitForFunction((sel, last) => document.querySelector(sel)?.querySelector(`[data-bookmark-id="${last}"]`),
        {}, section, fixture.expected.at(-1).id);
      const actual = await page.evaluate(async ({ section, fixture }) => {
        const container = document.querySelector(section);
        const rows = [...container.querySelectorAll('.folder[data-bookmark-id], .tab[data-bookmark-id]')];
        const shown = rows.map(row => {
          const folder = row.matches('.folder');
          return { id: row.dataset.bookmarkId, parent: row.parentElement.closest('.folder')?.dataset.bookmarkId ?? fixture.folder,
            title: row.querySelector(folder ? '.folder-title' : '.tab-title-display').textContent,
            url: folder ? null : row.dataset.url };
        });
        const [tree] = await chrome.bookmarks.getSubTree(fixture.folder);
        const native = [];
        function walk(node) {
          for (const child of node.children ?? []) {
            native.push({ id: child.id, parent: child.parentId, title: child.title, url: child.url ?? null });
            walk(child);
          }
        }
        walk(tree);
        const { spaces, persistentFavorites } = await chrome.storage.local.get(['spaces', 'persistentFavorites']);
        return { shown, native, favorites: persistentFavorites ?? [],
          associatedSpaceIds: spaces.filter(s => s.bookmarkFolderId === fixture.folder).map(s => s.id),
          allLinksClosed: rows.filter(r => r.matches('.tab')).every(r => r.classList.contains('bookmark-only') && !r.hasAttribute('data-tab-id')),
          opened: (await chrome.tabs.query({})).filter(t => [t.url,t.pendingUrl].some(url => url?.startsWith('https://arcify-migration.invalid/'))).length };
      }, { section, fixture });
      expect(actual.native).toEqual(fixture.expected);
      expect(actual.shown).toEqual(fixture.expected);
      expect(actual.associatedSpaceIds).toEqual([savedSpaceId]);
      expect(actual.favorites).toEqual(fixture.beforeFavorites);
      expect(actual.allLinksClosed).toBe(true);
      expect(actual.opened).toBe(0);
    }
  });
});
