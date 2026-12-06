"""Offline structure check for two UTF-8 Netscape bookmarks HTML files (no writes)."""
import argparse
from html.parser import HTMLParser
from pathlib import Path
import sys


class Unsupported(ValueError):
    """Safe public message; do not include source text, file paths or URLs."""


class Reader(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = []
        self.lists = []
        self.header = self.seen_root = self.closed_root = self.entry = False
        self.capture = self.folder = None
        self.parts = []

    def fail(self):
        raise Unsupported("unsupported or incomplete bookmarks HTML")

    def handle_pi(self, data):
        self.fail()

    def unknown_decl(self, data):
        self.fail()

    def handle_decl(self, decl):
        if self.header or self.seen_root or decl.lower() != 'doctype netscape-bookmark-file-1':
            self.fail()
        self.header = True

    def handle_starttag(self, tag, attrs):
        if self.capture is not None:
            self.fail()
        if tag in ('meta', 'title', 'h1') and not self.seen_root:
            return
        if tag == 'p':
            return
        if not self.header or self.closed_root:
            self.fail()
        if tag == 'dl':
            if not self.seen_root:
                self.seen_root = True
                self.lists.append(self.root)
            elif self.folder is not None and len(self.lists) < 128:
                self.lists.append(self.folder)
                self.folder = None
            else:
                self.fail()
        elif tag == 'dt' and self.lists and self.folder is None and not self.entry:
            self.entry = True
        elif tag in ('a', 'h3') and self.entry:
            self.entry = False
            self.capture = tag
            self.parts = []
            if tag == 'a':
                hrefs = [v for k, v in attrs if k == 'href']
                if len(hrefs) != 1 or not hrefs[0]:
                    self.fail()
                self.href = hrefs[0]
        else:
            self.fail()

    def handle_data(self, data):
        if self.capture:
            self.parts.append(data)
        elif self.seen_root and data.strip():
            self.fail()

    def handle_endtag(self, tag):
        if self.capture is not None:
            if tag != self.capture:
                self.fail()
            title = ''.join(self.parts)
            if tag == 'h3':
                self.folder = []
                self.lists[-1].append(('folder', title, self.folder))
            else:
                self.lists[-1].append(('link', title, self.href))
            self.capture = None
        elif tag == 'dl' and self.lists and self.folder is None and not self.entry:
            self.lists.pop()
            self.closed_root = not self.lists
        elif tag not in ('p', 'dt', 'h1', 'title'):
            self.fail()

    def finish(self, html):
        self.feed(html)
        self.close()
        if not self.closed_root or self.lists or self.capture or self.folder is not None or self.entry or self.rawdata:
            self.fail()
        return self.root


def read(path):
    if not path.is_file():
        raise Unsupported('not a regular file')
    with path.open('rb') as f:
        data = f.read(64 * 1024 * 1024 + 1)
    if len(data) > 64 * 1024 * 1024:
        raise Unsupported('file exceeds the 64 MiB limit')
    try:
        return Reader().finish(data.decode('utf-8-sig'))
    except UnicodeError:
        raise Unsupported('not a UTF-8 bookmarks export') from None
    except AssertionError:
        raise Unsupported('unsupported or incomplete bookmarks HTML') from None


def folders(rows):
    for kind, title, value in rows:
        if kind == 'folder':
            yield title, value
            yield from folders(value)


def select(rows, name):
    if name is None:
        return rows
    matches = [children for title, children in folders(rows) if title == name]
    if len(matches) != 1:
        raise Unsupported(f'expected exactly one matching folder; found {len(matches)}')
    return matches[0]


def counts(rows):
    links, dirs = 0, 0
    for kind, _, value in rows:
        if kind == 'folder':
            child_links, child_dirs = counts(value)
            links += child_links
            dirs += child_dirs + 1
        else:
            links += 1
    return links, dirs


def difference(left, right, path='root'):
    for index, (a, b) in enumerate(zip(left, right), 1):
        step = f'{path}/{index}'
        if a[0] != b[0]:
            return f'{step}: entry type differs'
        if a[1] != b[1]:
            return f'{step}: title or order differs'
        if a[0] == 'link':
            if a[2] != b[2]:
                return f'{step}: saved address or order differs'
        else:
            result = difference(a[2], b[2], step)
            if result:
                return result
    if len(left) != len(right):
        return f'{path}/{min(len(left), len(right)) + 1}: child count differs'
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('scratch', type=Path)
    parser.add_argument('--folder', help='Compare children of this exact, unique folder in both exports, ignoring outer wrappers.')
    args = parser.parse_args()
    try:
        if args.source.samefile(args.scratch):
            raise Unsupported('select two separate files, not the same file twice')
    except OSError:
        pass  # Report the bad input by role, without printing its path.
    except Unsupported as err:
        print(f'NOT VERIFIED: {err}', file=sys.stderr)
        return 2
    selected = []
    for label, path in [('source', args.source), ('scratch', args.scratch)]:
        try:
            selected.append(select(read(path), args.folder))
        except (Unsupported, OSError) as err:
            reason = err if isinstance(err, Unsupported) else 'cannot read file'
            print(f'NOT VERIFIED: {label}: {reason}', file=sys.stderr)
            return 2
    a, b = selected
    diff = difference(a, b)
    def summary(rows):
        links, dirs = counts(rows)
        return f"{links} link{'' if links == 1 else 's'}, {dirs} folder{'' if dirs == 1 else 's'}"
    print(f'Source: {summary(a)}. Scratch: {summary(b)}.')
    print('DIFFERENT: ' + diff if diff else 'MATCH: selected saved-link structure, titles, addresses and order.')
    return 1 if diff else 0


if __name__ == '__main__':
    raise SystemExit(main())
