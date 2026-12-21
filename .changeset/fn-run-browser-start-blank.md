---
"@runfusion/fusion": patch
---

summary: `fn run` browser review no longer contacts google.com when Chromium starts; review traffic stays local.
category: fix
dev: `agentBrowserEnv` appends a positional `about:blank` to `AGENT_BROWSER_ARGS`; covered by `browser-network-isolation.slow.test.ts`.
