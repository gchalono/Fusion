# Source provenance

This repository is a curated source snapshot. It does not replace the full development workspace.

- **Development repository:** [gchalono/Fusion](https://github.com/gchalono/Fusion), a fork of [Runfusion/Fusion](https://github.com/Runfusion/Fusion) (MIT, copyright 2026 Runfusion).
- **Pinned source:** the `source_commit` and `source_tree` in [SOURCE_MANIFEST.json](SOURCE_MANIFEST.json). Every file keeps its original path and Git blob hash, so it can be checked against Fusion with `git cat-file`.
- **Previous snapshot:** Fusion `fcbaebe8fe94e84f68227d0e6b7b826265ab7245` (December 2026 research preview).

| Area | Origin |
| --- | --- |
| Monorepo, CLI shell, packaging, dashboard and long-lived task orchestrator | Inherited from Runfusion/Fusion. Not distributed here except the `fn run` command file. |
| Pi coding-agent packages (`@earendil-works/pi-coding-agent`, `pi-ai`) | Third-party dependencies of Fusion's agent integration. The `fn run` path imports Pi only for shared types and runs its own agent loop. |
| `packages/engine/src/autonomous-run/` and `packages/cli/src/commands/run.ts` | Project work: the controller, roles, finding validation and adjudication, verification, delivery contract, spending policy, sandboxing, recovery and their tests. |
| Repository map (`repomap.ts`) | Adapted from Aider (Apache-2.0); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). |
| Operator decision pause (`tradeoff.ts`) | Follows LangGraph's interrupt/resume pattern (MIT); no code copied. |

**Authorship.** Project direction and operator decisions: Gillan Chalono. Implementation, regression engineering and integration were carried out by AI coding agents (Codex and Claude Code) under that direction. A separate agent with no implementation role did the independent acceptance.

**Not included:** full upstream history, unrelated services and packaging, raw run logs, model exchange recordings, credentials, private coordination records, held-out evaluation material and evaluation harnesses.

**Internal references in source comments:** some source comments cite issue and comment numbers from the project's private coordination tracker, and the labels of held-out evaluation suites. They are identifiers only. The records and test contents are not public and are not needed to read the code. They are kept verbatim so that every file still matches its Fusion blob hash.

**Not verified:** this selection has not been validated as a standalone build closure. Build it from Fusion at the pinned commit; see the [quickstart](docs/quickstart.md).
