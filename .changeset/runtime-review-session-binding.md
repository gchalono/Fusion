---
"@runfusion/fusion": patch
---

summary: Review evidence now names the reviewer session behind each decision, so resumed reviews stay unambiguous.
category: fix
dev: `state.reviewProbes[].session` (registered when the session opens, status `started`, refreshed at every checkpoint) and `state.reviewDecisions[].session`; probe ids are unique only within one session.
