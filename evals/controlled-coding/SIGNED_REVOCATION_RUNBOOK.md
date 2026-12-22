# Early closure of consumed authority — prospective development branch

The one-hour signing lifetime does not need to outlast a completed execution.
This separate source candidate adds an explicitly signed, permanent revocation
receipt for the already-consumed Run 6 authority in the original ledger. The
ordinary expired-predecessor path still works when no revocation was recorded.
This implementation integrates one scoped link (Run 6 to Run 7), not arbitrary
run IDs or a general authorization renewal mechanism.

**Do not switch an already signed Run 7 to this implementation.** Its signed
implementation digest would no longer match. No prior signature, reservation,
run status, authorization lifetime, or aggregate cap may be edited. $2 remains
the original cumulative internal reservation ceiling; $0.12 remains the
per-run internal ceiling. There is no provider hard cap.

Early closure is permitted only if all of the following hold:

- The consumed predecessor and aggregate signatures are valid, unexpired,
  linked to the original historic chain and original ledger, with exact
  immutable claim receipts.
- The prior status is COMPLETE or INCOMPLETE and its original execution
  deadline has elapsed. Earlier binaries cannot resume after that deadline.
- No run is ACTIVE at revocation and all reservations of the predecessor
  are SETTLED. RESERVED, FORWARDED and UNCERTAIN requests prevent early closure.
- The prospective successor is unused and has no signing artifacts.
- The human explicitly authorizes revocation; an Ed25519 signature binds
  the prior signatures and exact terminal snapshot. A matching immutable
  receipt is appended under a ledger write transaction.
- Successor signing, preflight, claim and transport require the matching
  signed revocation and ledger receipt. A missing, forked, replayed or
  modified record fails closed. No budget is refunded or reset.

A snapshot includes predecessor run status and its original execution time
window, all reservation IDs and bounds, and each final request state. If its
state subsequently changes, the successor refuses to run.

## Offline validation

Use only synthetic credentials and ledger for tests:

```sh
PYTHONPATH=evals/controlled-coding python -B -W ignore::ResourceWarning -m unittest \
  test_authority_revocation test_bounded_supervisor test_bounded_tls \
  test_grade_counts test_run7_authorization
python -B evals/controlled-coding/harness.py verify
```

Run the existing bounded offline matrix again in a namespace-capable environment.
The revocation TLS test uses localhost and a synthetic signed ledger; local
execution and independent grading are mocked in that test, and must not be
reported as real model performance.

## Operator workflow (only after exact source validation)

If both Run 6 documents have already expired and no revocation is recorded,
use the normal signed Run 7 path from LIVE_RUN_007_RUNBOOK.md. No revocation is
necessary. If the prior authorization is still valid, the operator may
explicitly authorize permanent closure using:

```sh
/usr/bin/python3 -B evals/controlled-coding/reliability_operator.py revoke-predecessor \
  --run7 --authority-dir "$HOME/fusion-first-live-authority" \
  --output "$HOME/fusion-self-test-live-run-007"
```

The operator must type the displayed explicit revocation acknowledgment. The
command creates revoke-self-test-006.json and appends one immutable ledger
receipt; no paid inference. A partial output or ledger error stops the workflow;
do not overwrite or repeat automatically. If revocation succeeds, all subsequent
Run 7 operator commands must include `--run7 --revoked-run6`. Approval for
revocation is not approval for paid inference. Fresh signing requires current
pricing/availability evidence and explicit approval of the new exact code.
