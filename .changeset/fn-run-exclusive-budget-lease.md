---
"@runfusion/fusion": patch
---

summary: `fn run` refuses a second live process for the same run id and stops a run whose actual cost exceeds its reservation.
category: security
dev: BudgetGuard holds a run-id lease in the ledger/run record (pid, host, start time, token), fenced on every write; BudgetOverrunError records overruns.
