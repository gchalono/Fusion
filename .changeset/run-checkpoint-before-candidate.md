---
"@runfusion/fusion": patch
---

summary: `fn run` keeps its resume checkpoint even when saving the candidate snapshot fails or is slow.
category: fix
dev: `save()` writes state.json first and queues a serialized, coalesced candidate snapshot; snapshots are awaited on the failure path and at run end, and errors emit `candidate-checkpoint-error`.
