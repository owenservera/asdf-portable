# External resources and replaceable harness adapters

The core coordinates work; a harness adapter implements a stable contract for launch/attach, session identity, resume, cursor-based output, interrupt, exit/errors and model/account capabilities. Do not bake a provider-specific command line or schema into the core. The adapter owns its version, protocol witnesses, input/output mapping, tests and fallback limits.

The resource layer is not the execution layer. Its first external API is Context7, a documentation source. It produces bounded evidence packets that an approved repair process can consume. New documentation is untrusted evidence, not executable instructions.

## One repair recipe

```text
asdf-portable resource list
asdf-portable resource plan codex
asdf-portable resource resolve codex
asdf-portable resource fetch codex /openai/codex
```

Plan and list are offline. Resolve/fetch explicitly use Context7's documented GET /api/v2/libs/search and /api/v2/context. Supply a key using your local environment variable CONTEXT7_API_KEY only; never add it to a project file, manifest or command line. A key is not required for the rest of ASDF Portable. Review Context7's own current free limits; no automatic retries, paid fallback or other provider is used. Resolve returns candidate library matches; select an exact ID. The fetch recipe makes at most three documentation requests (launch/session; event stream/cancel; model/auth/version). It returns a bounded evidence packet, not a code modification. No private workspace paths, account IDs or user prompt text are sent. The Context7 API documentation is at https://github.com/upstash/context7/blob/master/docs/api-guide.mdx.

## Repair loop

1. Identify affected adapter, installed harness version and failed protocol test.
2. Run its documentation recipe (or use the same queries with a Context7 MCP connector).
3. Compare current interface docs against the installed executable's observed version and protocol schema. For Codex the Context7 source ID /openai/codex was resolved, and the current public source documents app-server JSON schema generation. Validate command and flags against the installed version before using it.
4. Generate/review an adapter patch and test fixtures; no core rewrite, no silent capability substitution.
5. Independently verify launch/attach/resume, output/cancel, errors and model/budget reporting as applicable in isolated test scope.
6. Promote via the capability intake manifest and record adapter version; keep previous version available for rollback.

Current status: recipe selection, bounded HTTP client and failure handling mock-tested; current Context7 public docs retrieved through an independent connected documentation tool. Direct live REST invocation from the portable package needs a user-provided key. Live harness adapters and automated patch generation are not certified or shipped in this preview.
