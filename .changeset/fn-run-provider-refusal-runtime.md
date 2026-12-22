---
"@runfusion/fusion": patch
---

summary: `fn run` sends no further provider requests after a policy refusal, even when the runtime would retry it.
category: fix
dev: Refusal guard in `wrapSession` vetoes Pi auto-retry and blocks later session requests; `classifyProviderFailure` uses structured evidence.
