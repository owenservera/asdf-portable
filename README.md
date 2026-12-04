# ASDF Portable

**One workbench. Many AI agents. Your machine, your projects, your control.**

[![Status: user-facing preview](https://img.shields.io/badge/status-early%20preview-orange)]()
[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933)]()
**Current development version: 0.2.0** · [Start here](docs/START-HERE.md) · [Product overview](docs/PRODUCT-BRIEF.md)

ASDF Portable is a standalone, local-first foundation for multi-agent AI operations. It brings together communication, coordination, parallel execution, durable evidence and scoped access, independent of any particular research project or AI vendor.

The goal is a single control plane from which people can operate a fleet of AI sessions, share context, coordinate work, observe progress, recover interrupted work and inspect the evidence behind effects.

> **Early developer preview.** The library modules below are usable and tested today. The unified console, remote enrollment and live provider integrations are planned, not available yet. This is not a turnkey AI agent application or a hardened security sandbox.

## What you can do today

| Capability | Availability |
|---|---|
| Persistent room registry and event bus | Tested |
| Ordered event ingestion, replay, cursor checkpoints and deduplication | Tested |
| Generation fencing and per-room lock isolation | Tested |
| Policy evaluation, scoped grants, expiry and revocation | Tested |
| Append-only journal with integrity checks and credential-shaped field redaction | Tested |
| Scoped batch reads and compare-and-swap writes | Tested |
| Persistent PowerShell execution lanes, bounded concurrency and receipts | Tested on Windows |
| DAG execution recipes, dry runs and budget accounting | Tested on Windows |
| Genuine OS sandboxing and authenticated remote operation | Planned |
| Installable CLI, onboarding and clean project setup | Tested |
| Advisory requirement routing | Tested |
| Lab capability staging with source hashes | Tested |
| Context7 documentation recipes | Mock-qualified; live key required |
| Connector SDK v1 and two MCP stdio protocol revisions | Tested |
| Live AI provider launch/attach, streaming and steering | Planned |
| Unified GPUI console, work intake, approvals and recovery | Planned |

## Try it in five minutes — free, offline after checkout

Prerequisites: Node.js 24+ and Git. No AI account is required for the demo. PowerShell 7 is needed for Windows execution tests.

```sh
git clone https://github.com/owenservera/asdf-portable.git
cd asdf-portable
node cli.mjs start
node cli.mjs doctor
node cli.mjs init my-project
node cli.mjs demo
node cli.mjs capabilities
```

The demo runs a small synthetic collaboration, records a scoped file write, verifies the artifact and rejects an out-of-project read. It does not make model calls.

**Install as a command:** run `npm run package:local` to qualify and build a checksummed local archive, then install it with `npm install -g ./dist/asdf-portable-0.2.0.tgz`. The previous [0.1.0 public preview](https://github.com/owenservera/asdf-portable/releases/tag/v0.1.0) remains downloadable. No hosted release cycle is required.

**Connect your own tool:** run `asdf-portable mcp config` and follow the [Connector SDK guide](CONNECTORS.md).

**Maintain an integration:** run `asdf-portable resource plan codex` to see an offline documentation repair recipe. [External resource recipes](RESOURCE-RECIPES.md) describe explicit Context7 calls; [lab intake](LAB-INTAKE.md) explains how tested source gets promoted independently.

[Detailed setup and FAQ](docs/START-HERE.md) · [Product overview and shareable description](docs/PRODUCT-BRIEF.md) · [Local qualification](RELEASING.md)

## How it fits together

```mermaid
flowchart TD
    U[Owner console and CLI] --> C[Task controller]
    C --> B[Room bus and journal]
    C --> H[Local Host]
    H --> P[Policy admission]
    P --> E[Execution recipes]
    P --> A[Provider adapters]
    E --> B
    A --> B
    B --> U
```

This is the target architecture. The event, policy and execution libraries are the initial implementation; the full controller, Host enforcement and console are upcoming.

## Use cases

- Coordinate software engineering agents across independent workstreams.
- Build a reproducible research or translation pipeline.
- Run parallel local tool jobs, then inspect their receipts.
- Create persistent multi-agent projects with replayable communication.
- Compare and eventually orchestrate different AI providers under explicit budgets.

## Security and operational boundaries

Local evaluation only at this stage. Room identities are self-declared, and policy evaluation is not OS-level security enforcement. Do not expose the library as an internet-facing service, run untrusted commands or treat redaction as a guarantee that all sensitive data is removed. No provider credentials, private account profiles or project datasets are shipped. See [PORTABILITY.md](PORTABILITY.md) for planned authorization and isolation properties.

## Roadmap

1. **Portable core**: independent rooms, journal, execution, mock workflows and tests.
2. **Full control plane**: generic work intake, provider adapters, supervision, approvals, native console and safe remote pairing.
3. **Distribution**: clean-machine installers, audited security, cross-platform verification and independent testers.

See [ACCEPTANCE.md](ACCEPTANCE.md) for the clean-install gates. See [EXTRACTION.md](EXTRACTION.md) for the component inventory and [GOAL.md](GOAL.md) for the development contract.

## Feedback and contributions

This repository is intended for external evaluation and feedback. Open an issue describing your use case, reproduction steps, operating system and expected result; never attach credentials or private logs. Licensing and contribution terms for wider redistribution are pending.





### Visibility and configuration (v0.3)

Observe existing agent journals without changing their runtime. Start with `asdf-portable config init asdf.config.json`, attach explicitly scoped JSONL sources, then run `asdf-portable visibility snapshot asdf.config.json` or export a local HTML report with `asdf-portable visibility report asdf.config.json visibility.html`. Freshness and coverage are explicit; observations are not live presence claims.

The existing local MCP pipe is the default. Optional Tailscale SSH wiring is generated from the same versioned config, with no auto-login, install, listener or network call. See [Visibility, configuration and transport](VISIBILITY.md) for a complete setup and integration guide.
