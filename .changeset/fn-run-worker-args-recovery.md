---
"@runfusion/fusion": patch
---

summary: fn run answers a malformed worker tool call with an error the model can correct instead of failing the run.
category: fix
dev: workerCallProblem/invalidWorkerCallResult in agents.ts; at most MAX_INVALID_WORKER_BATCHES (3) invalid batches per turn; nothing in an invalid batch executes; request shape unchanged.
