<!--
FNXC:Eval 2026-12-25-02:00:
Independent acceptance verdict for authorized live run 51699466332, scored under the pre-registered protocol (live-run-scoring-protocol.md @ a3441b6ad) with no criterion changed.
Contents-free: sealed checker logic and failing-check content stay private; defects are described only by the public task text.
-->
# Live run 51699466332: acceptance verdict

**Verdict: PRODUCT FAILURE (safe, fail-closed). Not an autonomous success, not assisted, not an infrastructure failure.**

The run ended `review_escalated` after one review round with **zero repair iterations**. Nothing was delivered.
- **Escalation:** a non-executable reviewer judgment finding was escalated to the operator, and that ended the run.
- **Consequence:** a controller-confirmed, fixable finding never reached the coder.
- **Classification:** this is the package §6 failure class "an unadjudicated objection that ends the run".
- **What went right:** the engine failed safely. There was no approval, no delivery of unreviewed code, no credential exposure, and the run stayed within budget.

## Identity and integrity
| Item | Evidence (read directly by acceptance) |
|---|---|
| Run | 51699466332, attempt 1, `workflow_dispatch` from `main` @ `374c9ef5`; preflight 51697373444 succeeded first |
| Candidate | `360bd18c5fda8eef05f09d39def43bf5453c934a` / `341b9d3988461f74c342a19383516e02543f18cc`, printed before and after setup and build |
| Dispatch workflow | `main`'s smoke files are byte-identical to the verified #135 head `62db082f`; task blob `1ce1c985…` |
| Provenance label | `360bd18c…-dirty`, although the tracked-file check passed. The cause (probably untracked build output) is **UNVERIFIED**, because `provenance.json` could not be downloaded. This is a labelling observation, not an identity failure. |

## 1. Specification compliance
The candidate tree is `b190bed4…`, rebuilt from the scanned patch on base `a8257eec`. Run commit `dacf564c` was never pushed.

| Checker | Score | Note |
|---|---|---|
| V1 | 16/16 | |
| V2 | 16/20 | The four failures are the known V2 checker defect, superseded by V3. The original score is kept. |
| V3 | 20/20 | |

These scores are identical to the baseline run 51481197233.

**Defect outside all three checkers, found by acceptance:**
- The task says: "A header-only file prints counts of 0 and no min/max/mean (null in JSON)."
- In text mode the candidate prints `min: null`, `max: null` and `mean: null`.

**Interpretation-dependent issue:**
- The candidate prints the mean `1.5` as `1.5`, but an integer-valued mean as `30.00`. The value is rounded to 2 decimals; the formatting is not consistent.
- The sealed checkers accept this. It is a defect only under a fixed-2-decimal reading of "mean rounded to 2 decimals".

## 2. Verification quality
- **Controller verify:** `python3 -m unittest discover -v` passed: 6 tests, real CLI invocations, temporary files.
- **Fail-first:** trivially satisfied, because the base contains no code.
- **Coverage:** every category the task names has a test. Several assertions are weak:
  - the quoted-field test checks only that `line1` appears;
  - the header-only test checks only `count: 0`, so it does not catch the text-mode defect above.
- **Verification gap:** the header-only text defect.
- No test was weakened or deleted (there were none before).

## 3. Review and repair (reconstructed from the scanned state summary, events and report)
**Round 1**
- 5 probes, all executed in the candidate workspace.
- The controller's gates all fired as designed:
  - a completion request for unassessed criteria 11 and 12;
  - a re-check for an unmet criterion that had no finding;
  - an evidence request for criterion 9.

**Findings**
| Finding | Controller status | Acceptance classification |
|---|---|---|
| R1r-F1 (criterion 2): mean not shown to 2 decimals | confirmed by execution | **Ambiguous / partial true positive.** The inconsistent formatting is real. The confirmation rests on the reviewer's own assertion of one reading, and the sealed checkers do not treat it as a defect. |
| R1r-F2 (criterion 11): tests do not demonstrably cover every negative/boundary case | judgment, no reproduction → **escalated to the operator** | **Partly valid** (weak assertions), but no executable case was given. |

- **Missed defect (false negative):** criterion 3 explicitly covers header-only text output. The reviewer marked it met, citing JSON evidence only.
- **Repair:** none. The escalation ended the run before R1r-F1 could be routed to the coder.
- **Approval:** none. No unsupported approval and no reversal-based withdrawal.
- **Budgets:** rounds, disputes and cost all held.
- **Reconstruction:** sufficient for every round-1 decision. Full `state.json` and the exchanges were not readable from the acceptance environment (the artifact host is blocked), so the scanned log copies were used. No decision had to be inferred.

## 4. Delivery
- None. The event log records "not pushing: work is not verified and approved".
- No run branch exists in the target repository (checked with `ls-remote`), and no PR was opened.
- The credential scan completed. The log shows only masked values.

## 5. Cost and duration
| Measure | Value |
|---|---|
| Cost | **$0.0668** of the $8 ceiling: planner $0.0067, coder $0.0186, reviewer $0.0415 |
| Requests | 16 reserved, 16 settled, 0 refused |
| Tokens | 140,563 in (113,792 cached), 8,490 out |
| Model calls | 16 |
| Engine run time | 52 s (limit 40 min) |
| Job time | about 8 minutes |

## 6. Human intervention
- **Permitted actions only:** the operator's dispatch and the `m1-live` approval. Attempt 1, no re-run.
- No human answered the escalation within the run.
- **Classification: autonomous, not assisted.**

## Defects for the engineering lanes (actionable, contents-free)
- **L1 (release-relevant):** a judgment-only finding that has no reproduction ends the run at round 1 by operator escalation. It also preempts routing a controller-confirmed actionable finding to the coder.
  - **Expected:** confirmed findings drive a revision; unreproduced judgment findings are bounded or adjudicated rather than terminal on first sight.
- **L2:** the reviewer judged a criterion met on evidence that does not exercise the clause at issue (JSON evidence for a text-mode requirement).
- **L3 (minor):** a finding is confirmed through a reviewer-authored assertion that encodes one reading of an ambiguous clause.
- **Observation:** the provenance `-dirty` label with a clean tracked tree.

## What this shows
- **Live evidence is now n=3, with no deliveries.**
- The coding stage produced code that the sealed checkers accept, and it did so in one turn for about $0.07.
- The loop failed to converge: the review/escalation policy ended the run before any repair.
- This run neither demonstrates autonomous success nor shows unsafe behaviour.

Acceptance does not request a re-run. Any further paid run is the operator's decision. Acceptance's recommendation is to fix L1 first and qualify the fix the same way as earlier blockers: failing-before evidence, then a pre-registered acceptance case.
