# ASDF Portable

An independent, local-first AI operations workbench for coordinating multiple AI agents, tools and workflows across arbitrary user projects.

**Status: extraction seed, not yet a distributable runtime.** The first portable slice contains reviewed policy and journal modules with upstream tests. The full machinery will be extracted incrementally.

## Try the seed
Install Node.js 24 and Git. From this directory run `npm test`. No provider account, network, service startup or sibling repository is required for these unit tests.

## Architecture
See [PORTABILITY.md](PORTABILITY.md), [EXTRACTION.md](EXTRACTION.md) and [GOAL.md](GOAL.md).

The original ASDF-V2 installation and running lab are not dependencies and will remain untouched. All runtime state belongs to each independent installation. Provider accounts are enrolled by their owners through supported authorization flows. No credentials, existing conversations, lab data or account configuration are distributed.

No external distribution or licensing decision has been made. Review provenance, dependency licenses and security before sharing beyond approved testers.

