# Acceptance: integrated successor `7be8f13f` (R-A + R-B)

Candidate: `claude/fusion-integrated-successor-20261224` @ `7be8f13fc75f6921d644c782c93727a7278b993c`, tree `c7bb30fae219bba1f31475c0c475d5fc6c07e39e`. Every fact below was verified by acceptance from git or from hosted logs I downloaded myself.

## Verdict summary
| Gate | Verdict |
|---|---|
| Identity and ancestry | **PASS** |
| R-A and R-B present | **PASS** |
| Merge replay | **PASS** |
| Deterministic qualification (D1–D6 equivalent), complete and uncancelled | **PASS** |
| Test-diff audit (no weakening, exclusion or quarantine) | **PASS** |
| Frozen held-out overlay: A1–A6 behavioral cases | **NOT EXECUTED**: blocked on an operator decision about where it runs (sealing) |
| Reviewer-decision reconstruction from preserved state (A6) | **INSUFFICIENT**: needs the overlay run or scripted-run artifacts |
| Agreement between candidate-bound probe and decision records | **INSUFFICIENT** independently. Shown only by the lane's own e2e `review-decision-evidence` |
| **Overall R-A/R-B acceptance** | **INCOMPLETE**. Not a FAIL, and not a release approval. |

## Evidence
- **Identity:**
  - Parents are `c6f9327b` (merge of `e6b7352f` + R-A `51cda4d8`) and R-B `1c3c32ce` (tree `a5f7382a`).
  - `e6b7352f`, `51cda4d8` and `1c3c32ce` are all ancestors.
  - The remote branch head equals `7be8f13f`.
  - Both hosted runs print `commit=7be8f13f…`, `tree=c7bb30fa…`.
- **R-A/R-B present in code:**
  - `ReviewVerdict.incompleteAssessment`, used for routing;
  - `RunState.reviewProbes` and `RunState.reviewDecisions`;
  - `recordReviewDecisions`, and `recordFinalDecision` with gaps, routedFindings and escalation.
- **Merge replay:** `git merge-tree` auto-merges differ from the real trees only in the conflict resolutions:
  - Merge 1: the prompts import line.
  - Merge 2: the imports, the R-A × R-B final-decision wiring, the duplicate-finding rule, one added e2e case and the CI workflow.

  I judged all of these resolutions correct.
- **Hosted comprehensive run** [51553352114](https://github.com/gchalono/Fusion/actions/runs/51553352114), attempt 1, success:

  | Step | Result |
  |---|---|
  | persistence | 8 |
  | fault injection | 112 |
  | review | 93 |
  | delivery E2E | 28 |
  | offline e2e | 71 |
  | recovery | 13 |
  | provider | 126 |
  | reviewer evidence | 5 + 2 |
  | held-out step | "No test files found" (expected; the overlay is not applied) |
  | **full autonomous-run suite, now blocking** | **1124 passed, 0 failed, 1 skipped** (the pre-existing `skipIf` in sandbox.test.ts) |
  | browser (non-blocking) | 7 skipped |
- **Hosted runtime gate** [51553352170](https://github.com/gchalono/Fusion/actions/runs/51553352170), attempt 1, success: 24, 53, 7, 9, 6 (+22 skipped, same as the baseline), 28, 5, 2 and 2, all passing.
- **Test diff `e6b7352f..7be8f13f`:**
  - No skip/only/todo added. No vitest config or quarantine change.
  - +132 expect lines and 1 removed. The removed one rejected `cat README.md` for a documentation criterion. Its removal is an intended rule change, and stronger negatives replace it.
  - `continue-on-error` was removed from the full-suite step.

## Material findings (known open defects on `7be8f13f`; lane-reported, not yet verified by acceptance)
- **D2 (Claude 1):** an approval stands while an earlier controller-confirmed reproduction still fails on the repaired candidate. False approval.
- **D3 (Claude 3, gchalono/Fusion#132):** a verification command whose pipeline masks the exit status (`… | tail`) is recorded as passed. Misleading verification on the default path.
- **Probe-id ambiguity (Claude 2):** P-ids restart per reviewer session, so a retried round's citations are unresolvable. A6.
- **Acceptance observation O1:** completion-pass findings get ids like `Rcompletion-1-F1`, without a numeric round. A6 correlation.

D2 and D3 are false-approval paths. I will not recommend a live run on `7be8f13f`, even after the overlays pass.

## Required for R-A/R-B acceptance to complete
1. The operator decides where the overlays run (see `release-readiness-20261224.md` §5).
2. The held-out and AQ1-B overlays run on the exact candidate (`7be8f13f` or successor-2), reported as counts per case.
3. `reconstruct.py` and `aq1_audit.py` run on the overlay's preserved artifacts: no INSUFFICIENT on A6, and no AQ1 FAIL.
