---
"@runfusion/fusion": patch
---

summary: `fn run --resume` keeps the run's original models and push/PR delivery instead of silently dropping them.
category: fix
dev: The spending policy and the sessions now use the same effective models on resume; delivery intent is stored in state.json; resume refusals precede the spending check.
