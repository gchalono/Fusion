---
"@runfusion/fusion": patch
---

summary: `fn run` refuses paid runs without --max-cost-usd, and runs sharing a budget ledger can no longer jointly overspend it.
category: security
dev: BudgetGuard re-reads the ledger under an O_EXCL lock for every reservation/settlement (`withLedgerLock`); `assertSpendingPolicy` allows unbudgeted runs only when every role uses a mock or loopback custom provider.
