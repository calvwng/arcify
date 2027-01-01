import hashlib
import json
from pathlib import Path
import sys
root=Path(sys.argv[1])
expected=json.loads(Path(__file__).with_name('arc-files.json').read_text())
if not root.is_dir() or root.is_symlink(): raise SystemExit('Require a real QA distribution directory.')
actual={}
for entry in root.rglob('*'):
    if entry.is_symlink(): raise SystemExit('Refuse symlinks.')
    if entry.is_file():
        b=entry.read_bytes()
        actual[entry.relative_to(root).as_posix()]=[len(b),hashlib.sha256(b).hexdigest()]
if actual!=expected or len(actual)!=64: raise SystemExit('Arcify file set, length or SHA-256 differs.')
print('64/64 match the approved Arcify peer.')
