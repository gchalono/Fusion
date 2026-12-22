---
"@runfusion/fusion": minor
---

summary: `fn run` now exports redacted, stage-attributed execution metrics with runtime and budget cost fields.
category: feature
dev: Tracks per-turn role/stage usage deltas and wall time without prompts, source text, tool args or acceptance inputs. Pure provider latency remains unavailable; the JSON report is observational and does not change spending or approval gates.
