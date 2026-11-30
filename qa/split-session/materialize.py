#!/usr/bin/env python3
"""Rebuild the exact two disposable gate checkouts solely from one already-reviewed Git parent and pinned text layers."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess

ANCHOR = "a4bbd78f1e1ef00039a8232426c30656550fd7f8"
ANCHOR_TREE = "16f8b90dc8381071d5c3b4433d34967c005d422f"
# slug, patch SHA-256, raw commit SHA-256, exact Git commit SHA-1, exact Git tree
LAYERS = (
    ("01-ephemeral-control", "218ea9233eb62b08201e33a84b078da2a915beac8a0cb179244d59b6d96a4e52", "87779f45d4dc79c0228ce209828c2e5d0a49cc6131e8b61947d7c738958d6528", "26b198c871c7fc1284cc61998360edcbc0c3984e", "b05c9410e0ff6d258c021bc127e5b64c78256203"),
    ("02-session-product", "f3ff1eb4f372b9964dc80356912236ac81e71b320dfb837be5ec18d63c4ee963", "c114578d4c75b17d572e29e59ae57eb0d837585cd7732fe5c4b706be5b6bbb5f", "a94566714496ed190707ae109cc4d56e8b19f455", "8448b67ddac6280a66c6a244eb909a35af3fc2bc"),
    ("03-revocation-hardening", "33d9352c10a383a11bf32125b3d2a8a1f0f37230803c0ea3915e4c4da5a35d41", "3c9fd807936e8b858cf0729d25400604ba41f62c290b992ed004c7423e188082", "59091f45f5237d100c5ae0e4b6cc5df71afe6d46", "f95c99ca516c567e678d3fd3814d29dbf3b0280f"),
    ("04-hosted-harness", "a6db8f533ced53478276a9bb217316d21b45192b86e652bdcf6cd0dd616c0228", "a1e7edb4cbb293ab79b482ccdac67b7b29698aa2789925c87ec3d95441d58aca", "11965d4bc51b2252cf13a014b43ed4b482bd72ff", "3c628626a408531f9b24df685d501ce5489d32bd"),
)

def require(condition, why):
    if not condition:
        raise ValueError(why)

def git(where, *args, data=None):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GIT_NO_REPLACE_OBJECTS="1", GIT_TERMINAL_PROMPT="0", LC_ALL="C")
    cmd = ["git", "-c", "core.hooksPath=" + os.devnull, "-c", "protocol.allow=never", "-c", "protocol.file.allow=always",
           "-c", "core.autocrlf=false", "-C", str(where), *map(str, args)]
    return subprocess.run(cmd, input=data, capture_output=True, env=env, check=True).stdout.decode().strip()

def read_pinned(path, expected):
    require(not path.is_symlink() and path.is_file(), "Expected ordinary layer file: " + path.name)
    data = path.read_bytes()
    require(hashlib.sha256(data).hexdigest() == expected, "Pinned bytes changed: " + path.name)
    return data

def prepare(source, destination, specs):
    source = source.resolve(strict=True)
    destination = destination.absolute()
    require(not destination.exists() and not destination.is_symlink(), "A fresh output directory is required")
    require(not destination.resolve().is_relative_to(source), "Keep all output outside the source checkout")
    require(not source.is_relative_to(destination.resolve()), "Do not overlap source and output")
    git(source, "cat-file", "-e", ANCHOR + "^{commit}")
    require(git(source, "rev-parse", ANCHOR + "^{tree}") == ANCHOR_TREE, "Wrong source anchor tree")
    checked = []
    parent = ANCHOR
    # Pin and parse every layer before writing anything, including the output directory.
    for slug, patch_sha, raw_sha, commit, tree in LAYERS:
        patch = read_pinned(specs / (slug + ".patch"), patch_sha)
        raw = read_pinned(specs / (slug + ".commit"), raw_sha)
        require(raw.startswith(f"tree {tree}\nparent {parent}\n".encode()), "Unexpected raw ancestry")
        require(hashlib.sha1(f"commit {len(raw)}\0".encode() + raw).hexdigest() == commit, "Wrong raw Git object")
        checked.append((slug, patch, raw, commit, tree))
        parent = commit
    destination.mkdir(parents=False)
    repo = destination / "objects"
    repo.mkdir()
    git(repo, "init", "--quiet", "--object-format=sha1")
    # Only this exact public parent is imported. Other local heads/remote refs, even if present on source, are not used.
    git(repo, "fetch", "--quiet", "--no-tags", "--depth=1", source.as_uri(), ANCHOR + ":refs/heads/proof-anchor")
    for _, _, _, commit, _ in checked:
        try:
            git(repo, "cat-file", "-e", commit + "^{commit}")
        except subprocess.CalledProcessError:
            pass
        else:
            raise ValueError("Unexpected pre-existing fixture object: " + commit)
    git(repo, "checkout", "--quiet", "--detach", ANCHOR)
    for slug, patch, raw, commit, tree in checked:
        git(repo, "apply", "--check", "--index", "--whitespace=error", "-", data=patch)
        git(repo, "apply", "--index", "--whitespace=error", "-", data=patch)
        require(git(repo, "write-tree") == tree, "Rebuilt tree does not match: " + slug)
        require(git(repo, "hash-object", "-t", "commit", "-w", "--stdin", data=raw) == commit, "Rebuilt commit does not match")
        git(repo, "checkout", "--quiet", "--detach", commit)
        require(git(repo, "status", "--porcelain=v1") == "", "Dirty checkout after: " + slug)
    results = {}
    for kind, layer in [("baseline", checked[0]), ("candidate", checked[-1])]:
        target = destination / kind
        _, _, _, commit, tree = layer
        git(repo, "worktree", "add", "--quiet", "--detach", target, commit)
        require(git(target, "rev-parse", "HEAD") == commit and git(target, "rev-parse", "HEAD^{tree}") == tree, "Incorrect specimen")
        require(git(target, "status", "--porcelain=v1") == "", "Unclean specimen")
        results[kind] = {"head": commit, "tree": tree}
    report={"anchor":ANCHOR,"anchorTree":ANCHOR_TREE,"product":{"head":LAYERS[-2][3],"tree":LAYERS[-2][4]},"specimens":results}
    (destination / "materialized.json").write_text(json.dumps(report, indent=2)+"\n", encoding="utf-8")
    return report

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="local Git checkout containing the exact anchor")
    parser.add_argument("new_directory", type=Path, help="fresh path outside the source, inside an existing parent")
    args = parser.parse_args()
    try:
        print(json.dumps(prepare(args.source, args.new_directory, Path(__file__).resolve().parent), indent=2))
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        file_error = error.stderr.decode(errors="replace") if isinstance(error, subprocess.CalledProcessError) else str(error)
        parser.exit(1, "Cannot materialize exact gate sources: " + file_error.strip() + "\n")
