# Repeatable autonomous coding run

Use `fn run` for a repository assignment. The command records the resolved base commit, model and runtime provenance, verification evidence, review outcome, candidate patch and delivery state under one run directory.

## Required inputs

- Repository URL or `owner/repo`.
- Full 40- or 64-character base commit ID. `--base` selects the pull request target branch; `--base-commit` pins the exact source commit.
- Assignment file or text.
- One explicit model for all three roles, or separate planner, coder and reviewer models.
- For paid providers, a positive cost ceiling and nonzero input/output prices. The provider credential must be available through the configured environment or Fusion credential store. A network proxy may inject credentials; only placeholder values should enter the process in that setup.
- A repository test command when the default detected command is not the acceptance command. Include an install command when the clean checkout needs dependencies.
- Explicit authorization for paid inference and branch/PR publication. A cost ceiling limits a run; it does not grant spending or publication permission.

## Preflight and dispatch

First check the installed runtime and command shape:

```sh
fn --version
fn run --help
git ls-remote "$REPOSITORY" "$BASE_BRANCH"
```

Confirm the returned branch commit equals `BASE_COMMIT` if the repository may have moved since assignment. Then dispatch with all assignment-defining values explicit:

```sh
fn run \
  --repo "$REPOSITORY" \
  --base "$BASE_BRANCH" \
  --base-commit "$BASE_COMMIT" \
  --task-file "$ASSIGNMENT_FILE" \
  --model "$PROVIDER_MODEL" \
  --max-cost-usd "$MAX_COST_USD" \
  --price-input "$PRICE_INPUT_PER_MILLION" \
  --price-output "$PRICE_OUTPUT_PER_MILLION" \
  --install "$INSTALL_COMMAND" \
  --verify "$TEST_COMMAND" \
  --pr --draft \
  --runs-dir "$PERSISTENT_RUNS_DIR"
```

The exact commit is fetched and checked before Fusion creates the candidate branch. If it cannot be acquired, the run stops. A resume remains bound to the recorded base commit. Review and verification must pass for verified delivery. Otherwise, with `--pr`, the best candidate is opened as an UNVERIFIED draft pull request that lists everything outstanding (exit 4); add `--verified-only` to keep such a candidate local instead. Execution failures (credentials, containment, integrity, infrastructure) publish nothing. Unapproved work is never merged or called accepted.

## Evidence and recovery

The run directory contains `state.json`, `events.jsonl`, `provenance.json`, `report.md`, `candidate.json`, and `candidate.patch` when the candidate differs from its base. Verification output is in `verify-*.log`; clean-checkout evidence is in `clean-verify.log` when required. `candidate.json` binds the patch hash to the base commit and records the current disposition, verification results, and review rounds. The patch is updated at controller checkpoints and periodically during execution so an interrupted process leaves reconstructable candidate bytes. In-progress and unapproved candidates have `accepted: false`.

Inspect a run without spending inference:

```sh
fn run list --runs-dir "$PERSISTENT_RUNS_DIR"
fn run status "$RUN_ID" --runs-dir "$PERSISTENT_RUNS_DIR"
```

Resume only when the recorded outcome is resumable, using the same run ID, base commit, assignment, provider configuration and authorization. After a resumed run, inspect `candidate.json`, `state.json`, `report.md` and the remote branch before treating a PR as delivered. Push and PR recovery checks the exact commit and reuses an already-created matching PR.

## Deterministic operational validation

Before spending inference, use the offline engine tests with their scripted model and local bare repositories:

```sh
pnpm --filter @fusion/engine exec vitest run --project engine-slow src/autonomous-run/__tests__/autonomous-run.e2e.slow.test.ts
pnpm --filter @fusion/engine exec vitest run src/autonomous-run/__tests__/delivery.test.ts src/autonomous-run/__tests__/delivery-resume-drift.test.ts src/autonomous-run/__tests__/workspace-base-commit.test.ts src/autonomous-run/__tests__/candidate-store.test.ts
```

These tests exercise external-repository acquisition, candidate workspace changes, verification, clean-checkout reconstruction, local branch publication, PR result validation, and idempotent delivery recovery without provider calls. They require Linux for the process ownership and verified sandbox boundaries; macOS skips those acceptance paths and is not a passing substitute.
