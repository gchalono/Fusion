---
"@runfusion/fusion": patch
---

summary: `fn run` stops at once when the spending limit refuses a request, instead of retrying the refused request.
category: fix
dev: The `BudgetExceededError` text now includes Pi's non-retryable "out of budget" phrase; amounts such as $0.0500 matched Pi's transient HTTP-status pattern.
