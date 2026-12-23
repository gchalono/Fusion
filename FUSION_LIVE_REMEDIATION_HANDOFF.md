# Fusion live remediation handoff

Updated: 2026-12-23 (America/Los_Angeles)

## Integration state recovered

- Repository: `gchalono/Fusion`.
- Dedicated branch/worktree: `codex/fusion-live-remediation` at `/Users/gillan/Fusion-live-remediation`.
- Starting point: latest fetched smoke branch `gchalono/claude/spec-only-smoke` at `1a535a707` (includes `claude/fusion-integration-v2` at `862a865e1`, spec-only implementation `23f25b8c6`, candidate review workspace fix `78c235138`, and smoke workflow at `f81ef7098`).
- Earlier branch/commits remain intact. `git fetch gchalono --prune` completed on 2026-12-23.
- `gchalono/claude/spec-only-smoke` is newer than the user-cited integration-v2 branch; it adds the smoke workflow and patch retention. The latest post-smoke commit is `1a535a707`.
- Smoke run and ledger are not accessible through the GitHub API in this shell due sandbox network restrictions. Git remote fetch succeeded; exact evidence should be rechecked with `gh` when API access is available.

## Initial inspection

- F1 has a partial fix in `requirement-inventory.ts`: bare one-line colon labels before list items become introducers; its regression test currently asserts the heading is retained but exempted. This does not yet prove Markdown/plain-text structural heading handling and adversarial substantive colon requirements comprehensively.
- Candidate review runs in a fingerprint-checked copy (`<root>/work`), with base in a separate mounted copy (`<root>/base`). However, reviewer command records currently contain only command, exit code, and timeout. Candidate evidence attribution needs an explicit provenance binding so commands against the base cannot qualify as candidate evidence.
- Reviewer finding validation already runs against fresh candidate copies and treats exit 126/127, timeouts, and recognized probe/setup errors as unverified. Review-protocol handling already has one malformed-answer correction and bounded recheck. These need targeted evaluation against the smoke failure before modifying.
- F1/F2 regression changes are not yet implemented on this branch.

## Next actions

1. Add actual smoke spec and adversarial deterministic inventory tests; correct parser normalization without dropping substantive colon-ending requirements.
2. Bind reviewer evidence records and finding validations to candidate tree/workspace provenance, identify base-reference probes, and classify infrastructure/setup/dependency failures as unverified while retaining comparative review.
3. Add orchestration regressions for malformed review convergence and review finding classifications where uncovered by existing tests.
4. Run targeted deterministic tests and relevant typecheck; checkpoint and push each coherent milestone.
5. Recover Claude 3 evaluation harness / pending dispatch and inspect retained artifacts for failed candidate `e6884e49` without chasing expired runners.
6. Request fresh spending authorization and `m1-live` approval before dispatching a new csvstats spec-only smoke. Do not merge into main.

## Reproduction / validation

- Requirement inventory tests: `pnpm --filter @fusion/engine exec vitest run src/autonomous-run/__tests__/requirement-trace.test.ts src/autonomous-run/__tests__/requirement-inventory-review.test.ts`
- Candidate evidence and findings tests (scope to be narrowed after changes): `pnpm --filter @fusion/engine exec vitest run src/autonomous-run/__tests__/findings.test.ts src/autonomous-run/__tests__/probes.test.ts src/autonomous-run/__tests__/review-findings.test.ts`
- Live smoke workflow: `.github/workflows/spec-only-smoke.yml` (requires fresh authorization; not rerun).

## Current blockers

- F1/F2 still need regression-complete remediation.
- No new spending authorization or `m1-live` approval has been requested/received.
- Independent scorer dispatch pending confirmation and sealed acceptance integrity review.
