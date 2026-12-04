# Start here — ASDF Portable

ASDF Portable is a local-first toolkit that lets people build toward coordinated AI and tool workflows without committing to one provider. The preview is for curious testers and connector developers, not yet a fully managed AI desktop application.

## Your first five minutes

1. Install Node.js 24+ and Git (PowerShell 7 additionally for Windows execution tests).
2. Open a terminal, clone the repository and go into the folder.
3. Run `node cli.mjs start`, then `node cli.mjs doctor`. No sign-in or paid service is needed.
4. Run `node cli.mjs init my-project` to create a separate project configuration. Existing configuration is protected from overwrite.
5. Run `node cli.mjs demo`. You'll see a coordinator assign a task, a synthetic researcher write an artifact, and a reviewer validate it. A read outside the project is rejected and the bus replays the result without duplication.
6. Run `node cli.mjs capabilities` to discover available capabilities and their status. Try `node cli.mjs classify "Explain what is a coding harness"`.

## Install as a command

From the source checkout: `npm run package:local` builds a local qualified archive under dist/. Install its .tgz with `npm install -g ./dist/asdf-portable-0.2.0.tgz` (your shell may require a user-level npm prefix). Then use `asdf-portable start` from any folder. Previous public v0.1.0 remains a downloadable preview; no hosted release is required.

To connect a compatible MCP client, run `asdf-portable mcp config` and copy the printed configuration into your client. [Connector developers](../CONNECTORS.md) can register their own trusted pure tools.

## What does it cost?

The offline preview, source checkout, tests and local package do not require an AI account. External services can have their own usage limits, terms or costs; ASDF never silently switches to a paid service. Context7 calls are explicit and require an authorized local key.

## What is not ready?

Live multi-provider control, graphical workbench, remote authentication and hardened OS isolation remain under qualification. Synthetic demo identities are not authenticated agents. Do not expose the preview as an internet-facing service or execute untrusted connector code.
