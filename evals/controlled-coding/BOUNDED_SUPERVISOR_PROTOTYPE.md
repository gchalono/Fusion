# Bounded generation supervisor — offline development prototype

The existing controlled Pi adapter retains full assistant tool-write arguments in
the following prompt. That can cause rapid exhaustion of conservative aggregate
token bounds even if the needed files have been produced. A redundant model
acknowledgment is not evidence that the code is correct.

This prototype separates the control loop from the model:
- Generate solution.py from the public objective in one constrained submission.
- Generate local_self_test.py from the public objective in a fresh request,
  without replaying the solution's tool arguments.
- Check the two files locally; require a nonempty, successful local test suite
  from the injected isolated checker.
- If local checks fail, generate only one replacement solution using bounded
  context (objective, solution, immutable local tests, bounded local feedback).
- No LLM closing acknowledgment. Passing local checks returns an ungraded
  candidate. Independent sandboxed grading remains mandatory for acceptance.

The local controller predicts the conservative aggregate request bound before
dispatch, while the existing gateway/ledger independently enforce reservations
and request/time/spending limits. The synthetic test exercises that gateway, not
a replacement ledger. Tests use hand-written source, not live provider content.

This is **not** a new authorized live experiment, a change to Run 6, or a
replacement for the Fusion Pi runtime. It currently has no production network
or sandbox adapter, no credential access, no operator launch command, and no
live deployment. The caller-injected check must enforce isolation, deadline,
nonempty tests, and safe redaction of failure feedback; the controller checks
deadlines before and after callbacks but cannot independently interrupt them.
Actual provider behavior and independent grading through the new controller
are not established by these synthetic checks.

```sh
PYTHONPATH=evals/controlled-coding python -B -m unittest -v test_bounded_supervisor
```
