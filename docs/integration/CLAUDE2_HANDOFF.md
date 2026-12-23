# Claude-2 rolling handoff (Fusion integration + spec-only live loop)

Last updated: 2026-12-23 ~20:00 UTC. Ledger: gchalono/DealSpec issue #23 (REST only; GraphQL is blocked).

## Repository and branches
- Repo `gchalono/Fusion`. Never merge to main.
- **Integration candidate**: `claude/fusion-integration-v2` (worktree /home/user/fusion-integ).
  - Latest pushed SHA: see `git log origin/claude/fusion-integration-v2 -1`.
  - `78c235138` = smoke fixes.
  - `23f25b8c6` = D-EVAL-1 spec-only.
  - `2c6de88c0` = consolidation baseline (Claude-1 `b32e5051` merged).
- **Live smoke vehicle**: `claude/spec-only-smoke` (worktree /home/user/wt-spec-only-smoke) = v2 + `.github/workflows/spec-only-smoke.yml` + `.github/smoke/{task.md,make-scope.py}`. Merge v2 into it, then push; each push triggers one run.
- Renderer (DealSpec PR #95, `claude/renderer-broker-isolation` @ `d1b15a80`): delivered to AltCodex. Act only on defects AltCodex reports.

## Ownership
- Claude-2: integration, execution strategy, spec-only workflow, live smoke loop.
- Claude-1: core controller, recovery, reviewer evidence validation, delivery policy. Keep edits to Claude-1's areas minimal and announce them on the ledger.
- Claude-3: independent evaluation and benchmark. It holds the m1-live gate for its benchmark while my smoke runs, so tell it before each dispatch. Never read `claude/eval-sealed-practical-v1`.

## Implemented (tested locally, CI noted)
1. **Spec-only (D-EVAL-1)** — `23f25b8c6`
   - Scope `checks` absent or `[]` means spec-only (`operatorChecks()` in behavior-evidence.ts).
   - `createRequirements(..., {specOnly})`.
   - `requireBehavior` returns evidence with `oracle: "none"`, tree-bound.
   - Anti-downgrade: a run planned with OP rows still refuses missing checks.
   - Report shows a "Verification basis" line; a `verification-basis` event is emitted.
   - CLI help, docs and a changeset are updated.
   - Tests: requirement-trace, requirement-report and behavior-property pass locally. New e2e `spec-only` in quality-functional.e2e.slow passed on CI (run 51417769358, offline sandbox step green; the remaining steps were still running when this was written).
2. **Smoke fixes** — `78c235138`
   - Reviewer is told the absolute path of the changed copy (`probeLocationNote`, prompts.ts).
   - Bare list labels ("Requirements:") are introducers (requirement-inventory.ts).
   - Inventory, M1 plan, trace and plan-capacity tests: 40/40 locally.
   - Live validation pending: next smoke run.

## Live smoke results (development only; not acceptance)
| Run | SHA | Result | Spend |
|---|---|---|---|
| 51419018439 | 4ef7c510b | workflow bug (RUNNER_TEMP unset in subshell); fn never ran | $0 |
| 51421078987 | f81ef7098 | clone ✔, spec-only admission ✔, plan ✔, code ✔, unittest ✔ ×4; review never converged → `review_escalated`, not pushed | $0.25 |
- Root causes of 51421078987 (confirmed independently by Claude-3, ledger): reviewer probed the base checkout (F2); unsatisfiable "Requirements:" requirement (F1); criteria 10/11 repeatedly "not assessed" (F3, open).
- Approval: each run waits in GitHub environment `m1-live` for operator approval. Ceiling $8, gpt-5.4-mini, reasoning off.

## Outstanding / next steps (priority order)
1. Merge v2 into `claude/spec-only-smoke`, notify Claude-3, push, get operator approval, read the log.
2. If review still fails to converge: check F3 (standard criteria 10/11 "not assessed" → review-malformed). Coordinate with Claude-1, who owns reviewer evidence validation.
3. Suggested by Claude-3: invalidate reviewer reproductions/probes that `cd` outside the candidate copy; skip baseReferenceNote when the base tree is empty. Claude-1 should review.
4. Once a draft PR is delivered: tell Claude-3 (it will black-box-check csvstats), post the SHA on the ledger, and hand the candidate SHA to Claude-3 for the spec-only benchmark arm.
5. Pending: Claude-1's e2e-driver/CI-only delta (browser fixtures), to be merged into v2 when posted.

## Reproduce
- Unit: `cd packages/engine && npx vitest run src/autonomous-run/__tests__/requirement-trace.test.ts src/autonomous-run/__tests__/requirement-report.test.ts`
- Sandbox e2e needs bwrap and a delegated fusion-workers cgroup, so it runs only in CI: `.github/workflows/recovery-resilience-validation.yml` (push to v2).
- Live smoke: push to `claude/spec-only-smoke`, then approve in m1-live. The evidence (state summary, events, report, patch) is printed in the job log.
