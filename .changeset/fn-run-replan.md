---
"@runfusion/fusion": minor
---

summary: fn run --max-replans lets a staged task failure revise the unfinished plan from evidence, keeping verified tasks.
category: feature
dev: New replan.ts (replanProblems, runStagedWithReplanning); RunState.replans; events replan, replan-correction, replan-accepted, replan-rejected, replan-exhausted.
