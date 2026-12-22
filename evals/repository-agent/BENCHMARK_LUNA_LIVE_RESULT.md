# GPT-6 Luna live pilot result

Executed December 19, 2026 (PT). Tested source commit: d9a825bd1f35cea942809ce7db0a95c309665718.

Classification: LIVE_AI_SYNTHETIC_REPOSITORY_LUNA_PILOT_NOT_EXTERNAL.

The restricted API key needed Models read access. Only the model listing scope was enabled; the authenticated exact-model lookup then returned HTTP 200. Signed preflight passed for both failing baselines and both scripted positive controls. The live run used GPT-6 Luna with reasoning disabled on Chat Completions.

| Task | Model requests | Independent cases | Outcome |
| --- | ---: | ---: | --- |
| ceil-divide | 1 | 12/12 | REVIEW_REQUIRED |
| decimal-cents | 1 | 12/12 | REVIEW_REQUIRED |
| Total | 2 | 24/24 | Both accepted for review |

Both local test suites passed. No extra repair requests, transport failure, or unattempted tasks. Provider contacts recorded: 2. Local internal reservation: 14,798 micro-USD (maximum authorized 44,394). Cumulative historical reservations: 1,967,691 micro-USD of 2,000,000; remaining 32,309. These are not provider charges or a provider hard cap.

Provider-reported, unverified usage: 1,512 input tokens and 181 output tokens; no cached or reasoning tokens. At published standard rates of USD 0.10/M input and 0.50/M output, estimated token charge is USD 0.0002417, not measured billed spend.

The two tasks were selected because they failed the earlier GPT-4.1 mini fifty-task benchmark. Fresh private cases were used; this is a targeted follow-up, not a representative comparative benchmark. REVIEW_REQUIRED is not automatic merge or production approval. Raw evidence, credentials, seeds, and signed authority remain private.
