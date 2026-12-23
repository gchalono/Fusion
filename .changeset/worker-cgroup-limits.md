---
"@runfusion/fusion": patch
---

summary: fn run now bounds each sandboxed command's memory, processes and CPU, and refuses to start without that enforcement.
category: security
dev: Requires an operator `fusion-workers` cgroup delegation (v1 or v2, see docs/autonomous-run.md); per-command groups are removed after each command and detection runs an enforcement self-test.
