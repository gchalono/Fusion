---
"@runfusion/fusion": patch
---

summary: `fn run` now stops on a provider policy refusal without allowing `--resume`, and classifies other provider failures.
category: fix
dev: `classifyProviderError` (policy_refusal/auth/rate_limit/network/context_exhaustion/budget/unknown) is recorded as `state.failureClass`; only policy_refusal changes recoverability.
