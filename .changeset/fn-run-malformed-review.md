---
"@runfusion/fusion": patch
---

summary: `fn run` no longer approves contradictory reviewer verdicts; unusable verdicts are restated once or escalated.
category: fix
dev: `parseReview` reports `malformed` (approve with issues, disagreeing verdict blocks, criterion both met and unmet, unknown/missing verdict, no JSON); one same-session restatement for structured answers, immediate `review_escalated` for answers without JSON.
