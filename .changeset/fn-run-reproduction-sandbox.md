---
"@runfusion/fusion": patch
---

summary: fn run executes reviewer reproduction commands in an OS sandbox on Linux and leaves them unverified when none exists.
category: security
dev: New sandbox.ts (bubblewrap or unshare, self-tested at start); `--allow-unsandboxed-commands` opt-in recorded in state, report and provenance.
