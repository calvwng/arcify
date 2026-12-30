import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { describeCollapsedFolder, safeFolderPreviewTitle, setFolderPreview, updateFolderPreviewName, paintFolderPreview } from '../../sidebar-folder-preview.js';

test('summarizes only three immediate saved entries in the requested display order', () => {
    const folder = { title: 'Nested', get children() { throw Error('Descendant read is forbidden'); } };
    const children = [{ title: 'One', url: 'https://example.test/one' }, folder,
        { title: 'Three', url: 'https://example.test/three' }, { title: 'Four', url: 'https://example.test/four' },
        { title: 'Five', url: 'https://example.test/five' }];
    const bounded = new Proxy(children, { get(target, key) {
        if (key === '3' || key === '4') throw Error('Forward preview inspected an omitted slot');
        return Reflect.get(target, key);
    }});
    assert.equal(describeCollapsedFolder(bounded), '5 saved items: One; Nested (folder); Three; 2 more');
    assert.equal(describeCollapsedFolder(children, true), '5 saved items: Five; Four; Three; 2 more');
    assert.equal(describeCollapsedFolder([]), '0 saved items');
    assert.equal(describeCollapsedFolder([{ title: 'Only saved', url: 'https://example.test/' }]), '1 saved item: Only saved');
    const marker = 'chrome-extension://fixture/saved-split.html#id';
    assert.equal(describeCollapsedFolder([{ title: 'Raw recipe link', url: marker }], false, value => value === marker), '1 saved item: Saved Split View');
    assert.equal(describeCollapsedFolder([{ title: '', url: marker }], false, value => value === marker), '1 saved item: Saved Split View');
});
test('title hints never substitute URLs, retain controls/bidi newlines, or reveal oversized raw content', () => {
    for (const title of [undefined, '', '    ', 'https://private.test/private?token=secret',
        'private.test/private?token=secret', 'Read https://other.test/link', '//internal.test/route',
        'mailto:hidden@example.test', '127.0.0.1:1234/private', 'localhost:1234/private', 'file:///private/secret',
        'javascript:alert(1)', 'chrome-extension://secret/saved-split.html#id',
        'Read (data:text/plain,SECRET)', 'Read (javascript:SECRET)', 'Read [blob:SECRET]',
        'Note tel:123', 'prefix custom:SECRET', 'Read (//internal.test/path)', 'Read [::1]:8090/private']) {
        assert.equal(safeFolderPreviewTitle(title, 'Untitled bookmark'), 'Untitled bookmark');
    }
    assert.equal(safeFolderPreviewTitle('url-without-scheme', 'Untitled bookmark', 'url-without-scheme', 'Saved bookmark'), 'Saved bookmark');
    assert.equal(safeFolderPreviewTitle('Read [known-opaque-address]', 'Untitled bookmark', 'known-opaque-address', 'Saved bookmark'), 'Saved bookmark');
    assert.equal(safeFolderPreviewTitle('Topic: follow-up', 'Untitled bookmark'), 'Topic: follow-up');
    assert.equal(safeFolderPreviewTitle('Read '+('x'.repeat(100)), 'Untitled bookmark', 'x'.repeat(10000), 'Saved bookmark'), 'Saved bookmark');
    assert.equal(safeFolderPreviewTitle('https://private.test/hidden', 'Untitled folder', undefined, 'Folder'), 'Folder');
    assert.equal(safeFolderPreviewTitle('One\u0000\u202e\u2028\tTwo', 'Untitled bookmark'), 'One Two');
    assert.equal(safeFolderPreviewTitle('A'.repeat(600), 'Untitled bookmark'), 'A'.repeat(47) + '…');
    assert.equal(safeFolderPreviewTitle('😀'.repeat(100), 'Untitled bookmark'), '😀'.repeat(47) + '…');
    assert.equal(describeCollapsedFolder([{ title: '', url: 'https://secret.test/sensitive' }, { title: '', children: [] }]), '2 saved items: Untitled bookmark; Untitled folder (folder)');
});

test('only collapsed, nonediting metadata annotates the existing toggle and title via attributes', () => {
    const { document } = parseHTML('<div class="folder collapsed"><div class="folder-header"><span class="folder-title"></span><button class="folder-toggle" aria-expanded="false"></button></div><div class="folder-content"></div></div>');
    const folder = document.querySelector('.folder'), button = folder.querySelector('button'), title = folder.querySelector('.folder-title');
    const markup = '<img src=x onerror=alert(1)>';
    setFolderPreview(folder,{title:'Sample', contents:[{title:markup,url:'https://example.test/'}]});
    assert.equal(button.getAttribute('aria-label'), 'Expand folder: Sample');
    assert.equal(button.getAttribute('aria-description'), '1 saved item: '+markup);
    assert.equal(title.getAttribute('title'), '1 saved item: '+markup);
    assert.equal(folder.querySelector('img'), null);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    folder.classList.remove('collapsed'); paintFolderPreview(folder);
    assert.equal(button.getAttribute('aria-label'), 'Collapse folder: Sample');
    assert.equal(button.hasAttribute('aria-description'), false);
    assert.equal(title.hasAttribute('title'), false);
    folder.classList.add('collapsed'); updateFolderPreviewName(folder, 'Sample', true);
    assert.equal(button.hasAttribute('aria-description'), false);
    assert.equal(title.hasAttribute('title'), false);
    updateFolderPreviewName(folder,'Renamed',false);
    assert.equal(button.getAttribute('aria-label'), 'Expand folder: Renamed');
    assert.equal(button.getAttribute('aria-description'), '1 saved item: '+markup);
    assert.equal(button.getAttribute('aria-expanded'), 'false');
});

test('searchable saved folders retain their accessible summary through rename and recollapse', () => {
    const { document } = parseHTML('<div class="folder collapsed"><div class="folder-header"><span class="folder-title"></span><button class="folder-toggle" title="Toggle folder"></button></div></div>');
    const folder = document.querySelector('.folder');
    const button = folder.querySelector('button'), title = folder.querySelector('.folder-title');
    const preview = { title: 'Outer', contents: [{ title: 'Inner', children: [] }] };
    setFolderPreview(folder, preview);
    assert.equal(title.getAttribute('title'), '1 saved item: Inner (folder)');
    setFolderPreview(folder, { ...preview, showNativeTooltip: false });
    function checkCollapsed(name) {
        assert.equal(button.getAttribute('aria-label'), 'Expand folder: ' + name);
        assert.equal(button.getAttribute('aria-description'), '1 saved item: Inner (folder)');
        assert.equal(title.hasAttribute('title'), false);
        assert.equal(button.hasAttribute('title'), false);
    }
    checkCollapsed('Outer');
    folder.classList.remove('collapsed');
    paintFolderPreview(folder);
    assert.equal(button.getAttribute('title'), 'Collapse folder: Outer');
    assert.equal(button.hasAttribute('aria-description'), false);
    folder.classList.add('collapsed');
    updateFolderPreviewName(folder, 'Renamed', true);
    assert.equal(button.hasAttribute('aria-description'), false);
    updateFolderPreviewName(folder, 'Renamed', false);
    checkCollapsed('Renamed');
});

test('ordinary and malformed giant URLs bypass the Split marker parser, and marker fragments are bounded', () => {
    const probe = [];
    const detect = url => { probe.push(url); return url.startsWith('chrome-extension://fixture/saved-split.html#'); };
    const large = 'x'.repeat(200000);
    assert.equal(describeCollapsedFolder([{ title:'Ordinary',url:'https://example.test/'+large }, {title:'Data',url:'data:text/plain,'+large},
        {title:'Not a marker',url:'chrome-extension://fixture/saved-split.html.extra#'+large}],false,detect),
        '3 saved items: Ordinary; Data; Not a marker');
    assert.deepEqual(probe,[]);
    assert.equal(describeCollapsedFolder([{title:'',url:'chrome-extension://fixture/saved-split.html#'+large}],false,detect),
        '1 saved item: Saved Split View');
    assert.equal(probe.length,1); assert.equal(probe[0].length,128);
    assert.equal(safeFolderPreviewTitle('x'.repeat(10000),'Untitled bookmark','x'.repeat(10000),'Saved bookmark'),'Saved bookmark');
});
