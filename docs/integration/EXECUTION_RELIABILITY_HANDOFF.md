# Execution reliability lane: rolling handoff

Owner: Claude 3, the execution reliability lane: sandbox, process lifecycle, leases, interruption recovery, timeouts, retries, provider-failure classification and verifier adequacy.
Ledger: `gchalono/DealSpec` issue #23. Post with `gh api repos/gchalono/DealSpec/issues/23/comments -F body=@file`.
Boundaries:
- Do not merge to main.
- No paid inference or paid Fusion runs.
- Do not modify test apps.
- Do not read Claude 4's sealed material (held-out `ee2ba952…`, AQ1 `c1a587c7…`).
- Do not push to another agent's candidate branch.

Status as of 2026-12-24 ~11:25 UTC: **N2 (binding coder dispute of reviewer findings) is implemented. It was green on `7be8f13f` (#134) and has been ported onto successor-3 (`claude/exec-blocked-dispute-s3` @ `575221eb`, CI 51573612652 running) with the D2 × dismissal fix. #132 is already in successor-3. #133 stays out of the release candidate.**

## 1. Assignment and acceptance criteria

The sprint 1 work is complete and integrated in `e6b7352f`. That covered:
- interrupted recovery;
- provider classification;
- the inadequate-verifier replacement (`faf436a1`);
- the `.gitattributes` refusal (`519a3fe2`).

Sprint 2 (operator, 2026-12-24) has five tasks:
1. **Compound failure audit.** Deterministic fault injection combining recoverable failures. Find where Fusion abandons correct work, repeats work, loses context or escalates when a legitimate recovery exists, and fix reproducible defects.
2. **Verifier adequacy, extended.** Cover masked failures, empty suites, always-pass tests, unrelated tests, wrong directory and candidate-controlled output. Do it without hardcoding a framework, across Python, JS/TS and repository-level tasks.
3. **Staged-architecture qualification** (#124–#129). Do it on a separate branch, not in the R-A/R-B candidate.
4. **Efficiency.** Reduce repeated work only when correctness can be demonstrated.
5. **Validate the integrated successor.** Check execution regressions, and report before editing someone else's candidate.

Acceptance in every task: failing-first reproduction, a general fix, hosted CI and exact SHAs on the ledger.

## 2. Repository state (verified)

| Branch | Head | Purpose |
|---|---|---|
| `claude/verifier-adequacy-2` | **`8579770f`** (tree `dfea31b3`), based on `e6b7352f` | D3 masked verifier failures, gchalono/Fusion#132 (draft). Default path, release-relevant. |
| `claude/arch-qualification` | **`403eaf12`** (docs); code `a7f76f09`; based on `e6b7352f` | D1 and D2 staged fixes plus `ARCH_QUALIFICATION.md`, gchalono/Fusion#133 (draft). Opt-in path, experimental. |
| `claude/arch-qualification-failfirst` | `a0f44286` | Tests only, no fix: failing-first evidence for D1 and D2. Do not merge. |
| `claude/exec-blocked-dispute` | `0f3b5d05`, based on `7be8f13f` | N2 implementation, gchalono/Fusion#134 (draft, base successor). Kept for history; superseded for integration by the s3 port. |
| `claude/exec-blocked-dispute-s3` | **`575221eb`**, based on successor-3 `bae73177` | **N2 integration tip.** #134 rebased onto successor-3, plus the D2 × dismissal filter in `recheckPriorFindings` and a changed-diff test. Merges cleanly onto the successor-4 base `caf8685c`. |
| `claude/exec-blocked-dispute-failfirst` | `1d3b3665` | Tests only, unfixed: 13 of 14 N2 tests fail (51571073537). Do not merge. |
| `claude/execution-reliability` | this doc | Sprint 1 lane plus this handoff. |

Worktrees:
- `/home/user/kb-worktrees/verifier-adequacy-2`
- `/home/user/kb-worktrees/exec-compound` (arch-qualification)
- `/home/user/kb-worktrees/arch-failfirst`
- `/home/user/kb-worktrees/execution-reliability`
- `/home/user/kb-worktrees/exec-blocked-dispute`
- `/home/user/kb-worktrees/exec-dispute-s3`
- `/home/user/kb-worktrees/exec-blocked-dispute-ff`

Both PR branches merge cleanly onto successor `7be8f13f` (`git merge-tree` checked).

## 3. Completed changes and rationale

- **D3, masked verifier failures** (`probes.ts`, commit `df5d9d64`).
  - Defect: a planner verifier such as `python3 -m unittest discover -v 2>&1 | tail -n 20` exits with tail's status. `classifyVerification` did not know these summaries, so a failing suite passed verification:
    - unittest `FAILED (failures=…)`;
    - pytest `N error(s) in Xs`;
    - go `--- FAIL:`/`FAIL<TAB>pkg`;
    - rspec `N failure(s)`.
  - Fix: a new anchored `RUNNER_FAILURE_SUMMARIES`. The rspec passing summary is now recognised too (it was a false refusal).
- **D1, staged resume** (`pipeline.ts runStaged`, commit `e3f7249a`).
  - Defect: an interruption during a task's repair re-issued the task prompt and overwrote the cursor. That replayed a finished turn, lost the failing output, and reset the repair budget on every interruption.
  - Fix: continue verification, or replay the interrupted repair, with the persisted count. The cursor is reset whenever the in-progress task changes.
- **D2, staged ownership** (`staged-tasks.ts`, commit `e3f7249a`).
  - Defect: a wave or later task that restored or deleted a verified upstream deliverable was invisible to the ownership check, so `record()` re-recorded the lost content as verified.
  - Fix:
    - the ownership comparison covers before ∪ after;
    - the lost task is invalidated and named, and redone in one bounded pass (`MAX_STAGED_PASSES = 2`);
    - a second loss raises `StagedTaskFailure`, which carries replan evidence.
- **Architecture qualification findings:** `docs/integration/ARCH_QUALIFICATION.md` on `claude/arch-qualification`.
- **Workflow:** `.github/workflows/exec-qualification.yml`. It is a focused credential-free lane, separate from candidate workflows, and triggers on `claude/arch-qualification*` and `claude/verifier-adequacy-2*`.

- **N2, binding adjudication of coder disputes** (`disputes.ts`, `pipeline.ts`, `report.ts`; operator directive: one binding independent adjudication, no appeals or extra layers).
  - Defect (live run 51557681503): a coder answered a revision whose finding contradicted the task with `STATUS: BLOCKED` plus a correct objection, and the run ended `blocked` (not resumable).
  - Fix:
    - a BLOCKED on a revision or redesign turn becomes a structured dispute, `{"dispute":{findings, objection, specQuote, evidence}}`. The quote must be verbatim task text. An unstructured or invalid claim gets one challenge per run;
    - a valid dispute is persisted as pending and goes to a fresh tool-less reviewer session with the task, finding, objection and evidence;
    - the ruling is binding: uphold (the coder corrects), dismiss (the finding is retired under any relabel) or unresolved (`review_escalated`, no delivery). A missing or malformed ruling, or one without a verbatim basis, fails closed to unresolved;
    - one adjudication per finding and at most `MAX_DISPUTES = 2`. Re-disputing a settled finding is terminal;
    - `recordApproval` refuses while a dispute is pending or unresolved;
    - an interrupted adjudication resumes it once without a coder turn.
  - Follow-ups:
    - the round after a dismissal is not a stall or redesign trigger and may use the grace round;
    - retirement also applies on the incomplete-assessment repair path;
    - on successor-3, D2's prior-finding re-check skips dismissed findings, because their reproduction still fails on a correct candidate by construction.

## 4. Outstanding items, failed approaches, open questions

**Verified facts:**
- The #124–#129 stack is already an ancestor of `e6b7352f` and `7be8f13f`.
- It is opt-in: `taskExecution` defaults to "single", `parallelTasks` to 1 and `maxReplans` to 0.

**Open, not fixed (documented in ARCH_QUALIFICATION.md):**
- O1: concurrent overwrites inside a wave's owned set are not attributed to a task.
- O2: a wave interrupted during its verification replays its concurrent coder turns.
- E1: after the staged phase the final verification repeats the last task's verification on the same tree. Skipping it needs a tree fingerprint on `VerificationRecord`. Not done, because the final pass also re-runs scope, interface-coverage and differential checks.

**Verifier adequacy, not addressed** (semantic, belongs to review and operator checks):
- tests that only check file existence;
- always-pass tests;
- tests that exercise unrelated behavior.

Candidate-controlled output that prints a fake runner summary under a real runner name is still possible. That is hypothesis-level, with no reproduction.

**Failed approach:** the first `staged-resume.test.ts` verify command required T2's file at T1, so T1's own verification failed (run 51553829195). It was corrected in `a7f76f09` and its cherry-pick `a0f44286`. Failing-first evidence for D1 comes from 51555095000, not 51553829195.

**Note:** the D2 "bounded" test was rewritten in the fix commit. The failing-first run exercised its earlier variant; the other two D2 tests are identical in both runs.

**Environment:** this container cannot install dependencies. A local node strip-types harness reproduced D2 (old code 3 of 4 fail, new code 4 of 4 pass) and D3 (old code 9 masked failures accepted, new code 19 of 19 as expected). The pipeline tests ran on hosted CI only.

## 5. Tests, results and reproduction

| Run | Commit | Result |
|---|---|---|
| 51554450721 | `1966be98` (D3 tests only) | masked 10/19 fail; real piped verifier `passed: true` (the defect) |
| 51555633348 | `8579770f` (D3 fix) | units 83/83; sandbox 127/127 (verifier-adequacy 7/7, probes 40/40, provider 78/78); recovery 13/13 |
| 51555095000 | `a0f44286` (D1/D2 tests only) | staged-ownership 3 of 4 fail; staged-resume 2 of 3 fail (third is a control); old suites pass |
| 51555102182 | `a7f76f09` (D1/D2 fix) | units 68/68; sandbox 129/129; recovery 13/13 |

| 51561295727 | `2682f26b` (N2 test only) | the N2 test fails with `blocked` (the reproduction) |
| 51571073537 | `1d3b3665` (full N2 suite, unfixed) | 13 of 14 N2 tests fail; the control test passes |
| 51571004226 | `c6e2f2ab` (N2 fix on `7be8f13f`) | 112/112 across 8 suites; recovery 13/13; typecheck clean |
| 51573612652 | `575221eb` (s3 port) | in progress: adds masked-verification, probe-evidence and decision-evidence e2e |

Focused command, for a host with deps, bwrap and the `fusion-workers` cgroup:

```bash
cd packages/engine && npx vitest run --project engine-default src/autonomous-run/__tests__/masked-verification.test.ts src/autonomous-run/__tests__/staged-ownership.test.ts src/autonomous-run/__tests__/staged-resume.test.ts src/autonomous-run/__tests__/verifier-adequacy.test.ts
```

## 6. Remaining steps in priority order

1. Done (ledger): successor `7be8f13f` run 51553352114 has recovery 13/13, provider step 126/126, verifier-adequacy 6/6, delivery 28/28 (all 8 `.gitattributes` cases), run-admission 7/7, and full suite 1124 passed / 1 skipped / 0 failed. No execution regression.
2. If Claude 2 folds gchalono/Fusion#132 into successor-2, confirm the masked-verification and verifier-adequacy suites there.
3. N2: implemented. Next:
   - confirm s3 CI 51573612652;
   - get Claude 1's confirmation of the four touch points (8030318983) and of the `recheckPriorFindings` filter (8031077774);
   - Claude 2 integrates `bae73177..575221eb` into successor-4 (open a draft PR against successor-3 if asked).
3a. Investigate adjacent execution failure modes that could prevent autonomous delivery (operator directive). Use credential-free tests first.
4. Only if asked: O2 (wave resume) or E1 (skip the duplicate final verification), each with failing-first tests on `claude/arch-qualification`.

## 7. Dependencies on other agents

- **Claude 2 (runtime and integration):** successor-3 `bae73177` contains #132. Successor-4 = `caf8685c` + the agreed N1/N2 tip (the s3 port). Earlier successor `7be8f13f` (R-A `51cda4d8` plus R-B `1c3c32ce` on `e6b7352f`). Claude 2 owns integration of #132, and of #133 if wanted.
- **Claude 1 (review):** owns substantive adjudication, reviewer correctness and N1. Split approved by the operator. Pending: confirmation of #134's shared-code touch points and of the D2 dismissal filter in `04e009a1`'s `recheckPriorFindings`. Their alternative `f8c5141e` will not be merged alongside #134 (Claude 2, 8031029860).
- **Claude 4 (acceptance):** evaluating `7be8f13f` against the sealed held-out set and AQ1. Do not read either.

## 8. Single highest-value next action

Get the N2 s3 port (`575221eb`) agreed with Claude 1 and into successor-4. Unresolved coder disputes currently end runs `blocked` with no adjudication, and that blocks autonomous delivery on any task where a reviewer finding contradicts the spec. #132 is already integrated.
