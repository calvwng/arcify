"""Verify Arcify's exact unpacked distribution and manifest against its ZIP.

No extraction: compare every regular file and reject ambiguous archive entries
before reading them. The receipt identifies the checked-out source commit when
CI supplies GITHUB_SHA; local checks may omit that identity.
"""
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import zipfile


REQUIRED = frozenset({
    'manifest.json', 'background.js', 'sidebar.js', 'sidebar.html',
    'options.js', 'options.html', 'onboarding.js',
    'installation-onboarding.js', 'assets/icon.png',
})


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def canonical_name(name):
    path = PurePosixPath(name)
    if (not name or path.is_absolute() or '\\' in name or ':' in name
            or '\0' in name or '..' in path.parts or path.as_posix() != name
            or name == '.'):
        raise ValueError('Unsafe or noncanonical package path')
    return name


def verify_package(archive_path, build_path, source_manifest):
    build = Path(build_path)
    if not build.is_dir() or build.is_symlink():
        raise ValueError('Build must be a real directory')
    expected = {}
    directories = set()
    for path in build.rglob('*'):
        name = canonical_name(path.relative_to(build).as_posix())
        if any(part.startswith('.') for part in PurePosixPath(name).parts):
            raise ValueError('Build must not contain hidden files or directories')
        if path.is_symlink():
            raise ValueError('Build must not contain symbolic links')
        if path.is_dir():
            directories.add(name)
        elif path.is_file():
            expected[name] = path.read_bytes()
        else:
            raise ValueError('Build must contain only regular files and directories')
    if not REQUIRED.issubset(expected):
        raise ValueError('Build is missing required Arcify entry files')
    manifest_bytes = Path(source_manifest).read_bytes()
    if expected.get('manifest.json') != manifest_bytes:
        raise ValueError('Built manifest differs from source')
    manifest = json.loads(manifest_bytes)
    if (not isinstance(manifest, dict) or manifest.get('manifest_version') != 3
            or not isinstance(manifest.get('version'), str)
            or not manifest['version']):
        raise ValueError('Invalid extension manifest version')

    archive_bytes = Path(archive_path).read_bytes()
    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
        seen = set()
        actual = set()
        for info in archive.infolist():
            is_dir = info.is_dir()
            raw = info.filename
            if raw != info.orig_filename:
                raise ValueError('ZIP entry name was truncated or transformed')
            name = canonical_name(raw[:-1] if is_dir else raw)
            if name in seen:
                raise ValueError('Duplicate file or directory ZIP entry')
            seen.add(name)
            file_type = stat.S_IFMT(info.external_attr >> 16)
            if file_type not in (0, stat.S_IFDIR if is_dir else stat.S_IFREG):
                raise ValueError('ZIP entry is not a regular file or directory')
            if is_dir:
                if (name not in directories or info.file_size != 0
                        or archive.read(info) != b''):
                    raise ValueError('Unexpected directory ZIP entry')
                continue
            # Refuse unknown or oversized entries before decompression.
            if name not in expected or info.file_size != len(expected[name]):
                raise ValueError('ZIP files or sizes differ from build')
            if archive.read(info) != expected[name]:
                raise ValueError('ZIP file bytes differ from build')
            actual.add(name)
        if actual != set(expected):
            raise ValueError('ZIP is missing built files')

    source_commit = os.environ.get('GITHUB_SHA')
    if source_commit is not None and not re.fullmatch(r'[0-9a-f]{40}', source_commit):
        raise ValueError('Invalid checked-out source commit')
    return {
        'sourceCommit': source_commit,
        'manifestVersion': manifest['manifest_version'],
        'extensionVersion': manifest['version'],
        'files': [{'path': name, 'sha256': sha256(data), 'bytes': len(data)}
                  for name, data in sorted(expected.items())],
        'zipSha256': sha256(archive_bytes),
    }


if __name__ == '__main__':
    if len(sys.argv) != 4:
        raise SystemExit('Usage: verify-package.py archive.zip dist source-manifest.json')
    print(json.dumps(verify_package(*sys.argv[1:]), indent=2))
