<!--
FNXC:Eval 2026-12-23-23:01:
Durable handoff for the independent acceptance lane so a replacement evaluator can resume without re-deriving state. Update at every checkpoint.
-->
# Acceptance lane handoff

Last update: 2026-12-23 23:01 UTC. Ledger: DealSpec#23 (comments 8011961203 takeover, 8012067812 classification).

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
| Execution recovery | (owner session active, branch not yet published) | — | F2, F3 assigned |

## Compatibility (review 5d2e × runtime 1df369c4)
- `git merge-tree` clean. Merge base `50fd0a06`. Only overlapping file: `packages/engine/src/autonomous-run/pipeline.ts`, in independent hunks.
- Watch item: runtime's 2 s `setInterval` candidate snapshot runs alongside coder/verify/review-fingerprint git activity. It is serialized only against itself.
- Runtime workflow edits are additive (candidate-persistence step, full delivery E2E gate, `if: always()` artifact upload). The smoke workflow does not yet pass `--base-commit "$TEST_APP_BASE"`.

## Environment notes
- This container lacks cgroup v2 delegation. bwrap/apt and registry.npmjs.org are blocked. Local runs cannot substitute for the hosted lane.
- Sealed checkers live only in an evaluator-private directory outside Fusion checkouts. Re-extract from the DealSpec refs in README §1 and verify blobs.

## Next actions
1. Wait for the review fix (F0 revert + F1) and the recovery fix (F2/F3). Do not re-run known-broken SHAs.
2. When owners publish SHAs, re-run the compatibility check and request one integration SHA on `claude/fusion-integration-v2` with exact parents.
3. Read that hosted run against gates D1–D6.
4. If it passes, run the live pre-dispatch checklist (README §4) and ask the operator for m1-live approval, $8 ceiling.
