---
"@runfusion/fusion": minor
---

summary: fn run source scopes can set a bounded expansion so legitimate dependency edits are granted, not failed.
category: feature
dev: New optional `expansion` ({ paths, maxFiles, deny?, actions? }) in the --source-scope file; grants persist in run state (`scopeGrants`) and emit `scope-grant` events. Absent means unchanged behavior.
