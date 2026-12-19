# Repository benchmark v2: edge-case development and 50 new synthetic tasks

The previous live ten-task run achieved 9/10 independent task acceptance
and 112/120 independent cases. This development successor must not be
reported as a live performance improvement until a new authorized run.

## Changes

- The original ten-task launcher, run identity, signed request protocol,
  and original v1 public test bytes stay unchanged.
- Ten previously exercised task definitions have expanded public development
  examples (boundaries, empty input, duplicates, negative values, ordering,
  non-mutation). These examples were authored from the public objectives,
  not from prior held-out vectors or model output.
- Fifty new task IDs cover lists, stateful aggregation, text parsing,
  exact integer arithmetic, and related algorithmic contracts. They are
  new relative to the earlier live run, not an external benchmark.
- The successor selects a general contract/edge-case reasoning prompt.
  The controller retries only from public test feedback; independent
  rejection remains terminal and never reveals held-out examples.
- Separate seeded case generation excludes all public examples. Each
  task uses twelve distinct independent inputs and a host-side oracle.

## Symptom verification

Original symptom: interval-coverage passed local tests but was rejected
by independent acceptance in the first live run (4/12 cases).

Exact regression of the failure class: a hand-authored bounding-span
candidate satisfies the original overlapping/touching/zero-length tests
but counts gaps as covered. It is deliberately not claimed to be the
original live candidate, which was not inspected. The same candidate
fails the enriched public suite, receives another bounded repair round
with only public assertion details, and a scripted correct replacement
passes 12/12 independent cases. A second regression exercises a candidate
that mutates its input while returning a correct median.

Surface enumeration: original v1 request/manifest, v2 request profile,
public baseline and candidate checks, bounded second round, independent
acceptance, preservation of original source, and distinct generated cases
are covered by the scoped tests.

## Executed local checks

- 60/60 authored positive controls and 720/720 independent cases in
  the trusted local authored-fixture test seam.
- 17 scoped non-namespace tests passed (including the two repair
  regressions); two explicit namespace-only tests skipped.
- Zero paid requests. The host-only seam is allowlisted for authored
  controls only and must never execute live model output.
- Local Bubblewrap namespace creation failed because this executor does
  not permit creating the network namespace; real sandbox validation
  must run in Codespaces.

## Commands

From `evals/repository-agent`:

```sh
python3 -B -m unittest -v test_benchmark_v2 test_benchmark_live test_benchmark_suite
FUSION_BENCHMARK_V2_NAMESPACE_TEST=1 python3 -B -m unittest -v test_benchmark_v2.SuccessorTests.test_real_namespace_successor
python3 -B benchmark_v2.py --cohort new --output /tmp/fusion-v2-new-unique-run
```

The last command executes 50 scripted positive controls in the real
sandbox. Use a fresh output path. The cohort selector keeps the prior
10 development tasks separate from the 50 new tasks; `all` runs both.

No paid v2 launcher is included in this change. A future live successor must
bind a distinct run identity, exact implementation, model, cohort,
request protocol, case manifests, and an approved budget that accounts
for all historical reservations. Do not reuse v1 consent.
