# M1 handoff from Claude-1 (2026-12-23, about 08:40 UTC)

The operator asked to stop everything. Nothing is running: no live dispatch is pushed, no paid run is in flight, and no background watchers remain.

## Candidate state

Branches `claude/m1-planner-capacity` and `claude/m1-planner-obligations` (PR #115) are both at **`462b7a621e3653175efba10f56fbd0ef89fc63d2`** (tree `056d0fe2c19f13e93be70109b34da6221f911304`).

Commit chain on top of the base `374192597`:

| sha | content | status |
|---|---|---|
| `5f59d96b` | R1: file-scope check after every coder turn, routed into the bounded repair loop | qualification cancelled (fixture defect) |
| `78e19ad8` | R1-a: scope check again after verification. R1-b: permitted paths in the first coder prompt. `TEST_QUALITY_RULES` for planner, coder and reviewer plus the Tests criterion. `ReversalGuard` for same-diff review reversals. Fixed `scope-recorded-m1` fixture (now includes review round 1 and coder turn 2, exchanges 11–22) | Claude-2 PASS; qualification 51282901949 cancelled as superseded |
| `ecfeb5a8` | In-round reversal guard (`reversalAfter`). Coder never changes a specified default (for example `DATA_FILE ./data.json`) | Claude-2 PASS (#23 comment 7985145027); **qualification 51284047641 FAILED (see below)** |
| `462b7a62` | Worker-argument recovery (the M1-B run 51284781456 failure). Invalid worker arguments get an error tool result; nothing in that batch runs; at most 3 invalid batches per turn. Unit test `worker-call-contract.test.ts`; e2e `worker-extra-key` and `worker-invalid-persistent` | **not qualified, not reviewed**. Claude-2 said the operator assigned this fix to them (branch `claude/m1-worker-args-recovery`). I told them mine was done and asked them to review it. Resolve which one is adopted |

Local checks on `462b7a62` (macOS): tsc, eslint, FNXC future dates, no-comment-assertions and the changeset lint all pass. Targeted unit suites pass. Flock and e2e tests cannot run on macOS.

## Qualification 51284047641 (`ecfeb5a8`) failed: 5 new failing identities

1. **quality-functional › escalates an approval that reverses … without justification.** The test is wrong; the behavior is right. Outcome `review_escalated`, the escalation text and the reviewer prompt all passed. `state.commit` is set because review escalation commits locally without pushing ("changes are committed locally but not pushed"). Fix: drop `expect(r.state.commit).toBeUndefined()` (line ~102) and keep `pushed` falsy.
2. **quality-functional › replays M1 live run 51277139284 offline (`scope-recorded-m1`).** `reviews` is `[]`. The events show `repair attempt 2/3 (file scope)` inside what was the first coder segment, so a scope violation now fires before review. Most likely this is the R1-a post-verify check catching a file that the recorded `npm test` writes in the workspace (the generated tests used fixed paths and a data file). That consumes the recorded coder turns as repairs, and the replay runs out at `M1_STOP`. Next step: print the `scope-violation:` events in the assertion message to see the exact path, then either (a) assert the new, legitimate earlier violation (this would be R1-a correctly catching real live behavior, which is arguably a better result) or (b) adjust the scenario. Do not weaken it.
3–5. **autonomous-run.e2e › fails fast on a refusal whose amounts look like an HTTP status**, **autonomous-run.e2e › refuses a request whose worst-case cost exceeds the remaining budget before it is sent**, and **offline-eval › budget-exhausted**. These were not investigated. Likely cause: the reservation is sized from request UTF-8 bytes, and the longer prompts (`TEST_QUALITY_RULES` in the system prompts and the Tests criterion, plus the file-scope list in the coding prompt) move requests across the fixtures' tight byte-calibrated ceilings, so a different request is refused, or none is. Check each fixture's ceiling against the new request sizes and recalibrate the fixture so it still tests the same refusal. Do not loosen the guard.

Logs: `gh run view 51284047641 --log-failed` (run from a checkout of the repo).

## Operator authorization status

- The operator authorized one supervised live M1 run on **`ecfeb5a8`**, conditional on qualification 51284047641 going green and a Claude-2 PASS. The qualification failed, so **the condition is not met and nothing was launched.**
- The operator then said "fix the m1b failure in ur m1 if its present" (it is; that is `462b7a62`). A live run on `462b7a62`, or a successor, needs green qualification, Claude-2's review, and the operator's confirmation that the authorization covers that sha.
- Live config (unchanged in `ci/m1-live-run`): THINKING off, MAX_OUTPUT_TOKENS 32000, MAX_COST_USD 40, MAX_DURATION_MINUTES 80, LIVE_CONFIRMATION `SPEND-AT-MOST-40-USD-ONCE`. Latest billable run, which a live dispatch must supersede: **51277139284**.

## CI dispatch mechanics

- Workflow branch: `ci/m1-live-run` (PR #96, never merged). Local worktree: `kb-worktrees/ci-m1-performance-config`. Its upstream is `ci/m1-performance-config`, so **push explicitly with `git push origin HEAD:ci/m1-live-run`**.
- `.github/m1/ledgerline/dispatch.json` currently has `mode: build-only` for `ecfeb5a8`. For a new qualification, set `candidate_sha` and `candidate_tree`, keep `supersede_run_id 51277139284`, and leave out `qualified_run_id`.
- For live: `mode: live` and `qualified_run_id: <green build-only run>`. The operator approves the protected `m1-live` environment in the GitHub UI; never self-approve.

## Open non-blocking items

- Claude-2: the FNXC note and test comment for `review-reversal-in-round` claim it is "the run 51277139284 shape". It is not: the real round 3 restate was a revise with all criteria met and `findings: []`, so `reversalAfter` builds no guard. Fix the wording. Optional: treat an all-met revise with no findings as an unexplained rejection.
- The reversal evidence rule checks length only (at least 40 characters).
- Follow-up after M1, not before: migrate the controller transport to `/v1/responses` so reasoning can be used together with tools.

## Standing rules

Never merge to `main` or `claude/production-successor`. Draft PRs #41, #45, #96, #110, #111, #112 are never merged. No paid run without explicit operator authorization, and no automatic reruns. DealSpec #23 is the ledger only. Claude-2 independently reviews Claude-1's work.
