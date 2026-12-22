# Matched context benchmark preparation

The original Luna fifty-task rehearsal sent byte-identical requests in both
arms, making a second paid comparison on that cohort uninformative. This
successor deliberately varies repository context size, not the task contract.

- 25 original small tasks; 25 expanded versions with deterministic unrelated
  read-only modules and a preserved neutral comment pad in one editable file.
- Identical task objective, public test source, input cases and editable file
  ownership within each pair. Fixed 8,192-byte context cap and alternating arm
  order. Original 50-task cohort and prior signed scripts remain preserved.
- Ranked allocation targets 60% of the hard context cap, but includes the
  complete known transitive import closure of editable files and public tests.
  If mandatory files exceed the cap, refuse; dynamic imports cannot be inferred.
  Full source is retained for small snapshots. Surgical format is selected for
  larger editable source. This is an authored heuristic, not a trained policy.
- The 50-pair wire rehearsal uses the real existing reservation gateway with
  an in-process authored transport. No provider request and no tests run in
  this rehearsal; matching patches do not establish model accuracy.

## Measured wire rehearsal

| Stratum | Tasks per arm | Standalone bytes | Adaptive bytes | Adaptive ranked/surgical |
| --- | ---: | ---: | ---: | ---: |
| Small | 25 | 56,355 | 56,355 | 0 |
| Expanded | 25 | 203,407 | 162,917 | 25 |
| Total | 50 | 259,762 | 219,272 | 25 |

Exactly 100 mock reservations/dispatches; identical authored candidate in all
50 pairs. Expanded payload reduction 19.91%; aggregate reduction 15.59%.
Wire bytes are not billed tokens, measured latency or API cost. Twenty-two
previous focused tests plus four new controls passed locally.

## Reproduce

```sh
python3 -B -m unittest -v test_matched_context_benchmark
python3 -B matched_context_benchmark.py --output /tmp/new-private-wire --seed 20261220
python3 -B matched_context_benchmark.py --output /tmp/new-private-isolated-pilot --seed 20261220 --isolated-pilot
```

The isolated pilot runs the existing controller and actual independent probe on
two small and two expanded tasks, both arms. Its results are separate from the
wire rehearsal. The output directory must be fresh and outside the repository.
Do not commit private plans, case vectors, raw requests or evidence.

## Next live run

The generated **unsigned** plan records baseline/contract/case digests, source
ownership, arm order, initial mock wire hashes, and max 108 requests (100 initial
plus up to 4 repairs per arm). Historical reservation-rate estimate: $0.799092
new internal reservation; this is neither a current price quote nor a
provider-enforced maximum. Initial wire hashes use explicit rehearsal feedback;
a real launcher must bind actual independently collected public test feedback.
Fresh model access/pricing verification, prior exposure accounting, signed
one-use authority and a trusted transport-worker validation seam are still
needed before any paid execution. No live launcher or production model routing
was enabled by this change. The historical artifact preflight failure remains
unresolved.

## Verified Codespaces checkpoint

Source commit eea3b3752eeb2e21fd4c38e3e930a4792af2ac28 fetched and verified against the fork in a separate validation worktree. Credential-pattern scan passed all five introduced source blobs. Isolated pilot: 8/8 trials accepted at the independent review gate, 96/96 independent cases passed, eight mock requests and zero paid requests. Combined regression suite: 42/42 passed in 50.211 seconds. The full wire rehearsal reproduced all four stratum byte totals, 50 matched pairs and 100 mock dispatches with zero paid requests. The pilot used the actual isolated tests and independent probe but authored responses; it is not evidence of model quality. Main and production configuration remained untouched. No historical artifact recovery or live authorization was attempted.
