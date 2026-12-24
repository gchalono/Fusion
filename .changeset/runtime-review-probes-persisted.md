---
"@runfusion/fusion": patch
---

summary: Autonomous runs now record each review pass's probes and per-criterion decisions, so escalated reviews can be audited.
category: fix
dev: `state.reviewDecisions` per review pass (round, pass, candidateFingerprint, per-criterion met/decision/reason; mirrored as review-decisions events) and `state.reviewProbes` per review call (round, fp2 candidateFingerprint, status completed|failed|interrupted, probes with id, command capped at 2000 chars, exitCode, timedOut, workspace kind/tree); the spec-only smoke prints them and uploads exchanges.json as a separate 7-day artifact.
