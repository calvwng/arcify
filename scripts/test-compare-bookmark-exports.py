import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('compare-bookmark-exports.py')
SAMPLE = (SCRIPT.parent.parent / 'docs/fixtures/arc-migration-rehearsal.html').read_text(encoding='utf-8')
SAME = 'https://migration-sample.invalid/same'
SECRET = 'PrivateTitleOne'
SPACE = 'Sample Migration Space'


class ExportComparison(unittest.TestCase):
    def run_files(self, a=SAMPLE, b=SAMPLE, *args, same=False):
        with tempfile.TemporaryDirectory() as d:
            one, two = Path(d) / 'source-private.html', Path(d) / 'dest-private.html'
            one.write_bytes(a.encode('utf-8') if isinstance(a, str) else a)
            if same:
                os.link(one, two)
            else:
                two.write_bytes(b.encode('utf-8') if isinstance(b, str) else b)
            before = [p.read_bytes() for p in (one, two)]
            proc = subprocess.run([sys.executable, SCRIPT, one, two, *args], capture_output=True, text=True)
            self.assertEqual([p.read_bytes() for p in (one, two)], before)
            self.assertEqual(set(os.listdir(d)), {one.name, two.name})
            output = proc.stdout + proc.stderr
            for private in (SECRET, SAME, 'source-private', 'dest-private', d):
                self.assertNotIn(private, output)
            return proc.returncode, output

    def test_wrappers_and_bookmark_metadata(self):
        wrapped = SAMPLE.replace('<H3>Sample Migration Space</H3>', '<H3>Wrapper</H3><DL><p><DT><H3>Sample Migration Space</H3>') + '</DL>'
        decorated = wrapped.replace('<A HREF=', '<A ADD_DATE="12345" ICON="data:image/png;base64,AA==" HREF=')
        code, out = self.run_files(SAMPLE, decorated, '--folder', SPACE)
        self.assertEqual(code, 0)
        self.assertIn('5 links, 5 folders', out)
        self.assertEqual(self.run_files(SAMPLE, wrapped)[0], 1)

    def test_missing_empty_folder_from_real_fixture_shape(self):
        # The native import receipt lost Projects/Empty only. This text is a
        # synthetic reconstruction, not a browser-generated re-export.
        b = SAMPLE.replace('      <DT><H3>Empty</H3>\n      <DL><p>\n      </DL><p>\n', '')
        code, out = self.run_files(SAMPLE, b, '--folder', SPACE)
        self.assertEqual(code, 1)
        self.assertIn('Source: 5 links, 5 folders. Scratch: 5 links, 4 folders.', out)
        self.assertIn('root/2/2: child count differs', out)

    def test_same_counts_do_not_prove_the_same_tree(self):
        def swap(s, a, b):
            return s.replace(a, 'TEMP_MARKER').replace(b, a).replace('TEMP_MARKER', b)
        for changed in [
            SAMPLE.replace('Third</A>', SECRET + '</A>'),
            SAMPLE.replace(SAME, 'https://migration-sample.invalid/elsewhere', 1),
            swap(SAMPLE, 'First &amp; original', 'Second, same address'),
            swap(SAMPLE, 'Nested</H3>', 'Favorites</H3>'),
            SAMPLE.replace('First &amp; original', 'First &#38; original').replace('Second, same address', 'First &amp; original'),
        ]:
            with self.subTest():
                code, out = self.run_files(SAMPLE, changed, '--folder', SPACE)
                self.assertEqual(code, 1)
                self.assertIn('Source: 5 links, 5 folders. Scratch: 5 links, 5 folders.', out)

    def test_entities_and_metadata_not_identity(self):
        self.assertEqual(self.run_files(SAMPLE, '\ufeff' + SAMPLE.replace('&amp;', '&#38;'))[0], 0)

    def test_ambiguous_or_missing_roots_not_verified(self):
        for b,n in [(SAMPLE.replace('Empty</H3>', SPACE + '</H3>'), 2), (SAMPLE.replace(SPACE, SECRET), 0)]:
            code, out = self.run_files(SAMPLE, b, '--folder', SPACE)
            self.assertEqual(code, 2); self.assertIn(f'found {n}', out)

    def test_explicit_source_and_scratch_paths_disambiguate_multiple_profiles(self):
        def document(groups):
            def nested(title, children):
                return '<DT><H3>' + title + '</H3><DL>' + children + '</DL>'
            return '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL>' + ''.join(
                nested(profile, nested('Personal', '<DT><A HREF="' + url + '">' + label + '</A>'))
                for profile, label, url in groups) + '</DL>'
        a = document([('Profile A', SECRET, SAME), ('Profile B', 'Different', 'https://example.test/two')])
        b = document([('Imported A', SECRET, SAME), ('Imported B', 'Different', 'https://example.test/two')])
        self.assertEqual(self.run_files(a, b, '--folder', 'Personal')[0], 2)
        args = ('--source-path', 'Profile A', 'Personal', '--scratch-path', 'Imported A', 'Personal')
        code, out = self.run_files(a, b, *args)
        self.assertEqual(code, 0); self.assertIn('1 link, 0 folders', out)
        self.assertEqual(self.run_files(a, b, *args[:-2], 'Imported B', 'Personal')[0], 1)
        self.assertEqual(self.run_files(a.replace('Profile A', 'Source / One'), b, '--source-path', 'Source / One',
                                       'Personal', '--scratch-path', 'Imported A', 'Personal')[0], 0)
        # Repeated sibling names and non-child matches must not pick an arbitrary destination.
        other = '<DT><H3>Personal</H3><DL></DL>'
        duplicate_child = b.replace('</DL></DL>', '</DL>' + other + '</DL>', 1)
        self.assertEqual(self.run_files(a, duplicate_child, *args)[0], 2)
        ambiguous = b.replace('Imported B', 'Imported A')
        self.assertEqual(self.run_files(a, ambiguous, *args)[0], 2)
        self.assertEqual(self.run_files(a, b, '--source-path', 'Profile A', 'Missing', 'Personal',
                                       '--scratch-path', 'Imported A', 'Personal')[0], 2)
        self.assertEqual(self.run_files(a, b, '--source-path', 'Profile A',
                                       '--scratch-path', 'Imported A')[0], 2)

    def test_path_modes_are_explicit_and_do_not_echo_private_names(self):
        for args in [('--source-path', SECRET), ('--scratch-path', SECRET),
                     ('--folder', SPACE, '--source-path', SECRET, '--scratch-path', SECRET),
                     ('--misspelled-option', SECRET), ('--folder', SECRET, '--folder', SPACE),
                     ('--source-path', SPACE, '--scratch-path', SPACE, '--scratch-path', SPACE)]:
            code, out = self.run_files(SAMPLE, SAMPLE, *args)
            self.assertEqual(code, 2)
            self.assertIn('NOT VERIFIED', out)

    def test_unsupported_format_not_reported_as_empty_match(self):
        for bad in ['', '# Arc Data Export', '<html></html>', SAMPLE[:SAMPLE.rfind('</DL>')], SAMPLE.replace('<DT><A ', '<DT><HR><A ', 1),
                    SAMPLE.replace('<DT><A ', '<DT><A HREF="extra" ', 1), b'\xff\xfe',
                    SAMPLE.replace('First &amp; original', '<em>' + SECRET + '</em>')]:
            with self.subTest():
                code, out = self.run_files(bad, bad)
                self.assertEqual(code, 2)
                self.assertIn('NOT VERIFIED', out)

    def test_same_file_is_not_independent_evidence(self):
        code, out = self.run_files(same=True)
        self.assertEqual(code, 2)
        self.assertIn('same file twice', out)


if __name__ == '__main__':
    unittest.main()
