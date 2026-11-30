#!/usr/bin/env python3
"""The handoff wrapper must be a single added-files-only diagnostic commit on exact #96."""
from pathlib import Path
import subprocess
import sys

ANCHOR = "a4bbd78f1e1ef00039a8232426c30656550fd7f8"
DIR = "qa/split-session/"
NAMES = {
    ".github/workflows/qa-split-session-20261130.yml",
    DIR + "materialize.py", DIR + "check-wrapper.py",
    *(DIR + tag + suffix for tag in ("01-ephemeral-control", "02-session-product", "03-revocation-hardening", "04-hosted-harness")
      for suffix in (".patch", ".commit")),
}

def check(repo):
    def git(*args):
        return subprocess.check_output(["git", "--no-replace-objects", "-C", str(repo), *args], encoding="utf-8").strip()
    if git("show", "-s", "--format=%P", "HEAD") != ANCHOR:
        raise ValueError("Expected a one-parent wrapper based on the exact published anchor")
    entries=git("diff", "--no-renames", "--name-status", "-z", ANCHOR, "HEAD").rstrip("\0").split("\0")
    statuses=entries[0::2]
    paths=entries[1::2]
    if len(paths)!=len(NAMES) or set(paths)!=NAMES or any(status != "A" for status in statuses):
        raise ValueError("Wrapper must only add all of the allowlisted diagnostic files")
    # No symlinks, submodules, or executable imports. Keep product and normal workflow trees identical to the anchor.
    for path in sorted(NAMES):
        flags=git("ls-tree","HEAD","--",path).split(None,2)[:2]
        if flags != ["100644","blob"]:
            raise ValueError("Unexpected file mode/type in wrapper: " + path)
    if git("status","--porcelain=v1"):
        raise ValueError("Expected a clean checkout")
    return len(paths)

if __name__ == "__main__":
    print(f"Verified scoped wrapper: {check(Path(sys.argv[1]))} added ordinary files.")
