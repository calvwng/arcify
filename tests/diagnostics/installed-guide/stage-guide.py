"""Stage a Spotlight Guide update fixture, then advance the same installed directory once."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile

spec = json.loads(Path(__file__).with_name('guide-manifest.json').read_text(encoding='utf-8'))
old_line = b'"version": "1.0.0"'
new_line = b'"version": "1.0.1"'

def refuse(message):
    raise SystemExit(message)

def linked(path):
    return path.is_symlink() or bool(getattr(path.lstat(), 'st_file_attributes', 0) & 1024)

def receipt(path):
    content = path.read_bytes()
    return [len(content), hashlib.sha256(content).hexdigest()]

def verify(directory, predecessor=False):
    if not directory.is_dir() or linked(directory):
        refuse('Expected a real directory.')
    expected = dict(spec['files'])
    if predecessor:
        expected['manifest.json'] = spec['predecessorManifest']
    actual = {}
    for path in directory.rglob('*'):
        if linked(path):
            refuse('Unexpected link in the fixture.')
        if path.is_file():
            actual[path.relative_to(directory).as_posix()] = receipt(path)
        elif not path.is_dir():
            refuse('Unexpected non-regular fixture entry.')
    if actual != expected:
        refuse('File set, lengths or digests differ from the required 99-file input.')

def switch_manifest(directory, old, new):
    path = directory / 'manifest.json'
    original = path.read_bytes()
    if original.count(old) != 1:
        refuse('Unexpected source version.')
    result = original.replace(old,new)
    if json.loads(result)['version'] != ('1.0.1' if new == new_line else '1.0.0'):
        refuse('Unexpected resulting native manifest version.')
    with tempfile.NamedTemporaryFile(dir=directory.parent, delete=False) as f:
        pending = Path(f.name)
        f.write(result)
    try:
        os.replace(pending, path)
    finally:
        pending.unlink(missing_ok=True)

def stage(source, root):
    verify(source)
    if root.exists() or root.is_symlink() or source.resolve() in root.resolve().parents:
        refuse('Use a new disposable root outside the input build.')
    root.mkdir()
    exact = root/'same-version'
    prior = root/'upgrade'
    shutil.copytree(source, exact)
    shutil.copytree(source, prior)
    switch_manifest(prior, new_line, old_line)
    verify(exact)
    verify(prior, predecessor=True)
    (root/'fixture.json').write_text(json.dumps({'root':str(root.resolve()),'tree':spec['sourceTree']}),encoding='utf-8')
    print('Verified 99 files in each of two separate directories. The upgrade arm starts at 1.0.0.')

def advance(root):
    record = root/'fixture.json'
    if not root.is_dir() or linked(root) or not record.is_file() or linked(record):
        refuse('Require the original staged disposable root.')
    if json.loads(record.read_text(encoding='utf-8')) != {'root':str(root.resolve()),'tree':spec['sourceTree']}:
        refuse('The fixture marker does not identify this root and reviewed build.')
    prior = root/'upgrade'
    verify(root/'same-version')
    verify(prior, predecessor=True)
    switch_manifest(prior, old_line, new_line)
    verify(prior)
    print('Same directory, version 1.0.1. All 99 files now match the approved candidate.')

args=sys.argv[1:]
if len(args)==3 and args[0]=='stage':
    stage(Path(args[1]),Path(args[2]))
elif len(args)==2 and args[0]=='advance':
    advance(Path(args[1]))
else:
    refuse('Usage: stage-guide.py stage <exact candidate> <new QA root> | advance <original QA root>')
