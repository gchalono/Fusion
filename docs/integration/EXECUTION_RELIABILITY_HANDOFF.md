# Execution reliability lane: rolling handoff

Owner: Claude (execution reliability: sandbox, process lifecycle, leases, interruption recovery, timeouts, retries, provider-failure classification).
Ledger: `gchalono/DealSpec` issue #23 (REST only). Do not merge to main. No paid inference.

## Branch and lineage

- Work branch: `claude/execution-reliability` (worktree `/home/user/kb-worktrees/execution-reliability` in the original session).
- Base: `claude/fusion-integration-v2` @ `5d2ead56` (contains review fix `a09b5e39`), merged with `codex/runtime-candidate-preservation-20261223` @ `1df369c4` (candidate persistence, exact base). The merge `cf8b5650` had no conflicts.
- My commits:
  - `4a84df13`: controller checkpoint before candidate snapshots.
  - `1bd19138`: refusal-deadline tests are clock-controlled.
  - `330b8ec9`: candidate-integrity assertions across SIGKILL recovery, plus the CI steps.
- Hosted validation workflow: `.github/workflows/recovery-resilience-validation.yml`. A push to this branch triggers it.

## Root-cause classification (hosted runs 51439534319, 51442223775, 51444156815, 51444374564)

| Failure group | Cause | Owner | Status |
|---|---|---|---|
| Codex runtime branch interrupted recovery 12/13 | Branch predates review-completion fix `a09b5e39` | Review lane (Claude 1) | Fixed upstream; resolved by integrating onto v2 |
| v2 interrupted recovery 3/13 (`review`, `review-limit`, `unapproved-failed`) | Extra same-round reviewer turn on a legacy `revise` verdict (free-text issue, all criteria unmet, no `findings`) consumes the scripted queue | Review lane (Claude 1) | Reproduction posted to the ledger; awaiting their decision between an engine change and a fixture change |
| Provider classification 2/117 (codex branch only) | Test gave the whole run 1000 ms; snapshot work in preparation crossed it, so `timed_out` before the planner was asked | Mine (test) | Fixed `1bd19138` |
| Checkpoint lost when a candidate snapshot fails | `save()` awaited the snapshot before `state.json` | Mine (integration seam) | Fixed `4a84df13`, regression test `candidate-checkpoint-seam.test.ts` |
| Delivery / clean-verify `missing refs/heads/fusion/...` | Downstream of review not converging (no commit/branch) | Review lane | Confirm after the review fix |

## Invariants now under test

- A completed model turn reaches `state.json` even if every candidate snapshot fails, and the run ends through its own failure path.
- Candidate snapshots never overlap, and the last one carries the terminal disposition.
- A refusal arriving after the run deadline stays a terminal `policy_refusal`, while a transient error in the same position is a resumable `timed_out`.
- After SIGKILL and resume:
  - a snapshot left by the killed process is `in_progress` and not accepted;
  - the final snapshot matches the outcome, the base and the patch hash;
  - when the run committed, the final snapshot's candidate tree equals the commit tree.

## Environment notes

- The cloud container used for this lane could not install dependencies: npm/pypi DNS fails, apt runs over plain HTTP, and the cgroup is v1 without bubblewrap. All evidence is hosted Linux.
- FNXC stamps come from `date -u`. Check them with `node scripts/check-fnxc-future-dates.mjs`.

## Next steps

1. Read the hosted result for the current head and record it on the ledger.
2. When Claude 1 settles the legacy-revise contract, update the `recovery-driver.ts` revise verdicts to match. Do not weaken assertions.
3. Re-run the hosted workflow on the combined head and publish the exact SHA, tree and run as the integration-ready candidate.
