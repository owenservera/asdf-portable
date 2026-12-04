# Release pipeline

ASDF Portable tracks its own SemVer, independent of the continuously evolving lab. The lab is a donor of selected, reviewed source changes, never a runtime dependency. Each import records pinned source revision, modules, compatibility, tests and remaining gaps. No automatic mirroring of live lab state.

## Promotion gates
1. Discover candidate changes at a pinned lab revision. Audit transitive imports, hardcoded paths, provider terms, private data, secret patterns and licensing.
2. Port into portable main, with isolated defaults. Update compatibility/feature matrix and changelog. Maintain connector contract versions independently and avoid breaking existing clients.
3. Run npm test (Windows PowerShell), npm run test:install (clean temporary consumer); run core and connectors on Linux too via CI. Include negative and offline tests. Record results separately from live provider or production certification.
4. Bump package version and changelog. Use MAJOR for incompatible stable interfaces, MINOR for compatible capabilities, PATCH for corrections. Pre-1.0 is preview; document any breaking changes. Tag is v plus exact package version. Never overwrite a released tag or archive.
5. Build a whitelisted npm archive and SHA-256 checksum. Publish immutable GitHub prerelease assets only after acceptance. No npm registry publication until separately authorized.
6. Verify public release assets, tag, exact source revision and local/remote main. Tester rollback: install the previously verified archive; do not overwrite user project state.

## Automation
The GitHub workflow checks main and pull requests. A maintainer can manually dispatch the workflow on main with publish=true after reviewing change provenance; it runs acceptance gates, then creates a versioned preview release and checksummed archive. Existing release/tag must be treated as occupied; use a new version. Local recovery may perform the same qualified steps explicitly, with no duplicate publication.

