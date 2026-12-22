---
"@runfusion/fusion": patch
---

summary: `fn run` prints how to resume a failed run, including the runs directory and, for paid runs, the ceiling to restate.
category: feature
dev: A resume never inherits the spending ceiling, prices, ledger or time limit; the hint asks for the ceiling and prices as placeholders and names the ledger and time limit in note lines. A paid resume without a ceiling now exits 2 with the policy message instead of throwing.
