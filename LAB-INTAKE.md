# Lab → ASDF Portable: capability delivery

The laboratory is the upstream experimentation factory. Portable is a separate downstream product: only generic, qualified capability source, not project data, goes downstream. Lab work remains in place; no production or lab process is restarted.

## Submit a candidate

1. Finish a capability and record the passing test, exact source revision and limitations.
2. Create a JSON manifest with schema `asdf.promotion/1`. See [first real candidate](promotion/first-import.json). Source kind is `git` (40-character commit SHA) or `snapshot` (immutable round/snapshot label). Each source-relative file must have its exact SHA-256. Include evidence command, result=passed and a reference; these are claims to independently verify, never commands to execute automatically.
3. Place the manifest in the downstream private inbox agreed with the portable maintainer. Do not include private logs or credentials.
4. Run `asdf-portable intake validate manifest.json`, then `asdf-portable intake inspect manifest.json donor-root`. Inspection validates exact source bytes without changing the donor. Use `asdf-portable intake stage manifest.json donor-root new-stage-directory` to make a non-overwriting, source-only staged candidate.
5. Review source and dependencies, reproduce test evidence using a separate workspace, integrate through the public product interfaces, run the portable regression and clean-install suite, then update the capability catalog and changelog. No automatic claim of qualified capability from manifest or stage receipt.

The queue is asynchronous. Every settled reusable capability is owed a disposition: candidate, staged, rejected with reason, or promoted with exact tests and provenance. Provider control, account setup, authenticated remote access and OS containment require real acceptance; a unit test cannot certify those.

## First real import

Requirement routing from lab snapshot R003 (December 4): two pinned source files, hash-verified and staged. Original donor tests independently reproduced 3/3. Integrated as `asdf-portable classify "Launch a local terminal session"`. Classification is advisory, not an execution grant. See the manifest in promotion/.

For a harness break, use the [external resource recipes](RESOURCE-RECIPES.md) to discover current docs and qualify only the affected adapter.
