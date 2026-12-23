---
"@runfusion/fusion": patch
---

summary: Bind run approvals to the exact candidate bytes; runs approved by older versions are reviewed again on resume.
category: security
dev: Approval, review, probe and delivery fingerprints are SHA-256 over raw `git diff --binary --full-index` bytes, formatted `fp2:sha256:<hex>`. Non-UTF-8 content no longer collapses to U+FFFD. Earlier-format approvals are discarded on resume (`invalidateLegacyApproval`) and refused at commit and delivery, never migrated.
