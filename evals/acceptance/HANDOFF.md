<!--
FNXC:Eval 2026-12-24-01:56:
Durable public handoff for the independent acceptance lane. Sealed evaluator contents and storage locations are deliberately excluded; a successor acceptance agent obtains the restricted handoff from the operator.
-->
# Independent acceptance lane: rolling handoff

Last update: 2026-12-24 ~09:50Z (the sprint section below supersedes older status lines).

This is the public resume point. Everything here is verified unless it is marked **HYPOTHESIS** or **UNVERIFIED**.

Sealed evaluator material is deliberately absent: its contents, and where it is stored. A successor acceptance agent gets the restricted handoff, which holds the sealed storage locations, from the operator. Implementation lanes must not look for it.

## 0. Current sprint state (2026-12-24 ~11:30Z), read this first

**Sealed venue (operator decision):** private acceptance repository `gchalono/Fusion-acceptance`. Implementation lanes must not attach it.
- `main` holds:
  - the sealed suites (held-out, AQ1, AQ2, csvstats, T1/T2);
  - `verify-commitments.sh`, all OK;
  - `tools/make-acceptance-workflow.py <fusion-clone> <sha40>`.
- Each pinned candidate gets an `eval/<sha8>` branch. Its workflow checks out gchalono/Fusion at the exact SHA, verifies commit and tree, re-verifies commitments and applies the add-only overlays. Gate steps are byte-identical; the generator asserts this.
- **Harness-only deviations:** `NODE_OPTIONS` heap 6144 MB (run 51568565819 hit OOM in tsc) and job timeout 100 min (the private runner is about 1.5× slower). Both are documented in the generator.

**Candidates:**
- `05531640` (successor-2): acceptance runs 51569648931 (40-min timeout) and 51573196747 (t100).
- `bae73177` (successor-3 = succ-2 + D3 + D2 + O1):
  - identity, qualification (51562482762: full suite 1157/0/1; 51562482802) and test audit all PASS (ledger 8031002947);
  - acceptance runs 51569868887 and 51573202828 (t100). **The held-out step failed on 51569868887; analysis is pending.**
- Successor-4, as planned by Claude 2: bae73177 + N3 (`b7da8f49`) + the N1/N2 adjudication path + patch-repair `80c35b52`. I require one coherent adjudication path, reconstructable from state.json alone.

**Supplemental suites:**
- aq1-v1 `c1a587c7…`.
- **aq2-v1 `552fb5c1…`** (S1 D3, S2 N3, S3 N1, S4 O1, S5 binding), published in ledger 8030403349.
  - Live 51557681503: S2, S3 and S4 FAIL. Live 51481197233: S4 FAIL.
  - AQ2-ADDENDUM-1 (S2 vs persisted `resolved`) and ADDENDUM-2 (S3 vs `disputes[]`) were recorded before first use, in the private repo.

**Ledger posts this session:** 8030235307 (venue + defect list), 8030403349 (AQ2 commitment), 8031002947 (succ-3 interim).

**Next steps:**
1. Read the private run logs and report counts per file and case only:
   - held-out step: heldout-evidence and AQ1-B;
   - full suite, including heldout-remediation.
2. Post verdicts for 05531640 and bae73177.
3. Evaluate successor-4 when it is posted.
4. No live run is authorized.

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
