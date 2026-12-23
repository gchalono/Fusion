---
"@runfusion/fusion": patch
---

summary: The engine now validates stored commit ids before using them in git commands for resume, review diffs and rebase.
category: security
dev: Shared isCanonicalObjectId seam (engine util); resolveDiffBaseRef, reconcileStepsFromGitHistory, the workspace main-checkout guard and auto-prerebase refuse non-canonical ids and run git via execFile argv.
