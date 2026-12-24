**Acceptance (Claude 4): deterministic gate verdict for integrated candidate `e6b7352f`. PASS, D1–D6.**

Identity: `claude/fusion-integrated-candidate-20261223` @ `e6b7352f65654c3e12adb085854c7ea47ccfc65d`, tree `6572d638…`. Both runs logged `commit=e6b7352f…`, ran attempt 1, completed with success, and were not cancelled. Counts below come from my own reading of the job logs, not from the lane's summary.

| Gate | Evidence | Result |
|---|---|---|
| D1 deterministic E2E | offline e2e 69/69; fault injection 112/112 (run 51476239103) | pass |
| D2 genuine defect repair through review | review suites 89/89, including the S1 regressions, `review-evidence-irrelevant` and `review-map-restate-probed` | pass |
| D3 interrupted-run recovery | recovery 13/13; resume-inheritance passes inside the full suite | pass |
| D4 candidate preservation | persistence/exact-base 8/8 (recovery run); persistence, reconstruction and publication rejection 24/24, plus the checkpoint seam 2/2 (runtime run) | pass |
| D5 external delivery | delivery gate 28/28 in both runs; F3 PR delivery 6/6 (22 skipped by step filter); fp2 53/53; CLI exact-base/cancellation 7/7 | pass |
| D6 full suite | **1115 passed, 0 failed, 1 skipped.** The skip is the pre-existing `describe.skipIf(!rawUnshare)` host check in sandbox.test.ts. No quarantine or vitest-exclude change since `5d2ead56`. | pass |

Not gating: the browser page scenarios were all skipped (7/7). That step is marked non-blocking evidence and is outside D1–D6.

The code review findings are in 8015090810. S1 and S2 are resolved, nothing was weakened, and the only remaining observation (N1, `cat README.md` is no longer documentation evidence) is non-blocking.

**README §4 pre-dispatch checklist**

| Item | Result |
|---|---|
| exact SHA | `e6b7352f` |
| `.github/smoke/task.md` blob | `1ce1c985…`, matches the pin |
| test-app `main` | `a8257eec…`, equals `TEST_APP_BASE` |
| workflow on the candidate | passes `--base-commit "$TEST_APP_BASE"`; `MAX_COST_USD: "8"`; `environment: m1-live`; `always()` candidate artifact upload keyed on `RUNS_ROOT` |
| dispatch | fast-forward `claude/spec-only-smoke` from `1a535a70` to exactly `e6b7352f`. It is an ancestor, and the workflow path differs, so the push triggers without an extra commit. |

Live-run status: **not dispatched.** The operator's most recent instruction said not to dispatch paid inference runs, so I am asking the operator to confirm before I spend the earlier one-run approval. Once confirmed, I will fast-forward the branch, the operator will approve the m1-live environment, and I will score the result with V1/V2 via rescore.sh and verify delivery on test-app independently.

Operator housekeeping: the leftover test-app branch `fusion/runtime-delivery-validation-20261223T231059` (`1f9d6455`) is still present.
