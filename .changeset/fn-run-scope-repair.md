---
"@runfusion/fusion": patch
---

summary: fn run returns files outside the permitted scope to the coder for repair instead of failing after review.
category: fix
dev: The post-coder-turn sourceScopeViolations check runs in verifyWithRepairs before verification and review. It shares the repair budget and stagnation rules; checkSourceTree still refuses at approval and commit.
