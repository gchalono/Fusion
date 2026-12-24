# Independent release-readiness assessment, 2026-12-24

Owner: Claude 4, independent acceptance lane. Candidate under evaluation: integrated successor `7be8f13fc75f6921d644c782c93727a7278b993c`, tree `c7bb30fae219bba1f31475c0c475d5fc6c07e39e`.

Status markers: **DEMONSTRATED** = verified by acceptance from primary evidence. **OUTSTANDING** = not yet shown. **BLOCKED** = cannot be shown until a decision or dependency is resolved.

## 1. Component readiness
| Component | Status | Evidence |
|---|---|---|
| R-A: confirmed findings of an incomplete round reach the coder; fail-closed approval | DEMONSTRATED under scripted reviewers | Lane commit `51cda4d8` (tree `0e84f575`) is an ancestor of the successor. Hosted run 51486843622 succeeded (lane-reported). The scripted replay of the live failure (`review-incomplete-repair`) passes in the successor's gates. |
| R-B: persisted reviewer probes and per-criterion decisions | DEMONSTRATED on scripted artifacts | `1c3c32ce` (tree `a5f7382a`) is an ancestor. In runtime gate 51553352170, read directly by me, review-probe-evidence passes 5/5. **Known limitation (self-reported by Claude 2):** probe ids are ambiguous across reviewer sessions in the same round. The fix is pending in a successor-2. |
| Candidate preservation, exact-base, delivery mechanics | DEMONSTRATED (mechanics) | D1–D6 on `e6b7352f`. Delivery targets bare remotes and stubbed GitHub. See `evidence-strength-audit.md`. |

## 2. Integrated deterministic readiness (`7be8f13f`)
| Check | Status |
|---|---|
| Identity: commit and tree verified; parents `c6f9327b` and `1c3c32ce`; `e6b7352f`, `51cda4d8` and `1c3c32ce` are all ancestors | DEMONSTRATED |
| Merge replay: auto-merge trees differ from the actual merges only in the conflict resolutions. Merge 1 is the import line. Merge 2 is the imports, the R-A × R-B final-decision wiring (`gaps`/`routedFindings`/`escalation`), the duplicate-finding rule, one new e2e case and CI wiring. I reviewed them and judged them correct. | DEMONSTRATED |
| Test-diff audit, `e6b7352f..7be8f13f`: no added skip/only/todo, no vitest config or quarantine change. One assertion was removed (`cat README.md` rejected for a documentation criterion), as an intended, documented rule change. It was replaced with stronger negatives: inspection still cannot support behavioral or test criteria, and failed, timed-out, foreign-tree, write-disguised and gap-worded reads stay gaps. +132 expect lines. The full autonomous-run suite step is now **blocking** (`continue-on-error` removed). | DEMONSTRATED: no weakening |
| Runtime gate 51553352170, read directly: identity line matches; 24, 53, 7, 9, 6 (+22 skipped, same as baseline), 28, 5, 2 and 2 tests, all passing | DEMONSTRATED |
| Comprehensive gate 51553352114, read directly, attempt 1: 8, 112, 93, 28, 71, 13, 126, 5+2; **full suite 1124 passed / 0 failed / 1 skipped (pre-existing)**; full-suite step now blocking | DEMONSTRATED |
| Known open false-approval defects D2 (Claude 1) and D3 (#132, Claude 3), plus the probe-id ambiguity | OUTSTANDING: fixes are on lane branches, not in `7be8f13f` |
| Frozen held-out overlay (A1–A6 cases) and AQ1-B overlay | BLOCKED: see §5 |
| A6 reconstruction from preserved state with an independent rule reconstructor | BLOCKED: needs the overlay run, or scripted-run artifacts |

## 3. Live autonomous readiness
| Condition | Status |
|---|---|
| A real model implements a task under the engine | DEMONSTRATED once: greenfield, small (51481197233; V3 20/20, with known defect R1-F1) |
| A real reviewer finds a real defect | DEMONSTRATED once (R1-F1) |
| A real reviewer's confirmed defect is repaired by a real coder and freshly re-reviewed | OUTSTANDING: the only live attempt escalated instead (AQ1 Q2 FAIL) |
| Autonomous draft PR whose head equals the approved candidate, checked against an independent GitHub receipt | OUTSTANDING |
| Unattended completion beyond the spending-authorization approval | OUTSTANDING |
| Generality: an existing-repository fix and a multi-component feature | OUTSTANDING. T1 and T2 are prepared and sealed; commitments are in `qualification-commitments.md`. |

## 4. Public portfolio release readiness
**NOT READY.** A public claim of autonomous coding needs at least one live run that completes the whole loop with a PR and passes independent evaluation. No such run exists. Public claims must not cite the 1115-test suite or D1–D6 as capability evidence: they show controller correctness under scripted model behavior only.

## 5. Blockers and decisions for the operator
1. **Overlay execution venue (operator decision).** The frozen held-out and AQ1-B overlays must run in the sandboxed CI, but pushing them to an `eval/heldout-*` branch in gchalono/Fusion exposes them to the implementation lanes. Auto mode blocked that push for that reason. Options:
   - **(a)** Approve the push to `eval/heldout-7be8f13f`. Both suites are then treated as used: valid for this candidate, but a fresh held-out set is needed for later candidates.
   - **(b)** Provide a private repository that implementation lanes cannot access. It would hold a copy of the successor with the same workflow, and acceptance would run the overlays there; the suites stay sealed. This is my recommendation if the suites are to be reused.
2. **Sealed storage is restricted by convention, not access control.** Sealed material is on DealSpec branches, which the implementation lanes can technically read. If sealing must be enforced, move it to a store they cannot access.
3. **Successor-2** (session-bound probe ids, credential guard, torn `events.jsonl` tail) changes the A6 record shape. It will be accepted as a delta on top of whatever `7be8f13f` establishes.

## 6. Is another live run justified?
**Not yet.** One will be justified once **all** of the following hold:
1. The candidate, `7be8f13f` or its successor-2, passes the complete uncancelled hosted qualification (D1–D6 plus the blocking full suite). Acceptance reads it directly.
2. The frozen held-out overlay passes on that exact commit (by option 1a or 1b), and reviewer decisions reconstruct from preserved state with no INSUFFICIENT on A6.
3. AQ1 shows no FAIL on the overlay's scripted artifacts.
4. The operator approves the run separately: one run, a stated cost cap, the frozen task and base, scored against V1, V2 and V3. A live run whose task is T1 or T2 needs its own approval to stage the sealed base in the target repository.

Recommended live run once those hold: **repeat the frozen csvstats task first**, which is cheap (about $0.10) and directly comparable. It tests whether the controller now routes R1-F1-type findings to the coder and delivers a PR. T1 and T2 should follow only after that loop closes once. Acceptance does not authorize any run.

## Addendum (2026-12-24 ~10:05Z): diagnostic live run 51557681503 on `7be8f13f`
This run was started outside the acceptance lane. The operator approved m1-live and the parallel M1 lane reported it; acceptance did not initiate or authorize it. Verified by acceptance from the job log I downloaded myself.

**Outcome**
- Outcome `blocked`. Nothing committed, pushed or delivered.
- $0.1537 spent; 36 model calls (2 planner, 12 coder, 22 reviewer).
- The printed patch section is empty because the run stopped before committing. **Independent V1/V2/V3 scoring is not possible without the uploaded artifact** `fusion-smoke-51557681503-1`, whose download host is blocked here.

**What it showed**
- **Positive:** in two rounds where the assessment stayed incomplete, the confirmed findings were routed to the coder and corrective coding ran. The live 51481197233 failure mode did not recur (n=1). AQ1's Q2 category improved on this run, judged from the log.
- **New material defect, verified against the frozen task text:** controller confirmation of a finding does not mean the finding is correct.
  - The round-2 finding demanded text summaries for empty or header-only columns ("header-only input is treated as numeric for every column, so text summaries are never produced for empty columns").
  - The task makes a column numeric when every non-missing value parses, which is vacuously true for an empty column. It also specifies "counts of 0 and no min/max/mean" for header-only input.
  - The finding's reproduction encoded the reviewer's wrong expectation, so it "confirmed".
  - The coder's correct objection ended the run as `blocked`, with no adjudication. This is the AQ1 category *mixed valid and invalid findings*, and it is unresolved.
- **Reviewer probe-label collision (lane-reported N3):** citations such as P9 are rejected as "not recorded by this reviewer". This matches the `review-assessment-escalated` messages in the log.
- **O1 recurs:** the finding id `Rcompletion-1-F1` appears again.

**Effect on readiness:** live autonomous readiness is still NOT READY. Before another live run is justified, add to §6: a spec-unsupported confirmed finding must be adjudicated instead of terminating the run, through a reviewer re-check of the coder's objection or an operator hand-off.

## Round 6 (2026-12-24, evening): release qualification

### Demonstrated vs scripted capabilities
Everything below is scripted-model evidence. It is deterministic controller behaviour under simulated planner, coder, reviewer and adjudicator turns. It does **not** demonstrate model capability. The only live evidence is still n=2: 51481197233 and 51557681503, both unapproved and undelivered.

| Capability | Status | Evidence class |
|---|---|---|
| Findings are validated by executing their reproduction; refuted findings never reach the coder | Demonstrated on successor-2/3/4 | scripted e2e (frozen held-out + aq1b-v2 C1) |
| An in-scope regression is confirmed, routed, fixed, and approved only on a fresh tree | Demonstrated | scripted e2e (aq1b-v2 C2) |
| Bounded convergence: a no-op coder ends `stalled` after 3 rounds | Demonstrated | scripted e2e (aq1b-v2 C3) |
| Prior confirmed findings are re-checked before approval (D2) | **Partial.** A still-failing re-check blocks a plain approval, but an approval carrying a reviewer reversal is accepted with no re-check turn, even when the controller's own re-run contradicts the reversal's evidence (defect **D2-R**, all of successor-3/4/5) | scripted e2e (aq1b-v3) |
| A reproduction that fails only because the reviewer's `cd` path does not exist is not confirmed (N4) | Fails on successor-2/3/4. **Demonstrated on successor-5** (`0d0c0815`), with hosted fail-first evidence | scripted e2e (aq1b-v3) |
| Binding single adjudication of coder disputes (N2) | **Demonstrated on successor-4/5:** dismiss, uphold, re-dispute, unresolved, basis-less dismissal, re-raise under a new label. **Open:** a reworded restatement is adjudicated again (R-A1). The invalid-quote case is not counted (harness guard) | scripted e2e (aq1b-v3) |
| Specification-grounded findings: a finding that contradicts the spec cannot block delivery (N1) | **Not implemented** in any candidate. Only partially mitigated by N2: it requires the coder to dispute, and a verbatim quote. | live 51557681503 (the motivating case) |
| A correct live coder/reviewer converge to an approved, delivered PR | **Never demonstrated** | none |
| Candidate-bound delivery (the PR contains exactly the approved tree) | Demonstrated in scripted e2e only (F3 PR delivery, delivery 28) | scripted |

Approvals in single-requirement (untraced) fixtures rest on operator behaviour checks, not on reviewer probes or a verifier. Untraced spec-only tasks with no operator checks are an open question; acceptance has not evaluated them.

### Pre-dispatch checklist addition (M1 lane request P3, accepted)
Before any authorized live run, the dispatcher confirms that the candidate's live workflow file at the exact SHA contains both:
- the exchanges-recorder credential guard;
- the pre-upload credential scan.

These were independently verified on `caf8685c`, which is contained in successor-4 and successor-5. This is a check of the workflow at the dispatched SHA, not a new release requirement.

### Exposure caveat for T1/T2
The future live tasks T1/T2 sat on DealSpec branches that the implementation lanes could technically read (see `sealed-copies-inventory.md`). They are treated as potentially exposed. Before either is used for qualification, the operator should do one of:
- confirm that no implementation lane had DealSpec branch access;
- replace them with fresh tasks stored only in the private venue.

The frozen csvstats task is public by design, so this does not affect a csvstats repeat.

### Verdicts (aggregate; ledger 8046586483 and 8046852711)
| Candidate | Frozen acceptance gates | Release qualification | Live-run readiness |
|---|---|---|---|
| `05531640` successor-2 (tree `6ea440da`) | PASS (held-out 19/19, full suite 1137/0/1) | **FAIL** (no D2, no dispute contract, N4); superseded | not ready |
| `bae73177` successor-3 (tree `3a6a5246`) | PASS (19/19, 1166/0/1) | **FAIL** (D2-R, N4, no dispute contract); superseded | not ready |
| `6c0b2496` successor-4 (tree `c2de180d`) | PASS (qualification verified, 19/19, 1190/0/1) | **FAIL** (N4, D2-R, R-A1; N1 unimplemented) | **NOT READY** |
| `0d0c0815` successor-5 (tree `6fdad4bf`) | PASS (qualification verified, fail-first clean, 19/19, 1192/0/1) | **FAIL** (D2-R, R-A1; N1 unimplemented). N4 resolved | **NOT READY** under §6 item 3. It is the best candidate if the operator chooses a diagnostic run regardless, with residual risks D2-R, R-A1 and N1. That is an operator decision. |
| `4543dd58` successor-6 (tree `57bb463d`) | PASS (qualification verified, fail-first clean, 19/19, 1212/0/1) | **FAIL** (D2-R, R-A1 v1). N1, N4 resolved | not ready |
| **`360bd18c` successor-7 (tree `341b9d39`)** | **PASS** (gate 51679265691, comprehensive 51679265638, 1218/0/1; D2-R fail-first exactly as registered; private 51682529284: 19/19, 1227/0/1) | **PASS**: D2-R resolved (C5), N1/N4/N2 unchanged, aq1b-v4 5/5, aq1b-v5 (R-A1 v2) 4/4 | **READY for one controlled live evaluation**, conditional on #135 being on `main` (`pre-dispatch-package.md` §9) |

**What makes the next live run justified:** a consolidated successor (N4 + D2-R + R-A1, plus N1 if ready) that meets all of the following:
- hosted qualification, with fail-first evidence;
- private acceptance: frozen held-out 19/19, the aq1b-v3 D2 and reworded-relitigation cases PASS, the N4 and adjudication cases unchanged;
- the M1 P3 workflow check;
- separate operator approval: one csvstats repeat, a cost cap, scored against V1/V2/V3.

### Final (2026-12-24 ~23:50Z)
- **Successor-7 is accepted.** Under the R-A1 v2 criterion versioned after the operator ruling, nothing release-blocking remains open.
- **Recommendation:** one authorized csvstats live evaluation per `pre-dispatch-package.md`, after #135 (`62db082f` or later) is merged to `main`. That merge and the run itself are operator decisions.
- This is readiness for a controlled live evaluation, not demonstrated reliability: all engine evidence is still scripted, and live evidence is n=2 with no delivery.
