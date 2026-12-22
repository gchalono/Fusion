---
"@runfusion/fusion": patch
---

summary: fn run browser review is available again and runs the app and browser inside the OS sandbox, never on the host.
category: security
dev: The app server, agent-browser and Chromium share one sandboxed session with a private loopback-only network; `SandboxSpec.network: "loopback"` is used only by browser review.
