---
"@runfusion/fusion": patch
---

summary: `fn run` now reports `budget_exhausted` when the spending limit blocks recovery from a context overflow.
category: fix
dev: A budget-refused compaction surfaces only in `compaction_end.errorMessage`; `wrapSession` records it per turn and reports it as the turn error when the turn ends in error.
