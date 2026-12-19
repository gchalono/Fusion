# Ten-task live synthetic repository benchmark — 2026-12-19

## Executed run

- Run ID: `repository-benchmark-ten-v1`
- Implementation commit tested: `b2c27f287e70e1838660ad749b456bab1c1f3157`
- Environment: isolated GitHub Codespace worktree; signed authorization, separate preflight and launch.
- Model: `gpt-4.1-mini-2025-04-14`
- Classification: `LIVE_AI_SYNTHETIC_REPOSITORY_BENCHMARK_NOT_EXTERNAL`
- Prior regression verification: 69/69 repository-agent tests; ten failing baselines and ten isolated scripted positive controls verified in actual preflight.

| Metric | Observed |
| --- | ---: |
| Tasks attempted / planned | 10/10 |
| Tasks passing local tests | 10/10 |
| Tasks passing every independent test | 9/10 (90%) |
| Independent individual cases passing | 112/120 (93.33%) |
| Model requests / provider contacts recorded | 10/10 |
| Model rounds per task | 1 |
| Unattempted tasks | 0 |
| Terminal transport failure | false |

| Task | Independent cases | Disposition |
| --- | ---: | --- |
| normalize-slug | 12/12 | REVIEW_REQUIRED |
| stable-deduplicate | 12/12 | REVIEW_REQUIRED |
| interval-coverage | 4/12 | INDEPENDENT_REJECTION |
| page-offset | 12/12 | REVIEW_REQUIRED |
| invoice-cents | 12/12 | REVIEW_REQUIRED |
| stock-reservation | 12/12 | REVIEW_REQUIRED |
| dependency-closure | 12/12 | REVIEW_REQUIRED |
| rolling-sum | 12/12 | REVIEW_REQUIRED |
| lexical-path | 12/12 | REVIEW_REQUIRED |
| latest-events | 12/12 | REVIEW_REQUIRED |

All local tests passed, including the rejected interval-coverage task. That mismatch is evidence that the local tests alone were insufficient. The independent rejection was retained rather than silently promoted or retried. Nine passing tasks remain review-required, not automatically approved or merged.

## Cost and evidence

- Approved maximum new internal reservation: 789,510 micro-USD ($0.789510).
- Observed new reservation: 263,170 micro-USD ($0.263170), 10 requests.
- Ten private result files retained; all ten reported usage metadata.
- Unverified provider-reported tokens: 5,657 prompt, 1,111 completion (6,768 total); 26,937 ms summed model-request latency, not total wall time.
- At the checked standard non-cached model rates ($0.40/M prompt, $1.60/M completion), estimated request token charge is $0.0040404. This is a calculation, not verified billing. The recorded measured provider spend remains null and the provider hard cap was not confirmed.
- No API credentials, provider response bodies, held-out cases, signing material, or private receipts are included here.

## Next milestone

Preserve the held-out evidence; audit why interval-coverage passed local tests but failed independent validation, using public task requirements and new development tests rather than leaking held-out examples. Improve the agent's edge-case reasoning and add a fresh, separately defined evaluation set to measure the effect. Do not claim external benchmark performance or production reliability from this ten-task synthetic run. The pinned snapshot has an announced shutdown on 2027-01-14; validate a supported successor before relying on it.
