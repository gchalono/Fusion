---
"@runfusion/fusion": patch
---

summary: fn run coder and reviewer commands can now read the unmodified base checkout their prompts point them to.
category: fix
dev: createRoleAgent takes a per-command `readOnly` mount list; the pipeline passes the base snapshot (coder) and the review copy's base (probing reviewer).
