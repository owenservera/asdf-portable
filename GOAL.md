/goal Build a standalone, reusable ASDF control plane for independent third-party testing without modifying the live ASDF-V2 or VIVIM Lab.

Owner outcome: generic orchestration and observation across arbitrary projects, not a copy of lab content. See PORTABILITY.md for acceptance and EXTRACTION.md for source/evidence.

Sequence: seed tests -> independent room and exec loop -> agent lifecycle and generic intake -> independently enrolled Host/endpoint and provider adapters -> console -> isolated package and pilot. Every import is reviewed, pinned, tested and committed only in this repository. Keep all work on main, never touch production state or launch against live accounts. No external publication until the owner authorizes scope and provenance/licensing/security review is complete.

Acceptance: reproducible offline demo on a clean machine, standalone data roots and no sibling dependencies, isolation/negative tests, separately verified real provider enrollment/reconnect, no donor interference. Record blockers precisely; never claim copied code proves live functionality.

