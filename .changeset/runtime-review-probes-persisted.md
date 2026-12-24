---
"@runfusion/fusion": patch
---

summary: Autonomous runs now record each review round's probe commands and results, so escalated reviews can be audited.
category: fix
dev: `state.reviewProbes` per review call (round, fp2 candidateFingerprint, status completed|failed|interrupted, probes with id, command capped at 2000 chars, exitCode, timedOut, workspace kind/tree); the spec-only smoke prints them and uploads exchanges.json as a separate 7-day artifact.
