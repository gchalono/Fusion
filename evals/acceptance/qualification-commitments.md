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
- **Engine-level scenarios (AQ1-B):** not yet executed.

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
