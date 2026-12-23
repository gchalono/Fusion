---
"@runfusion/fusion": patch
---

summary: fn run saves the candidate on Ctrl-C or CI cancellation, and keeps non-UTF-8 file bytes exact in candidates.
category: fix
dev: SIGINT/SIGTERM trigger a final candidate/state checkpoint (exit 130/143); candidate patches are raw bytes; candidate.json adds approval and delivery status.
