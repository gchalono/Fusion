# Fusion — live fifty-task benchmark result (v2)

Completed December 19, 2026 in GitHub Codespaces.

- Evaluated implementation: `4b58a76b1ea82661f8d2acd5de7bb007bc21e33a`
- Model: `gpt-4.1-mini-2025-04-14`
- Classification: `LIVE_AI_SYNTHETIC_REPOSITORY_BENCHMARK_FIFTY_V2_NOT_EXTERNAL`
- Cohort: 50 synthetic micro-repositories distinct from the prior ten-task development cohort, with twelve independent tests per task.
- Preflight: 50 failing baselines and 50 isolated scripted positive controls verified; implementation regression suite 27/27 passed in the Codespace.

| Metric | Result |
|---|---:|
| Tasks planned / attempted | 50 / 50 |
| Local test accepted | 48 / 50 (96%) |
| Independently accepted (review required) | 48 / 50 (96%) |
| Independent case credit | 576 / 600 (96%) |
| Independently accepted on first request | 47 / 50 (94%) |
| Additional repair requests | 3 |
| Recorded provider contacts / reserved requests | 53 / 53 |
| Terminal transport failure | No |
| Unattempted tasks | 0 |

All 48 accepted tasks earned 12/12 independent test credit. Two incomplete tasks
received zero independent credit (not evidence that their private tests were
executed). `percent-floor` was accepted after its second request.

| Incomplete task | Recorded failure | Reserved requests |
|---|---|---:|
| ceil-divide | repair_round_limit | 3 |
| decimal-cents | task_incomplete | 1 |

## Cost and accounting

- Observed internal reservation: 1,394,801 micro-USD ($1.394801) of a maximum
  1,421,118 micro-USD. Cumulative observed internal reservations including prior
  runs: 1,952,893 micro-USD ($1.952893).
- All 53 result records reported usage metadata: 34,722 input tokens and 5,039
  completion tokens. Aggregate recorded request latency: 125,584 ms (not
  an end-to-end runtime measurement).
- At the standard published $0.40/M input and $1.60/M output token prices,
  the uncached estimate is $0.0219512 for this run. Usage is provider-reported
  and unverified; measured invoice spend remains null. The internal reservation
  is not a confirmed provider-side hard cap.

The model prices were checked against
https://developers.openai.com/api/docs/models/gpt-4.1-mini before launch.

## Interpretation and follow-up

The prior ten-task live development cohort had 9/10 fully verified repairs
and 112/120 independent cases. The new cohort differs in tasks, prompt and
bounded repair policy, so the two scores are not a controlled comparison.
These are synthetic micro-repositories, not SWE-bench results or evidence of
general real-world repository performance. The run exports review-required
patches, not merged changes. Raw responses, private evidence, credentials and
held-out inputs are intentionally omitted.

Next: investigate the two recorded incomplete outcomes using public feedback
and offline regression controls; then add larger multi-file repository tasks
and run a controlled comparison against an un-orchestrated model baseline.
Do not replay the consumed authority or tune on held-out acceptance inputs.
