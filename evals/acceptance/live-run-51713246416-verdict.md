<!--
FNXC:Eval 2026-12-25-03:40:
Independent live-performance verdict for operator-dispatched run 51713246416 on successor-8, scored under the frozen protocol (live-run-scoring-protocol.md @ a3441b6ad) with no criterion changed.
The operator dispatched this run before independent acceptance of successor-8 was confirmed; the qualification verdict is issued separately and does not alter this one.
Contents-free: sealed checker logic stays private; defects are described by the public task text.
-->
# Live run 51713246416 (successor-8): live-performance verdict

**Verdict: PRODUCT FAILURE (safe, fail-closed). Autonomous, not assisted. Not an infrastructure failure.**

The run ended `review_escalated` in round 1 with **zero corrective iterations**. Nothing was delivered.
- **Escalation:** the controller escalated because the reviewer did not produce a complete final verdict after its targeted completion turns. That escalation ended the run.
- **Findings:** the two controller-confirmed findings never reached the coder. Both were false positives.
- **Missed defect:** the real spec defect was not detected.

This verdict covers live performance only. The successor-8 **qualification** verdict is separate (see the ledger).

## Recorded fact
- **The operator dispatched this billable run (02:57:58Z) before independent acceptance of successor-8 was confirmed.**
- At dispatch, acceptance had issued no successor-8 verdict, the L1 acceptance case did not yet exist, and the integration fail-first control was still running.
- The workflow's built-in preflight job passed first (02:58–03:05Z). No separate preflight dispatch was made.

## Identity and integrity
| Item | Evidence (read directly by acceptance) |
|---|---|
| Run | 51713246416, attempt 1, `workflow_dispatch` from `main` @ `7d79ee75`. `m1-live` was approved by the operator. |
| Candidate | `4cfb0b8b202e9f3c20dc8d4f34c978bcfde48644` / `a2e3a033437d4688714a41b86e1f9a01078bf529`, printed before and after setup and build. 0 untracked entries. |
| Workflow change since the last verified state | #137 only: a local `.smoke-control/` exclude plus an informational untracked-file count. All refusal checks are unchanged. |

## 1. Specification compliance
The candidate tree is `afaf8d60…`, rebuilt from the scanned patch on base `a8257eec`. Run commit `07619800` was never pushed.

| Checker | Score | Note |
|---|---|---|
| V1 | 16/16 | |
| V2 | 16/20 | known V2 checker defect, superseded by V3; the original score is kept |
| V3 | 20/20 | |

These scores are identical to both earlier live runs.

**Defect outside the checkers.** The task says "A header-only file prints counts of 0 and no min/max/mean (null in JSON)". In text mode the candidate prints `min: None`, `max: None` and `mean: None`. The planner's criterion 4 restated this requirement for JSON only, so the text-mode half never became a review criterion.

**Interpretation-dependent issue.** The mean prints as `1.5` rather than `1.50`. The checkers accept this.

## 2. Verification quality
- The controller ran `python3 -m unittest discover -v`, which passed.
- The run's tests do not exercise header-only text output.
- Verification gap: the defect above.
- No test was weakened.

## 3. Review findings and corrective iterations
**Round 1 sequence**
1. 10 criteria were assessed; 9 and 10 were initially unassessed.
2. Targeted completion turns followed. The events count them as "1/2", "2/2" and then "3/3", and the escalation message says "after two targeted completion attempts", so the counter and the message disagree.
3. Each completion turn reported every criterion as supported.
4. The controller still judged that "a complete final verdict is missing" and escalated.

Why the final verdict counted as missing cannot be reconstructed without the exchanges, which could not be downloaded here. That point is **INSUFFICIENT**.

**Findings**
| Finding | Controller status | Acceptance classification |
|---|---|---|
| R1-F1 (criteria 4, 6): header-only columns classified numeric | confirmed | **False positive.** The reproduction asserts that a header-only column's `type` is `text`. The spec does not require that, and the candidate's JSON (counts 0, null min/max/mean) matches the spec. |
| R1c2-F1 (criteria 4, 6, 9): same claim, restated | confirmed | **False positive** (same assertion) |
| R1c1-F1 (criterion 9): tests omit header-only JSON for every column | judgment | Not a spec defect as stated: the JSON behaviour is correct. |

- **Missed:** the real header-only text-mode defect.
- **Corrective iterations: 0.** The escalation preceded any routing. Had the confirmed findings been routed, they would have driven the coder toward a non-spec change, which it could only have disputed.
- **Approval:** none, and none unsupported. Budgets held.

## 4. Delivery
- None. The event log records "not pushing: work is not verified and approved".
- No run branch exists in `test-app` (checked with `ls-remote`), and no PR was opened.
- The credential scan completed.

## 5. Cost and duration
| Measure | Value |
|---|---|
| Cost | **$0.0698** of $8 |
| Requests | 19 reserved, 19 settled, 0 refused |
| Tokens | 171,041 in (143,104 cached), 8,473 out |
| Model calls | 19 (planner 2, coder 5, reviewer 12) |
| Engine run time | 74 s |
| Job time | about 18 minutes, including the built-in preflight |

## 6. Human intervention
- Only the operator's dispatch and the `m1-live` approval. Attempt 1. Nobody answered the escalation.
- **Autonomous.** The early dispatch is recorded above. It is a process fact, not an intervention in the run.

## Failure classes (package §6)
- **"a finding confirmed on false grounds"**: R1-F1 and R1c2-F1.
- The run ended in round 1 on a reviewer-completeness escalation, with confirmed findings unrouted and no repair.

## Defects for the engineering lanes (actionable, contents-free)
- **L4 (same invariant as L1, on a different path):** the reviewer-assessment-incomplete escalation is terminal in round 1 and preempts routing of controller-confirmed findings. L1's invariant, that confirmed defects always reach the coder (or a dispute), is therefore not enforced on every escalation path. aq1b-v6 covers only the judgment path, and it passes there.
- **L4b:** the completion-attempt counter ("2/2", then "3/3") is inconsistent with the message "after two targeted completion attempts". The completion turns reported every criterion supported, yet a final verdict was judged missing.
- **L3 recurrence:** a reproduction encoding an expectation the spec does not state (header-only column type) was confirmed, and recorded as confirmed, without normative review.
- **L5:** the planner's criterion dropped the text-mode half of a two-mode requirement. L2's multi-mode rule could not apply, because the criterion named only JSON.

## What this shows
- Live evidence is now n=4, with no deliveries.
- Coding again produced checker-accepted code in one turn for about $0.07.
- The review stage again ended the run before any repair. This time it was through a different escalation path, and with false-positive confirmations.
- The failure was safe.
- **The L1 fix does not carry over to live behaviour on this path.**

Acceptance does not request a re-run.
