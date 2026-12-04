# Portable product architecture

ASDF Portable is the multiprovider AI control plane, not the VBLISS lab or VIVIM product itself. Support research, development, translation, analysis and other user-selected projects. Treat the live system as a donor, never a runtime dependency.

## Three eras
1. Independent core: local event journal, scoped admission, durable room bus, session identity, cursor-based output, receipts, execution recipes and deterministic mock agents. Clean-install offline example without a sibling checkout.
2. Full machinery: one owner console, project intake and priority queue, supervision, PowerShell lanes plus OS-specific process adapters, native CLI bridges and separately enrolled browser/remote connector. Capability discovery, budget/account binding, steering, stop, reconnect, presence and read-only activity projections.
3. Portable releases: signed packages, reproducible installs, sample projects, documentation, platform matrix, isolated third-party pilot and update/recovery. Windows first; Linux/macOS qualified separately.

## Boundaries
- Controller: project-neutral tasks, claims, priorities, coordination and agent communication. One scheduler per instance.
- Host: sole local side-effect authority. Typed requests, scoped grants, canonical paths, effect-time checks, request IDs, receipts and revocation. Full-machine mode disabled by default; no raw shell in restricted mode unless OS isolation qualifies.
- Provider adapter: stable identity, discovery, explicit enrollment, authorized launch/attach, output cursor, submission, cancellation, account and quota state (unknown when unavailable). Never transfer credentials or browser profiles; no private provider APIs or permission bypass.
- Surface: GPUI console and CLI over same state, optional thin paired viewport. Passive observation from existing events; bounded buffers, no competing poller.
- Storage: per-install data root, project-relative configuration, independent instance IDs, ports, keys, profile, session DB and journal. No hard-coded lab paths, workflow names or owner IDs.
- Integrations: typed MCP client/server with independently enrolled scoped identity; optional remote pairing; no dependency on owner's private connector or tunnel.

## Distribution contract
Source-only allowlist from pinned revisions. Review transitive imports, dependency licenses, secrets and private data before import/distribution. Never copy Git history, runtime DBs, profiles, credentials, transcripts, screenshots, owner-specific configs, account assignments or lab content. Require explicit enrollment; local-only bind by default; explicit Off survives restart. No silent paid fallback or external calls during offline tests.

## External tester acceptance
On a fresh machine without donor: install once; run mock demo offline; create two projects and synthetic agents; observe independent rooms and live output; restart/resume same established session/cursor; deny cross-project access; verify duplicate requests do not repeat effects; cancel scoped session; disable without affecting other tools. Then enroll one supported real provider account by consent; demonstrate launch/attach/message/output/stop and reconnect with separate evidence. Measure CPU/memory and donor independence. Release requires provenance/license audit, threat model and clean-machine qualification.

