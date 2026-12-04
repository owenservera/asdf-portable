# User acceptance — 0.1.0 preview

Executed 2026-12-04 on Windows with Node 24, using a fresh temporary consumer directory and an npm archive installed offline. The acceptance harness does not access a sibling checkout, existing account, browser profile or the lab.

| Gate | Result |
|---|---|
| Package allowlist, version and no runtime state | PASS |
| Installed command entry point | PASS |
| Help and doctor | PASS |
| Independent project setup; refuses overwrite | PASS |
| Offline end-to-end workflow | PASS |
| Manifest example and invalid manifest rejection | PASS |
| Third-party connector via installed SDK export | PASS |
| Generated MCP configuration and actual subprocess round trip | PASS |

The connector suite also passed five tests: registration/hash, bad manifests and effects, bad inputs, modern discovery/tool invocation, legacy initialization/tool invocation. No real AI provider calls were made. This is automated acceptance of the developer preview, not a UX assessment by external humans or proof of production readiness.

Remaining acceptance before stable distribution: first-use GUI, real independent tester on clean machine, independent MCP client interoperability, Windows/Linux/macOS matrix, authenticated remote enrollment, provider connection and reconnect, genuine OS isolation and security review. Each requires actual evidence rather than a status claim.


Full Windows regression: 38 policy/journal tests, 5 room scenarios, 5 execution tests, 5 connector tests; all 53 checks passed. Full npm test exit 0.


## 0.2.0 development qualification
Independent Linux checkout: 57 core, connector and product regression checks passed; nine clean-install gates passed. On Windows, nine new product tests and three staged donor snapshot tests passed; exact snapshot digests recorded in promotion/first-import.json. Context7 transport is mock-qualified; independent current documentation lookup confirmed the Codex source and schema witness. No live API key request or harness activation was performed. The local package command records its own final platform receipt.

