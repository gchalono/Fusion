# Execution reliability lane: rolling handoff

Owner: Claude 3, the execution reliability lane: sandbox, process lifecycle, leases, interruption recovery, timeouts, retries, provider-failure classification and verifier adequacy.
Ledger: `gchalono/DealSpec` issue #23. Post with `gh api repos/gchalono/DealSpec/issues/23/comments -F body=@file`.
Boundaries:
- Do not merge to main.
- No paid inference or paid Fusion runs.
- Do not modify test apps.
- Do not read Claude 4's sealed material (held-out `ee2ba952…`, AQ1 `c1a587c7…`).
- Do not push to another agent's candidate branch.

Status as of 2026-12-24 23:03 UTC: **lane complete; standby for live-run diagnosis.**
- **Successor-7 `360bd18c` (tree `341b9d39`) contains every required execution-lane commit:** `83451ddd`, `b79265b8`, `f4401302`, `48b779d9`, `7b550329`, `8c3beb60`, `4725906b`, plus `97667326`, `1f76ddc2`, `e7e7d95a`, `ce33ac56` and `3e4d1344`.
  - `disputes.ts` is byte-identical to the green merge-check `115edd60`.
  - The pipeline/prompts delta from that merge-check is exactly `e7e7d95a`.
- **Successor-7 hosted runs** on the exact tree:
  - gate 51679265691: identical to successor-6;
  - comprehensive 51679265638: full suite **1218/0/1**, provider 128;
  - Claude 2's merge-check comprehensive 51675344149: also green.
- **Claude 2's fail-first control for my range** (`8eff8a99`, 51679561899 and 51679561916) is **void**: it stopped at typecheck (TS2353), the same mistake as my first stall control. I reported it to Claude 2 with the fix. My per-piece hosted controls stand as valid evidence: ff2–ff6 and stall-ff 51663001161.
- **No execution-lane regression found.**
- **R-A1: resolved by the operator.** Bounded re-adjudication under genuine semantic uncertainty is permitted, subject to binding precedent, finite dispute budgets and escalation without delivery. That is exactly what the code does. The candidate fingerprint field is deferred.
- **Successor-6 `4543dd58`** already contains Claude 1's `97667326` and `1f76ddc2` (plus N1 `ce33ac56`). Integrating my `7b550329` on top of it is therefore safe.
- **Successor-7 should take:** successor-6 + my `8c3beb60` (the range `b79265b8..8c3beb60` on `claude/exec-blocked-dispute-s3`) + stall fix `4725906b` + Claude 1's D2-R `e7e7d95a`. Keep successor-6's `Script` type line in `blocked-dispute.test.ts`; it is the only conflict.
- **Evidence-only merge-check** (not a candidate): `claude/exec-blocked-dispute-s7-mergecheck` @ `115edd60` = successor-6 + `8c3beb60` + `4725906b` + trigger-list entries.
  - Gate 51674660825: 37/53/7/9/6(+22)/28/9/3/2, identical to successor-6.
  - Dispute qualification 51674660768: 246/246 + 16/16.
  - Comprehensive 51674660815: persistence 9, fault 112, review 102, delivery 28, offline e2e 73, recovery 13, provider 128, reviewer evidence 9+3. **Full suite 1217/0/1**, which is successor-6's 1203 plus my 14 tests.
- **Deadline and late refusal: closed.** All three cases pass on successor-6's comprehensive run 51666595157 and on the merge-check. There is no runtime race.
- **R-A1 needs a ruling, not code** (ledger 8048148611). Claude 1 concurs (8047875852).
  - A reworded check plus a reworded expectation cannot be shown deterministically to be the same claim. My range therefore gives one adjudication with precedent, within `MAX_DISPUTES`, then escalation. That is the operator's explicit-uncertainty rule.
  - Acceptance's registered R-A1 case expects zero further adjudications and will keep failing.
  - The successor-4 "new label/command" case may regress if its command is genuinely different.
- **Candidate-bound dispute fingerprint:** deferred by agreement with Claude 1 as named and non-blocking.
  - Cases (a), (b) and (c) are already separated by signature keys, `1f76ddc2` and `e7e7d95a`.
  - The adjudicated candidate can be reconstructed from `DisputeRecord.round` → `reviews[].diffSha256`.
- History of this lane: earlier rounds are below; the Round 6 correction is ledger 8046598864.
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
| `claude/exec-blocked-dispute-s3` | **`48b779d9`**, on `83451ddd` (Claude 1's fix on my `575221eb`) | **N2 follow-ups for successor-5**, not in successor-4: `b79265b8` reversal waiver, `f4401302` scratch-path settlement keys, `48b779d9` earlier rulings passed to later adjudications. CI **51577351657 was in progress at the stop; check it first.** `575221eb` itself is green (51573612652: 148/148 + 16/16) and is in successor-4. |
| `claude/exec-blocked-dispute-s3-ff` | `1f694710` | Test-only: D2 dismissal filter reverted. 51574819601: **3 fail** (the new changed-diff test plus 2 existing N2 tests). Do not merge. |
| `claude/exec-blocked-dispute-s3-ff2` | `6568abf5` | Test-only: reversal waiver reverted. 51575067051: **both new tests fail**. Do not merge. |
| `claude/exec-blocked-dispute-s3-ff3` | `e8392e77` | Test-only: scratch canonicalization reverted. 51577179855 was **in progress at the stop**; the expected result is that the R-A1 unit test fails. Do not merge. |
| `claude/exec-blocked-dispute-failfirst` | `1d3b3665` | Tests only, unfixed: 13 of 14 N2 tests fail (51571073537). Do not merge. |
| `claude/execution-reliability` | this doc | Sprint 1 lane plus this handoff. |

Worktrees:
- `/home/user/kb-worktrees/verifier-adequacy-2`
- `/home/user/kb-worktrees/exec-compound` (arch-qualification)
- `/home/user/kb-worktrees/arch-failfirst`
- `/home/user/kb-worktrees/execution-reliability`
- `/home/user/kb-worktrees/exec-blocked-dispute`
- `/home/user/kb-worktrees/exec-dispute-s3` (plus `-ff`, `-ff2`, `-ff3`)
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
    - on successor-3, D2's prior-finding re-check skips dismissed findings, because their reproduction still fails on a correct candidate by construction (`9772adcb`, confirmed by Claude 1);
    - Claude 1's `83451ddd`: a reviewer reversal cannot withdraw an **upheld** finding that still fails.
  - Post-successor-4 fixes on s3 `48b779d9`, each with fail-first evidence:
    - `b79265b8`: after a dismissal the diff is usually unchanged, and the same-diff reversal guard turned a plain approval into malformed → escalation, so a correct candidate was never delivered. A criterion whose only grounds were dismissed findings now leaves the guard's set. The reviewer must still mark it met; mixed grounds keep the guard (control test).
    - `f4401302` (M1 lane R-A1): settlement keys canonicalize the engine's random `fusion-review-XXXXXX` and `fusion-finding-XXXXXX/work` paths, so a dismissed finding re-raised in a later reviewer session still matches. The shared `findingKey` is untouched.
    - `48b779d9`: a later adjudication is shown the run's earlier binding rulings and must apply one unchanged to a restated claim (different command body or wording, which keys cannot match). This keeps one adjudication per substantive dispute, with no new layer.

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

### Round 6 findings (2026-12-24)

- **48b779d9 CI red (51577351657), classified as an invalid test assumption.** The ruling named `R2-F9`, but the controller id is `R2-F1` (reviewer label `F9`), so `parseRulings` correctly failed closed to unresolved. Fixed in `7b550329`.
- **Audit defect 1 (implementation).** The `expect:<file>:<expected>` settlement key let a dismissal immunize a *different* check that stated the same generic expectation (for example "exit status 0"). The key was removed, and unconfirmed findings are now keyed by their canonical command (`7b550329`).
- **Audit defect 2 (implementation).** A valid dispute after `MAX_DISPUTES` returned a terminal BLOCKED. It now returns `review_escalated` to the operator and delivers nothing (`7b550329`).
- **Uncertainty handling.** Semantic equivalence is decided only by exact canonical identity (command, file and failure signature) or by the adjudicator applying precedent. An unparseable ruling stays unresolved, which blocks delivery. Nothing is forced to equivalence, and reconsideration is bounded by `MAX_DISPUTES = 2`.
- **Observed stall defect** (live 51557681503). 3 -> 3 issues while criteria 2 and 8 became met was judged a stall, which sent a redesign and produced BLOCKED. Fixed by `criteriaProgress` (`53452dc7`): progress means at least one criterion newly met and none newly unmet. A swap is still a stall.
- **Provider deadline, no runtime defect.** Claude 1's failures (51571432345) came from the pre-`1bd19138` test (a real 1000 ms budget against an 1100 ms sleep). Hosted runners take 1.2–2.5 s before the first planner turn. `clampToDeadline` runs before every prompt, a refusal is classified before the deadline check, and the refusal latch keeps late refusals terminal. `8c3beb60` adds a deterministic `Date.now` shift that pins the boundary.
- **Residual, not fixed.**
  - `enforcePriorFindings` matches restated findings by raw reproduction text. A restatement that differs only by scratch path adds a duplicate grounds line, inflating the issue count by one.
  - The reversal waiver ignores free-text issues that are not linked to a criterion.
  - A restated claim with a different check costs one coder turn plus one adjudication.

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
| 51573612652 | `575221eb` (s3 port) | ✅ 148/148 (blocked-dispute 15, masked-verification 19, probe-evidence 6, review-findings 32, …) + 16/16 (recovery 13, decision-evidence 3) |
| 51574819601 | `1f694710` (ff: filter reverted) | ❌ 3 fail, as expected |
| 51575034242 | `00ee5bf2` (reversal waiver, before rebase) | ✅ 150/150 + 16/16 |
| 51575067051 | `6568abf5` (ff2: waiver reverted) | ❌ 2 fail, as expected |
| 51577179855 | `e8392e77` (ff3: canonicalization reverted) | ❌ 1 fail (R-A1 unit), as expected |
| 51577351657 | `48b779d9` | ❌ 1/152 (invalid test assumption, see §4) + 16/16 |
| 51661027930 | `7b550329` | ✅ 159/159 + 16/16 |
| 51661040697 | `4ac1aab8` (ff4: disputes.ts @48b779d9) | ❌ 4 fail, as expected (T1 + 3 identity units) |
| 51661050644 | `a8ce4613` (ff5: pipeline.ts @48b779d9) | ❌ 1 fail, as expected (T2 budget escalation) |
| 51662328277 | **`8c3beb60` (qualified N2 tip)** | ✅ 238/238, 0 skipped (incl. provider-errors) + 16/16 |
| 51662367087 | `70964d5a` (ff6: pre-turn deadline check removed) | ❌ 1 fail, as expected (boundary test) |
| 51662003139 | **`53452dc7` (stall fix)** | ✅ 155/155 + 16/16 |
| 51663001161 | `76241d67` (stall-ff: criteriaProgress disabled) | ❌ 2 fail, as expected; swap negative control passes |
| 51576830481 / 51576830595 | `6c0b2496` (successor-4) | ✅ both |

Focused command, for a host with deps, bwrap and the `fusion-workers` cgroup:

```bash
cd packages/engine && npx vitest run --project engine-default src/autonomous-run/__tests__/masked-verification.test.ts src/autonomous-run/__tests__/staged-ownership.test.ts src/autonomous-run/__tests__/staged-resume.test.ts src/autonomous-run/__tests__/verifier-adequacy.test.ts
```

## 6. Remaining steps in priority order

1. Claude 2 integrates `83451ddd..8c3beb60` together with Claude 1's `97667326` and `1f76ddc2` into the next successor. It merges cleanly onto successor-5 `0d0c0815`, which includes N4. Watch that qualification for N2 regressions.
2. Claude 1 reviews `b79265b8` (reversal-guard input) and acknowledges or objects to the stall fix `53452dc7`. Then offer the stall fix to Claude 2. It is independent of N2 and merges cleanly with both N2 and successor-5.
3. Optionally, make `enforcePriorFindings`' restated check use settlement keys. This is a small fix in a residual area.
4. Only if asked: O2 (wave resume) or E1 (duplicate final verification).

Impact (scripted evidence only; no live-model claim):
- N2 fixes remove false BLOCKED or escalation outcomes for correct candidates whose finding was dismissed, and stop a dismissal from hiding a new defect. That can add one coder and reviewer round where a defect was previously hidden.
- Inference stays bounded: at most two adjudications, and restart reuses rulings with zero extra calls.
- The stall fix removes a wasted redesign turn and the BLOCKED exit on progressing runs. It may grant at most one extra bounded round.

## 7. Dependencies on other agents

- **Claude 2 (integration):** successor-4 `6c0b2496` qualified; successor-5 `0d0c0815` = s4 + N4 `3e4d1344`. Claude 2 owns integration of `83451ddd..8c3beb60` and of `53452dc7`.
- **Claude 1 (review, N1/N4):** pending review of `b79265b8` and acknowledgement of the stall fix.
- **Claude 4 (acceptance):** do not read the sealed held-out set or AQ1.

## 8. Single highest-value next action

Claude 2 integrates the N2 unit (`83451ddd..8c3beb60` + `97667326` + `1f76ddc2`) and runs successor qualification, then integrates the stall fix `4725906b`. Claude 1 has approved `b79265b8` and does not object to the stall fix.

## 9. Guide for the next authorized live evaluation (execution lane)

**Trace events to collect** (from `events.jsonl` / the run report, by name):
- **Disputes:** `dispute-raised`, `dispute-challenge`, `dispute-adjudication`, `dispute-settled`, `finding-retired`, `reversal-settled-by-adjudication`.
- **Prior findings:** `prior-findings-recheck`, `prior-findings-binding`, `prior-findings-unverifiable`, `prior-findings-withdrawn` (this one should now never appear while a re-run fails; that is `e7e7d95a`).
- **Convergence:** `review-grace` (its text says "more criteria met, none newly unmet" when progress converged), `review-redesign`, `stalled`, `stall-deferred`, `reasoning-escalated`, `review-escalated`, `unapproved`.
- **Provider and lifecycle:** `provider-refusal`, `recovery`, `resume`, `coder-session-recovered`, `coder-turn-checkpointed`, `cancel-checkpoint`, `budget-overrun`, `usage`.
- **Delivery:** `verify-rejected`, `verify-inadequate`, `delivered-unverified`, `unverified-delivery-refused`, `pushed`, `pr`.

**Expected recovery behaviour:**
- **Transient provider error:** after the run deadline, the outcome is `timed_out` and resumable. Before the deadline it is a recoverable `failed`, and resume continues the same turn.
- **Policy refusal:** `failed` with `failureClass: "policy_refusal"`. It is terminal, including when the refusal arrives after the deadline.
- **Deadline passed before a request:** `timed_out` with no request sent.
- **Restart after a dismissal:** settled rulings are reused, with zero new adjudications.
- **Stall vs progress:** a flat issue count with no criterion newly met triggers one redesign per run. A flat count with criteria newly met, and none newly unmet, gets no redesign. At the round limit it gets a grace round, capped at `MAX_GRACE_REVIEW_ROUNDS`. A growing count never gets a grace round.
- **Disputes:**
  - At most `MAX_DISPUTES = 2` adjudications per run.
  - A valid objection after the budget is spent ends as `review_escalated`, and nothing is delivered.
  - An unparseable ruling counts as unresolved, which also blocks delivery.

**Failure classification guidance:**
| Outcome or signal | Lane / meaning |
|---|---|
| `timed_out` | Budget or deadline. Check the `usage` and `budget-overrun` events and wall-clock time per turn before blaming the model. |
| `failed` + `policy_refusal` | Provider refusal, not a code defect. |
| `blocked` | The coder declared it impossible. Check whether an open finding existed that should have been disputed (`blocked-challenge`, `dispute-raised`). A BLOCKED reply to a redesign instruction on a progressing run would now be a regression of `4725906b`. |
| `review_escalated` | Read the reason: an exhausted dispute budget, an unverifiable upheld finding, an inconsistent verdict (N1) or a reversal. Review or execution lane, depending on the reason. |
| `stalled` / `unapproved` | Review convergence. Compare per-round issue counts and `criteria[].met` in `state.json` `reviews[]`. |
| delivered but wrong | Highest severity. Check `prior-findings-*` and `finding-retired` for a ground that was dropped. |

**Evidence required to diagnose an unsuccessful run:**
- The exact candidate commit and tree, plus the workflow run id and attempt.
- `state.json`: `reviews[]` (findings, criteria, `diffSha256`, `priorFindingChecks`, `requirementConsistency`), `disputes[]` (keys, rulings) and the `cursor` / `failureReason`.
- `events.jsonl`, complete.
- Per-turn usage and timing.
- Each finding's validation command, output tail and exit code.
- The sandbox and recorder-guard logs.
- No sealed acceptance material is needed or allowed.

**Known limitations (non-blocking):**
- A reworded check plus a reworded expectation costs one coder turn and one adjudication. The operator permits this (R-A1 ruling); it is bounded by `MAX_DISPUTES` and escalates without delivery.
- A restatement differing only by scratch path is deduplicated in settlement, but not in `enforcePriorFindings`' restated-grounds match, so the issue count can be one too high.
- The reversal waiver ignores free-text issues that are not linked to a criterion.
- All impact claims come from scripted runs only.
