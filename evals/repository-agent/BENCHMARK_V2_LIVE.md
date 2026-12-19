# Fifty-task live evaluation — v2

This separate one-use launcher measures the 50 new synthetic micro-repositories,
not the ten development tasks from v1. Each task has twelve new, distinct,
private acceptance inputs. It uses the edge-case prompt and explicit
nonmutation requirement, and only exports review patches.

## Budget

- Exact snapshot: `gpt-4.1-mini-2025-04-14` (the prior successful run used it).
- Fifty initial requests plus at most four shared additional local-test
  repair rounds; max three rounds per task. Extra requests cannot consume
  another task's initial slot. No independent-test retry and no automatic
  transport retry.
- Conservative fixed reservation: 26,317 micro-USD per request, using
  2x checked standard rates and the full input and output limits.
- Max new reservation: 1,421,118 micro-USD ($1.421118); approved rounded
  ceiling $1.43. Prior observed reservations: 558,092 micro-USD; maximum
  cumulative reservation 1,979,210 micro-USD, below the existing $2 cap.
- The provider-side hard cap is unconfirmed; observed billing must not be
  inferred from the internal ledger. Pricing and snapshot listing checked
  December 19, 2026; snapshot shutdown scheduled for Jan 14, 2027.
  See https://developers.openai.com/api/docs/models/gpt-4.1-mini and
  https://developers.openai.com/api/docs/deprecations.

## Workflow

On the exact clean implementation in Codespaces:

```sh
/usr/bin/python3 -B evals/repository-agent/benchmark_v2_live.py status
/usr/bin/python3 -B evals/repository-agent/benchmark_v2_live.py prepare
/usr/bin/python3 -B evals/repository-agent/benchmark_v2_live.py preflight
/usr/bin/python3 -B evals/repository-agent/benchmark_v2_live.py launch
```

Preparation signs a distinct immutable authority with all 50 task source and
private-case manifests, verified model and price references, protocol, fixed
budget, and current implementation identity. The operator enters the signing
key passphrase at its hidden prompt; no password or API key is committed.
Preflight and launch separately check failing public baselines and successful
authored controls in the actual sandbox. The launcher claims once, writes
reservations before every worker invocation, and retains private evidence
without changing prior authorities. A refused/partial run consumes its claim.

The worker checks the exact signed request protocol, objective, scope, public
test metadata, round entitlement, and prior reservations/contact sequence.
For later rounds it reconstructs editable source from the previous recorded
request and response, rather than allowing arbitrary bytes. Candidate code
cannot access the provider credentials or private independent tests. The
independent evaluation occurs after local tests pass and never feeds the
model. Results retain task, case, and request counts without including raw
responses, held-out cases, or credentials. A transport failure stops the suite.

## Offline validation

Tests exercise all 50 initial requests, four shared repair slots and one
terminal transport failure; validate immutable scope, public-feedback
provenance, signed authority/replay, retry source reconstruction, and
legacy accounting. There is no provider contact in these tests. The live
result will be recorded separately if the signed run completes.
