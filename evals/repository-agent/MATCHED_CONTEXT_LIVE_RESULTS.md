# Matched-context GPT-6 Luna live evaluation — 2026-12-20

## Scope and controls

Run repository-matched-context-luna-v1 used gpt-6-luna against 50 matched synthetic repository tasks, comparing standalone and adaptive contexts with a total of 100 planned arm-trials. Executed source: 9128100897a0a0dd68584094cd5b61ad897f7639. Signed one-use authority and full offline preflight passed. Maximum 108 requests, maximum new internal reservation USD 0.799092, cumulative internal ceiling USD 3.14. Prior reconciled reservations USD 2.337641. The live run completed without a terminal stop. Classification: LIVE_MATCHED_SYNTHETIC_REPOSITORY_REVIEW_ONLY.

## Observed aggregate results

| Metric | Standalone | Adaptive | Adaptive difference |
|---|---:|---:|---:|
| Accepted trials | 50/50 | 50/50 | Tie |
| Provider contacts / reservations | 50 | 52 | +2 repairs |
| Provider-reported usage records | 50 | 52 | Complete |
| Provider-reported prompt tokens | 61,334 | 56,431 | -7.99% |
| Provider-reported completion tokens | 9,040 | 4,535 | -49.83% |
| Total reported tokens | 70,374 | 60,966 | -13.37% |
| Request wire bytes | 298,081 | 268,278 | -10.00% |
| Sum of gateway latency (ms) | 104,605 | 87,030 | -16.80% |
| Estimated cost at standard non-cached short-context rates (USD) | 0.0106534 | 0.0079106 | -25.75% |

Across both arms: 100/100 accepted; 1,200/1,200 independent cases passed; 102 reservations, 102 recorded provider contact attempts, 102 gateway result records and 102 provider usage records. The durable ledger confirmed 100 trial-end records and the outcome record exists. All 50 paired tasks passed both arms, with two extra adaptive repair contacts and zero standalone repairs. No terminal error. These are descriptive totals, not a controlled latency guarantee or broader effectiveness claim.

## Budget reconciliation and limitations

New internal reservation: USD 0.754698. Cumulative internal reservation: USD 3.092339; USD 0.047661 below the approved ceiling. These are conservative internal allocations, not charges or a provider-enforced hard cap. No measured provider spend was available. The estimate above uses reported prompt/completion usage at USD 0.10/0.50 per million tokens respectively, as checked against https://developers.openai.com/api/docs/pricing on 2026-12-20; it excludes caching discounts and other billing adjustments. Aggregate illustrative estimate USD 0.0185640, not a bill.

This is evidence for efficiency and equal acceptance on this synthetic cohort only. The 100% ceiling prevents a claim of improved accuracy. The real provider path was exercised in a separate evaluation checkout; production Pi egress and the historic Phase2M evidence issue remain unresolved. Do not infer production readiness or generalize to large real-world changes. No primary checkout, production configuration, main branch, or credentials were changed. Raw evidence, frozen task seeds, provider responses, signature, and authorization remain private outside Git. Next: difficulty-stratified real-repository holdout evaluation and native production-route validation, with a separately approved budget for any additional paid requests.
