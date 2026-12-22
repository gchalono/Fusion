# Fusion handoff — autonomous `fn run` (updated 2026-12-21)

Branch: `wip/autonomous-run` (based on `wip/external-repository-agent` @ `9dd2f69`). Guide: [`docs/autonomous-run.md`](docs/autonomous-run.md).

## 1. State found (verified from the repository, not from earlier notes)

- `main` of `gchalono/Fusion` is the upstream Runfusion Fusion product (TypeScript: `@fusion/core`, `@fusion/engine`, dashboard, `fn` CLI). Its full engine (triage → executor → reviewer → merger) is a long-lived kanban orchestrator that requires an embedded **PostgreSQL** task store, a registered project and a running server.
- All earlier Codex work sits on 28 linear `wip/*` branches (81 commits on top of `main`), almost entirely under `evals/` (Python): benchmark harnesses, signed authorization/ledger/reservation machinery, bubblewrap sandboxes, a planning collector. The newest, `wip/external-repository-agent`, added `evals/repository-agent/external_agent.{py,mts}`: a thin wrapper around Fusion's `createResolvedAgentSession` surrounded by Ed25519 signing, budget gateways and namespace isolation that only runs on the original Codespace with operator keys.
- **The authorized live smoke test against `gchalono/test-app` never produced anything**: the repo was still completely empty (no commits, branches or PRs) and no result was recorded on any branch.
- Existing Python suites in this container: 344 tests: 302 pass and 2 are skipped. The 42 failures are all environmental: `bwrap` missing, "runtime_dependencies_not_built" (expects the Codespace engine checkout), sandbox unavailable. `planning-collector` (37) and `persistence` (9) are fully green.
- Conclusion at intake: Fusion could **not** complete a real assignment on an external repository without human intervention — no runnable entry point existed outside the original Codespace.

## 2. What was built

`fn run --repo <url|owner/repo|path> --task "..."`, a standalone one-shot pipeline (no PostgreSQL, dashboard or engine) in `packages/engine/src/autonomous-run/`, CLI in `packages/cli/src/commands/run.ts`:

clone → inspect → plan (read-only agent) → implement (coding agent) → controller-run verification ⟲ repair → fresh independent reviewer ⟲ revise → commit to `fusion/<slug>` → optional push / GitHub PR → `report.md`.

- **P0:** real external repo access (any git URL / `owner/repo` / local path, empty remotes supported), working CLI entry point, real file editing and shell via the Pi tool loop, push and PR creation.
- **P1:** truncation continuation; per-turn deadline and tool cap; premature-stop guard (`STATUS: DONE|BLOCKED` contract plus bounded nudges); the controller verifies independently instead of trusting the coder; the reviewer fails closed; checkpointed `state.json` and `events.jsonl` with `--resume`; usage and cost per role; failed runs keep `candidate.patch`; only verified and approved work is pushed.
- **Spending guard:** `--max-cost-usd` with explicit prices. Every request is intercepted before transport. Its output limit is capped, and its worst-case cost is reserved against the limit, pending requests included. A request that cannot fit is refused with `FUSION_BUDGET_EXHAUSTED`. Settlement charges actual usage and never less than the provider-reported cost; an errored request keeps its full reservation. A shared ledger (`--budget-ledger`, `--budget-ceiling`) caps cumulative spend across runs. `--max-duration-minutes` bounds wall-clock time.
- **Provider-agnostic:** any `provider/model` Fusion supports (OpenAI, Anthropic, OpenRouter, Gemini, custom OpenAI/Anthropic-compatible endpoints), configurable per role (`--planner-model`, `--coder-model`, `--reviewer-model`).

## 3. Evidence (all measured in this session)

| Kind | What | Result |
|---|---|---|
| Deterministic unit | `autonomous-run.test.ts` (parsers, detection, session wrapper limits) | 11/11 pass |
| Deterministic unit | CLI `run.test.ts` and `onboard-autolaunch.test.ts` | 20/20 pass |
| **Offline e2e, real runtime + scripted model** | `autonomous-run.e2e.slow.test.ts`: happy path (truncation → repair → review revise → approve → push), empty remote, blocked, repairs exhausted | 4/4 pass (~13s) |
| CLI e2e, scripted model | `tsx packages/cli/src/bin.ts run ... --push` against a local bare remote | exit 0, branch pushed, report written |
| Regression | engine merge-gate suite `test:core` | 464/464 pass |
| Regression | `run-static-gate-checks` (16 validators), FNXC date check, eslint and tsc on touched packages | pass |
| **Live model run** | `fn run` with `openai/gpt-6-luna` on gchalono/test-app (expense-tracker CLI), see [`docs/live-runs/2026-12-20-gpt-6-luna-expense-tracker/`](docs/live-runs/2026-12-20-gpt-6-luna-expense-tracker/README.md) | **Success**: https://github.com/gchalono/test-app/pull/1. Verified (8/8 tests), approved in review round 1, 8 model calls, 44 s, $0.0045. Independent audit confirms all 8 requirements. |

The live validation found three orchestration defects, each fixed with regression coverage before the successful run:
1. The Pi runtime's undici@8 replaced Node's proxy-aware dispatcher, so all model traffic bypassed `HTTPS_PROXY` (`98302f2f`).
2. The guard billed cache-write tokens at the input rate and undercharged (`98302f2f`).
3. Fresh reviewers drip-fed findings across rounds and never converged (`384fc5cc`; run 1 ended `unapproved` and was correctly not pushed).

### 3a. Difficulty ladder (2026-12-21)

| Assignment | Runs | Result | Cost | Write-up |
|---|---|---|---|---|
| 2: brownfield extension of the CLI (integer cents, legacy migration, case-insensitive categories, budgets, CSV import/export, atomic writes) | 5 | 3 successes (test-app [#2](https://github.com/gchalono/test-app/pull/2), [#3](https://github.com/gchalono/test-app/pull/3), [#4](https://github.com/gchalono/test-app/pull/4)), 2 unapproved; only run 5 met every requirement on audit | $0.121 | [`docs/live-runs/2026-12-21-assignment-2-brownfield/`](docs/live-runs/2026-12-21-assignment-2-brownfield/README.md) |
| 3: SQLite + REST + responsive frontend web app with charts, tests and docs | 1 | success, [test-app #5](https://github.com/gchalono/test-app/pull/5); API and UI verified live (curl, Playwright at 1280/390 px) | $0.026 | [`docs/live-runs/2026-12-21-assignment-3-webapp/`](docs/live-runs/2026-12-21-assignment-3-webapp/README.md) |
| 4: real upstream bugs in unfamiliar OSS (python-humanize, parse) in local forks | 4 | humanize: success, more robust than upstream. parse (catastrophic regex backtracking): never approved; run 3 nearly matches upstream on 3,600 fuzzed inputs | $0.169 | [`docs/live-runs/2026-12-21-assignment-4-unfamiliar-codebase/`](docs/live-runs/2026-12-21-assignment-4-unfamiliar-codebase/README.md) |

Orchestration defects found on the ladder, each fixed with regression tests:
- `f6b53434`: the reviewer approved unmet requirements. It is now held to a criterion-by-criterion contract, and any unmet criterion forces a revision.
- `6854c56d`, `b2477e4d`: a read-only reviewer could not observe behavior. It now probes in a disposable copy, and probing is mandatory. Converging reviews get grace rounds.
- `8f8abe0f`: the coder patched each reported case where it was seen. Revisions now ask for invariant-level fixes.
- `fbfc5e14`: the coder ran `pip install` into the host Python. Python projects now get a per-run venv.
- `7bb2cda2`: stalled reviews and stacked workarounds. A stall triggers one redesign round, and coder and reviewer get a base-revision checkout for differential checks.

The cumulative ledger stands at $0.3523 of the $2 authorization ($1.65 remaining). The guard has refused nothing.

The offline e2e replaces only the model; Pi sessions, tool execution, `python3 -m unittest`, and git clone, commit and push are real. It proves the plumbing, not model quality. Two real bugs were found this way and fixed: a stale `.pyc` masking a same-size edit during verification, and a status marker spliced onto a sentence by a truncation continuation.

## 4. Blockers

1. ~~Live inference credential~~: resolved. The OpenAI key is a network secret on the `Fusion` cloud environment and the egress proxy injects it. Run with `OPENAI_API_KEY=proxy-injected`; the real key never enters the process. About $1.65 of the current $2 authorization remains (ledger `/home/user/fusion-live/ledger.json`, copy in the Assignment 4 folder).
2. Building the full workspace needs `codeload.github.com/whiskeysockets/eslint-config`, a WhatsApp-plugin dev dependency that this sandbox's proxy blocks. Workaround: `pnpm install --frozen-lockfile --filter '!@fusion-plugin-examples/whatsapp-chat'`, then build with the same filter.

## 5. Next priorities

Measured capability so far: GPT-6 Luna through `fn run` reliably delivers small-to-medium feature work (CLI features, a full-stack web app) for cents, and fixes a straightforward upstream bug. It breaks on algorithmically subtle fixes whose correctness is about preserving behavior across a large input space.

1. **Trade-off escalation.** Assignment 4 parse run 3 was a near-upstream fix, rejected over an unavoidable edge-case change the maintainers also accepted. Add an outcome that hands a candidate meeting all but documented trade-off criteria to the operator, with evidence, instead of discarding it. Consider porting the engine's review-convergence arbitration (FN-149).
2. **Systematic differential testing for bug fixes.** Tests and even upstream's held-out test passed on broken candidates. Add a controller-run step that fuzzes or property-tests old vs new behavior, rather than relying on ad-hoc reviewer probes.
3. **Reasoning effort per role.** Medium thinking solved what low could not, at about 3.7× the cost. Consider escalating thinking (or the coder model) automatically on a stalled review.
4. **Browser-capable reviewer for web work.** Assignment 3's reviewer could not exercise the UI; the audit found missing error feedback and thin frontend tests.
5. **Minimum-viable bias.** The coder implements the literal minimum (bare charts, no sort UI). The plan could carry "quality" criteria from the assignment's intent.
6. Optional sandboxing (container or bubblewrap) for untrusted repos; today commands run on the host.
7. P2: plan decomposition with parallel coders for large assignments; retrieval beyond the static tree.
8. Decide what to keep from `evals/`; reuse its frozen task fixtures as `fn run` regression tasks.
