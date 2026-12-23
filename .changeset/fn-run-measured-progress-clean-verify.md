---
"@runfusion/fusion": patch
---

summary: fn run no longer stalls repairs that improve a measured value, and re-verifies approved changes on a clean checkout.
category: fix
dev: stagnation.ts keeps numbers on assertion lines and adds a repair-loop no_progress check; pipeline.ts verifyCleanSnapshot re-runs install and verify on the delivery commit; workspace.ts ignoredInputs lists excluded ignored files.
