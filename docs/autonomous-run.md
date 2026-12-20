# `fn run` — autonomous coding on any repository

`fn run` takes a repository and a natural-language assignment and works through it without human intervention:

```
clone → inspect → plan → implement → verify ⟲ repair → independent review ⟲ revise → commit on a branch → push / PR → report
```

It is a standalone, one-shot pipeline. It does **not** need the dashboard, `fn serve`, a registered project or the PostgreSQL task store. It reuses Fusion's agent-session runtime (Pi tool loop, provider registry, custom providers), so any model Fusion can talk to works.

## Quick start

```bash
# from a source checkout (after pnpm install && pnpm build)
export OPENAI_API_KEY=...          # or ANTHROPIC_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY, ...
fn run \
  --repo https://github.com/gchalono/test-app \
  --task "Create a dependency-free Python CLI that adds and subtracts two integers, with unit tests and usage docs in README.md" \
  --model openai/gpt-4.1 \
  --pr
```

From a source checkout without a global install, use `node packages/cli/bin.mjs run ...` (after `pnpm build`) or `npx tsx packages/cli/src/bin.ts run ...`.

`--repo` accepts an HTTPS/SSH git URL, a GitHub `owner/repo` shorthand, or a local path. Cloning and pushing use your normal git credentials; `--pr` uses `gh` (or `GH_TOKEN`/`GITHUB_TOKEN`).

## What each phase does

| Phase | Who | Notes |
|---|---|---|
| prepare | controller | Fresh clone into `~/.fusion/runs/<run-id>/repo`, new branch `fusion/<slug>-<id>`. An **empty** remote gets an empty `Initial commit` on `main` so a PR has a base. Your own checkout is never touched. |
| inspect | controller | Deterministic file tree, manifests, README excerpt, detected test/install command. |
| plan | planner agent (read-only tools) | Returns a JSON plan: steps, files, `verifyCommand`, `installCommand`. |
| implement | coder agent (read/write/edit/bash) | Must end with `STATUS: DONE` or `STATUS: BLOCKED: <reason>`. A turn that ends without it gets up to two "keep going" nudges (premature-stop guard). |
| verify | controller | Runs the verification command **itself** — the coder's claims are not trusted. Failure output goes back to the coder (`--max-repairs`, default 3). If no command is known, test detection is re-run after coding. |
| review | fresh reviewer agent (read-only, can be a different model) | Sees assignment, plan, diff and verification result. Anything other than an explicit `approve` is treated as `revise`; issues go back to the coder, then verify again (`--max-review-rounds`, default 2). |
| commit | controller | One commit on the run branch. Generated artifacts (`__pycache__`, `node_modules`, …) are excluded via `.git/info/exclude`. |
| deliver | controller | Only with `--push`/`--pr`, and only if the last verification passed and the reviewer approved. Never force-pushes. |

Reliability built into every agent turn: automatic continuation when output is truncated (`stopReason: length`, up to 3 times), a wall-clock deadline per turn, a tool-call cap per turn, Pi's own transient-error retry and context auto-compaction, and provider-reported token/cost accounting per role.

## Options

```
--repo <spec>             Git URL, GitHub owner/repo, or local path
--task <text>             Assignment (or --task-file <path>)
--model <provider/model>  Model for all roles; --planner-model / --coder-model / --reviewer-model override per role
--thinking <level>        off|low|medium|high
--verify <command>        Verification command that must exit 0 (default: planner choice, then detection)
--install <command>       Dependency install, re-run when manifests change
--branch / --base         Branch to create / base branch to clone and target
--max-repairs <n>         Verify→repair iterations (default 3)
--max-review-rounds <n>   Review rounds (default 2); --no-review skips review
--push | --pr [--draft]   Deliver verified+approved work
--runs-dir <dir>          Run state location (default ~/.fusion/runs or $FUSION_RUNS_DIR)
--resume <run-id|dir>     Continue an interrupted run from its last completed phase
--json                    Print final state as JSON
--max-duration-minutes <n> Wall-clock limit for the whole run
--max-cost-usd <usd>      Spending guard (requires --price-input and --price-output; see below)
```

Exit code: `0` success, `1` failed / blocked / unapproved, `2` usage error.

## Models and providers

Model refs are `provider/model`: `openai/gpt-4.1`, `anthropic/claude-sonnet-4-5`, `openrouter/<vendor>/<model>`, or the id of a custom provider from `~/.fusion/settings.json` (`customProviders`, any OpenAI-compatible or Anthropic-compatible endpoint, e.g. a local llama.cpp/vLLM server). Credentials come from the usual environment variables or from `fn onboard` / Fusion auth storage. Without `--model`, Fusion's configured default model is used.

Use different models per role, e.g. a cheaper coder and a stronger reviewer:

```bash
fn run --repo o/r --task "..." --coder-model openai/gpt-4.1-mini --reviewer-model anthropic/claude-sonnet-4-5
```

Note: a Claude.ai / Claude Code subscription is not an Anthropic API key; `anthropic/...` models need API credentials.

## Spending guard

Paid runs should always be bounded:

```bash
fn run --repo o/r --task "..." --model openai/gpt-6-luna \
  --max-cost-usd 0.50 --price-input 0.10 --price-output 0.50 --price-cached 0.01 --price-cache-write 0.125 \
  --long-context-threshold 272000 --price-long-input 0.20 --price-long-output 0.75 \
  --max-output-tokens 16000 --budget-ledger ~/.fusion/budget.json --budget-ceiling 2 --max-duration-minutes 45
```

- Prices are in USD per 1M tokens, and you must supply them; the guard never assumes registry prices. An unset cache-write price defaults to 1.25× the input price.
- Every request is intercepted before it is sent:
  - its output-token limit is capped at `--max-output-tokens`;
  - its worst-case cost is reserved against the remaining budget, counting other in-flight reservations;
  - a request that does not fit is refused, and the run ends `budget_exhausted` with its state preserved.
- After each response, the reservation is replaced by the actual cost: the larger of the guard's own price computation and the provider-reported cost. A request that errors without usage keeps its full reservation.
- `--budget-ledger` and `--budget-ceiling` share one cumulative ceiling across runs, so repeated attempts cannot exceed the operator's total authorization.
- Auto-compaction is disabled under a guard, because compaction calls bypass the pre-transport hook.

## Network proxies

When `HTTPS_PROXY` or `HTTP_PROXY` is set, provider traffic is routed through it. Fusion re-installs a proxy-aware HTTP dispatcher before each agent session, because the runtime's bundled undici otherwise replaces Node's. With a credential-injecting egress proxy, set the provider's key variable to a placeholder such as `OPENAI_API_KEY=proxy-injected`; the real key then never enters the process. Set `PI_SKIP_VERSION_CHECK=1 PI_TELEMETRY=0` to stop the runtime's version and telemetry calls.

## Live validation

The first live run, GPT-6 Luna building an expense-tracker CLI in `gchalono/test-app`, is recorded with full traces and metrics in [`docs/live-runs/2026-12-20-gpt-6-luna-expense-tracker/`](live-runs/2026-12-20-gpt-6-luna-expense-tracker/README.md).

## Run artifacts

`~/.fusion/runs/<run-id>/` contains `state.json` (phase checkpoints, verification and review records, usage), `events.jsonl` (full progress log including tool calls), `plan.json`, `verify-N.log`, `changes.patch` (or `candidate.patch` when the run fails), `report.md` (also used as the PR body) and the `repo/` workspace.

## Safety

Commands (install, verification and the coder's bash calls) run on the host with your permissions. This is not a sandbox for untrusted repositories — run it on code you trust, or inside a container/VM/Codespace. Nothing is pushed without `--push`/`--pr`.

## Testing

- Unit: `pnpm --filter @fusion/engine exec vitest run --project engine-default src/autonomous-run` and `pnpm --filter @runfusion/fusion exec vitest run src/commands/__tests__/run.test.ts`.
- Offline end-to-end (slow lane): `pnpm --filter @fusion/engine exec vitest run --project engine-slow src/autonomous-run`. These use the **real** Pi runtime, real file edits, real `python3` tests and real git push to a local bare remote; only the model is replaced by a scripted OpenAI-compatible server (`startFakeOpenAIServer`). They prove the plumbing, not model quality.
