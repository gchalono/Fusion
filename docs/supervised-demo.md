# Supervised `fn run` demonstration (offline, mocked inference)

A reproducible end-to-end run of the Fusion coding agent on a sanitized synthetic repository. Only the model is mocked: a scripted loopback server answers the controller's fixed OpenAI endpoint. Everything else is the production path:

- controller sessions;
- untrusted commands in the verified `unshare` sandbox, with per-command and per-run cgroup limits;
- the operator source scope and its behavioral check, with the post-freeze challenge;
- independent verification and review;
- a clean-checkout re-verification;
- Git delivery to a local bare remote.

No network, credentials or paid inference are used.

## Requirements

- Linux with unprivileged user namespaces and a `fusion-workers` cgroup delegation owned by the invoking user. v1 needs `memory`, `pids` and `cpu`; v2 needs the same controllers. See [autonomous-run.md](autonomous-run.md).
- Node 22, with workspace dependencies installed.
- `python3` and `git`.

## Run

From `packages/engine`, as the unprivileged user:

```bash
bash src/autonomous-run/__tests__/fixtures/supervised-demo.sh /tmp/fusion-demo
```

## What it shows

1. **Delivery** (scripted scenario `happy`, calculator repository with an operator scope that authorizes `calc.py`, `test_calc.py` and `README.md`):
   - The planner plans the change.
   - The coder's first attempt fails the controller's verification and is repaired.
   - The reviewer asks for documentation, and the coder addresses it.
   - The controller runs the operator behavioral check (two operator cases plus eight challenge-derived inputs) on the approved tree.
   - It re-verifies a clean checkout of the commit and pushes a branch with provenance trailers.
   - Printed: `report.md`, the delivered commit and diff read back from the remote, and the event trail.
2. **Refusal** (offline eval case `weak-tests-wrong-approval`):
   - The coder writes `abs(a - b)`, which passes its own weak tests, and the scripted reviewer approves.
   - The controller's operator check observes `subtract(-1, 1)`, abstains from the approval (`unapproved`) and pushes nothing.
   - The raw-model baseline would have shipped the defect (`false_approval`).
3. **Behavioral differential** (scripted scenario `differential`):
   - The planner's spec compares `add()` on the base and the candidate; its base-against-base self-check passes before coding.
   - The coder's change passes the visible tests but regresses `add(-1, 1)`. The sandboxed driver reports the counterexample, and the coder repairs it from a replay snippet for its own checkout.
   - Printed: the differential events and the report's "Behavioral differential" section.

The same scenarios run as regression tests: `autonomous-run.e2e.slow.test.ts` and `offline-eval.slow.test.ts`.

## Limits

- The model is scripted, so the demonstration shows the controller's supervision, not model quality.
- Browser review is disabled pending a sandboxed browser worker; plans with a frontend are refused.
- The behavioral differential runs in the sandbox with explicit examples only; generated inputs need Hypothesis, which the sandbox cannot install.
- The operator behavioral check runs without the coder-writable venv, so a project that needs an installed dependency abstains from approval.
- Kernel quota enforcement under cgroup v2 still needs `scripts/fn-cgroup-acceptance.mjs` on a delegated v2 host.
