# Ten-task coding benchmark launcher

This development branch builds on the ten-task synthetic benchmark at
`e84c6a69dbaefbcd9b02e092516e982bd68e44bc` and preserves the previously local
bounded launcher. It exercises ten distinct small repositories, each with public
tests and independently generated holdout cases; it is not SWE-bench or an
external assessment of general software engineering ability.

## Local validation

```sh
python3 -B -m unittest discover -s evals/repository-agent -p 'test_benchmark*.py' -v
```

December 19, 2026 checkpoint: 12 tests passed, one opt-in real namespace
test skipped. The authored positive-control suite repaired 10/10 tasks and
passed 120/120 independent cases; these are scripted repairs, not model
performance. Full-launch test doubles exercised real gateway reservations
before mock contact, a ten-task completion, a wrong-model response at task two,
and a gateway rejection prior to reservation. The latter two preserved the
failed task, stopped the suite, and recorded unattempted tasks. No paid
provider requests occurred.

The development environment denied Bubblewrap network namespace creation.
The original Phase 2N recovery preflight also failed (checkout/remote
verification and historical manifest mismatches). The source subset used for
these focused checks was checked against GitHub blob identifiers; this is not
a fresh full-repository recovery or proof of production isolation. Phase 2M
remains a missing historical dependency.

## Next: test in the original Linux Codespace

From a clean isolated worktree at this branch's verified remote commit, run:

```sh
FUSION_BENCHMARK_NAMESPACE_TEST=1 python3 -B -m unittest discover \
  -s evals/repository-agent -p 'test_benchmark*.py' -v
python3 -B evals/repository-agent/benchmark_live.py status
```

The launcher uses the existing single-use signed authority and existing
reservation gateway. Its fixed exact model, account access, pricing and
availability must be independently reverified before preparing a live run.
The 30-request maximum is an internal worst-case reservation of 789,510
micro-USD, not actual billing or a provider-enforced spending limit. It must
also fit under the unchanged aggregate cap. No live launch was performed here.

Preflight checks all frozen failing baselines, plus ten separate scripted
positive controls through the real sandbox and independent grader. It must
pass before a separately approved live launch. The launcher records the
reservation count separately from contact receipts (a receipt is written
before transport, not proof of billing). It writes task-level outcomes and
lists unattempted tasks even after a terminal gateway failure. Candidate
patches are review-only. Do not publish private run artifacts or credentials.
