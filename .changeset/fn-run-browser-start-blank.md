---
"@runfusion/fusion": patch
---

summary: `fn run` browser review no longer lets Chromium contact Google at startup on Linux and macOS.
category: fix
dev: `agentBrowserEnv` appends `about:blank`; `writeChromiumLauncher` merges offline `--disable-features`; covered by `browser-network-isolation.slow.test.ts`.
