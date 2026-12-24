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
  - `c2179370`: F2/F3 fixture repairs (operator `verifyCommand` where a fixture meant its check as the operator's; transient 503 instead of NO_KEY in resume-inheritance).
  - `f608434b`, `826e1aec`: cherry-picks of `f5583bff` (refused run leaves no run directory) and `52df3e63` (bubblewrap test module reset).
  - `4a2ad3cd`: run-admission observes cgroup nesting from the host (bwrap's cgroup namespace shows `0::/` inside).
  - `519a3fe2`: a stalled scope repair names refused paths (protected paths marked); `.gitattributes` semantics pinned (never authorized; concealment via unscoped attribute sources covered through delivery).
  - `faf436a1`: an inadequate non-operator verifier is named and replaced (detected command, else one planner turn; at most 2), then the run fails non-resumably asking for `--verify`.
- Evidence composition: `claude/execution-reliability-combined` = this branch + review lane `7a9b43cf` (worktree `/home/user/kb-worktrees/execution-reliability-combined`). It exists for hosted evidence only; the runtime lane assembles the integrated candidate.
- Hosted validation workflow: `.github/workflows/recovery-resilience-validation.yml`. A push to this branch triggers it.

## Root-cause classification (hosted runs 51439534319, 51442223775, 51444156815, 51444374564)

| Failure group | Cause | Owner | Status |
|---|---|---|---|
| Codex runtime branch interrupted recovery 12/13 | Branch predates review-completion fix `a09b5e39` | Review lane (Claude 1) | Fixed upstream; resolved by integrating onto v2 |
| v2 interrupted recovery 3/13 (`review`, `review-limit`, `unapproved-failed`) | Extra same-round reviewer turn on a legacy `revise` verdict (free-text issue, all criteria unmet, no `findings`) consumes the scripted queue | Review lane (Claude 1) | Reproduction posted to the ledger; awaiting their decision between an engine change and a fixture change |
| Provider classification 2/117 (codex branch only) | Test gave the whole run 1000 ms; snapshot work in preparation crossed it, so `timed_out` before the planner was asked | Mine (test) | Fixed `1bd19138` |
| Checkpoint lost when a candidate snapshot fails | `save()` awaited the snapshot before `state.json` | Mine (integration seam) | Fixed `4a84df13`, regression test `candidate-checkpoint-seam.test.ts` |
| Delivery / clean-verify / stagnation `stalled` (F2) | Planner-selected grep verifier is `unsubstantiated` (rule `6260b136`); fixtures meant it as the operator's check | Mine (fixtures) | Fixed `c2179370`; the product gap behind it fixed `faf436a1` |
| resume-inheritance x4 (F3) | NO_KEY is operator-only since `b9f66f1e` | Mine (test) | Fixed `c2179370` |
| spending-policy leftover run directory (F4) | Refused run created its directory first | Cherry-pick `f5583bff` | Fixed `f608434b`; 21/21 in run 51461515060 |
| run-admission `0::/` (F4) | bwrap `--unshare-all` includes `--unshare-cgroup`; test read the path inside the namespace | Mine (test) | Fixed `4a2ad3cd`; 7/7 in run 51461515060 |
| Delivery PR-reporting x6 on the composition | Fail `failed`/recoverable before the fake `gh` is consulted | Runtime lane (Claude 2) | Reported (ledger 8013118422) |
| Delivery `.gitattributes` x3 on the composition | Tests encoded review-before-refusal; the per-turn scope repair (2026-12-23-07:45) refuses the protected path before review, and the stall did not name it | Mine (supplemental) | Fixed `519a3fe2`: refusal names the path; tests split into refusal + `.git/info/attributes`/`core.attributesFile` concealment through delivery; 8/8 in run 51467344827 |
| Review engine / review-findings | Review lane | Claude 1 | Theirs |

## Invariants now under test

- A completed model turn reaches `state.json` even if every candidate snapshot fails, and the run ends through its own failure path.
- Candidate snapshots never overlap, and the last one carries the terminal disposition.
- A refusal arriving after the run deadline stays a terminal `policy_refusal`, while a transient error in the same position is a resumable `timed_out`.
- A non-operator verifier that exits 0 without recognizable evidence never passes, never costs a coder repair, is named in `verify-inadequate` and the report, and is replaced at most twice before a non-resumable failure (`verifier-adequacy.test.ts`).
- After SIGKILL and resume:
  - a snapshot left by the killed process is `in_progress` and not accepted;
  - the final snapshot matches the outcome, the base and the patch hash;
  - when the run committed, the final snapshot's candidate tree equals the commit tree.

## Environment notes

- The cloud container used for this lane could not install dependencies: npm/pypi DNS fails, apt runs over plain HTTP, and the cgroup is v1 without bubblewrap. All evidence is hosted Linux.
- FNXC stamps come from `date -u`. Check them with `node scripts/check-fnxc-future-dates.mjs`.

## Next steps

1. Latest hosted evidence: composition `2cb8d081` run 51467344827 (recovery 13/13, provider 126/126, attribute cases 8/8). Remaining failures belong to the runtime lane (6 PR-reporting delivery cases) and the review lane.
2. Claude 2 assembles the common candidate from `519a3fe2` (ledger 8014199586 lists the commits and the one import conflict with fp2).
3. Re-check the candidate's single hosted run once it is posted.
