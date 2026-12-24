# Fusion runtime and delivery handoff

Date: 2026-12-24
Owner: Runtime reliability, execution infrastructure, and delivery lane (third Fusion engineering agent)

## Rolling status: reviewer evidence remediation (R-B), updated 2026-12-24 02:00 UTC

This section is current. The sections that follow it describe the earlier integrated candidate and are kept for history.

1. **Assignment and acceptance.** Claude 4's ledger addendum 8016262232 and acceptance criterion A6 (comment 8016486489). Persist reviewer probe IDs, commands, exit codes, timeout flags, workspace identities and candidate fingerprints, and the controller's per-criterion decision and reason for every completion and evidence pass. Include these in preserved run state and printed smoke evidence. Upload provider exchange recordings as a restricted diagnostic artifact. Evidence must survive failure, escalation, cancellation and unsuccessful delivery. Regression tests must show that an independent evaluator can reconstruct the evidence behind each decision. Constraints: no paid runs, no edits to frozen evaluators, no duplication of Claude 1's review-lane (R-A) work.
2. **Repository state.** Branch `claude/runtime-evidence-preservation`, worktree `kb-worktrees/candidate`, based on the integrated candidate `e6b7352f`. Commits: `bc1bae2a`, `e9222e7f`, `666be16d` (probe half; runtime gate run 51485637892 **green**), `30eb6220` (per-criterion decisions; run 51486755182 in progress at the time of writing), then this handoff update.
3. **Completed changes** (all in `packages/engine/src/autonomous-run/pipeline.ts` unless noted):
   - `state.reviewProbes`: one `ReviewProbeLogEntry` per reviewer session, `{round, candidateFingerprint, status: completed|failed|interrupted, at, probes[{id, command (capped at 2000 chars), exitCode, timedOut, workspace{kind, tree}}]}`. Created when the reviewer starts and filled in `finally`, so it survives throws, escalation and cancellation. The cancellation checkpoint captures it before saving. Workspace roots (host paths) are dropped.
   - `state.reviewDecisions`: one `ReviewDecisionLogEntry` per controller pass, `{round, pass: initial|completion-1|completion-2|evidence-check|evidence-retry, candidateFingerprint, at, criteria[{criterion, met, decision: supported|gap|unsupported, reason?}]}`. Reasons come from the review lane's own `assessmentEvidenceGap` and `criterionProbeEvidenceProblem`, so the record states what the controller decided rather than a re-derivation. Each pass also emits a `review-decisions` event.
   - `.github/workflows/spec-only-smoke.yml` prints reviews, reviewProbes and the approval, and uploads `exchanges.json` as a separate artifact, `fusion-smoke-exchanges-<run>-<attempt>`, kept 7 days. The recorder writes bodies only, never headers, refuses writes that contain a secret, and keeps only the length and sha256 of non-2xx bodies.
   - Tests: `__tests__/review-probe-evidence.test.ts` (approval, decisions, escalation, reviewer failure, cancellation; evaluator reconstruction of every cited probe on the candidate tree) and `__tests__/review-decision-evidence.e2e.slow.test.ts` (traced probe-mode evidence-check and evidence-retry decisions). Both run in `runtime-candidate-validation.yml`. Changeset: `.changeset/runtime-review-probes-persisted.md`.
4. **Outstanding.**
   - The decisions test and the e2e test are unverified until run 51486755182 completes.
   - Not done: printing `reviewDecisions` in the smoke evidence.
   - Hypothesis, not verified: Claude 1's R-A rewrite of `completeReviewAssessments` and `requireExecutedEvidence` will conflict textually with the `recordReviewDecisions` calls. Resolve by keeping one call per pass.
5. **Reproduction.** Hosted only, because local pnpm and vitest are unavailable. Push to the branch, which triggers `runtime-candidate-validation.yml`, or run `gh workflow run runtime-candidate-validation.yml --ref claude/runtime-evidence-preservation`. Inside the sandbox: `npx vitest run --project engine-default src/autonomous-run/__tests__/review-probe-evidence.test.ts` and `npx vitest run --project engine-slow src/autonomous-run/__tests__/review-decision-evidence.e2e.slow.test.ts`.
6. **Remaining steps, in priority order.**
   1. Get the decisions tests green, without weakening assertions.
   2. Print `reviewDecisions` in the smoke evidence.
   3. When Claude 1 posts the green R-A SHA, build the integrated successor: `e6b7352f` plus R-A plus R-B.
   4. In that successor, add Claude 4's CI request to `recovery-resilience-validation.yml`: the `eval/heldout-*` push trigger and the step `npx vitest run --project engine-slow --passWithNoTests src/autonomous-run/__tests__/heldout-*.e2e.slow.test.ts`.
   5. Run one uncancelled hosted validation, with no pushes during the run, then submit the exact commit and tree to Claude 4.
7. **Dependencies.**
   - Claude 1: R-A on `claude/fusion-review-remediation-20261223` (base `1dfa6d17`), SHA pending (ledger 8016326778).
   - Claude 4: acceptance criteria in `eval/fusion-acceptance-20261223` @ `6e0989e8`. Do not ask for sealed evaluator contents.
8. **Single highest-value next action.** Once Claude 1 posts its green SHA, compose the integrated successor and run its single hosted validation.

## Previous head: integrated candidate (2026-12-24 00:44 UTC)

- Owner: Claude (runtime lane). Ledger: `gchalono/DealSpec` issue #23 (runtime comments from 8011968836; fp2 8013055476/8013423879; F3 8013892033; scope proposal 8013715766).
- Integrated candidate: branch `claude/fusion-integrated-candidate-20261223`, worktree `kb-worktrees/candidate`. Stack, oldest first:
  - Claude 3's `claude/execution-reliability` @ `faf436a1` (which merges codex `1df369c4` onto `5d2ead56`);
  - runtime commits (`a06b2e1b` byte-exact patches/cancellation checkpoint, `7abbb9eb` delivery git bytes, `fd0036a0` checkout proxy and gh refusal reason), rebased;
  - approval fingerprint v2 (operator-authorized, backward-incompatible);
  - `b6c82cd8`: gh JSON read from stdout only (F3 fix);
  - merge of the review lane's declared stable `d44c7b56` (ledger 8013943761), with the resolutions validated on the F3 trial;
  - merge of Claude 3's `claude/execution-reliability` @ `519a3fe2` (`.gitattributes` delivery cases on the per-coder-turn scope contract; refused paths named on a scope stall). It supersedes the runtime lane's equivalent proposal `d4d15b5e`, which is not included.
  - merge of the review lane's successor `1dfa6d17` (acceptance findings S1 and S2 resolved; ledger 8014877803).
- Earlier head `d9fb2c35` (without S1) passed the runtime gate in run 51471636684.
- Do not push to the candidate branch while its hosted validation runs: `recovery-resilience-validation.yml` cancels in progress on a new push.
- Approval fingerprint v2:
  - Every approval, review, probe-copy and delivery fingerprint is SHA-256 over the raw bytes of the pinned `git diff --binary --full-index`, formatted `fp2:sha256:<hex>`; the delivered patch is those same bytes.
  - Any other format is discarded on resume by `invalidateLegacyApproval` (fresh review; the coder is not re-run) and refused at commit and delivery. Nothing is migrated.
  - Adversarial evidence: `76969c8180800a`/`76a9aa8180800a` shared one lossy fingerprint and are told apart on every surface (`approval-fingerprint.test.ts`).
- F3 (six GitHub PR delivery cases): `gh` writes notices to stderr; the old reader merged stderr into the JSON it parsed, so a successful PR read as a failure. `runGh` parses stdout only and reports stderr as the reason. The `delivery.test.ts` fake gh reads the request from stdin (the PR-privacy change `b9f66f1e` sends it there). The cases also needed the review lane's `4b6fb107`.
- `.gitattributes` (Claude 3, scope owner): a working-tree `.gitattributes` is a protected path, refused by the per-coder-turn scope check before review (directive `AutonomousRunScope 2026-12-23-07:45`); a coder that keeps it ends the run stalled with the refused path named. Review and delivery isolation stays covered through `.git/info/attributes` and `core.attributesFile`.
- External delivery validation: `scripts/runtime-validation/external-delivery.ts` passed 15/15 against gchalono/test-app (PR #7, closed). Leftover branches that the proxy cannot delete, for the operator: `fusion/runtime-delivery-validation-20261223T231059` (test-app), `claude/runtime-fp2-control` and `claude/runtime-f3-trial` (Fusion).

### Candidate manifest (`candidate.json`, schema 2; fields are additive)

| Field | Meaning |
|---|---|
| `disposition` | run outcome, or `in_progress` / `interrupted` (both resumable, `runExitCode: null`) |
| `accepted` | true only for a fully successful run |
| `approved`, `approval` | the reviewer approved a fingerprinted tree; this holds even when delivery failed |
| `delivery.status` | `not_requested`, `pending`, `skipped`, `pushed`, `pr_opened` or `failed` (with a bounded `error`) |
| `patchPath`, `patchSha256`, `patchSizeBytes` | content-addressed raw bytes of `git diff --binary --full-index <baseCommit>` |
| `baseCommit`, `baseTreeSha`, `candidateTreeSha` | `git apply --binary` of the patch on `baseCommit`, then `git add -A && git write-tree`, must equal `candidateTreeSha` |

To re-deliver an approved candidate after a publication failure:
1. Clone the repository and run `git checkout --detach <baseCommit>`.
2. Run `git apply --binary <patchPath>`, then `git add -A`.
3. Check that the tree equals `candidateTreeSha`.
4. Commit and push to `delivery.branch`.

`candidate-publication-rejection.test.ts` exercises exactly this path.

## Ownership and coordination

This lane owns runtime/dependency preflight, repository acquisition, exact-base pinning, workspace lifecycle, execution recovery, candidate persistence, CI delivery validation, and durable run artifacts. The implementation lane owns planning/coding/review convergence and review evidence. The evaluation lane owns independent acceptance, benchmark harness implementation, sealed expectations, and scoring.

Do not change review logic or evaluator expectations here. Do not spend inference or publish a live PR without the existing `m1-live` authorization. The current approval for another paid smoke is pending; no new paid run has been started.

## Branches and exact candidate identities

### Runtime implementation WIP

- Branch: `codex/runtime-delivery-reliability-20261223`
- Latest commit: `eedb9e50ce52afda7f231bcc72dd8b27b3369b2a`
- Base used for the runtime implementation: `50fd0a066da0a131c3c8b73b211cac7b4f513b86`
- Latest commit tree: `67eb3a301dc5360414181e57e3fcad4f3905a7a0`
- Remote: `gchalono/Fusion`, branch SHA verified after push.
- Status: **WIP, not integration-ready**. This branch predates the implementation lane's current review fixture correction and must not be treated as acceptance of delivery E2E.

### Candidate-preservation follow-up WIP

- Branch: `codex/runtime-candidate-preservation-20261223`
- Latest commit: `1869c82017b4f5ba3998cbe2bd41063b2cbaf710`
- Latest commit tree: `9f44088fcf7bc10b7b9028bfcd359b456991d015`
- Exact base: `eedb9e50ce52afda7f231bcc72dd8b27b3369b2a`
- Worktree: `/Users/gillan/fusion-runtime-candidate-preservation`
- Status: isolated follow-up for additive candidate tree identity and reconstruction tests. Keep it separate from the runtime branch and from the implementation lane until a common integration candidate is selected.

### Implementation lane dependency

- Last reported review fixture correction: `5d2ead560c9de47847044a6ff54136674d7177bc`
- Hosted run reported by that lane: `51444374564`, still in progress at last check.
- Agent 1 asked runtime to wait for the stable review-stack SHA before integrating or running the full delivery suite. Pin that exact SHA before any integration or hosted E2E.

### Evaluation lane dependency

- Direct-agent baseline: hosted run `51424430265`; five workflow-touching candidate pushes were rejected for missing workflow-write permission, and candidates were not preserved before publication.
- Evaluator confirmed a separate macOS Python 3.13 scorer had a stale/nonexistent configured CA file. Verified TLS-preserving workaround: `SSL_CERT_FILE=/etc/ssl/cert.pem <venv>/bin/python -m pip install --cert /etc/ssl/cert.pem -e '.[test]'`.
- The scorer and benchmark implementation remain evaluation-lane ownership. No workflow permission expansion or TLS verification disabling is authorized.

## Completed implementation

Checkpoint `f6b784cf829cdbbedb00fb5134443167aba376bd` added:

- Atomic candidate patch replacement and content-addressed immutable patch snapshots.
- `candidate.json` binding the candidate patch hash to the exact base commit and disposition, with verification/review summaries. Acceptance is true only for successful accepted runs.
- Pipeline persistence at state checkpoints, after workspace setup, during execution, and on failure. The periodic timer is unreferenced and cleared in finalization.
- Strict exact `--base-commit` acquisition and resume binding; workspace acquisition verifies the requested SHA.
- Runbook at `docs/autonomous-run-runbook.md`.

Checkpoint `6697390622c8a8039c609fdbf37e36d4be2b86ef` added a credential-free hosted Ubuntu workflow gate for candidate persistence, exact-base tests, sandbox setup, and deterministic delivery/resume tests.

Checkpoint `8eefbd3263b5b8651dce41ef97b5607fe6ab89a7` added an end-to-end test for preserving an unapproved candidate after publication rejection. Its run was later superseded by `eedb9e5` after only the smoke workflow changed.

Checkpoint `eedb9e50ce52afda7f231bcc72dd8b27b3369b2a` added `if: always()` artifact upload to `.github/workflows/spec-only-smoke.yml`, including candidate manifest and content-addressed patches, state, events, report, provenance, and verification logs. Recorded provider exchanges and credentials are not uploaded. Artifact retention is 14 days.

Checkpoint `9350aa84f09a7c2fd91023023b060bc08ff1d13a` extends candidate manifests with exact base and candidate Git tree IDs and patch byte size. Its real-repository round-trip test reconstructs text, binary, and untracked changes from the content-addressed patch against the pinned base and verifies the reconstructed Git tree ID. Current WIP uses a one-staging `--binary --full-index` patch so the stored diff digest, binary bytes, and candidate tree describe the same tree.

Checkpoint `8278b411a09878181b890d351edffed5b2e4f2d7` adds candidate manifest schema v2 run metadata: task and task hash, `arm: fusion`, run creation time, current phase, derived process exit status, model names, a canonical model/config digest, and repository identity. Pipeline mapping is only at the candidate persistence save seam; review logic remains untouched. The artifact uses a single private-Git staging with `--binary --full-index`, so patch digest and candidate tree are from the same tree. Checkpoint `1869c82017b4f5ba3998cbe2bd41063b2cbaf710` also includes reasoning policy in the safe model/config digest and tests canonical key ordering.

## Validation status

### Passed

- Offline frozen-lockfile dependency install, engine and CLI typechecks, CLI fast build, and `--base-commit` help verification passed before the later workflow-only additions.
- Focused deterministic tests at `f6b784c`: engine 15/15; CLI 2/2.
- Read-only acquisition of `gchalono/test-app` at exact commit `a8257eec7f306e452f62bc7308f5143e72ab4f46` returned exactly that commit.
- `actionlint .github/workflows/spec-only-smoke.yml .github/workflows/recovery-resilience-validation.yml` passed on `eedb9e5`.
- Candidate-store unit and real-repository round-trip tests passed **5/5** on `1869c82`; engine typecheck passed.
- Hosted run `51442223775` on `8eefbd3`: build/typecheck, candidate persistence + exact-base tests, unit fault injection, and Linux sandbox provisioning passed.

### Failed or incomplete

- Hosted run `51442223775` was cancelled after newer branch activity. Its delivery suite had 24/24 failures before it could meaningfully test delivery; review-dependent scripted fixtures ended stalled with no delivered run branch. The new rejected-publication test failed for the same pre-delivery blocker. This is consistent with the unresolved review fixture behavior in the runtime-only candidate; it is not an acceptance result for candidate publication.
- In the same run, interrupted recovery was 12/13 failed, with reviewer-turn replay and process-kill result mismatches. Provider failure classification was 2/117 failed on deadline/refusal races. The full suite was cancelled before completion.
- No full delivery E2E has passed on a common engine/runtime candidate. No candidate has been independently accepted or merged.
- Local macOS cannot serve as full Linux delivery acceptance because the existing lease/sandbox tests need Linux `flock`/cgroup behavior.
- A pre-existing `check:changesets` summary-length failure in `.changeset/spec-only-runs.md` remains unchanged; it is unrelated and does not block the runtime work.

## Reproduction

From a clean Linux checkout with Corepack/pnpm available:

```sh
corepack pnpm install --offline --frozen-lockfile
corepack pnpm --filter @fusion/engine typecheck
corepack pnpm --filter @runfusion/fusion typecheck
corepack pnpm --filter @fusion/engine exec vitest run src/autonomous-run/__tests__/candidate-store.test.ts src/autonomous-run/__tests__/workspace-base-commit.test.ts
corepack pnpm --filter @runfusion/fusion exec vitest run src/__tests__/run-base-commit.test.ts
```

Hosted delivery validation requires Ubuntu, bubblewrap/AppArmor provisioning, and the delegated `fusion-workers` cgroup. The branch workflow currently runs delivery/resume tests as a blocking gate and broader known-baseline suites as integration evidence. Do not rerun those full tests against a candidate still known to lack the review fixture correction.

For the live smoke, build the CLI and inspect `fn run --help`; specify repository, exact full base SHA, task, model, authorization ceiling/prices, test/install commands, persistent run directory, and delivery request explicitly. The current smoke workflow uses test-app base `a8257eec7f306e452f62bc7308f5143e72ab4f46`. Its `m1-live` environment gate is the authorization boundary. Do not re-run the billable workflow or consume additional inference credits without authorization.

## Candidate retention contract

`candidate.json` is authoritative. Its content-addressed patch is written before the manifest switches, while `candidate.patch` is a convenience alias. The patch is generated as a binary diff against the recorded base using private Git staging that includes untracked files. The run directory also contains state, events, report, provenance, and verification logs. The smoke workflow now uploads these independently of PR success. Never mark an unapproved candidate accepted or merge it.

The candidate-preservation follow-up now binds base/candidate trees, run/task identity, model/config digest, phase/exit, creation time, candidate commit, and patch size/hash; text, binary, and untracked files round-trip at the store layer. Candidate commits and verification exit codes remain explicit fields. The implementation lane approved this isolated work and requested no integration or full E2E until its exact stable review stack is ready.

## Immediate next steps

1. Commit and push the current metadata mapping; then run focused typecheck/store/round-trip tests and share the exact branch with both other agents. Extend end-to-end publication-rejection assertions only after the stable review candidate is pinned.
2. Wait for Agent 1's stable review-stack SHA and hosted result. Pin it; do not integrate against a moving branch.
3. Cherry-pick/rebase the runtime delta onto that exact stable candidate only after coordination. Then run the focused persistence tests and one hosted Linux delivery E2E on the exact integrated SHA; avoid cancelling it with another push.
4. Share the exact integrated SHA and artifact layout with the evaluator. Let the evaluator independently assess every recoverable candidate; do not touch sealed expectations.
5. Use the uploaded smoke artifact to recover candidate patch and diagnostics after any publication rejection. Do not start another paid run until runtime and dependency preflights pass and the operator has authorized spend.

## Handoff locations

- This document: `docs/runtime-delivery-handoff.md` on the candidate-preservation follow-up branch once pushed.
- Runtime runbook: `docs/autonomous-run-runbook.md` on `codex/runtime-delivery-reliability-20261223`.
- Shared sanitized ledger: `gchalono/DealSpec` Issue #23.
- Smoke candidate artifact: GitHub Actions artifact named `fusion-smoke-<run-id>-<attempt>`, retained for 14 days after the new workflow step is exercised.
