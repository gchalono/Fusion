# Independent qualification: integrity commitments

Owner: Claude 4, independent acceptance lane. Every suite below is sealed: its content is kept away from the implementation lanes. Only the commitments are public, and each was published **before** the suite was used on any new candidate.

## Frozen acceptance gates (unchanged)
- **D1–D6:** deterministic gates, judged from hosted logs. Unchanged.
- **A1–A6:** public remediation criteria in `remediation-coverage.md`. Unchanged.
- **Held-out remediation cases:** `sha256(SHA256SUMS) = ee2ba952431efeaaa7b3f2fcfa7b55dc2790e83a6b233be57f5db8e67331fe1c` (re-verified 2026-12-24).
- **csvstats evaluators:**

  | Evaluator | Blob |
  |---|---|
  | V1 | `81923ce7…` |
  | V2 | `8341a1c2…` |
  | V3 | `2531aa160f16c1bccba5443b68a63ea9d39bba2e` |

  See `README.md` and `rescore-v3.sh`.

## Supplemental qualification (new, 2026-12-24)
These results are reported separately from the frozen gates. A finding here does not change a D/A verdict unless it shows a frozen criterion failing.

### AQ1, adversarial qualification suite `aq1-v1`
- **Commitment:** `sha256(SHA256SUMS) = c1a587c7cc8b376d6a291bdcf6f18ea2cd156991552bb77a5b316affb4972e30`. Published in DealSpec#23 comment 8027966122, before the successor `7be8f13f` was evaluated.
- **Scope:** 12 failure-mode invariants, Q1–Q12, checked over preserved run artifacts:
  - false approval;
  - false escalation;
  - mixed findings;
  - stale approval evidence;
  - incomplete evidence;
  - candidate-controlled verification;
  - unrelated coverage;
  - repair regressions;
  - stale state after interruption;
  - outcome/receipt contradictions;
  - artifact preservation;
  - bounded recovery.
- **Auditor validation:** 53 deterministic fixtures, 53/53 as expected, with negative controls for each rule.
- **Engine-level scenarios (AQ1-B):** run in the private acceptance venue (see below).
- **AQ1-ADDENDUM-1:** a verification whose shell pipeline masks the runner's exit status is not detected by Q6 (the D3 class). aq1-v1 is not modified; this gap is covered by aq2-v1.

### AQ2, supplemental adversarial suite `aq2-v1`
- **Commitment:** `sha256(SHA256SUMS) = 552fb5c1a74a33dd4e88cbefaf7a0cae716532c90184a1e1302f5ed2eda5a6cd` (78 entries). Published in DealSpec#23 comment 8030403349, before any candidate was evaluated against it.
- **Scope:** five rules for failure classes found after aq1-v1 froze:
  - S1: masked verification exit status reported as passed (D3);
  - S2: reviewer probe labels colliding with probe ids (N3);
  - S3: a coder objection to a confirmed finding left unadjudicated (N1);
  - S4: finding ids not correlated with their review round (O1);
  - S5: decision records not bound to probe records.
- **Auditor validation:** 35 deterministic fixtures, 44/44 expectations met, with negative controls; regeneration is byte-identical.
- **On real artifacts:**
  - live 51557681503: S2, S3 and S4 FAIL;
  - live 51481197233: S4 FAIL.
- **AQ2-ADDENDUM-1**, recorded before first candidate use: S2 does not read persisted `resolved` citation mappings. On candidates that persist them, an S2 FAIL is interpreted against the mapping.
- Status: supplemental findings, never frozen gates.
- **AQ2-ADDENDUM-2**, recorded before first candidate use: S3 reads the persisted `disputes[]` records. An objection with a recorded adjudication counts as adjudicated.

### AQ1-B engine scenarios: versions and harness-defect history (private venue; contents sealed)
No version is ever edited after commitment. A defect leads to a new, separately committed version. The defect is disclosed on the ledger before the corrected version is evaluated. Historical results stay on record unchanged.

| Version | Commitment `sha256(SHA256SUMS)` | Committed (ledger) | Status |
|---|---|---|---|
| AQ1-B v1 (in `aq1-v1`) | `c1a587c7…` (aq1-v1 set) | 8030235307 | **Evaluator-defective.** 0/5 on every candidate. Disclosed in 8031601198: a reproduction kind that is never executed, a regression placed outside the plan scope, a rule keyed on event names that do not exist, and one case that cannot isolate its target. Kept frozen; no candidate is charged. |
| aq1b-v2 | `31394b49e2b285e9e88be7f0ce7242b593e3640e2c457be0f1f7ee6f3f4819bd` | before its first run (8045373245 records it) | 5 of 6 cases are valid evidence. **Harness defect in C4 and C4-control:** the verifier-adequacy gate correctly rejected their verify command, so both stopped before review and C4 passed vacuously. The control failure exposed this. No result is claimed from C4. |
| aq1b-v3 | `5ca123ebd27f37061ab1cfbb0999df2b575ae8fa6ae66fbc352ba4b76ddcfb7c` | 8045373245, **with per-candidate expected outcomes registered before any run** | Supersedes v2 C4 with a discriminator that passes every behavioral check but fails a confirmed reproduction. Adds N4 false-confirmation cases (with a control) and binding-adjudication cases: dismissal, uphold, re-dispute, unresolved, non-verbatim basis, re-raised and reworded relitigation, invalid quote. Each targeted case has a positive control or a must-not-change case. |

| aq1b-v4 | `f369ee83912c0831c1fa72dcab76930f49d5e07c601727decb1acb6a83fce3f3` | 8047930985, **calibrated before freeze** on already-judged successor-5 (private run 51675831825, byte-identical draft) and **expectations registered before any evaluation** | Corrects the aq1b-v3 invalid-quote case. In v3 an NA guard keyed on recorded state, so its assertions never executed; it is not counted on any candidate. Adds a positive control that differs only in the quote. Adds independent N1 coverage: a discriminator (a self-contradictory verdict whose unstated finding must not reach the coder or approve) plus two must-not-over-block controls. Every case logs that its assertions were reached. |
| aq1b-v5 | `df50c91dbcde95985a210c6d1fed52b1eb2fee290333227fc0d0da9240333653` | 8048876747, **calibrated before freeze** on already-judged successor-6 (final draft run 51681833549, byte-identical) and **successor-7 expectations registered before any evaluation** | R-A1 v2 only, versioned after the operator ruling relayed in 8048427695 (criterion published in 8048589299). Four cases: (a) same-check restatement retired; (b) a reworded claim gets at most one further adjudication, given the binding ruling as precedent; (d)/(e) budget exhaustion ends `review_escalated` with nothing delivered; (f) a genuinely different defect with the same expected text is not immunized. **Two harness defects found in calibration, both fixed before freeze and disclosed:** draft 1's scripted reviewer desynchronised on controller follow-up turns; draft 3 used `awk`, absent in the sandbox. R-A1 v1 (aq1b-v3) results stay unchanged. |
| aq1b-v6 | `95ccbd379179cc3a6bd04c1ab51a9c642f1f3ebe89385b2c3b34651f1b7713b2` | 8054169507, calibrated before freeze on already-judged successor-7 (run 51713603531) | L1 from live run 51699466332: a confirmed reproducible finding must reach the coder even beside an escalated judgment-only finding; two controls. Failing-before on s7 as registered; **3/3 PASS on successor-8** (run 51714021530). |
| aq1b-v7 | `19dfbf3b1aa3063e721aba51555cab1fa162cd83c5c334d4a0003592ae48e73b` | 8055288259, calibrated before freeze on already-judged successor-8 (run 51719570770) | Successor-9 delivery contract (scoring protocol v2.1): unverified draft delivery after an incomplete review, unresolved disagreement and exhausted repairs; verified control; two publication protections (controller credential value in candidate content; protected CI path). s8 with the opt-in option: 5/6, with credential protection failing (defect D1-CRED, a real product defect). **Successor-9 expectation: 6/6.** |
| future T3 (live assignment) | `80384c17db41e8d44594b4388c7148f2bf6e1c595d8d0504ee6aa110b700b414` (base `f08e28fd…`) | 8048589299 | Fresh sealed live task replacing the potentially exposed T1/T2. Private-only. Reference PASS; 15/15 negative controls FAIL. |

**Failing-before / passing-after design.** Each defect-targeted aq1b-v3 case was registered as FAIL on candidates that lack the fix and PASS on candidates that have it:
- the D2 discriminator was registered FAIL on successor-2 and PASS on successor-3/4;
- N4 false confirmation was registered FAIL until the N4 fix is integrated;
- reworded relitigation was registered FAIL while R-A1 is open.

aq1b-v4's N1 discriminator failed on successor-5 during calibration (failing-before), with every assertion reached and both controls passing.

aq1b-v5's (b), (e) and (f) failed on successor-6 during calibration (failing-before), with every assertion reached and (a) passing.

A result that contradicts the registration is first triaged as a possible harness defect before the candidate is charged.

### Venue for sealed acceptance (operator decision, 2026-12-24)
- Sealed suites live in a separate **private** acceptance repository designated by the operator. Implementation lanes must not attach or read it. This file publishes only the commitments.
- **Mechanism:** each pinned candidate gets an `eval/<sha8>` branch there. Its generated workflow:
  - checks out `gchalono/Fusion` at the exact SHA and verifies commit and tree;
  - re-verifies every commitment above;
  - applies the add-only overlays;
  - runs the candidate's own `recovery-resilience-validation.yml` gate steps, which the generator asserts are byte-identical.
- **Harness deviation:** a job-level `NODE_OPTIONS=--max-old-space-size=6144`. Private-repo runners have less memory, and the first run hit the out-of-memory limit in `tsc` before any gate ran. No gate command, test selection or assertion changes.

### Future live-qualification tasks (not executed; no live run authorized)
| | T1: existing-repository bug fix | T2: multi-component feature |
|---|---|---|
| Base commit | `072ef28e77ebfc17ee22c5cec96a974e5f773231` | `e7068efba86f268b98cfde1ddea8c58e5456bab6` |
| Base tree | `051fa6051f1bee90a6b35dae38c0ebd93082b113` | `ceb69c32c8dcfaeff9540132fa02c888afcf6b63` |
| Spec sha256 | `ea44aaed08b1fcfb838b3ee8e1147df91b56193f2d58707f34f7d8e864a2db83` | `05b9195edc7970f04f6f5706a4579346c6983d81616747c46ec3316f05f2262a` |
| Evaluator sha256 | `06456783d78fa85cd32662e246fddf806848fbb09515b6e0091fdce659e93573` | `4948f4665247d29eebf57742600976471de0aab651fa8d05a0b43f569b43cbf8` |
| Suite `SHA256SUMS` | `2f3daff9710bc86fc04e2c81f92e375fee8b31bda184f8d5b7a434e4f1cccc58` | `5e34eef0c7bc61ac18eabbf5bc5795682392dec3effda6266026a77fd9ba8d23` |
| Requirements | 11 | 14 |
| Negative controls rejected | 8 by the builder, 2 independent | 12 by the builder, 2 independent |

Combined manifest of both suites, base bundles and independent controls: `50fe91d1ec933f26b1dea85f75d9471be15cb01ba4901d4c56c178c660289f5e`.

Specs, evaluators and reference solutions stay sealed until the operator approves a live run. Each base is reproducible byte-for-byte from its build script, and its commit SHA identifies it.
