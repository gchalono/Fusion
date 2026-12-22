---
"@runfusion/fusion": patch
---

summary: fn run commands no longer inherit credentials or reach model-provider APIs via the proxy (restricted, not sandboxed).
category: security
dev: New `autonomous-run/child-network.ts` (egress filter + untrustedChildEnv); applied to agent shells (taskEnv), install, verify, reviewer reproductions, differential driver and frontend server.
