---
"@runfusion/fusion": patch
---

summary: Autonomous review accepts evidence cited by a reviewer's own sub-probe label and records how each citation was resolved.
category: fix
dev: resolveProbeCitations (probes.ts); ambiguous labels must all qualify for a met judgement; reviewDecisions[].criteria[].resolved.
