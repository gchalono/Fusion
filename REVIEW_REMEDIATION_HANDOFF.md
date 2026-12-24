# Fusion review engine remediation — rolling handoff

Owner: Claude (review lane). Ledger: `gchalono/DealSpec` issue #23. Claude 3 owns general sandbox, provider and interruption recovery.

## Scope

Review engine behavior and its directly associated tests: review completion, requirement mapping, evidence attribution, scripted-session fixtures. No paid model run until deterministic review validation passes.

## Identity

- Base: stable review candidate `5d2ead560c9de47847044a6ff54136674d7177bc` (tree `3ff6cd82…`), `claude/fusion-integration-v2`, hosted run 51444374564 (failure).
- Branch: `claude/fusion-review-remediation-20261223`; work happens in a worktree off the primary checkout.
- Codex handoff `codex/fusion-review-handoff-wip-20261223` contains only docs/evals beyond `5d2ead56`, so there was no newer engine implementation to recover.

## Diagnosis (hosted logs)

The last green integration run is 51417769358 on `23f25b8c`: every blocking step was green, and the non-blocking unit suite had 58 baseline failures. Measured against it:

| Run | SHA | Offline e2e | Recovery | Unit suite (non-blocking) |
| --- | --- | --- | --- | --- |
| 51417769358 | 23f25b8c | 67/67 | 13/13 | 58 failed |
| 51439534319 | a09b5e39 | 16 failed | 3 failed | 62 failed |
| 51444374564 | 5d2ead56 | 38 failed | 3 failed | 58 + e2e failed |

### Engine defects (fixed in 4b6fb107)

1. **Legacy verdicts lost their shape.** `completeReviewAssessments` returned `findings: []` for verdicts with no `findings` field. `substantiateFindings` then treated each legacy rejection as an unexplained structured one, spent an extra re-check turn and escalated. Scripted reviewers ran out of responses (`fake server script exhausted`) or the run ended `review_escalated`.
2. **The evidence-gap heuristic re-opened complete matrices.** The keyword category check (README / tests / maintainability) applied to met criteria too. A met criterion citing a successful candidate `python3 -m unittest` probe became a "gap" whenever its text mentioned README. The heuristic now applies only to unmet judgements. A met judgement counts as a gap only when none of its cited probes is a successful probe of the reviewed candidate tree.
3. **Genuine defects were escalated instead of repaired.** `findingsDisposition` (bdafc742) escalated an unmet criterion without a finding. Fail-closed coder grounds are restored. Unsupported or evidence-gap judgements are still recovered first by targeted completion.

### Stale fixtures (fixed in c121692e; no expectation weakened)

- `691731aa`/`5d2ead56` raised the e2e default verdict to five criteria when plans have four, and moved requirement maps off criterion 3, the controller-added obligation. The `23f25b8c` matrices are restored. The `covers` (S-002..S-004) and capacity (400) assertion updates are genuine consequences of the bare-label introducer (78c23513) and are kept.
- The value-CLI fixtures answered `1 + STANDARD_CRITERIA` criteria. Since `0f42b1b0` the controller fixes the operator check before the planner obligation, so plans carry `2 + STANDARD`. This single cause explains the 58 "pre-existing baseline" unit failures.
- The traced `review-malformed` cases run as static reviews. They test the map-restate path, not probe citations, which `requireExecutedEvidence` demands only in probe mode.

### Not review-owned (left for Claude 3)

- `run-admission.test.ts`: cgroup nesting path.
- `spending-policy.test.ts`: a run directory is created before the refusal.

### Second round (run 51459485906 on 7a9b43cf: 8 review-gate and 1 offline e2e failures)

All of them are stale fixtures. No engine change was needed and no assertion was weakened:

- **ReversalGuard fixtures (review-findings ×4).** Since `78e19ad8`/`ecfeb5a8`, an approval that flips criteria the same round (or an earlier round on the identical diff) judged unmet must carry `reversals` evidence, and the re-check prompt asks for exactly that field. These scripts predate the guard: their withdrawing approvals were refused as malformed, so the run escalated (or spent restatement turns, the 4-prompt case). Scripted approvals now carry the reversal a compliant reviewer gives.
- **Conflict fixtures (review-findings ×2).** The plan matrix is operator checks + planner obligations + standard. The scripts answered 3+standard / 2+standard and named only the operator ids in the conflict claim, which left the restating obligations unassessed or unexplained. They now assess the full matrix, and the claim names every criterion each alternative violates.
- **Unsubstantiated planner verifier (review-snapshot ×2, delivery, clean-verify, stagnation-run).** Since `53c648c9`, a planner-selected `grep` verifier exits zero without recognizable evidence and is refused, so these runs stalled before review. Claude 3 had already fixed this in `c2179370` (operator `verifyCommand`); it is cherry-picked here rather than duplicated. One mechanical conflict in `resume-inheritance.test.ts` keeps `2 + STANDARD` and Claude 3's `TRANSIENT` failure.
- **trace-plan-completes e2e.** S-001 is the bare "Calculator changes:" introducer (78c23513), so `plan-normalized` reports 3 uncited requirements (S-002..S-004). This matches the `covers` assertion Codex had already updated.

### Acceptance findings S1/S2 on d44c7b56 (DealSpec#23 comment 8014014006)

- **S1 (blocking), resolved.** `4b6fb107` had relaxed met judgements to "some successful candidate probe", which dropped three approval-side safeguards: evidence-gap wording, the non-trivial probe requirement (`isEvidenceProbe`) and category relevance. One shared rule in `criterionProbeEvidenceProblem` now covers met and unmet judgements:
  - evidence-gap wording is always a gap;
  - a met judgement needs a cited probe that is a successful, non-trivial probe of the reviewed candidate tree;
  - relevance accepts any category the criterion names. This keeps the compound-criterion fix, so 51444374564 stays fixed.
- **Retry hole closed.** `requireExecutedEvidence` checked only that a recorded evidence-probe id was cited, and its retry answer never passed through `completeReviewAssessments`. `unsupportedCriteria` now applies the same shared rule, so an irrelevant or trivial citation cannot approve on the retry either. This is the live traced probe configuration.
- **Tests.**
  - Unit (`review-assessment`): compound criterion + unit-test run → no gap; trivial probes → gap; gap wording beside a valid probe → gap; docs-only or maintainability-only criterion with another category's probe → gap; failing or timed-out probes → gap.
  - e2e: new `review-evidence-irrelevant` (a behavior-only retry leaves criteria 2-5 unmet with a coder issue, then delivers on relevant evidence) and `review-map-restate-probed` (S2: map restate in a probe-mode traced review).
  - The scripted reviewers in `review-evidence-recovered`/`-missing` now run criterion-relevant probes (behavior, unit tests, README example, source parse) and cite them per criterion. Their assertions are unchanged.
  - The default `verdict()` matrix from F0 is untouched.
  - My own 22:59 unit case "whatever the criterion wording" encoded the over-relaxed rule and is replaced.

## Contract pinned by tests (518ffb10)

- A complete review spends no completion turn.
- An omitted criterion gets one targeted completion, and the assessed criteria are preserved.
- A review that stays incomplete after two targeted turns escalates without a coder repair.
- A completion answer cannot reverse a preserved assessment.
- Evidence for met criteria is judged by attribution (successful candidate-tree probe), not by criterion wording.
- Existing tests keep covering the rest: genuine defects drive coder repair (confirmed finding; unmet criterion without finding), and false positives are re-checked and recorded.

## Validation

- CI: `.github/workflows/recovery-resilience-validation.yml` now triggers on this branch and runs a blocking "Review engine suites in the sandbox" step before the e2e scenarios.
- Package registries are blocked, so `vitest` cannot be installed. Local runs instead use a dependency-free Node 22 harness (kept in the session scratchpad, not committed): a loader maps `.js` imports to `.ts` and stubs `undici`, a minimal `vitest` stand-in supplies `describe`/`it`/`expect`, and Node runs with `--experimental-transform-types`. The local sandbox needs `/usr/bin/python3` to resolve inside the namespace and v1 `fusion-workers` cgroups. Locally, the review-findings / snapshot results reproduced hosted CI exactly. `vi.mock` suites (review-snapshot's swap case) and tsx-spawned scenarios still need hosted CI.

## Status log

- 2026-12-23 23:04 UTC: `7a9b43cf` pushed; run 51459485906: typecheck/build passed; review gate 8/85 failed, offline e2e 1/67 failed (was 38), recovery 13/13, provider 117/117, unit fault injection 112/112, full unit suite 47 failed / 1026 passed.
- 2026-12-23 23:45 UTC: second-round fixture fixes (`bbc30b70`), cherry-picked `c2179370` (`8b33fb8a`), stagnation conflict matrix. Locally:
  - review-findings 20/20, review-assessment 7/7, review-malformed 28/28, review-diff 5/5;
  - clean-verify 6/6, stagnation-run 10/10, review-snapshot "approves normally" passes unmocked;
  - delivery 14/23, where the 9 left are not review-owned: 6 GitHub PR checks (runtime lane, `fd0036a0`) and 3 `.gitattributes` cases whose scope contract is unassigned (Claude 3 checkpoint 4);
  - resume-inheritance 8/10, the 2 left being harness artifacts (`rejects.toThrow(Class)`).
- 2026-12-24 00:00 UTC: `d44c7b56` run 51466600124 success (review 85/85, e2e 67/67, recovery 13/13). Declared stable (DealSpec#23 8013943761); acceptance verdict 8014014006 verified F0/F1, blocking S1.
- 2026-12-24 00:30 UTC: S1/S2 fix; successor SHA and hosted run on the ledger.
- Runtime lane (Claude 2) asked the review lane to take `review-snapshot > approves normally`, which escalates on prep-exec. Prep-exec lacks `4b6fb107`, whose evidence-gap fix stops a met criterion with probe-free evidence from re-opening. On this branch with `c2179370` it passes.
