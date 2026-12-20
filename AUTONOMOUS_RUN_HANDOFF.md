# Fusion handoff — autonomous `fn run` (2026-12-20)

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
| **Live model run** | — | **NOT performed**: no authorized API credential in this environment |

The offline e2e replaces only the model; Pi sessions, tool execution, `python3 -m unittest`, and git clone, commit and push are real. It proves the plumbing, not model quality. Two real bugs were found this way and fixed: a stale `.pyc` masking a same-size edit during verification, and a status marker spliced onto a sentence by a truncation continuation.

## 4. Blockers

1. **Live inference credential and spend authorization.** This container has no `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or similar. A Claude for Education or Claude Code subscription is not API access. The first real `fn run` on test-app needs an API key plus explicit approval for paid calls. Expected cost for a small task on a mid-tier model is roughly 20–60 model calls.
2. Building the full workspace needs `codeload.github.com/whiskeysockets/eslint-config`, a WhatsApp-plugin dev dependency that this sandbox's proxy blocks. Workaround: `pnpm install --frozen-lockfile --filter '!@fusion-plugin-examples/whatsapp-chat'`, then build with the same filter.

## 5. Next priorities

1. Live run on test-app with an authorized key: `fn run --repo gchalono/test-app --task "<small CLI + tests>" --model <provider/model> --pr`. Then climb the ladder: multi-file feature, bug fix, test creation, refactor, small app.
2. Tune prompts and limits from real transcripts in `events.jsonl` (tool caps, repair and review rounds, model choice per role).
3. Optional sandboxing (container or bubblewrap) for untrusted repos; today commands run on the host.
4. P2: plan decomposition into subtasks with parallel coders for large assignments; retrieval of repo context beyond the static tree; carrying failed-attempt learnings into the repair prompt.
5. Decide what to keep from `evals/`. The signing, ledger and gateway layer was the main obstacle to running anything. Reuse its frozen task fixtures as `fn run` regression tasks rather than extending the ceremony.
