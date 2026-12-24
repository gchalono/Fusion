---
"@runfusion/fusion": patch
---

summary: Staged runs resume an interrupted repair instead of redoing the task, and never mark lost upstream work as verified.
category: fix
dev: runStaged replays the interrupted repair or continues verification with the persisted repair count; runStagedTasks invalidates a verified task whose deliverable a later turn lost (including restores to base content) and redoes it in one bounded pass.
