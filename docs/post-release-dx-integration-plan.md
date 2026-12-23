# Fusion developer experience — isolated post-release integration plan

**Status:** combined *source* candidate prepared; **do not merge** until the restricted Fusion release and independent acceptance are complete. Four individual feature PRs #46–49 remain untouched and draft. This plan does not authorize paid inference, new hosts, main merges or protected acceptance access.

## 1. The isolated candidate

- Staging base: `codex/post-release-dx-base @ ce0eb628b50cdf502aac85c05386daacbdb45107` (historical release successor, **not** a release merge target).
- Combined branch: `codex/dx-integration-candidate`.
- Combination created as a **new tree and commit** on this separate branch, merging PR46's read-only `run list/status` and PR48's `--config` amendments to the shared `run.ts` and `run.test.ts`. All other feature blobs were copied from the existing draft PR branches. No original PR was merged, rebased or force-updated.
- Four constituent branches: `codex/dx-run-discovery` (PR #46), `codex/dx-benchmark-framework` (PR #47), `codex/dx-quickstart` (PR #48), `codex/dx-live-usage` (PR #49). Exact current identities must be re-read at integration time.
- Combined-only fixes: redact embedded URL credentials and common tokens from checkpoint display; bind state file descriptor with no-follow + nonblocking open, reject symlinks/nonfiles and corrupted counters; report failed verifications separately from checkpointed current repair attempts; require type-appropriate string repository/model configuration rather than coercing numbers. They are **not** proven by full workspace typechecking.

## 2. Interaction audit (source review, NOT tested integration)

| Pair | Overlap / risk | Disposition |
|---|---|---|
| **#46 + #48** | Both edit `packages/cli/src/commands/run.ts` and `__tests__/run.test.ts`; simple cherry-pick can conflict or drop a feature. | Combined explicitly: imports both helpers; `runRunCommand` routes `list/status` without agents; other calls enter parser which expands JSON config to existing flags. Both synthetic test groups retained. Full CLI tests still mandatory. |
| **#46 vs saved checkpoints** | Current source uses `RunState` schema and existing `~/.fusion/runs`; legacy checkpoint fields may be missing, corrupt, rewritten concurrently or contain credentials. | Read-only discovery tolerates missing usage, reports malformed checkpoints as warnings, refuses symlinks/oversize; sanitized displayed fields and guarded numeric metrics. `O_NONBLOCK` prevents FIFO blocking. No credentials or raw JSON input are logged intentionally, but redaction is best-effort and cannot guarantee every secret convention. |
| **#48 vs spending guard** | Config could misprice different role models, or a user could mistake a config's price numbers for verified provider billing. | JSON only expands to existing CLI flags; current `parseRunArgs` and `SpendingPolicyError` remain the authority. The same input/output schedule must conservatively price **all** selected roles. Reject unknown keys, nonfinite/negative price data and numeric model/repo names. `--config` requires operator-owned source scope. CLI override precedence is last-wins for value flags; explicit CLI cannot negate a `true` boolean `push/pr/draft` in the file, because no `--no-push` etc. Do not claim full boolean override. |
| **#49 vs #42 telemetry** | Both touch `pipeline.ts` and compute usage/cost. #42 adds phase-attributed `executionMetrics`, model call latency and report export. #49 adds a simple `usage` event after each turn from `state.usage`. | **Merge/rebase #42 first** and adapt #49 to reuse canonical measured ledger/delta; do not create a second billing authority or double count provider cached tokens. #49 currently only formats controller ledgers and never reserves/settles funds. Its displayed “remaining run cap” excludes stricter shared-ledger availability; label explicitly. |
| **#43 context dedupe vs #42** | Both modify `agents.ts`. #43 deduplicates identical large tool outputs in outgoing model context while preserving the initial full tool result. | **#43 depends on #42** (its existing base is #42's branch). Merge #42 first, rebase #43, then test agent token deltas and context correctness against #42's telemetry. Measure model-billed tokens, not predicted saved bytes. |
| **#44 redundant repair vs #42/#49** | #44 and #42 both touch `pipeline.ts`, as does #49. #44 may stop a third identical failed repair, changing event count/turn usage; #46 initially mislabeled failed verifications as actual repair prompts. | Rebase #44 on #42 (and #43 where appropriate), then rebase #49. Count repair attempts from controller `repair` events or checkpoint cursor, not the number of failed verifications. #46 now separates these concepts. Preserve no-op repair guards and do not weaken mandatory controller verification. |
| **#47 benchmark vs all** | Standalone `node:test` comparator and synthetic fixtures; no runtime or CLI patch. | Independent, can be integrated first in post-release phase after exact-head smoke/CI. It does not execute agents or verify that a purported independent receipt is authentic. |

### Credential and checkpoint caveat

The status CLI displays user-owned task text, file paths, repository, counters and failure reasons in terminal and JSON; their privacy therefore depends on local terminal/log access. Known URL credentials, token query strings, `Bearer` credentials and common GitHub/OpenAI token formats are redacted on the combined branch. Do not put secrets in the assignment, config, acceptance strings, or log capture. These helpers do **not** print the full saved state.

`run status` uses last checkpoint state, not real-time billing or process liveness. Partial writes can appear as warnings; do not infer that a resumable state is safe without the engine's existing `resumeDisposition` and `--source-scope` checks. Never resume automatically from inventory.

## 3. Three reproducible representative synthetic benchmarks

Run `node benchmarks/dx-compare/fixtures/prepare.mjs /tmp/fusion-dx-cases` to generate **three fresh, local Git repositories with exact base commits** and independent Python acceptance scripts in directories *outside each candidate repository*:

1. `csv-quoted-fields` — parser empty input, quoted comma, ordinary row regression.
2. `cli-subtract` — add backward compatibility, subtract behavior, invalid-input exit 2.
3. `multifile-unicode` — preserved name matching API, Unicode NFC normalization, separate reusable module.

Each contains a known-bad starting tree and a separate known-good positive control. The independent evaluator has three tests per case. Observed locally: bad tree **1 passed/2 failed**, known-good **3 passed/0 failed** for **each** case; full Node fixture+comparator tests **7/7 passed**. Base commits are repeatable due to fixed Git identity/date. These are *synthetic controls*, **not paid benchmark trials**, and neither positive code nor evaluator should be exposed to a model in a controlled comparison.

The comparator requires matching repo, SHA, assignment, verification command and independent criteria; it reports missing attempts and unknown cost instead of inventing measurements. For live comparison later, record the same per-task first-attempt budget/time/permissions for Fusion, direct Claude Code and Codex, and secure independent evaluator logs. Never use protected release challenges.

See `benchmarks/dx-compare/README.md` and `benchmarks/dx-compare/VALIDATION.md` for exact source hashes, actual pass/fail/skip counts and unexecuted gates.

## 4. Mocked usability demonstration (source prepared; not yet executed)

`packages/cli/src/commands/__tests__/run.test.ts` now has a **mocked-engine** journey test using no provider calls:
1. JSON config selects local repository and operator scope, role models, a price ceiling, and desired delivery.
2. The existing CLI route receives mock planning/coding/verification and repair events and writes a paused checkpoint.
3. `fn run status` reads that checkpoint, showing reserved-budget-adjusted headroom and failure.
4. A resume invokes `runRunCommand --resume` with the original scope and **newly supplied** spending ceiling/prices; stubbed engine resumes.
5. Mocked successful controller check, reviewer approval, and delivery produce a saved success state and report path.
6. Status reads final success.

**This is not a real engine integration test:** the stub does not exercise sandbox isolation, real verifier, independent challenge, Git commit or push. It cannot authorize deployment. It is a CLI/serialization contract scenario; must still be run under workspace Vitest and complemented with existing full-engine fake-provider e2e tests on an approved host after release.

## 5. Executed versus pending gates

**Executed offline and source-blob verified:** `node --test benchmarks/dx-compare/compare.test.mjs benchmarks/dx-compare/fixtures/fixtures.test.mjs` **7 passed/0 failed/0 skipped**, six independent Python controls with expected pass/fail pairs, TypeScript standalone helper smoke **5 passed/0 failed/0 skipped** after `transpileModule`. An initially wrong comparator test assertion and an initially overly precise floating-point-only standalone assertion were corrected; neither was a production defect.

**Not executed:** whole-workspace `pnpm lint`/`typecheck`, CLI and engine Vitest, mocked journey Vitest, installed CLI packaging, qualified-host engine e2e, real-model comparisons, post-#42 telemetry integration, final PR integration. Do not transform source inspection into a passing gate.

## 6. Recommended post-release integration sequence

1. **Release first:** finish PR #45, independent acceptance, official release receipts and freeze in the separate release workstream. Do not change release successor/main from this DX branch or start model expenses.
2. Establish an authorized **new post-release base** after the release lands. Rebase, do not blindly merge the historical `ce0eb628b` staging branch into current release. Record exact base SHA/tree.
3. Integrate **#42 telemetry**, validate canonical budget and token counters. Then **#43 context dedupe** (its branch is based on #42), and **#44 redundant repairs**; replay optimization benchmarks and verify no change to controller acceptance/delivery. #43/#44 must be rebased onto the aggregate, not merged as independent descendants of #42.
4. Incorporate the DX features: **#46 read-only discovery**, **#48 config-driven startup** (same CLI files; reuse the combined resolution), then **#49 usage events** after adapting it to #42 telemetry. **#47 offline benchmark** is independent and may go first post-release. The combined candidate is a review guide and integration starting point, **not** a release-ready merge.
5. Perform exact-head ordinary lint/typecheck/package/unit tests; run the mock journey and semantic regression tests; then qualified-host fake-provider e2e for resume, authorization, budget, delivery and negative controls. Check long-lived checkpoint migration and credential scrubbing on real records before UX launch.
6. Only after normal CI, reproducibility and security review pass, open/merge post-release PRs as permitted. Keep provider bills, model output and source-scope evaluation as explicit separate acceptance. No autonomous CI result was fabricated here.

**Stop:** PRs #46–49 remain draft and unmerged; #42–44 remain paused; release candidate, Original Codex harness and protected acceptance cases remain unchanged.
