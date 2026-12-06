# Verify an Arcify installation ZIP

Every main-branch CI upload contains the production `dist/`, the exact installable
`arcify-extension.zip`, and `package-receipt.json`. The receipt records the
checked-out Git commit, manifest/extension versions, every packaged file's
SHA-256 and byte length, and the inner installation ZIP SHA-256. On a pull-request
check, the checkout may be a synthetic merge commit; use the recorded commit,
not the branch name or extension version, as the source identity.

Run the same verifier after a local build and ZIP:

```sh
npm ci
npm run build
npm run zip
python3 scripts/test-verify-package.py
python3 scripts/verify-package.py arcify-extension.zip dist manifest.json
```

A local run without `GITHUB_SHA` reports null for sourceCommit; do not guess it.
CI uses the actual checked-out `git rev-parse HEAD`. The verifier reads the ZIP
without extracting, rejects unsafe or ambiguous entries/symbolic links, checks
the complete file set and bytes against the build, and requires the exact source
manifest and known required Arcify entry and resource files. Hidden build paths
are forbidden so the CI artifact cannot silently omit them. Directory markers
may be omitted; any included directory must correspond to the build and be
readable and empty.

This is installation-package integrity evidence, not a browser compatibility,
paired Cold Start, or release approval test. GitHub's outer workflow-artifact
digest is distinct from the inner installation ZIP digest in the receipt. Keep
a copy before the seven-day artifact expiry if the exact build will be needed.
The ordinary Load unpacked step uses a directory containing manifest.json, not
the outer CI artifact ZIP. The release/tag workflow is independent and unchanged.
