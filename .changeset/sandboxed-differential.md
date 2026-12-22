---
"@runfusion/fusion": patch
---

summary: Re-enable `fn run` behavioral differential checks, now run inside the OS sandbox with explicit example inputs.
category: security
dev: The driver runs via runSandboxed with only its work dir writable; generator specs are refused without a Hypothesis interpreter. Approval ignores the differential's own criterion; resumed decisions check the scope against the operator's original task.
