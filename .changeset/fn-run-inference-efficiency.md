---
"@runfusion/fusion": minor
---

summary: `fn run` exports numeric-only stage-attributed execution metrics beside the existing report, distinguishing provider-reported cost from budget accounting when available.
category: feature
dev: Tracks per-turn role/stage usage deltas and wall time without prompts, source text, tool args or acceptance inputs. Pure provider latency remains unavailable; the JSON report is observational and does not change spending or approval gates.
