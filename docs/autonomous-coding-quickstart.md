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
