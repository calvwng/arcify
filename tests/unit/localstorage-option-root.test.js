import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalStorage } from '../../localstorage.js';

function bookmarksFixture(initial = []) {
    const nodes = structuredClone(initial);
    const created = [];
    let next = 200;
    const api = {
        search: async ({ title }) => structuredClone(nodes.filter(node => node.title === title)),
        getChildren: async id => structuredClone(nodes.filter(node => node.parentId === id)),
        create: async data => {const node = { ...data, id: String(++next) }; nodes.push(node); created.push(node); return structuredClone(node);}
    };
    return { api, nodes, created };
}

test('reading the Options space names on first install does not create a bookmark root', async () => {
    const f = bookmarksFixture(); globalThis.chrome = { bookmarks: f.api };
    assert.deepEqual(await LocalStorage.getSpaceNames(), []);
    assert.deepEqual(f.created, []);
});

test('racing the first Options read against real Space-folder creation cannot produce two roots', async () => {
    const f = bookmarksFixture(); globalThis.chrome = { bookmarks: f.api };
    const [, spaceFolder] = await Promise.all([LocalStorage.getSpaceNames(), LocalStorage.getOrCreateSpaceFolder('Home')]);
    const roots = f.nodes.filter(node => node.title === 'Arcify' && !node.url);
    assert.equal(roots.length, 1);
    assert.equal(spaceFolder.parentId, roots[0].id);
    assert.deepEqual(await LocalStorage.getSpaceNames(), ['Home']);
});

test('Options selection lists unique Space-folder names in order and makes no writes', async () => {
    const f = bookmarksFixture([
        { id:'link', title:'Arcify', url:'https://example.test/' },
        { id:'root', title:'Arcify' }, { id:'other', title:'Other' },
        { id:'z', title:'Zulu', parentId:'root' }, { id:'a', title:'Alpha', parentId:'root' },
        { id:'dupe', title:'Alpha', parentId:'root' }, { id:'bookmark', title:'Saved page', url:'https://example.test/', parentId:'root' },
        { id:'foreign', title:'Outside', parentId:'other' }
    ]); globalThis.chrome = { bookmarks: f.api };
    assert.deepEqual(await LocalStorage.getSpaceNames(), ['Alpha','Zulu']);
    assert.deepEqual(f.created, []);
});
