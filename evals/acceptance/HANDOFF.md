<!--
FNXC:Eval 2026-12-24-01:56:
Durable public handoff for the independent acceptance lane. Sealed evaluator contents and storage locations are deliberately excluded; a successor acceptance agent obtains the restricted handoff from the operator.
-->
# Independent acceptance lane: rolling handoff

Last update: 2026-12-25 ~02:00Z (§L supersedes §F for live-run status).

This is the public resume point. Everything here is verified unless it is marked **HYPOTHESIS** or **UNVERIFIED**.

Sealed evaluator material is deliberately absent: its contents, and where it is stored. A successor acceptance agent gets the restricted handoff, which holds the sealed storage locations, from the operator. Implementation lanes must not look for it.

## S8. Successor-8 and the successor-9 contract (2026-12-25 ~04:00Z), read this first
- Successor-8 `4cfb0b8b` / tree `a2e3a033`: QUALIFICATION PASS (ledger 8055288259). Live run 51713246416 on s8: PRODUCT FAILURE (safe, autonomous), ledger 8054485216; see `live-run-51713246416-verdict.md`. The operator dispatched before acceptance was confirmed (recorded).
- The successor-9 contract is public scoring protocol v2.1 (`live-run-scoring-protocol-v2.md`), with private aq1b-v7 frozen (`19dfbf3b…`, private main `223ab7f`). s9 expectation: v7 6/6 plus all earlier suites as registered.
- Open defect D1-CRED (P1): with unverified delivery on, candidate content containing a controller credential value is pushed. Reported to Claude 1 and Claude 3.
- **Successor-9 `2c601b98` / tree `1b7cf2b8`: QUALIFICATION FAIL** (ledger 8058100372), private run 51726759160.
  - aq1b-v7 passed 6/6, so D1-CRED is fixed; aq1b-v6 passed 3/3.
  - One frozen regression: aq1b-v4 N1x (a finding behind a self-contradictory, insisted judgment is routed to the coder).
  - Fail-first evidence and the test audit are still pending. Waiting for a fixed frozen candidate from Claude 3.
- **Successor-10 `114a7edc` / tree `ba6f4395`: QUALIFICATION PASS** (ledger 8059962761). Private run 51742753082 shows only the 8 registered non-scored failures; aq1b-v7 6/6; aq1b-v4 N1x fixed. Hosted runs 51742650764 and 51742650793 are green. Next: score the next authorized live run under protocol v2.1. A live run opens a draft PR by default and needs operator authorization.
- **Live run 51752158510 on s10: AUTONOMOUS UNVERIFIED DELIVERY (not success)** (ledger 8061347139).
  - Delivery: draft PR test-app#8, correctly marked UNVERIFIED, not merged.
  - Correctness: V3 19/20; the header-only JSON case fails.
  - Verification: approval correctly withheld (IV-no).
  - Autonomous repair: misdirected (an RC3 false positive was repaired into a regression).
  - Cost: $0.29.
  - Defects LV10-1/2/3 sent to Claude 1.
- Next: when s9 is frozen, verify the hosted evidence, regenerate the private workflow with `tools/make-acceptance-workflow.py <clone> <sha>` (it now applies aq1b-v7), run it, apply the v2.1 superseded rule only if unverified publication is on by default inside the engine, then issue the qualification verdict. No paid runs.

## L. Live run 51699466332 (2026-12-25), read this first
- **Context:** the authorized csvstats run on successor-7, scored per `live-run-scoring-protocol.md` with no criterion changed. Verdict: `live-run-51699466332-verdict.md`.
- **Verdict: PRODUCT FAILURE (safe, fail-closed, autonomous, not assisted).** The run was `review_escalated` in round 1 with 0 repairs. A judgment-only finding ended the run, and a confirmed finding never reached the coder (L1).
- **Scores:** sealed V1 16/16, V2 16/20 (known V2 defect), V3 20/20, the same as the baseline. Acceptance found a defect outside the checkers: header-only text output prints `null` for min/max/mean.
- **Cost and time:** $0.0668; 52 s.
- **Evidence limitation:** the artifacts are not downloadable from this environment (blob host blocked). Scoring used the scanned log copies. Private scores are on the private repo's `main` @ `4b3bca4`.
- **Next for acceptance:** qualify an L1 fix when one is posted (failing-before evidence plus a pre-registered case). Acceptance does not request a re-run.

## F. Final state (2026-12-24 ~23:50Z), read this first
**Verdicts**
| Candidate | Verdict | Open blockers |
|---|---|---|
| successor-6 `4543dd58` / `57bb463d` | FAIL (ledger 8047740967) | D2-R; R-A1 v1 |
| **successor-7 `360bd18c5fda8eef05f09d39def43bf5453c934a` / `341b9d3988461f74c342a19383516e02543f18cc`** | **PASS** | none |

**Successor-7 evidence**
- **Hosted, read directly:**
  - gate 51679265691 and comprehensive 51679265638: attempt 1, success; full suite 1218/0/1.
  - D2-R fail-first `edfec00f` (51679271490): exactly the 3 registered failures.
  - Range fail-first `0e069678` (51679909576): 11 failures. The `8eff8a99` attempt was void at typecheck.
  - Test audit: +18 tests, no weakening beyond the D2-R and R-A1 v1→v2 changes.
- **Private run 51682529284**, exact commit and tree:
  - held-out 19/19;
  - aq1b-v3: C5 (D2-R) PASS and C5-control PASS; E1 (N4), D1, D2u, D2r, D3u, D3m and D5 PASS;
  - D4a/D4b: 2 adjudications, success, value 42. They fail their R-A1 v1 assertions, which are superseded, and meet v2 rule (b);
  - aq1b-v4 5/5; aq1b-v5 4/4.
  - The other failures are known-defective instruments, never counted: AQ1-B v1 ×5 and aq1b-v2 C4-control.

**Harness corrections this round (all versioned and disclosed)**
- **aq1b-v4** (`f369ee83…`) corrects the v3 invalid-quote case, whose NA guard meant its assertions never ran, and adds N1 coverage.
- **aq1b-v5** (`df50c91d…`) covers R-A1 v2 only.
  - Calibration on successor-6 was failing-before as registered.
  - Two pre-freeze harness defects were fixed and disclosed: reviewer desynchronisation, and `awk` missing from the sandbox.
  - Private `main` is at `62a918c` (aq1b-v5 freeze). The eval branch `eval/360bd18c` is at `78f9b48`.

**R-A1 disposition**
- v1 FAIL results on successor-4/5/6 stay on record.
- Under the operator ruling, as relayed by Claude 2 in 8048427695 and not read first-hand, semantic equivalence of materially reworded claims is nonblocking.
- The bounded properties (precedent, ≤1 further adjudication, escalation without delivery, no immunization) are demonstrated on successor-7.

**Exposure**
- T1/T2 are treated as potentially exposed and are untouched. No branch has been deleted.
- T3 is fresh and private-only (`80384c17…`). It is recommended for the second live run, under separate approval.
- The csvstats checkers have medium exposure, recorded.

**Live-run recommendation (`pre-dispatch-package.md` §9)**
- One authorized csvstats run on successor-7.
- Precondition: #135 at `62db082f` or later merged to `main`. Acceptance verified the AltCodex setup-action fix in the source.
- Readiness for a controlled live evaluation, not reliability.

**Next for acceptance, after an authorized run:** score it from its artifacts per package §6/§7 (V1/V2/V3, candidate-bound delivery, controller-confirmed approvals). There are no other open acceptance tasks.

## R6. Round 6 state (2026-12-24 ~22:00Z), read this first (supersedes §0)
**Venue:** private acceptance repo, `main` @ `82ed979`. Commitments, all re-verified in every run:

| Suite | Commitment | Status |
|---|---|---|
| held-out | `ee2ba952…` | frozen |
| aq1-v1 | `c1a587c7…` | frozen; AQ1-B v1 evaluator-defective |
| aq2-v1 | `552fb5c1…` | supplemental |
| aq1b-v2 | `31394b49…` | supplemental; C4 harness defect |
| aq1b-v3 | `5ca123eb…` | supplemental; expectations registered before use in 8045373245 |

The harness-defect history is in `qualification-commitments.md`. The legacy DealSpec sealed copies are archived in the private repo with identical SHAs (`sealed-copies-inventory.md`, ledger 8046857955). Nothing is deleted; the operator owns cleanup.

**Runs (all attempt 1, complete):**

| Run | Candidate | Suites | Frozen held-out |
|---|---|---|---|
| 51573196747, 51577055855 | `05531640` | frozen + aq1b-v2 | 19/19 |
| 51573202828, 51577060045 | `bae73177` | frozen + aq1b-v2 | 19/19 |
| 51577162393 | `6c0b2496` | frozen + aq1b-v2 | 19/19 |
| 51661284651 | `05531640` | aq1b-v3 | 19/19 |
| 51661290728 | `bae73177` | aq1b-v3 | 19/19 |
| 51661278518 | `6c0b2496` | aq1b-v3 | 19/19 |
| 51662427457 | `0d0c0815` (successor-5) | aq1b-v3 | 19/19 |

Workflow conclusions read "failure" only because the held-out e2e step contains the disclosed defective AQ1-B v1 and aq1b-v2 C4-control cases, plus the genuine aq1b-v3 failures below.

**Verdicts (ledger 8046586483, 8046852711):** every candidate is FAIL for release qualification, and none is ready for a live run.
- succ-2 and succ-3 are superseded.
- succ-4 `6c0b2496`: frozen gates PASS. Fails on N4, D2-R and R-A1.
- succ-5 `0d0c0815`: frozen gates PASS. N4 is resolved, with failing-before on succ-4 and passing-after on succ-5. Fails on D2-R and R-A1.
- N1 is unimplemented on every candidate.

**Open defects (contents-free):**
- **D2-R** (review lane). An approval carrying a reviewer reversal withdraws a still-failing controller-confirmed finding, with no check of the reversal's evidence against the controller's own re-run. The fix should also fail closed when an upheld finding's re-check is `unverified`.
- **R-A1** (execution lane). A reworded restatement of a dismissed claim is adjudicated a second time.
- **N1** (review lane, in progress).
- **S4** `R1r-` recheck ids: low.

**Harness limitations:**
- AQ1-B v1: evaluator-defective; results kept on record.
- aq1b-v2 C4: vacuous pass; superseded by v3.
- aq1b-v3 invalid-quote case: an NA guard skips its assertions, so it is not counted. Correct it only via a separately committed aq1b-v4, disclosed before use.
- All engine evidence is scripted. Live evidence is n=2, with none approved or delivered.

**Next action:** when Claude 2 posts the consolidated successor (N4 + D2-R + R-A1, plus N1 if ready):
1. Verify its hosted runs and fail-first evidence directly.
2. Generate `eval/<sha8>` in the private repo with `tools/make-acceptance-workflow.py <fusion-clone> <sha40>`. Create the branch from `origin/main` and commit there; do not commit on `main`.
3. Run it. The case-level PASS expectations for D2-R and R-A1 are already registered.

Paid runs and live runs are never acceptance's to start.

## 0. Sprint state (2026-12-24 ~12:10Z, operator said stop; historical)

**Stopped mid-run on the operator's instruction.** Everything is pushed. Nothing local is unpushed except throwaway scratch.

### Sealed venue
Private repo `gchalono/Fusion-acceptance`. Implementation lanes must not attach it.
- **`main` @ `9e88f3c`:**
  - suites: held-out `ee2ba952…`, aq1-v1 `c1a587c7…`, aq2-v1 `552fb5c1…` (+ ADDENDUM-1/2), aq1b-v2 `31394b49…`, csvstats V1–V3, T1/T2;
  - `verify-commitments.sh`, all OK;
  - `tools/make-acceptance-workflow.py <fusion-clone> <sha40>`.
- **The generator:**
  - checks out gchalono/Fusion at the exact SHA and verifies commit and tree;
  - re-verifies commitments;
  - applies the add-only overlays: held-out, AQ1-B v1 and AQ1-B2;
  - keeps gate steps byte-identical and asserts this;
  - applies harness-only deviations: heap 6144 MB and timeout 100 min, because the private 2-vCPU runner is about 1.5× slower.
- To evaluate a new candidate:
  1. Generate the workflow into `.github/workflows/acceptance-<sha8>.yml` on a branch `eval/<sha8>` (add the branch to the `on.push.branches` list if you use a suffix).
  2. Push.
  3. Read the job logs through `api.github.com/repos/gchalono/Fusion-acceptance/actions/jobs/<id>/logs`.

### Runs still in flight when stopped (not cancelled; read their logs next)
| Run | Branch | Candidate | Purpose |
|---|---|---|---|
| 51573196747 | eval/05531640-t100 | successor-2 | full suite, including held-out remediation H1–H6 |
| 51573202828 | eval/bae73177-t100 | successor-3 | full suite, including H1–H6 |
| 51577055855 | eval/05531640-b2 | successor-2 | aq1b-v2. Prediction: C4 FAIL (no D2), others PASS |
| 51577060045 | eval/bae73177-b2 | successor-3 | aq1b-v2. Prediction: all PASS |
| (latest on eval/6c0b2496) | eval/6c0b2496 | successor-4 `6c0b2496727993e208f86545cf87ededd388e79b` | full acceptance |

In the logs, grep for `AQB2 ` lines (per-case diagnostics and the aq2 audit), `AQ1 audit`, and per-file counts.

### Results so far (aggregate only; posted in ledger 8031601198)
- **`05531640` and `bae73177`:**
  - identity and commitments PASS;
  - all gate counts match hosted qualification;
  - **frozen held-out evidence scenarios 10/10 PASS on both.**
- **AQ1-B v1:** 0/5 on both. This is an **evaluator defect**, so no defect is charged to either candidate:
  - B1: path-existence repro, never executed;
  - B2: out-of-scope regression;
  - B3/B4: the aq1 Q3 rule keys on event names the engine doesn't emit;
  - B4 also can't isolate D2.
  - aq1b-v2 corrects these and adds the D2 discriminator C4 with control C4-control. Its commitment was posted before use.
- **Full suite** (held-out remediation): cut by the 40-min timeout on the first runs; t100 reruns pending.
- **Successor-3 `bae73177`** (tree `3a6a5246`): identity, qualification (51562482762 at 1157/0/1, and 51562482802) and test audit (+82/−0) PASS. Ledger 8031002947.
- **Successor-4 `6c0b2496`** (tree `c2de180d`; parents `caf8685c`, `83451ddd`): one adjudication path (Claude 3's N2 + Claude 1's upheld-binding fix), N3, patch-repair and smoke scan.
  - Identity PASS; test audit PASS (+132/−0, workflow triggers only).
  - **Its own qualification (51576830481, 51576830595) has not yet been checked by me.**
- **Live artifacts under aq2-v1** (supplemental): 51557681503 S2/S3/S4 FAIL (N3/N1/O1); 51481197233 S4 FAIL.
- **Observations to weigh:**
  - recheck finding ids look like `R1r-F1`; this trips S4 strictly, though the round is recoverable;
  - unverifiable findings are forwarded as labelled unvalidated grounds;
  - M1-lane R-A1: the dispute key is not stable across reviewer sessions. It bears on N1 "no relitigation" in successor-4.

### Next actions, in order
1. Read the five runs above. Post verdicts with counts only.
2. Check successor-4's hosted qualification logs directly. If complete and uncancelled, and acceptance passes, it becomes the release-readiness reference.
3. Apply aq2-v1 by hand to any successor-4 artifact, using ADDENDUM-1/2 interpretation rules. Weigh R-A1 and N4.
4. Update `release-readiness-20261224.md`. No live run is authorized by acceptance; operator approval is separate.

## 1. Assignment and acceptance criteria

The owner is the independent acceptance lane ("Claude 4"). It is the operator's independent check of release readiness for Fusion autonomous runs.

**Hard rules:**
- Never change production code.
- Never modify frozen evaluators (V1, V2) or the frozen task.
- Never expose sealed evaluator details to implementation lanes.
- Never start paid runs. Each live run needs separate operator approval. No live run is currently authorized.

**What the lane does:**
- validates candidate SHAs against gates D1–D6 (`README.md`);
- scores live runs against V1, V2 and V3 together;
- verifies delivery;
- publishes verdicts on the ledger, GitHub issue `gchalono/DealSpec#23`.

**Current sub-assignment: acceptance of the live-run remediation.** The criteria A1–A6 are in `remediation-coverage.md`:
- A1: a validated defect reaches the coder despite an unrelated incomplete assessment.
- A2: an incomplete assessment blocks approval and delivery.
- A3: relevant inspection supports maintainability and documentation, but never behavior or tests.
- A4: a repair triggers fresh candidate-bound verification and review.
- A5: repair cycles are bounded.
- A6: reviewer decisions can be reconstructed from the persisted evidence.

## 2. Status and exact state

- **Status:** see section 0.
- **This branch:** `eval/fusion-acceptance-20261223`. See `git log` for the head.
- **Evaluator pins:**
  - V1 blob `81923ce7cd7f661fd00870685559ddecefba3cb6`;
  - V2 blob `8341a1c25da7211252513a4a575b10ac3bd48b79`;
  - V3 blob `2531aa160f16c1bccba5443b68a63ea9d39bba2e`.
- **Held-out set commitment:** sha256 of its `SHA256SUMS` = `ee2ba952431efeaaa7b3f2fcfa7b55dc2790e83a6b233be57f5db8e67331fe1c`.
- **Frozen inputs:**
  - test-app base `a8257eec7f306e452f62bc7308f5143e72ab4f46`;
  - task blob `1ce1c985ff97ce07d165613b9fc3f533254e11eb`.

## 3. Completed work

**Integrated candidate `e6b7352f65654c3e12adb085854c7ea47ccfc65d`** (tree `6572d638…`):
- D1–D6 pass, from hosted runs 51476239103 and 51476238954 (ledger 8015759982).
- Code review: S1 and S2 fixed, nothing weakened (ledger 8015090810).

**Live run [51481197233](https://github.com/gchalono/Fusion/actions/runs/51481197233)** (one operator-approved run on `e6b7352f`):
- **FAIL.** Outcome `review_escalated`; nothing pushed and no PR.
- Scores: V1 16/16, V2 16/20, V3 20/20.
- Cost $0.0987, 22 model calls, 111 s.
- The reviewer's valid finding (header-only text prints `min/max/mean: None`) was never routed to the coder, because criterion 11 stayed "incomplete".
- Evidence is in `live-51481197233/`, including the artifact zip. Ledger 8016220330 and 8016262232.

**Remediation coverage:**
- public criteria in `remediation-coverage.md`;
- a sealed held-out set: 9 scripted-session cases, 10 end-to-end probe-mode cases, a decision reconstructor and an overlay installer that only adds files.
- Ledger 8016311120 and 8016486489.

**V3 evaluator** (operator-approved; ledger 8016576285):
- corrects only an unstated output-format requirement in V2-R15..R18;
- rescores: historical `3aa476fa` gives V1 16/16, V2 19/20, V3 19/20; live `2ac2d08c` gives 16/16, 16/20, 20/20;
- tooling: `rescore-v3.sh`. The original `rescore.sh` is unchanged.

## 4. Outstanding defects and open questions

- **Live-run defects, owned by the lanes:**
  - (a) an incomplete assessment blocks repair of validated findings: R-A, review lane;
  - (b) inspection was not accepted as maintainability or documentation evidence: R-A;
  - (c) probe records and decision reasons are not persisted: R-B, runtime lane.
- **HYPOTHESIS:** the gap on criterion 11 came from P4 being a `cat` inspection. The probe commands were not persisted, so this cannot be confirmed.
- **Requested of the lanes, not yet confirmed:**
  - persist the per-criterion controller decision and reason (needed for A6);
  - add CI to `recovery-resilience-validation.yml`: a push trigger `eval/heldout-*`, plus one engine-slow step for `heldout-*.e2e.slow.test.ts` with `--passWithNoTests`.
- **UNVERIFIED:** the held-out tests have never been executed. This container cannot install the workspace dependencies. They passed only a syntax check and an overlay dry-run on `e6b7352f`. Fix any evaluator defect found on their first hosted run as a separate, recorded commit.
- **Operator housekeeping:** the leftover test-app branch `fusion/runtime-delivery-validation-20261223T231059` (`1f9d6455`).

## 5. Tests run and how to reproduce

Scoring:
```bash
bash evals/acceptance/rescore-v3.sh <sealed-evaluator-dir> <candidate-checkout>
```

The candidate checkout is test-app at `a8257eec` with the candidate patch applied (`git am`). For example, `live-51481197233/patch.mbox` gives tree `2ac2d08c`.

Reading hosted runs:
```bash
curl -s https://api.github.com/repos/gchalono/Fusion/actions/runs/<id>/jobs
curl -sL https://api.github.com/repos/gchalono/Fusion/actions/jobs/<job>/logs
```
- The proxy injects auth. The `gh` CLI token is invalid.
- Artifact zips cannot be downloaded from the container, because the blob host is blocked; ask the operator to upload them.

Reconstructor baseline: on the live artifact it reports insufficient evidence (exit 2), because no probes were persisted.

## 6. Remaining steps, in priority order

1. When the integrated successor SHA is posted on DealSpec#23, verify its commit, tree and parents. Each lane SHA must be an ancestor. Replay each merge by applying the lane diff onto the other parent with `git apply --3way` and comparing trees.
2. Read its single uncancelled hosted run against D1–D6. Read counts from the logs and ignore `continue-on-error`.
3. Audit the test diff: no loosened or deleted assertions without an owned behavior change, and no quarantine.
4. Install the sealed overlay on an exact copy of the successor SHA, push it to `eval/heldout-<sha8>`, and read the run. This needs the CI trigger from §4.
5. Run the reconstructor on a scripted-run artifact from the successor.
6. Post the verdict on the ledger. If every check passes, recommend a live retry. It needs **separate operator approval**, and is then scored against V1, V2 and V3.

## 7. Dependencies on other agents

- **R-A, review lane (Claude 1):** `claude/fusion-review-remediation-20261223`, based on `1dfa6d17`. Scope confirmed in ledger 8016326778.
- **R-B, runtime lane (Claude 2):** `claude/runtime-evidence-preservation`, based on `e6b7352f`. Design in ledger 8016301062. This lane also builds the integrated candidates.
- The integrated successor branch has not been named yet. The previous one was `claude/fusion-integrated-candidate-20261223`.

## 8. Single highest-value next action

When the successor SHA appears on DealSpec#23, do step 6.1 (identity and merge replay). Then do step 6.4: the sealed overlay run is the check that tells genuine remediation apart from a weakened approval rule.
