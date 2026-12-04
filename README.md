# ASDF Portable

**One workbench. Many AI agents. Your machine, your projects, your control.**

[![Status: user-facing preview](https://img.shields.io/badge/status-early%20preview-orange)]()
[![Node.js 24+](https://img.shields.io/badge/Node.js-24%2B-339933)]()
[![Tests: 53 checks](https://img.shields.io/badge/qualification-53%20checks-brightgreen)]()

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
| Installable CLI and clean project setup | Implemented |
| Connector SDK v1 and two MCP stdio protocol revisions | Tested |
| Live AI provider launch/attach, streaming and steering | Planned |
| Unified GPUI console, work intake, approvals and recovery | Planned |

## Install the versioned preview

Install the .tgz asset from [Releases](https://github.com/owenservera/asdf-portable/releases) with npm install -g ./asdf-portable-0.1.0.tgz. Then run asdf-portable --help, asdf-portable doctor, asdf-portable init my-project and asdf-portable demo. For MCP integration run asdf-portable mcp config. See [Connector SDK](CONNECTORS.md), [Release pipeline](RELEASING.md) and [Changelog](CHANGELOG.md).

## Quick start

Prerequisites: Git and Node.js 24+. The full execution tests additionally need PowerShell 7 and were qualified on Windows.

```sh
git clone https://github.com/owenservera/asdf-portable.git
cd asdf-portable
npm run test:core
npm run demo
npm test
```

No dependencies to install, API keys, AI accounts, network calls or running services are required for the core tests and offline demo. The full suite launches bounded synthetic local jobs, never a live AI model.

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




