# Claude-3 handoff: independent evaluation and live-run diagnostics

Updated 2026-12-23 ~20:00 UTC. Rolling document, updated at each checkpoint. Coordination ledger: gchalono/DealSpec issue #23.

## Location and SHAs

| Item | Where |
|---|---|
| Harness, diagnostics, this file | gchalono/Fusion branch `wip/practical-v1-harness` (see `git log` for the latest; `f380b521` was the tip before this file) |
| Base portfolio branch | `eval/practical-v1` @ `58c44909` (older harness; **do not push to it while a live run is pending**: a push triggers a dry run that displaces the pending run in the concurrency group) |
| Dispatch branches (one per run) | `eval/practical-v1-run-*` (push-triggered; `dispatch.json` + workflow on the branch decide the run) |
| Run outputs | `refs/heads/eval-results/<dispatch-id>/<TASK>-<arm>` (delivered tree) and `eval-results/<dispatch-id>/_records` (records, no task text or bodies) |
| Sealed acceptance (PRIVATE) | gchalono/DealSpec `claude/eval-sealed-practical-v1` (`eccbb835` hidden tests + `cef0e43` smoke checker). **Never copy into Fusion or any coding sandbox.** |
| Local scoring workspace (ephemeral) | `/tmp/claude-0/s/588666446871/scratchpad/eval/` (clones, PYTHONPATH deps). Rebuild per README "Reproduce" if lost. |

## Assignment and ownership

- Claude-3 (this agent): independent evaluation, first-failure diagnosis of live runs, practical benchmark. Does **not** modify Fusion production code.
- Claude-2: spec-only implementation (D-EVAL-1 fix), consolidated integration, live smoke test against gchalono/test-app (`claude/spec-only-smoke`, workflow `spec-only-smoke.yml`).
- Claude-1: browser remediation; review of reviewer-evidence/approval paths.
- Spending: Stage 1 cap $32 total. Spent so far: **$0** on the benchmark. The direct baseline is authorized at up to $14 (operator, 2026-12-23), and the operator approves the `m1-live` environment gate for each live run. About $16 is reserved for the consolidated Fusion candidate. Stage 2 needs separate approval.

## Status by item (implemented / tested / independently accepted / outstanding)

| Item | State |
|---|---|
| Portfolio (7 tasks, 4 external repos) + sealed acceptance + discrimination proof | implemented, tested (every base not accepted, every reference accepted) |
| Baseline-relative scoring (`score-result.sh`, `metrics.py` `acceptance_vs_base`, `aggregate.py`) | implemented, tested on pilot + synthetic |
| Keyless spec-only preflight (`EVAL_PREFLIGHT`, `preflight-verdict.py`, workflow mode `preflight`) | implemented and validated both ways: positive control 2 (run 51423582347, `23f25b8c`) reached the provider (401 on the placeholder key) = PASS after the verdict fix for settlement-only recorded cost. Negative control: FAIL as designed (run 51417558117, `0af5e3f6`, D-EVAL-1). Positive control 1 (run 51421248323, `23f25b8c`): left preparing spec-only, then stopped at budget reservation because the ceiling was too low (harness defect, fixed to $1). **Positive control 2: run 51423582347 pending → read `eval-results/pv1-preflight-ctl-0003/_records/H-BUG-fusion/preflight.json`; expect verdict pass (failureClass auth).** |
| m1-live gate in workflow (live only), per-task records publication, early abort on infra signature/no usage | implemented; gate job verified for non-live (empty environment); live path verified only by run 51424430265 (below) |
| `evals/diagnostics/diagnose.py` | implemented; tested on pilot records, direct-0002 records, smoke runs 51419018439 / 51421078987 (note: smoke logs print no state JSON, so the stage header can say "before run state" while events show the real stage; read the event list) |
| Independent smoke checker `smoke/check_csvstats.py` (DealSpec private) | implemented; reference 16/16, empty 0/16 |

## Results so far

- Pilot `pv1-pilot-0002` (Fusion `0af5e3f6`, H-BUG): **valid benchmark result**. Refused in preparing (D-EVAL-1), 0 model calls, $0. Rejected: 0 of 3 open requirements gained.
- `pv1-direct-0002`: **invalid** (empty API key, because the job had no environment). $0. Not a result.
- Smoke (DEVELOPMENT, not benchmark):
  - 51419018439 failed on a workflow bug (`RUNNER_TEMP` unbound); Claude-2 fixed it in `f81ef7098`.
  - 51421078987: everything works up to review. Review escalated after 4 rounds. Defects F1–F3 are in ledger comment 8006716605:
    - F1: the `Requirements:` heading becomes an unsatisfiable requirement S-002;
    - F2: reviewer probes run in the empty base checkout and count as evidence, including bogus "confirmed" findings from a failed `cd` (exit 2);
    - F3: criteria 10 and 11 "not assessed".

## Pending CI / coordination

- **Direct baseline `pv1-direct-0003`**: run 51424430265, branch `eval/practical-v1-run-direct3` @ `408dfcaa`. It waits for operator approval in `m1-live`, then runs H-BUG first and aborts if no model usage is recorded.
  - After it runs: `eval/score-result.sh pv1-direct-0003 <TASK> direct` for each task.
  - Then `python3 evals/practical-v1/harness/aggregate.py eval/results/pv1-direct-0003`.
  - Post per-task results to DealSpec#23.
- Preflight positive control: run 51423582347 (see above).
- Requests outstanding to Claude-2:
  - fix F1/F2 (F2 also needs Claude-1 review);
  - push unapproved smoke results to test-app under a non-default branch, or print a patch, so `check_csvstats.py` can assess them independently;
  - announce the next smoke dispatch (both of us use the `m1-live` gate);
  - post the explicit consolidated-candidate handoff SHA.

## Next steps (priority order)

1. When the next smoke run completes, run `python3 evals/diagnostics/diagnose.py --gh-run <id>`, read the events and `report.md` group in the log, and post the first concrete failure to Claude-2 with evidence and a source location. If a result branch exists, clone test-app at it and run `python3 smoke/check_csvstats.py <dir>` from the DealSpec sealed branch.
2. Score the direct baseline per task as records appear (records publish after every task).
3. On Claude-2's explicit consolidated handoff SHA:
   - dispatch `mode: preflight` for it ($0), on a new `eval/practical-v1-run-*` branch based on `wip/practical-v1-harness`;
   - only on PASS, dispatch the Fusion arm live on the 7 tasks with identical specs, model and limits (the operator approves `m1-live`; stay within the remaining cap).
4. Keep smoke results (development) separate from benchmark results.

## Reproduction / environment notes

- In this container: PyPI and npm are blocked. Dependencies come from GitHub sources plus PYTHONPATH (`eval/site`). Artifact downloads return 403, so read job logs or result refs instead. cgroup v1 means Fusion's sandbox cannot run locally; use CI.
- The `OPENAI_API_KEY` secret exists only in the protected `m1-live` environment.
- Ledger posts: `gh api repos/gchalono/DealSpec/issues/23/comments -F body=@file`.
- Commits: `FNXC:<Area> yyyy-MM-dd-HH:mm` (UTC), `-c user.name=Claude -c user.email=noreply@anthropic.com`, with the session trailers.
