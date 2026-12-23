---
"@runfusion/fusion": patch
---

summary: Pull request delivery no longer fails or duplicates a pull request when the GitHub CLI prints a warning.
category: fix
dev: `github.ts` `createPullRequest`, `findOpenPullRequest` and `fetchPullRequest` now parse JSON from `gh` stdout only (`runGh` via `runProcessBytes`); stderr is kept as the refusal reason.
