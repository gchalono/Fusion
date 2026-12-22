# GPT-6 Luna fifty-task comparison

This one-use live run repeats the same 50 synthetic v2 task definitions with freshly seeded private acceptance cases (12 per task), identical public requirements and edge-case prompt, and the same four shared extra local repair slots. Earlier GPT-4.1 mini and selected Luna pilot results are preserved. Fresh random seeds do not establish disjoint inputs or a paired identical-case comparison. GPT-6 Luna uses Chat Completions with reasoning effort none.

The operator approved a one-run cumulative internal ceiling of USD 2.38 on December 19, 2026. At twice the documented standard Luna prices (USD 0.10/M input, 0.50/M output), reserve 7,399 micro-USD per request, at most 54 requests or 399,546 micro-USD. Historical reservations total 1,967,691 micro-USD; maximal cumulative reservation is 2,367,237 micro-USD. The ceiling is bound into the new signed authority; historical launchers and authority files remain unchanged. This is not a provider-enforced hard cap or measured billing.

From a clean isolated checkout, run the offline tests, verify exact-model access and current pricing, prepare the one-use signed authority, then preflight and launch separately.

    python -B -m unittest test_benchmark_luna_fifty
    python -B benchmark_luna_fifty.py status
    python -B benchmark_luna_fifty.py prepare
    python -B benchmark_luna_fifty.py preflight
    python -B benchmark_luna_fifty.py launch

No automatic retry after a terminal transport error. Only review patches may be exported; independent tests remain private and do not trigger repair rounds. Offline controls are not model results. See the [Luna model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna).
