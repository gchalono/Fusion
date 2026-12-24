---
"@runfusion/fusion": patch
---

summary: Autonomous runs send a coder's objection to a reviewer finding to one binding independent adjudication instead of stopping as blocked.
category: fix
dev: disputes.ts; RunState.disputes (pending records are adjudicated once on resume); unresolved rulings escalate as review_escalated and block approval.
