---
"@runfusion/fusion": patch
---

summary: fn run no longer rejects large plans for citation bookkeeping; plan limits now follow the reviewer's output limit.
category: fix
dev: Removed the fixed 24-criterion and 4-per-criterion caps; plan capacity is the estimated reviewer verdict against half of --max-output-tokens; the controller adds verbatim obligations for uncited requirements, merges repeats and drops unknown IDs; file-scope allowlist sections need no citation; up to 2 progress-gated plan corrections; a single-citation approval contradicted by its own requirements map is malformed.
