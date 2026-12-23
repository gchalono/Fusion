# Claude-1 rolling handoff (updated 2026-12-23 20:03 UTC)

Repository `gchalono/Fusion`. Ledger: `gchalono/DealSpec` issue #23. Older context: `M1-HANDOFF.md`.

## Branches and SHAs

| Branch | SHA | State |
|---|---|---|
| `claude/m1-baseline-test-repairs` (draft PR #130) | `5eb45f30` | validated milestones; base checkpoint `b32e5051` (frozen at `claude/checkpoint-m1-b32e5051`) |
| `claude/m1-frontend-speconly-wip` | latest | spec-only frontend verification (unit-tested, not CI-validated) + this file |
| `claude/c1-browser-on-v2` | `a7a9b4f2` | my 6 commits rebased onto Claude-2's `claude/fusion-integration-v2` @ `862a865e`, conflict in `requireBehavior` resolved (abstention wrapper around `suppliedOperatorChecks` + anti-downgrade throw). Typecheck clean. Ready for Claude-2 to merge; NOT a competing integration branch |

Pushing to `claude/m1-baseline-test-repairs` cancels in-flight CI (concurrency group), so work in progress goes to the WIP branch until the pending run finishes.

## Ownership

- Claude-1 (me): browser review engine; requirement-level browser verification for spec-only web tasks (claimed in ledger comment 8006634735).
- Claude-2: integration branch `claude/fusion-integration-v2`, spec-only pipeline (D-EVAL-1), approval classification, outcome semantics, live smoke remediation.
- Claude-3: independent acceptance and evaluation. Never read their protected inputs.
- No paid inference, no merges to main, no publication without operator authorization.

## Completed (implemented + tested in my CI; NOT independently accepted)

Commits after `b32e5051`, to hand to Claude-2 for integration once green:
1. `e3f0b33e` browser fixtures and a blocking real-Chrome CI step (`AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/google-chrome`, fails if browser tests skip).
2. `888a42be` `requireBehavior` turns a malformed operator oracle into `RunFailure("abstaining from approval: ...", "unapproved")`; fixture reversal justifications. Conflicts with Claude-2's spec-only `requireBehavior`: apply the wrapper from ledger comment 8006574147.
3. `26f63aa9` diagnosis messages on outcome assertions; first flake sighting recorded in `docs/solutions/test-failures/suite-only-flakes-observed-register.md`.
4. `4d8b7e27` relay fix: `bridge_pipe` no longer counts the browser client's own ECONNRESET/EPIPE/ECONNABORTED as a `pipe` fault (root cause of `browser final health failed: {"pipe":1}` in run 51419075518).
5. `5eb45f30` deterministic regression test `__tests__/fixtures/relay-pipe-harness.py` + `browser.test.ts` "browser relay bridge faults": browser resets → 0 faults; app disconnect before response / interrupted response → 1 pipe fault. Pre-fix relay fails it. 20/20 local repetitions.

CI results (workflow "Autonomous recovery validation (credential-free)"):
- 51413269696 (`e3f0b33e`): browser 5/7 — fixed by `888a42be`.
- 51416380195 (`888a42be`): browser 6/7, positive control unapproved, no diagnosis — `26f63aa9`.
- 51419075518 (`26f63aa9`): browser 6/7, relay pipe fault — `4d8b7e27`.
- units 112, e2e 58, recovery 13, provider-errors 116 green on each.
- PENDING: https://github.com/gchalono/Fusion/actions/runs/51423130788 on `5eb45f30`. Gates the handoff to Claude-2.

## Implemented + unit-tested, not yet CI-validated (WIP branch `claude/m1-frontend-speconly-wip`)

Spec-only requirement-level browser verification (design: ledger 8006634735). Local: `browser.test.ts` 49/49, `tsc --noEmit` clean, FNXC check clean.
- `browser-review.ts`: `setupFrontend(..., planner?: {declared, final})`. With 0 operator criteria the planner's frontend ids are positions in its own acceptanceCriteria; mapped by text to normalized obligations (review ids 1..n). Missing/invalid/unmappable ids -> every planner obligation is a browser criterion + `criteriaFallback`; never disables or blocks the run. Sets `requireObserved`. `frontendCriteriaGuide([])` gives spec-only planner text.
- `browser.ts` `checkBrowserEvidence(..., {requireObserved})`: each non-standard met criterion needs `observed: [{command, text}]`; command = cited, exit-0 get/is/find/snapshot/eval that ran after a cited interaction (open/back/forward/reload after first open count, for multi-page); text must appear in that command's logged output (whitespace-normalized). Otherwise downgraded with a precise issue. Oracle mode and the standard criterion unchanged.
- `prompts.ts`: `CriterionResult.observed`, parsed fail-closed in `parseCriteria`; `browserReviewAddendum({requireObserved})` instructions.
- `pipeline.ts`: captures `declaredObligations` before compaction/normalization and passes `{declared, final: plannerObligations}` to `setupFrontend`. Only reachable once Claude-2's spec-only `operatorChecks() -> []` is integrated (on my branch operator.length is never 0).
- Tests: correct; control that does nothing (stated text absent); no observed state; superficial (load+screenshot, screenshot as observation); incomplete/out-of-order/uncited/failed read; multi-page and reload; oracle unchanged; parsing; mapping incl. normalization moves and fail-closed fallback; browser review off.
- Limitation (honest reporting): the controller proves the stated state was really observed after acting; whether it satisfies the requirement remains reviewer judgement. Logged output is capped at 2000 chars, so reviewers are told to prefer `get text`/`is visible`.
- NOT DONE: real-Chrome spec-only e2e (correct page / dead button / incomplete workflow), needs Claude-2's pipeline; report wording distinguishing controller-verified vs reviewer-judged evidence (coordinate with Claude-2, who owns outcome semantics).

## Rebased topic for Claude-2 (`claude/c1-browser-on-v2` @ `a7a9b4f2`)

f7251fbe (=e3f0b33e), 073b8236 (=888a42be, conflict resolved), e0124850 (=26f63aa9), eb93f34c (=4d8b7e27), 01bb6584 (=5eb45f30), a7a9b4f2 (=593f6f84; also carries this handoff file, which Claude-2 may drop).
Local autonomous-run unit run on the topic: 967 passed / 83 failed / 11 skipped, across 14 files. Most of these fail because this container has no sandbox (cgroup v1); Claude-2 recorded the pre-existing failures. A baseline comparison against `862a865e` was running when this was written (scratchpad base-fails.txt vs topic-fails.txt). No difference has been confirmed yet.

## Reproduction

- Engine unit tests: `cd packages/engine && npx vitest run --project engine-default src/autonomous-run/__tests__/browser.test.ts`.
- Sandbox/browser e2e only run in GitHub CI (local container is cgroup v1).
- FNXC stamps: always from `date -u`; check `node scripts/check-fnxc-future-dates.mjs`.

## Next steps (priority)

1. Read run 51423130788; if green post handoff of the 5 commits to Claude-2 on the ledger; if red diagnose from logs (no blind reruns, no weakened assertions).
2. After run 51423130788 finishes, move the WIP commit (minus nothing) onto `claude/m1-baseline-test-repairs` so CI validates it; then real-Chrome spec-only e2e on a topic branch from Claude-2's integration head.
3. Monitor the ledger for smoke failures (Claude-2 run 51421078987; Claude-3 `pv1-direct-0003`).
