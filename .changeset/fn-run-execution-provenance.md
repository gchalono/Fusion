---
"@runfusion/fusion": patch
---

summary: `fn run` records a provenance manifest, refuses a CLI wired to another checkout or a stale build, adds trailers.
category: fix
dev: `<runDir>/provenance.json` (schema 1, one attempt per start/resume); engine build stamp via `packages/cli/build/engine-build-stamp.ts`; `--parent-run-id`; trailers `Fusion-Run-ID`, `Fusion-Task-SHA256`, `Fusion-Engine-Commit`.
