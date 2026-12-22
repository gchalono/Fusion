---
"@runfusion/fusion": patch
---

summary: fn run re-checks the remote branch on resume and verifies the opened pull request's commit, base and draft state.
category: security
dev: Codex acceptance F3. `createPullRequest`/`findOpenPullRequest` now return head SHA/repo/ref, base and draft; `pullRequestMismatch` fails closed; resumed deliveries re-read the run branch via `remoteBranchHead`.
