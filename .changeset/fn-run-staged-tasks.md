---
"@runfusion/fusion": minor
---

summary: fn run --staged-tasks implements and verifies one planned task at a time, keeping verified tasks across resumes.
category: feature
dev: New staged-tasks.ts orchestrator; RunState.taskProgress/stagedTask/stagedComplete; LoopCursor kind "task"; events task-start/verified/preserved/invalidated/incomplete/ownership.
