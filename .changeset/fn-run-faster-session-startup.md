---
"@runfusion/fusion": patch
---

summary: `fn run` sessions start faster, and Fusion honors `PI_OFFLINE=1` by skipping the remote model-catalog fetch.
category: performance
dev: fn run role sessions pass `extensionProviders: "process-cached"` (host Pi extension discovery runs once per process; registrations are replayed per session in the original order); `refreshFusionModelRegistry` defaults `allowNetwork` to `!isPiOfflineMode()`.
