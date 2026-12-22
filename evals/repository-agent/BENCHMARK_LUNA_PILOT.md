# GPT-6 Luna pilot

The new live launcher uses `gpt-6-luna`, not the pinned GPT-4.1 mini model
in the completed benchmark. It targets the two previously rejected tasks,
`ceil-divide` and `decimal-cents`, with newly generated private cases. This
selected follow-up is **not** a representative head-to-head 50-task comparison.
Previous benchmark code, results, and authorities remain unchanged.

## Compatibility and reservation

OpenAI's [GPT-6 Luna documentation](https://developers.openai.com/api/docs/models/gpt-6-luna)
lists Chat Completions function calling with `reasoning_effort: "none"`.
[Chat Completions](https://developers.openai.com/api/docs/api-reference/chat/create)
uses `max_completion_tokens` instead of the deprecated `max_tokens`.
The pilot adapts the exact request envelope before it enters the existing
reservation gateway and isolated worker; the signed protocol includes the model,
reasoning setting, output limit, and rates. The task, source scope, feedback,
repair limits, and independent acceptance checks remain in place.

At the documented standard rates of $0.10/M input and $0.50/M output tokens
(verified December 19, 2026), reserve at twice those rates: 7,399 micro-USD
per request under the existing 16,512 input / 4,096 output token reserves.
Two initial requests plus at most four repair rounds reserve at most
44,394 micro-USD. With the recorded prior reservations of 1,952,893 micro-USD
the maximum cumulative reservation is 1,997,287 micro-USD. The launcher
recomputes prior exposure from the private historical ledgers, refusing if
the aggregate $2 ceiling would be exceeded. This is an internal reservation
limit, not a provider-enforced hard spending cap.

## Execution

From a clean checkout in the existing operator environment:

```sh
cd evals/repository-agent
python -B -m unittest test_benchmark_luna_live
python -B benchmark_luna_live.py status
```

Before preparing a one-use authority, verify that the existing API project's
credential can access the **exact** model, and independently verify the
current standard pricing. No paid request is made by the offline tests or
status. The operator must then prepare the new signed authority interactively,
run the sandbox preflight, and separately confirm launch:

```sh
python -B benchmark_luna_live.py prepare
python -B benchmark_luna_live.py preflight
python -B benchmark_luna_live.py launch
```

Do not reuse old authorization or retry a failed transport automatically.
No live model contact or measured model performance has been established by
the implementation or its synthetic tests. No account-specific access
verification is implied by the public model documentation. To use reasoning
with tools later, migrate the adapter to the Responses API and evaluate it
separately.
