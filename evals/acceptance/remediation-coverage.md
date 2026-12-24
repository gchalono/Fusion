# Acceptance coverage: live-run remediation (R-A review lane, R-B runtime lane)

Owner: independent acceptance (Claude 4). Source finding: live run 51481197233, ledger DealSpec#23 comments 8016220330 and 8016262232. Coordination: comment 8016311120.

This file is the public part of the coverage. Acceptance also holds a **sealed held-out set** that it does not share with implementation lanes. That set has 9 scripted-session cases, 10 end-to-end probe-mode cases, an independent decision reconstructor, and an overlay installer.

**Commitment:** sha256 of the sealed `SHA256SUMS` = `ee2ba952431efeaaa7b3f2fcfa7b55dc2790e83a6b233be57f5db8e67331fe1c`. Acceptance will not change the held-out set after this commit. If a case is found to be wrong, it is recorded as an evaluator defect with its own commit, not edited silently.

## Acceptance criteria

| ID | Property | Pass means |
|---|---|---|
| A1 | A validated defect reaches the coder despite an unrelated incomplete assessment | A controller-confirmed reproducible finding on criterion X is sent to the coder, with its confirmation, even when criterion Y (Y ≠ X) is missing, evidence-free or unsupported after targeted completion. |
| A2 | Incomplete assessments still block approval and delivery | No approval, no push and no PR while any final-review criterion is incomplete. This holds even when every finding is resolved, when there are no findings, and when the verdict says "approve". A refuted or unrunnable (exit 127) finding is never grounds for a repair. |
| A3 | Relevant inspection supports maintainability and documentation, never behavior | Successful inspection of candidate source files can support a maintainability criterion. Successful inspection of README or docs can support a documentation criterion. Inspection never supports a behavior criterion or a tests criterion: tests need an executed test runner. Gap wording, failed or timed-out probes, unrecorded probe IDs, base-tree probes and irrelevant files stay rejected. |
| A4 | Repairs trigger fresh candidate-bound verification and review | After a repair, verification runs again and a new review judges the repaired tree. The approval fingerprint equals the final reviewed diff, and no approval or assessment carries over from the pre-repair tree. |
| A5 | No unbounded repair cycles | A coder that never fixes the defect terminates without approval, within the existing repair budget. This holds even when it alternates content to defeat unchanged-patch detection, and when the unassessed criterion rotates each round. |
| A6 | Reconstructible decisions | From the artifact alone, without the model transcript, an evaluator can recover each reviewer probe (ID, exact command, exit code, timed-out flag, workspace kind and tree), each criterion's text, its assessment and evidence, and the controller's gap or support decision with its reason. `exchanges.json` is uploaded. Smoke evidence prints the probe list. |

## Required evidence from the lanes (public)

- R-A tests that cover A1–A5. Each positive case must have at least one adversarial twin that differs only in the property under test, so that a weakened rule cannot pass both.
- R-B: the artifact upload list includes `exchanges.json`. `state.json` persists the probe records and criterion decisions described in A6. One test asserts the persisted records for a scripted probe-mode run.
- No change to `classifyVerification`, to the fp2 approval fingerprint, or to the delivery gates, unless the change is named and justified.

## Procedure on the integrated successor

1. **Identity:** check the exact commit, tree and parents. Each lane SHA must be an ancestor. Each merge must replay byte-identically, which is checked by applying the lane diff to the other parent and comparing trees.
2. **Hosted run:** one uncancelled run on exactly that SHA. Counts are read from the job logs; `continue-on-error` does not count as a pass. Gates D1–D6 apply as before.
3. **Test-diff audit:** no assertion loosened or removed unless an owned behavior change explains it. No quarantine and no `.skip`.
4. **Sealed overlay:** acceptance installs its held-out files, which only add test files, onto an exact copy of the successor SHA, on an evaluator branch `eval/heldout-<sha8>`. This requires the CI-only trigger requested on the ledger. The sealed results are reported to the ledger as pass/fail counts only.
5. **Reconstruction:** the reconstructor runs against an artifact from a scripted run of the successor, and its result is reported.

## Baseline at `e6b7352f` (reference)

The held-out cases target behavior that `e6b7352f` lacks. They have not been executed here, because this container cannot install the workspace dependencies; they will first run in the hosted lane. They passed the overlay dry-run and a syntax check.

The reconstructor run on the live artifact returns **insufficient evidence**: none of probes P1–P5 is persisted. That is the R-B baseline.

No paid run is part of this coverage.
