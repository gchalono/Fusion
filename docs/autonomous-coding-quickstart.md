# Fusion autonomous coding: post-release quickstart

> **Draft developer-experience workflow, not part of the active restricted release.** `fn run` currently requires a qualified Linux sandbox and delegated cgroup enforcement. A Codespace that lacks the namespaces/cgroups cannot run autonomous coding safely; do not disable the checks. No paid run is implied by these examples.

Fusion already has one runtime: `fn run`. Its controller prepares a disposable Git workspace, plans, codes, verifies, repairs, independently reviews, records spend, then optionally pushes a branch or opens a PR. The DX config below **only expands to the existing CLI options**; it does not create a second runner.

## 1. Select a repository

Local paths (`./project` or absolute paths), GitHub `owner/repo`, and remote Git URLs are already supported. Use a pinned, operator-inspected base. A config's relative `./repo`, source-scope path, and runs directory resolve relative to the config file.

Use an isolated public/synthetic repository for learning, not the Fusion release candidate, real contracts or protected held-outs.

## 2. Write the task and trustworthy acceptance procedure

Create `scope.json` for the exact task. This is **operator authorization**, not a model-authored test or a blanket "allow everything". It must name every approved source file at the base commit, explicit permitted additions/edits, and at least one independent behavioral check on a base-committed Python entry point. Example structural shape:

```json
{
  "task": "Change the value in value.txt so app.py prints 42 times its integer argument.",
  "baseCommit": "REPLACE_WITH_ACTUAL_40_HEX_COMMIT",
  "baseFiles": ["app.py", "value.txt"],
  "changes": { "value.txt": "M" },
  "checks": [
    {
      "criterion": "app.py prints 42 times any integer argument",
      "entry": "app.py",
      "cases": [
        { "argv": ["2"], "before": "2\n", "expected": "84\n" },
        { "argv": ["3"], "before": "3\n", "expected": "126\n" }
      ],
      "property": {
        "reference": "import sys\nprint(42 * int(sys.argv[1]))\n",
        "args": [{ "int": [-1000, 1000] }],
        "count": 8
      }
    }
  ]
}
```

This sample matches only a specifically prepared base with `app.py`, `value.txt` and the described behavior. It is **not ready to run as-is**: fill the real `baseCommit`, full `baseFiles`, and task-specific operator cases/reference. A placeholder or mismatched base must be rejected. Review the actual repository before granting `changes` access; do not use model-proposed expected outputs as the evaluator's independent oracle.

### Optional: controlled scope expansion

On a larger repository you often cannot list every file a correct change needs: adding a field in an API handler can legitimately require editing the core model it imports. Without `expansion`, any unlisted file is returned to the coder as a scope repair and the run fails if the coder cannot avoid it. To let the controller grant such files within limits you set, add an envelope:

```json
"expansion": { "paths": ["packages/"], "maxFiles": 4, "deny": ["packages/db/migrations/"], "actions": ["A", "M"] }
```

- `paths`: exact files, or directory prefixes ending in `/`, where extra files may be granted. CI files, generated paths and `.git` are refused here and are never granted.
- `maxFiles` (1–200): a hard cap on granted files for the whole run. Files beyond the cap go back to the coder as repairs.
- `deny` (optional): paths that are never granted, even inside `paths`.
- `actions` (optional, default both): `A` creates new files and `M` modifies base files.

What the controller does with the envelope:
- Paths listed in `changes` keep exactly their listed action.
- Deleted files, mode changes, copies of base content and binary files are always refused.
- Each grant is persisted in run state, so it survives `--resume`, and logged as a `scope-grant` event. The event says whether the plan anticipated the file (`planned`) or not (`unplanned`).
- Approval, commit and delivery all check the operator's `changes` plus the grants.
- Behavioral checks still validate against the operator's own scope only.

The controller requires 2–16 distinguishing test cases, a failing base control, and a genuine property reference with 8–32 generated inputs. This adds setup effort, but avoids turning self-attested correctness into delivery approval.

### Optional: dependency-aware planning (`--task-graph`)

`--task-graph advisory|required` asks the planner to split the work into tasks. Each task has an `id`, `dependsOn`, `deliverables` (the files it owns) and `acceptance` (observable behavior such as an input and its expected output, response, stored state or error; "tests pass" alone is not enough).

The controller refuses these through the normal bounded plan correction:
- cycles, reported with the cycle path;
- unknown or self dependencies, and duplicate IDs;
- deliverables missing from `files`;
- two tasks that may run concurrently owning the same file;
- acceptance that only says tests or tools run.

The accepted graph is saved in `plan.json`, announced as execution waves (`plan-graph` event), and shown to the coder in dependency order.

The two modes:
- `required` refuses a plan without tasks.
- `advisory` checks tasks only when the planner gives them.

The default, `off`, plans exactly as before.

### Optional: staged task execution (`--staged-tasks`)

With a task graph, `--staged-tasks` has the coder implement one task per turn, in dependency order. After each task, the controller runs its normal verification, with the usual repairs, scope checks and stagnation rules, and checks that the task's deliverables exist as changes. Only then does the next task start, and its instruction names the verified upstream work it builds on.

Verified tasks are recorded in run state with fingerprints of their files:
- If a later task fails and the run is resumed, the controller keeps every verified task whose files are unchanged and continues at the failed task.
- A task whose files were changed outside the run is redone.

After the last task, the whole change is reviewed once as usual.

Trade-off: staged runs use more coder turns and verifications than one whole-plan turn. In exchange, an upstream defect is caught before downstream code is built on it. Without a task graph the flag falls back to a single turn and emits an event saying so.

### Optional: parallel waves (`--parallel-tasks <n>`)

With `--staged-tasks`, `--parallel-tasks 2` (up to 4) runs the coder turns of independent tasks concurrently. A wave is a set of tasks that do not depend on each other; the task-graph checks already guarantee that such tasks never share a deliverable file. How a wave runs:
- Each task gets its own coder session in the run's workspace. Its instruction names the files the concurrent tasks own as off-limits.
- One verification, with the usual repairs, covers the whole wave. Each task's deliverables are then checked.
- If the concurrent turns changed any file outside the wave's deliverables, the wave is redone task by task on the sequential path.

Dependent tasks start only after their wave is verified. Concurrent sessions share the run's sandbox limits and spending guard. The default, 1, is the sequential path.

### Optional: evidence-driven replanning (`--max-replans <n>`)

With `--staged-tasks`, `--max-replans 1` (up to 3) lets a task failure send the unfinished part of the plan back to the planner instead of ending the run. A replan happens only when the controller itself has evidence:
- a deliverable is still unchanged after its repair turn;
- verification, the behavioral differential or the file scope still fails after the repair budget;
- the repair loop stalled.

The planner receives that evidence (for example the failing command output) together with the verified tasks. It returns a revised graph, which is accepted only if:
- it passes the same task-graph checks as the original plan;
- every verified task is kept exactly as it was;
- the unverified part actually changes.

An unacceptable revision gets one correction. If the correction is still unacceptable, the original failure stands. Verified tasks are not redone. The run continues on the revised graph, which is saved in `plan.json` and in run state, so a resumed run follows it.

Provider errors, timeouts, spending limits and sandbox refusals are never replanned. The default, 0, keeps the earlier behavior.

### Optional: follow-up runs that inherit context (`--inherit-from-parent`)

A new run that follows up an earlier one can pass `--parent-run-id <id> --inherit-from-parent`. The parent's saved state is read from `--runs-dir` and never modified.

The new run **reuses the parent's accepted plan**, including any replanned task graph, when all of these hold:
- the task text is unchanged;
- the operator scope is unchanged;
- the base commit is unchanged;
- the parent finished planning;
- the parent's execution did not refute the plan (no staged task failure, and no exhausted or stalled repairs before review).

A reused plan still goes through the normal plan gate, so it costs no planner request unless the gate asks for a correction. Otherwise the planner plans afresh, with the parent's plan, outcome and controller evidence (failure reason, last failing verification output and replans) added to its prompt.

The parent's workspace and candidate are never applied, and the follow-up starts from a fresh workspace. Use `--resume` to continue a run in place. The decision and its reasons are recorded in run state (`inherited`) and as an `inherit` event.

## 3. Configure planning, coding, review and a bounded budget

Create `coding.json` beside `scope.json`:

```json
{
  "version": 1,
  "repo": "./example-repository",
  "task": "Change the value in value.txt so app.py prints 42 times its integer argument.",
  "sourceScope": "./scope.json",
  "plannerModel": "openai/REPLACE_WITH_AUTHORIZED_MODEL",
  "coderModel": "openai/REPLACE_WITH_AUTHORIZED_MODEL",
  "reviewerModel": "openai/REPLACE_WITH_AUTHORIZED_MODEL",
  "verify": "python3 -m unittest discover -v",
  "maxRepairs": 3,
  "maxReviewRounds": 2,
  "push": false,
  "pr": false,
  "budget": {
    "maxCostUsd": 0.50,
    "maxOutputTokens": 8000,
    "pricing": {
      "inputPer1M": 0.10,
      "outputPer1M": 0.50
    }
  }
}
```

**Illustrative pricing only, not a verified live price.** Confirm actual authorized model IDs, price schedules (including cached input, cache-write and long-context tiers if applicable), and spending limit with the operator before any paid run. The spending guard requires explicit input and output prices and fails closed when absent. Passing different models through a shared price schedule requires ensuring that the guard prices remain conservative for **all** roles; otherwise use the detailed flags/policy and independent authorization.

An explicit command line option overrides the corresponding config entry, while the same budget, permission and scope validation still apply. Unrecognized config keys or wrong JSON types are rejected.

## 4. Start or inspect a run

When an operator has authorized the expense, the environment is qualified, and the config/acceptance policy has been validated:

```sh
fn run --config ./coding.json
```

The CLI emits phase/agent/tool events as the run progresses; it writes `state.json` and `events.jsonl` under `~/.fusion/runs/<id>`. Completion produces `report.md` showing actual controller checks, review verdicts, files changed and measured usage. By default nothing is pushed. `--push` and `--pr` require independently approved behavior and preserve the existing delivery protections.

### Recovery and live-status inspection (read-only)

```sh
fn run list
fn run status <run-id>
fn run status <run-id> --json
fn run list --runs-dir /absolute/fusion-runs
```

These commands do **not** start models, make provider requests, alter budgets or resume a task. They read the controller's last saved checkpoint. Token totals and reserved spending may lag an in-progress call; "remaining" is the guarded ceiling minus committed and pending reservations, **not** a provider billing guarantee. Review `events.jsonl` for event-by-event progress, and inspect `report.md` for a terminal run.

To resume an eligible interrupted run, reuse the original operator scope and **re-authorize** paid ceilings and pricing:

```sh
fn run --resume <run-id> --source-scope ./scope.json \
  --max-cost-usd <OPERATOR_AUTHORIZED_USD> \
  --price-input <VERIFIED_PRICE_PER_MILLION> \
  --price-output <VERIFIED_PRICE_PER_MILLION>
```

These angle-bracket placeholders must be replaced with authorized values. The CLI's run report provides a resume hint and reasons terminal runs cannot resume. Trade-off interruptions require a recorded operator decision; policy refusals and terminal failures are not auto-retried. **Never use a new run to circumvent a failed authorization or budget limit.**

## 5. Compare against direct Claude Code / Codex, without calling them from this guide

See `benchmarks/dx-compare/README.md` in the separate post-release benchmark draft branch. Pin identical starting commits, tasks, time and spend caps; require a trusted independent evaluator. The comparator consumes operator-provided receipts; it never invokes paid tools or protected challenge data.

## Not yet delivered

No interactive terminal wizard, real-time TUI, provider invoice integration, hosted run browser or benchmark execution is claimed. The implemented DX subset is read-only checkpoint discovery/status and configuration expansion; automated tests exist as source but must pass typecheck and regression testing before merging post-release. This guide is written for the combined **future post-release** integration of the separately drafted feature branches, not for the active release candidate.
