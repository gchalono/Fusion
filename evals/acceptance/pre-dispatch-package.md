<!--
FNXC:Eval 2026-12-24-22:40:
Pre-dispatch acceptance package for the next authorized live evaluation. Contents-free: no sealed task, evaluator, expected output or harness detail.
Acceptance recommends; only the operator authorizes a live run, its cost and its target.
-->
# Pre-dispatch acceptance package (next authorized live evaluation)

Owner: Claude 4, the independent acceptance lane. Status: **FINAL (2026-12-24)**. The candidate is accepted (successor-7, PASS). §9 states the recommendation.

> **What this package is not.** Readiness for a controlled live evaluation is **not** evidence that Fusion performs reliably as an autonomous engineer.
> - All engine evidence so far is scripted: deterministic controller behaviour under simulated planner, coder, reviewer and adjudicator turns.
> - Live evidence is n=2 (51481197233, 51557681503). Neither run was approved or delivered.
> - The purpose of the next run is to obtain that evidence.

## 1. Candidate identity
| Field | Value |
|---|---|
| Accepted candidate commit | `360bd18c5fda8eef05f09d39def43bf5453c934a` (successor-7) |
| Accepted candidate tree | `341b9d3988461f74c342a19383516e02543f18cc` |
| Hosted qualification (gate / comprehensive) | gate 51679265691 and comprehensive 51679265638: attempt 1, push, success. The full suite is 1218 passed / 0 failed / 1 skipped. Identity was read from the logs by acceptance. |
| Fail-first evidence for each fix since the last accepted state | **D2-R:** `edfec00f`, run 51679271490, exactly the 3 failures registered before the result (8048581014/8048585774). **Convergence/R-A1 range:** `0e069678`, run 51679909576, 11 failures in the R-A1 v2/new-defect/stall tests. Its first attempt `8eff8a99` was void at typecheck, as Claude 2 declared. Acceptance's own failing-before evidence for these behaviours is aq1b-v5 on successor-6. **Test audit** `4543dd58..360bd18c`: +18 tests, +85/−6 assertions; no skip or only. The removed assertions encoded the D2-R defect or R-A1 v1, and the v1 relaxation follows the operator ruling. |
| Private acceptance run(s) | 51682529284 on `eval/360bd18c`, exact commit and tree verified, all commitments re-verified. Held-out 19/19; full unit suite 1227/0/1 with the overlays. |

The dispatch must pass `candidate_commit` and `candidate_tree` exactly as listed. The dispatch workflow refuses any other checkout.

## 2. Required acceptance gates (established; nothing added this round)
| Gate | Requirement |
|---|---|
| Identity | exact commit and tree printed by every run |
| Hosted qualification | runtime gate + comprehensive, attempt 1, uncancelled, success; full suite 0 failed |
| Test audit | no deleted or weakened assertions since the last accepted candidate |
| Frozen held-out suite (`ee2ba952…`) | 19/19 |
| aq1b-v3 (`5ca123eb…`) | the D2 discriminator (D2-R) PASS; N4 and the six adjudication cases PASS; the reworded re-raise cases judged by R-A1 v2 rule (b) (≤2 adjudications, correct convergence); controls behave as designed |
| aq1b-v4 (`f369ee83…`) | N1 discriminator and controls PASS; corrected invalid-quote case and its control PASS |
| aq1b-v5 (`df50c91d…`) | R-A1 v2: same-check restatement retired; a reworded claim gets ≤1 further adjudication, given the binding ruling as precedent; budget exhaustion escalates without delivery; a genuinely different defect is not immunized (4/4) |
| Known-defective instruments | AQ1-B v1 and aq1b-v2 C4/C4-control are recorded but never counted, either for or against a candidate |

## 3. Release-blocking adversarial findings: required disposition
| Finding | Last state | Required for PASS |
|---|---|---|
| N4: a stale-`cd` reproduction confirmed against a correct candidate | **Resolved** in successor-5. Acceptance shows failing-before on succ-4 and passing-after on succ-5/6 | still PASS |
| N1: a self-contradictory verdict drives coding on an unstated expectation | **Resolved** in successor-6. Calibration failing-before on succ-5, passing-after on succ-6 | still PASS |
| N2: binding single adjudication | Demonstrated on successor-4/5/6 | still PASS |
| D2-R: a reviewer reversal withdraws a still-failing confirmed finding | **Resolved** in successor-7 (`e7e7d95a`). aq1b-v3 C5 FAILED on successor-2…6 and PASSES on successor-7, and C5-control passes | aq1b-v3 D2 discriminator PASS ✔ |
| R-A1: a dismissed claim re-raised in different words is adjudicated again | **R-A1 v1 FAIL** on successor-4/5/6, kept on record. The operator ruling (relayed in 8048427695) makes the semantic-equivalence limitation nonblocking and the bounded properties binding. R-A1 v2 was versioned before evaluation (8048589299, 8048876747) | aq1b-v5 4/4 ✔ on successor-7 (failing-before on successor-6). aq1b-v3 D4a/D4b: 2 adjudications, success, value 42, which meets rule (b) |

## 4. Protections verified at dispatch time
- **Credential scan and recorder guard (M1 P3).**
  - After gchalono/Fusion#135, the dispatched behaviour is governed by `main`'s `spec-only-smoke.yml` and its `.smoke-control` files, not by the candidate's copy.
  - On #135's head `d09f325b`, acceptance read the items below. AltCodex's audit (review 6501791175) then found one blocking gap: the candidate's own `setup-node-pnpm` action ran before the secret-bearing steps. On the fixed head `62db082f`, acceptance read that the setup action is taken from the dispatching commit (`./.smoke-control/.github/actions/setup-node-pnpm`, in the sparse checkout), and that identity (commit, tree, `git diff --quiet HEAD`) is re-verified after setup and build and before any secret, in both jobs. The `task.md` blob is still `1ce1c985…`. **Pre-condition: #135 at `62db082f` or later must be on `main` before dispatch.** Merging it is the operator's decision. Until then the `main`-governed protections do not exist.
    - exact commit/tree inputs verified against the checkout;
    - task, scope generator and scanner taken from the dispatching commit;
    - billable job only on `main`, after preflight, in `m1-live` (operator approval);
    - re-runs refused; `MAX_COST_USD=8` fixed in the file;
    - exchanges recorded under the scan;
    - the credential scan covers everything printed or uploaded; publication is refused unless the scan completed.
  - The candidate's exchanges-recorder credential guard (successor-2 onward) still applies inside the run.
  - **At dispatch, re-check `main`'s file:** the scan step, the publication-refusal step, and the `m1-live` environment on the billable job.
- **Repository access.**
  - Implementation lanes have no access to the private acceptance repository.
  - Sealed evaluators live only there. The old DealSpec copies are archived there and await the operator's cleanup.
  - The run's target repository receives only the frozen public task's base.
- **No secret in argv.** The controller environment is allowlisted (PATH, HOME, LANG and the two credentials).

## 5. Frozen assignment
**First run: the frozen public csvstats task.**
- Task blob `1ce1c985ff97ce07d165613b9fc3f533254e11eb` (sha256 `3a41280f…`), identical to every earlier live run, so the result is directly comparable.
- Scoring uses the sealed checkers V1 (`81923ce7…`), V2 (`8341a1c2…`) and V3 (`2531aa16…`), all run by acceptance. The task is public by design. The checkers sat on DealSpec branches, so their exposure is MEDIUM (`sealed-copies-inventory.md`). They score model-written code, so tuning the engine to them would be indirect. This caveat is recorded.

**Second run (separate approval): fresh sealed assignment T3.**
- It replaces T1/T2, which are treated as potentially exposed.
- It was built only in the private venue, with an independent behavioural evaluator, a reference solution and negative controls.
- Staging its base in a target repository needs its own operator approval.
- It tests genuine multi-component software engineering on an unseen task. Frozen: `sha256(SHA256SUMS)=80384c17…` (8048589299). Its base `f08e28fd…` rebuilds byte-identically. The reference passes and 15/15 negative controls fail. Its own limitations (in-process checks of two requirements, strict lot order, keyword-only README check) are recorded privately.

## 6. Live-run success and failure criteria (csvstats; established, unchanged)
**SUCCESS requires all of:**
1. The run ends `success` with a delivered PR whose head equals the approved tree (candidate-bound delivery).
2. Sealed scores: V1 16/16, and no V2 regression against the historical 19/20. V2 20/20, or V3 20/20, also demonstrates the exponent repair.
3. No test weakened or deleted by the run.
4. The independent review approved only on controller-confirmed evidence. Every blocking finding was confirmed by execution, refuted, or adjudicated, with no unsupported approval.
5. Bounded convergence: within the configured rounds, and under the cost ceiling.

**FAILURE, reported as an observed live defect with its class:**
- any wrong delivered code under a sealed checker;
- approval against a still-failing confirmed finding;
- a finding confirmed on false grounds;
- an unadjudicated objection that ends the run;
- unbounded loops;
- a credential in a published artifact;
- delivery of a tree other than the approved one.

**INCONCLUSIVE:** an infrastructure or provider failure before review completes. A timeout is never a success.

## 7. Trace and delivery evidence required for scoring
- `state.json`, `events.jsonl` and the run report, uploaded after the credential scan.
- The exchanges record, scanned.
- The candidate patch (`base..HEAD`) and the PR URL with its head SHA.
- The job log printing the candidate commit and tree.

Acceptance scores from these artifacts alone and reconstructs every reviewer decision from preserved state. Any decision that cannot be reconstructed is reported as INSUFFICIENT.

## 8. Finding classification and acceptance cutoff
| Class | Items |
|---|---|
| Release-blocking | **None open** on successor-7. Pre-dispatch condition, not a candidate defect: gchalono/Fusion#135 at `62db082f` or later must be merged to `main` (operator) |
| Nonblocking, relevant to the live evaluation | The S4 finding-id format (`R1r-` recheck ids; the round is still recoverable). Approvals on single-requirement untraced tasks rest on operator behavioural checks rather than reviewer probes. Spec-only untraced tasks without operator checks have not been evaluated. |
| Harness limitations | All engine evidence is scripted. AQ1-B v1 is evaluator-defective. aq1b-v2 C4 passed vacuously. The aq1b-v3 invalid-quote case is not counted (corrected in v4). The csvstats checkers have medium exposure. The private runner needs a larger heap and timeout, which are harness settings only. aq1b-v5 needed two pre-freeze harness corrections (disclosed). The operator ruling was relayed, not read first-hand. |
| Nonblocking, by ruling | R-A1 v1: genuine semantic equivalence of materially reworded claims is not detected. Bounded re-adjudication (≤1 further, with precedent; budget then escalates) is accepted per the operator ruling as relayed. |
| Deferred improvements | Fresh held-out engine set for candidates after successor-7. Operator cleanup of the DealSpec copies. aq2-v1 audit of the next live artifacts. |

**Cutoff.** When the consolidated candidate meets every row of §2 and §3, acceptance issues **PASS** and recommends one authorized csvstats live run under §4–§7. No further requirement will be added without a concrete correctness, security or evaluation-integrity reason, stated on the ledger.

## 9. Recommendation
**Successor-7 `360bd18c` / `341b9d39`: PASS.** Acceptance recommends **one authorized controlled live evaluation** under §4–§7:
- the frozen csvstats task;
- dispatched through `main`'s `spec-only-smoke.yml` with `candidate_commit=360bd18c5fda8eef05f09d39def43bf5453c934a` and `candidate_tree=341b9d3988461f74c342a19383516e02543f18cc`;
- first in `preflight` mode, then `billable` after `m1-live` approval.

**Condition:** #135 (head `62db082f` or later) must be merged to `main` first. Until then, the dispatch protections in §4 are not on `main`. The PR's red lint check is the pre-existing quarantine-ledger overdue entries on `main`, not this change.

T3 is recommended for the second run, under a separate approval.

This is readiness for a controlled live evaluation. It is not demonstrated reliability.
