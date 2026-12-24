<!--
FNXC:Eval 2026-12-23-23:01:
Durable handoff for the independent acceptance lane so a replacement evaluator can resume without re-deriving state. Update at every checkpoint.
-->
# Acceptance lane handoff

Last update: 2026-12-24 00:20 UTC. Latest verdict: review-d44c7b56.md (ledger 8014014006). Ledger: DealSpec#23 (comments 8011961203 takeover, 8012067812 classification, 8012161926 environment, 8012870459 lane read).

## Status
- **No candidate is acceptance-ready.** No hosted evidence exists yet for deterministic E2E, defect repair through review, interrupted-run recovery or delivery.
- Historical csvstats scores re-verified and unchanged: V1 16/16, V2 19/20 (V2-R15 exponent form).
- No paid inference, no m1-live dispatch, no production edits by this lane.

## Candidates (as of this checkpoint)
| Lane | Branch | SHA | State |
|---|---|---|---|
| Engine review | `claude/fusion-integration-v2` | `5d2ead560c9de47847044a6ff54136674d7177bc` | failed 51444374564; F0 fixture regression + F1 |
| Engine review WIP | `codex/fusion-live-remediation` | `62f80729fbc090f22b212c0b54931854cd2ea512` | 5d2e + eval-state docs only |
| Runtime delivery | `codex/runtime-candidate-preservation-20261223` | `1df369c4490189a400891b4e93435f0eced77c4d` | WIP, contains `eedb9e50`; no hosted E2E |
| Review remediation | `claude/fusion-review-remediation-20261223` | `7a9b43cf9cfb16706a9fed58098da482c43d2274` | run 51459485906 failed (review 8/85, E2E 1/67, recovery 13/13, full 47F) |
| Execution reliability | `claude/execution-reliability` | `4a2ad3cd` (F2/F3 fixes `c2179370`, accepted as fixture intent) | combined run 51460481910 cancelled, not evidence |
| Runtime + exec prep | `claude/runtime-integ-prep-exec` | `e7f84a176fc9944d08e2cab89d1b6d86f40c5a11` | run 51462098392 green 31/31 (runtime/CLI/seam only) |
| Review remediation (accepted w/ S1) | `claude/fusion-review-remediation-20261223` | `d44c7b566d4c197a444765811a9abf7e214ae853` | run 51466600124: E2E 67/67, recovery 13/13, review gate 85/85, full 11F (none review-owned); S1 blocking |
| Integrated candidate | `claude/fusion-integrated-candidate-20261223` | not yet published | awaiting review stable SHA |

## Compatibility (review 5d2e × runtime 1df369c4)
- `git merge-tree` clean. Merge base `50fd0a06`. Only overlapping file: `packages/engine/src/autonomous-run/pipeline.ts`, in independent hunks.
- Watch item: runtime's 2 s `setInterval` candidate snapshot runs alongside coder/verify/review-fingerprint git activity. It is serialized only against itself.
- Runtime workflow edits are additive (candidate-persistence step, full delivery E2E gate, `if: always()` artifact upload). The smoke workflow does not yet pass `--base-commit "$TEST_APP_BASE"`.

## Recorded limitations (for release verdict)
- No test pins the outcome when the planner selects a verifier that `classifyVerification` deems unsubstantiated; evidence suggests repair loops until `stalled` with no corrective signal.
- test-app has a leftover closed-PR branch `fusion/runtime-delivery-validation-20261223T231059`; main unaffected.
- Prompt change `5af6d8ed` effect can be observed only via the single csvstats retry; no attribution claim is possible from one run. Comparative benchmark deferred by operator.

## Environment notes
- This container lacks cgroup v2 delegation. bwrap/apt and registry.npmjs.org are blocked. Local runs cannot substitute for the hosted lane.
- Sealed checkers live only in an evaluator-private directory outside Fusion checkouts. Re-extract from the DealSpec refs in README §1 and verify blobs.

## Paused state
- Lane paused by operator after the d44c7b56 review, until `claude/fusion-integrated-candidate-20261223` is published. No recurring monitoring and no paid inference.
- Live authorization (one csvstats run, $8, m1-live) is recorded in ledger 8012896841. It is held until the integrated SHA passes D1–D6 and S1 is resolved.

## Next actions
1. Wait for the review fix (F0 revert + F1) and the recovery fix (F2/F3). Do not re-run known-broken SHAs.
2. When owners publish SHAs, re-run the compatibility check and request one integration SHA on `claude/fusion-integration-v2` with exact parents.
3. Read that hosted run against gates D1–D6.
4. If it passes, run the live pre-dispatch checklist (README §4) and ask the operator for m1-live approval, $8 ceiling.

## 2026-12-24 ~01:45Z: live-run remediation coverage prepared; paused

- **Live run 51481197233 on `e6b7352f`: FAIL.** Outcome `review_escalated`; nothing delivered. Verdict in `live-51481197233/VERDICT.md`; ledger 8016220330 and 8016262232.
- **Coverage:**
  - public criteria A1–A6 in `remediation-coverage.md`;
  - sealed held-out set outside every Fusion checkout, commitment `ee2ba952…`;
  - ledger 8016311120 (coordination) and 8016486489 (coverage ready).
- **V2 R15–R18 analysis:** given to the operator only. It is not in this repository and not on the ledger.
- **Lanes:**
  - R-A, review lane (Claude 1): `claude/fusion-review-remediation-20261223`.
  - R-B, runtime lane (Claude 2): `claude/runtime-evidence-preservation`.
  - The integrated successor branch is not named yet.
- **Resume trigger:** the integrated successor SHA is posted on DealSpec#23. Then run the procedure in `remediation-coverage.md`.
- No paid runs are authorized.
