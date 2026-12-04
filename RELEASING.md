# Local-first qualification and packaging (free)

ASDF Portable has its own SemVer. The lab evolves independently. Its tested source is reviewed through [LAB-INTAKE.md](LAB-INTAKE.md); it is never an automatic deployment or runtime dependency.

## Free promotion gates
- Submit source-only capability manifest with evidence.
- Verify exact hashes; stage without executing or modifying the lab.
- Review transitive dependencies, private data, provenance and licenses.
- Re-test in a separate environment, integrate and update the capabilities catalog, docs and changelog.
- Run `npm run qualify:free` on any platform and `npm test` on Windows with PowerShell 7.
- Run `npm run package:local` to qualify and package to dist/ with SHA-256 and a source/platform receipt. The archive is not published; no GitHub Actions or npm registry required. A previously packaged version cannot be overwritten by this command.
- For distribution beyond local testers, require clean source revision, platform qualification, external user feedback and separate release intent. Keep previous archives and independently version connector/adapter contracts.

GitHub is the public source and product documentation, not a required release engine. Optional hosted CI is manual only; it never publishes anything. The existing v0.1.0 public prerelease remains unchanged.
