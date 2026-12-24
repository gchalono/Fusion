---
"@runfusion/fusion": patch
---

summary: Autonomous runs restore a corrupted saved candidate patch instead of failing to save later progress.
category: fix
dev: persistCandidateSnapshot rewrites a content-addressed candidate-<sha>.patch whose bytes no longer hash to its name, from the staged bytes.
