import hashlib
import importlib.util
import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch
import warnings
import zipfile

spec = importlib.util.spec_from_file_location('verify_package', Path(__file__).with_name('verify-package.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

MANIFEST = b'{"manifest_version":3,"version":"5.1.0"}'
FILES = {
    'manifest.json': MANIFEST, 'background.js': b'worker',
    'sidebar.js': b'sidebar', 'sidebar.html': b'<main>',
    'options.js': b'opts', 'options.html': b'<main>',
    'assets/example.bin': b'\x00\x01\xff', 'assets/icon.png': b'icon',
    'onboarding.js': b'onboard', 'installation-onboarding.js': b'install',
}


class PackageVerification(unittest.TestCase):
    def fixture(self, root, files=None, source=MANIFEST):
        build = root / 'dist'
        build.mkdir()
        files = dict(FILES if files is None else files)
        for name, data in files.items():
            path = build / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        manifest = root / 'manifest.json'
        manifest.write_bytes(source)
        archive = root / 'arcify-extension.zip'
        return build, manifest, archive, files

    def write_zip(self, archive, files, extra=None, mark_dir=True):
        with warnings.catch_warnings():
            warnings.simplefilter('ignore', UserWarning)  # Deliberate duplicates.
            with zipfile.ZipFile(archive, 'w') as output:
                if mark_dir:
                    output.writestr('assets/', b'')
                for name, data in files.items():
                    output.writestr(name, data)
                if extra:
                    output.writestr(*extra)

    def test_exact_package_with_or_without_directory_markers(self):
        for mark_dir in (True, False):
            with self.subTest(mark_dir=mark_dir), tempfile.TemporaryDirectory() as temp:
                build, source, archive, files = self.fixture(Path(temp))
                self.write_zip(archive, files, mark_dir=mark_dir)
                with patch.dict(os.environ, {'GITHUB_SHA': 'a' * 40}, clear=True):
                    receipt = module.verify_package(archive, build, source)
                self.assertEqual(receipt['sourceCommit'], 'a' * 40)
                self.assertEqual(receipt['manifestVersion'], 3)
                self.assertEqual(receipt['extensionVersion'], '5.1.0')
                self.assertEqual(receipt['zipSha256'], hashlib.sha256(archive.read_bytes()).hexdigest())
                self.assertEqual(receipt['files'], [
                    {'path': name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
                    for name, data in sorted(files.items())
                ])

    def test_rejects_missing_extra_changed_duplicate_or_unsafe_entries(self):
        cases = (
            'missing', 'extra', 'changed', 'duplicate-file', 'duplicate-dir',
            'file-dir-alias', 'unexpected-dir', 'nonempty-dir', 'traversal',
            'absolute', 'backslash', 'drive', 'dot', 'double-slash', 'archive-symlink',
            'archive-special',
        )
        for case in cases:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as temp:
                build, source, archive, files = self.fixture(Path(temp))
                extra = None
                if case == 'missing':
                    del files['assets/example.bin']
                elif case == 'extra':
                    extra = ('unused.js', b'other')
                elif case == 'changed':
                    files['background.js'] = b'WRONG!'
                elif case == 'duplicate-file':
                    extra = ('background.js', files['background.js'])
                elif case == 'duplicate-dir':
                    extra = ('assets/', b'')
                elif case == 'file-dir-alias':
                    extra = ('background.js/', b'')
                elif case == 'unexpected-dir':
                    extra = ('extra/', b'')
                elif case == 'nonempty-dir':
                    extra = ('assets/', b'data')
                elif case in {'traversal', 'absolute', 'backslash', 'drive', 'dot', 'double-slash'}:
                    extra = ({
                        'traversal': '../outside', 'absolute': '/outside',
                        'backslash': 'assets\\example.bin', 'drive': 'C:outside',
                        'dot': './background.js', 'double-slash': 'assets//example.bin',
                    }[case], b'bad')
                else:
                    node = zipfile.ZipInfo('background.js')
                    node.create_system = 3
                    node.external_attr = (
                        stat.S_IFLNK if case == 'archive-symlink' else stat.S_IFIFO
                    ) << 16
                    del files['background.js']
                    extra = (node, b'worker')
                self.write_zip(archive, files, extra, mark_dir=case != 'nonempty-dir')
                with self.assertRaises(ValueError):
                    module.verify_package(archive, build, source)

    def test_rejects_exact_zip_of_incomplete_or_mismatched_build(self):
        for case in ('missing-required', 'missing-icon', 'missing-onboarding', 'hidden-file',
                     'manifest-mismatch', 'manifest-version', 'build-symlink'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                files, source_bytes = dict(FILES), MANIFEST
                if case == 'missing-required':
                    del files['sidebar.html']
                elif case == 'missing-icon':
                    del files['assets/icon.png']
                elif case == 'missing-onboarding':
                    del files['installation-onboarding.js']
                elif case == 'hidden-file':
                    files['assets/.hidden'] = b'not uploaded'
                elif case == 'manifest-mismatch':
                    source_bytes = MANIFEST + b' '
                elif case == 'manifest-version':
                    files['manifest.json'] = source_bytes = b'{"manifest_version":2,"version":"5.1.0"}'
                build, source, archive, files = self.fixture(root, files, source_bytes)
                if case == 'build-symlink':
                    try:
                        (build / 'linked.js').symlink_to(build / 'background.js')
                    except (NotImplementedError, OSError):
                        self.skipTest('Symbolic-link creation is unavailable on this host')
                self.write_zip(archive, files)
                with self.assertRaises(ValueError):
                    module.verify_package(archive, build, source)

    def test_corrupted_file_never_gets_receipt_even_with_exact_size(self):
        with tempfile.TemporaryDirectory() as temp:
            build, source, archive, files = self.fixture(Path(temp))
            self.write_zip(archive, files)
            raw = archive.read_bytes()
            self.assertEqual(raw.count(b'worker'), 1)
            archive.write_bytes(raw.replace(b'worker', b'borked', 1))
            with self.assertRaises(zipfile.BadZipFile):
                module.verify_package(archive, build, source)

    def test_corrupted_directory_marker_never_gets_receipt(self):
        with tempfile.TemporaryDirectory() as temp:
            build, source, archive, files = self.fixture(Path(temp))
            self.write_zip(archive, files)
            # Both marker-name copies are in the ordinary archive headers.
            raw = archive.read_bytes()
            self.assertEqual(raw.count(b'assets/'), 6)
            archive.write_bytes(raw.replace(b'assets/', b'otherx/', 1))
            with self.assertRaises(zipfile.BadZipFile):
                module.verify_package(archive, build, source)

    def test_unidentified_local_check_never_invents_commit(self):
        with tempfile.TemporaryDirectory() as temp:
            build, source, archive, files = self.fixture(Path(temp))
            self.write_zip(archive, files)
            with patch.dict(os.environ, {}, clear=True):
                self.assertIsNone(module.verify_package(archive, build, source)['sourceCommit'])
            with patch.dict(os.environ, {'GITHUB_SHA': 'not-a-sha'}, clear=True):
                with self.assertRaises(ValueError):
                    module.verify_package(archive, build, source)


if __name__ == '__main__':
    unittest.main()
