# Extraction inventory (R001)

Donor ASDF-V2 main at d37c7ae6fd656316c54860226e2049eecf34d501 (observed 2026-12-04). Active state DBs and untracked test/room data existed; neither copied nor modified by this extraction. Candidates are not yet qualified; resolve imports and contracts before copying.

| Component | Donor source | Disposition |
|---|---|---|
| Admission | policy.mjs, access-policy-v2.mjs and tests | Copied verbatim; 37 tests passed |
| Journal | journal.mjs and test | Copied verbatim; 1 test passed |
| Rooms/bus | rooms/bus.mjs, lib.mjs, registry.mjs, cli.mjs, room-supervisor-r001.mjs | Next: source/tests only after path and identity audit |
| Terminal lanes | exec/lanes.mjs, lane-worker.ps1, batch-io.mjs, budget.mjs, receipt.mjs, recipe.mjs | Extract execution recipes; qualify OS-specific backends |
| Agent allocation | agents/dispatch.mjs, lifecycle.mjs, feeder-allocation.mjs, codex-worker.mjs | Generalize tasks, sessions, budgets and lifecycle |
| Endpoints | endpoint/endpoint-daemon.mjs, supervisor.mjs, v2-lifecycle.mjs | Independent auth, endpoint, enrollment; no live listener until qualified |
| C2 work intake | c2/bridge.mjs, commands.mjs, cockpit.mjs, feeder-relations.mjs | Generic requirements, priority, approvals, emergency stop |
| Browser continuity | chrome-continuity/manifest.json, native/Cargo.toml and source | Review permissions and dependencies; separate profile |
| CLI adapters | opencode-bridge/bridge.mjs, antigravity-bridge/bridge.mjs, agents/codex-worker.mjs | Common adapter; audit hardcoded paths |
| Console/kernel | rust/owner-console, atomic-kernel-r001, master-composer-r001, peer-durable-rust | Audit code/dependencies; no DBs, binaries or owner state |
| Host/tunnel | VIVIM Product runtime and protocol contracts | Discover minimal generic dependencies; no whole Product or private connector |
| Project content | VBLISS, research, V1-ARCHITECTURE, vivim-trainer, owner requirements, journals/data/test-data | Excluded; only generic mechanisms selected after review |

## Current proof
Node v24.22.1: 38/38 unit tests passed, including cross-sandbox denial, stale/revoked grants, journal append/integrity/redaction. Not proof of OS isolation, remote auth or full functionality. No service started. No remote created.

## Next extraction
Audit rooms and exec imports at pinned revision; extract allowlisted source/tests, substitute install-local configuration, qualify mock room and terminal flow; then endpoints and native adapters. Keep donor read-only and pin each import with revision and evidence.


## Public preview checkpoint
Rooms/lib, registry, bus and test-bus-v2 plus all eight exec source/test files were imported from the same pinned revision. Five bus scenarios passed; five execution tests passed on Windows (scoped I/O, persistent PowerShell lanes, DAG, budgets). The offline demo integrates two synthetic agent identities, artifact receipts, membership and replay through a simulated canonical owner inbox. Identity is self-declared; not production authentication.

