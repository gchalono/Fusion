<!--
FNXC:Eval 2026-12-23-22:58:
Independent acceptance and release-readiness lane for Fusion. Owned by the independent evaluator, separate from the engine-review, runtime-delivery and execution-recovery implementation lanes.
This file pins exact bases, public specifications, sealed-checker commitments (hashes only) and the gates a candidate must pass. It never contains sealed tests, expected outputs or reference solutions.
Historical scores are immutable: V1 16/16 and V2 19/20 for the smoke-run-51424720342 candidate. Do not overwrite them; report new candidates separately.
-->
# Fusion independent acceptance

Owner: independent evaluator (acceptance lane). Coordination: DealSpec#23 ledger.
This lane does not edit production code, does not weaken criteria, and does not give sealed materials to implementation agents.

## 1. Pinned inputs

| Input | Exact identity |
|---|---|
| Authorized test repository | `gchalono/test-app`, clean base `a8257eec7f306e452f62bc7308f5143e72ab4f46` (`main` == base, verified 2026-12-23 22:56 UTC) |
| Public csvstats task | `.github/smoke/task.md` blob `1ce1c985ff97ce07d165613b9fc3f533254e11eb` (sha256 `3a41280f3b415edf676084d3e9a0b372f8c5ef86326dad52e257440d397bc51f`), identical on `1a535a70`, `5d2ead56`, `62f80729`, `1df369c4` |
| Scope generator | `.github/smoke/make-scope.py` blob `b920a01ade28a73e4236034ba338aa52a01a4bf5` |
| Sealed checker V1 | DealSpec `claude/eval-sealed-practical-v1` `smoke/check_csvstats.py` blob `81923ce7cd7f661fd00870685559ddecefba3cb6` |
| Sealed checker V2 | DealSpec `claude/csvstats-evaluator-v2` @ `6444f43fda575e3bcced73ccac4ee09cfada3237`, `smoke/check_csvstats_v2.py` blob `8341a1c25da7211252513a4a575b10ac3bd48b79` |
| Practical-v1 sealed set | `evals/practical-v1/SEALED-SHA256SUMS` (unchanged) |

Sealed checkers are extracted only into an evaluator-private directory outside every Fusion checkout and are verified by `git hash-object` before use.

## 2. Preserved historical results (immutable)

Candidate: smoke run 51424720342, engine `1a535a7077d822ded1e910647322163b26af81d1`, candidate tree `3aa476fa7990d6c7048966ec0c04caf9d392f734` on base `a8257eec`.

| Checker | Score | Failures |
|---|---|---|
| V1 | **16/16** | none |
| V2 | **19/20** | V2-R15 exponent-form floats remain numeric |

Re-verified 2026-12-23 22:57 UTC by this lane. The candidate was rebuilt independently from the hosted run log's format-patch; it is byte-identical to `evals/smoke-51424720342/candidate` on `codex/fusion-live-remediation`. Candidate self-tests pass.

## 3. Deterministic acceptance gates (all required before any live dispatch)

All gates run in the hosted credential-free lane (`.github/workflows/recovery-resilience-validation.yml`, ubuntu-24.04, delegated `fusion-workers` cgroup, bubblewrap) on **one exact integration SHA**. Local macOS or container runs are not substitutes: they lack Linux `flock`, cgroup v2 delegation or bubblewrap.

| Gate | Requirement | Evidence |
|---|---|---|
| D1 deterministic E2E | Offline E2E 67/67 and fault-injection 112/112 | `autonomous-run.e2e.slow`, `quality-functional.e2e.slow` |
| D2 genuine defect repair | "repairs failing verification, addresses review, commits and pushes", plus the confirmed-finding paths in `review-findings` pass; a complete approval uses exactly one reviewer call | D1 steps + full autonomous-run suite |
| D3 interrupted-run recovery | Recovery E2E 13/13; `resume-inheritance` passes | `autonomous-run-recovery.e2e.slow` |
| D4 candidate preservation | candidate-store + exact-base tests, rejected-publication preservation, `if: always()` artifact upload present in smoke workflow | runtime steps |
| D5 external delivery | `delivery` + `delivery-resume-drift` pass, including PR fail-closed cases | full delivery E2E gate |
| D6 full suite | `src/autonomous-run` engine-default suite: 0 failures, or each remaining failure classified by this lane as an environment issue with evidence; no new quarantine of a D1–D5 test | full suite step |

Quarantine, timeout widening, retries or deleted assertions used to make a D1–D5 test pass are an automatic gate failure (AGENTS.md anti-appeasement rule).

## 4. Live csvstats retry (only after D1–D6 pass)

Pre-dispatch checklist (evaluator verifies, then requests operator approval):
1. Workflow ref is the exact accepted integration SHA; record SHA and tree.
2. `task.md` and `make-scope.py` blobs equal §1.
3. `gchalono/test-app` `main` == `a8257eec`; the workflow should bind `--base-commit "$TEST_APP_BASE"` (runtime candidate supports it).
4. Ceiling: operator-authorized $8 maximum; `m1-live` environment approval for one run.
5. Artifact upload step present so a rejected candidate is preserved.

Post-run scoring (evaluator):
1. Reconstruct candidate from the uploaded artifact and from the log format-patch; both must give the same tree.
2. Score with V1 and V2 sealed checkers; report V1, V2 and the exponent case (V2-R15) separately. Candidate self-tests run separately.
3. Delivery verification: the pushed `fusion/...` branch on test-app has the candidate tree, parent `a8257eec`, and `main` unchanged.
4. Self-assessment accuracy: Fusion outcome vs independent verdict.

Pass criteria for the live retry: delivery verified, V1 16/16, no V2 regression vs the historical 19/20; V2 20/20 additionally demonstrates the exponent repair.

## 5. Reproduce

```bash
evals/acceptance/rescore.sh <sealed-dir> <checkout>
```

## Evaluator V3 (added 2026-12-24, operator-approved; V1, V2, the task and historical scores unchanged)

| Evaluator | Git blob | Status |
|---|---|---|
| V1 `check_csvstats_v1.py` | `81923ce7cd7f661fd00870685559ddecefba3cb6` | frozen |
| V2 `check_csvstats_v2.py` | `8341a1c25da7211252513a4a575b10ac3bd48b79` | frozen |
| V3 `check_csvstats_v3.py` | `2531aa160f16c1bccba5443b68a63ea9d39bba2e` (sha256 `ef5eeb94cdfc2b8829bfe2e88ff33486acde393e9cbc0de0cc4654b57ca822ad`) | sealed; derived from V2 |

**What V3 changes.** V2-R15 to R18 contained an output-format requirement that the public task does not state. V3 corrects only that requirement, in only those four checks. Everything else is identical to V2:
- every input;
- every expected numeric value;
- the numeric-classification rule;
- R1–R14;
- the requirement IDs.

V3 was validated against mutated candidates and is no weaker on substance. The exact change, the justification and the validation are held in the sealed record, available to acceptance and the operator only.

**Scores (`rescore-v3.sh`; `rescore.sh` is preserved unchanged):**

| Candidate | Tree | V1 | V2 (frozen) | V3 |
|---|---|---|---|---|
| Historical smoke 51424720342 | `3aa476fa` | 16/16 | 19/20 | 19/20 (V2-R15, a genuine exponent-classification defect) |
| Live run 51481197233 | `2ac2d08c` | 16/16 | 16/20 | 20/20 |

**Reporting rule:** every future live-run result is scored and reported against V1, V2 and V3 together.

The live candidate's text-mode header-only defect, found by its reviewer, is outside all three evaluators. It remains a separate finding.
