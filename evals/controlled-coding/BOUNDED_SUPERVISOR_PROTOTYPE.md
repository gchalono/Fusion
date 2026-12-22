# Bounded generation supervisor — offline development prototype

This document describes the historical offline-only prototype. For the separately
signed prospective live successor, see [Live Run 007](LIVE_RUN_007_RUNBOOK.md).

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
replacement for the Fusion Pi runtime. It has an offline-only TLS and sandbox integration, no production network
adapter, no credential access, no operator launch command, and no live deployment. The caller-injected check must enforce isolation, deadline,
nonempty tests, and safe redaction of failure feedback; the controller checks
deadlines before and after callbacks but cannot independently interrupt them.
Actual provider behavior and independent grading through the new controller
are not established by these synthetic checks.

```sh
PYTHONPATH=evals/controlled-coding python -B -m unittest -v test_bounded_supervisor
```

## Offline end-to-end candidate

`bounded_offline.py` supplies an offline-only transport and sandbox checker.
It creates a separate synthetic ledger and fresh TLS credentials in a new
private output directory, routes scripted tool submissions through Fusion's
existing HTTPS transport and ledger gateway, executes local tests in a no-network
namespace, and passes only the solution patch to the unchanged independent grader.
It never uses the operator's original ledger or live authority. Each variant
requires a fresh directory. The local verdict is only untrusted local evidence;
no hidden test result is returned to the generation controller.

Run the following in an environment with functional Bubblewrap and seccomp
(such as the previously validated Codespace):

```sh
umask 077
ROOT=$(mktemp -d "$HOME/fusion-bounded-offline.XXXXXX")
for task in merge-intervals parse-duration stable-toposort; do
  for variant in correct wrong tamper repair; do
    python -B evals/controlled-coding/bounded_offline.py \
      --task "$task" --variant "$variant" --output "$ROOT/$task-$variant" || break 2
  done
done
```

A correct/repair control must pass independent grading. Wrong/tamper controls
must be rejected. All controls are synthetic tests of the new protocol,
not benchmark performance of an AI model. The prototype does not replace the Pi
adapter or expose a paid launch path. Local TLS and hand-written fixture tests
can be run without Bubblewrap with:

```sh
PYTHONPATH=evals/controlled-coding python -B -m unittest -v test_bounded_supervisor test_bounded_tls
```
