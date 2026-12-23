> **Restricted integration-7 branch**  The [remediation guide](autonomous-run-remediation.md) supersedes this historical guide. Only offline evaluation is authorized. The commands below predate the mandatory source scope, restricted provider and worker requirements.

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
| prepare | controller | Fresh clone into `~/.fusion/runs/<run-id>/repo`, new branch `fusion/<slug>-<id>`. An **empty** remote gets an empty `Initial commit` on `main` so a PR has a base. Your own checkout is never touched. Python projects get a per-run virtual environment (`<run-dir>/venv`), activated for every agent shell and for verification, so installs never touch the host interpreter (`--host-python` opts out). A read-only checkout of the base commit is placed at `<run-dir>/base` for differential checks. |
| inspect | controller | Deterministic file tree, manifests, README excerpt, detected test/install command. |
| plan | planner agent (read-only tools) | Returns a JSON plan: steps, files, `verifyCommand`, `installCommand` and numbered **acceptance criteria**. Two standard criteria (observable-result tests; maintainable, uncompressed code) are always appended. |
| implement | coder agent (read/write/edit/bash) | Must end with `STATUS: DONE`, `STATUS: CONFLICT: <line>` (see [Requirement conflicts](#requirement-conflicts-tradeoff_required)) or `STATUS: BLOCKED: <reason>`. A turn that ends without it gets up to two "keep going" nudges (premature-stop guard). |
| verify | controller | Runs the verification command **itself** — the coder's claims are not trusted. Failure output goes back to the coder (`--max-repairs`, default 3). If no command is known, test detection is re-run after coding. A planner-proposed or detected command that only sets an exit status (`true`, `exit 0`, `echo ok`) is dropped (`verify-rejected` event); an operator `--verify` is used as given. A run that exits 0 but reports zero tests collected or run (`collected 0 items`, `Ran 0 tests`, `No test files found`, …), with no nonzero count anywhere in the output (so `cargo test`'s empty doc-test pass or one test-less package in a monorepo does not count), is a **failed** verification, not a pass. The markers are a heuristic over common runners' wording; an unfamiliar runner's empty run is not recognized. When a [behavioral differential](#behavioral-differential) is configured, it runs after the tests pass and its counterexamples drive repairs the same way. |
| review | fresh reviewer agent per round (can be a different model) | Works in a **disposable copy** of the workspace with shell access and must probe runtime behavior itself (`--static-review` gives a read-only reviewer instead). A second disposable checkout of the base commit lets it diff-test behavior that must be preserved. It judges every acceptance criterion with evidence; an approval with any unmet or unassessed criterion is a contradictory, unusable verdict (see [Unusable reviewer verdicts](#unusable-reviewer-verdicts)). The prompt always lists every changed file (status, line counts, binary flag); the diff is partitioned by whole files up to 60k characters, and files left out (too large, or binary) are named: an approval must list each of them in `"inspected"`, or it is a malformed verdict. Later rounds see earlier findings and verify them first. Revisions ask for invariant-level fixes across every code path. Round limit `--max-review-rounds` (default 2), plus up to 2 grace rounds: one per round while the finding count strictly decreases, and one **redesign** round when it stalls (flat or growing), in which the coder gets every finding from every round and must redesign from the root cause. |
| commit | controller | One commit on the run branch. Generated artifacts (`__pycache__`, `node_modules`, …) are excluded via `.git/info/exclude`. |
| deliver | controller | Only with `--push`/`--pr`, and only if the last verification passed and the reviewer approved. Never force-pushes. After pushing, the remote branch must point at the delivered commit. A created or reused pull request is reported only if GitHub says its head is the delivered commit on this repository's run branch, its base is the run's base branch, and its draft state is the one requested (`--draft`); otherwise the run fails, naming the pull request URL for the operator to inspect. |

Reliability built into every agent turn: automatic continuation when output is truncated (`stopReason: length`, up to 3 times), a wall-clock deadline per turn, a tool-call cap per turn, Pi's own transient-error retry and budget-guarded context compaction, and provider-reported token/cost accounting per role.

## Options

```
--repo <spec>             Git URL, GitHub owner/repo, or local path
--task <text>             Assignment (or --task-file <path>)
--model <provider/model>  Model for all roles; --planner-model / --coder-model / --reviewer-model override per role
--thinking <level|auto>   off|minimal|low|medium|high|xhigh|max, or auto (adaptive: low → medium → high)
--thinking-ladder <l1,l2,..>  Adaptive reasoning with an explicit increasing ladder (not with a fixed --thinking level)
--verify <command>        Verification command that must exit 0 (default: planner choice, then detection)
--install <command>       Dependency install, re-run when manifests change
--branch / --base         Branch to create / base branch to clone and target
--max-repairs <n>         Verify→repair iterations (default 3)
--max-review-rounds <n>   Review rounds (default 2); --no-review skips review
--push | --pr [--draft]   Deliver verified+approved work
--runs-dir <dir>          Run state location (default ~/.fusion/runs or $FUSION_RUNS_DIR)
--resume <run-id|dir>     Continue an interrupted run at the step that stopped (see Interrupted runs)
--decision <json> | --decision-file <path>   With --resume: answer a pending requirement-conflict decision
--json                    Print final state as JSON
--max-duration-minutes <n> Wall-clock limit for the whole run
--max-cost-usd <usd>      Spending guard (requires --price-input and --price-output; see below)
--price-cached / --price-cache-write <usd>   Cached-input and cache-write prices per 1M tokens
--long-context-threshold <tokens> with --price-long-input / --price-long-output   Long-context price tier
--max-output-tokens <n>   Output cap written into every request
--budget-ledger <file> --budget-ceiling <usd>   Cumulative cap shared across runs
--static-review           Read-only reviewer (no probing in a disposable copy)
--differential <spec.json> Operator behavioral differential spec (authoritative over the planner's)
--no-differential         Ignore planner-authored differential specs (baseline for comparisons)
--no-browser-review       No browser for the reviewer on frontend changes (baseline for comparisons)
--host-python             Do not create a per-run Python virtual environment
--record-exchanges <file> Record provider request/response bodies for replay (see Recording provider exchanges)
```

Exit code: `0` success, `1` failed / blocked / unapproved, `2` usage error (including an invalid `--decision`), `3` paused for an operator decision (`tradeoff_required`).

## Adaptive reasoning (`--thinking auto`)

A fixed `--thinking <level>` uses one level for every role (the baseline for comparisons). `--thinking auto` (or `--thinking-ladder low,high`) starts cheap and climbs one rung per trigger, never back down:

- **review stall**: a review round with as many findings as the previous one;
- **persistent regression**: the same check (tests, or the behavioral differential) failing on two consecutive verifications in one repair loop;
- **conflict claim**: the coder's requirement-conflict claim is handed to the reviewer (once per claim, not each time the coder repeats it).

Only the coder escalates: the live session is switched in place (Pi's `setThinkingLevel`, clamped to what the model supports). The planner and the reviewer, which decides acceptance, always use the first rung, so a fixed run and an auto run are judged the same way. While an escalation is waiting for the review that judges the escalated work, further triggers are suppressed (recorded in `state.json` and as `reasoning-escalation-suppressed` events), so every escalation is judged on its own. An escalation that does not change the coder's effective level (the model clamps it, or the runtime cannot switch) is recorded as a no-op: it still moves up the ladder, but it does not suppress later triggers and is not counted as an escalation. An escalation's outcome is the final result of that review (`tradeoff_required` when the review pauses the run); escalations still pending when an operator decision restarts the review sequence are closed as `operator-decision`. The rung persists across an operator decision and a resume.

`report.md` gets a "Reasoning effort" section listing each escalation: trigger, levels, the review cycle, the run cost at that moment, the verdict of the first review of work done at the new level, and whether a conflict claim was confirmed. Usage is broken down per role and effective level. The amount spent after the first escalation is only an upper bound on its incremental cost, because it includes work the first rung would also have done. Estimate the incremental cost from paired fixed and auto runs, or from per-call cost by role and level.

A resumed run keeps the policy it started with. `--thinking` or `--thinking-ladder` flags on resume that disagree with it are reported (`reasoning-options-ignored`) and not applied. A run started before adaptive reasoning existed adopts the resume flags, and its per-level usage covers only turns after the resume. `--thinking` accepts `auto` or a level (case-insensitive); a fixed level combined with `--thinking-ladder` is a usage error.

## Repository map

Before planning, `fn run` builds a ranked map of the repository and gives it to the planner and the coder, next to the file overview. The map lists the definitions most relevant to the assignment, each with the enclosing class line. Its default budget is 1024 tokens, set with `--repo-map-tokens`. The map is kept in `repo-map.txt`, and `report.md` has a "Repository map" section with its size and build time. `--no-repo-map` (or `--repo-map-tokens 0`) is the baseline: the prompts are then exactly the pre-map prompts.

The ranking is a TypeScript port of [Aider](https://github.com/Aider-AI/aider)'s `repomap.py` (Apache-2.0; attribution in `packages/engine/src/autonomous-run/repomap.ts`):
- Every file is a node. For each identifier that is both defined and referenced, there is an edge from referencing file to defining file. Its weight is sqrt(reference count) times Aider's identifier weights.
- A personalized PageRank (as in networkx) is biased toward files and identifiers the assignment mentions.
- Rank is distributed to (file, definition) pairs. The entries are fitted to the budget with Aider's binary search.

Tags come from parsers Fusion already ships, instead of new tree-sitter grammars:
- the TypeScript compiler for JS/TS;
- Python's `ast` module for Python.

Other languages contribute file names only.

Two deviations from Aider apply by default, and both were measured:
- English stop-words are not counted as identifiers mentioned by the assignment.
- Files that define a mentioned identifier get teleport bias. Aider takes this focus from the files in its chat, and `fn run` has none at planning time.

Other differences from Aider, which change neither the faithful ranking's quality nor its intent:
- Files such as README, manifests and CI configuration are listed first, by name. This uses a short subset of Aider's `special.py`, without `.env` or credential files.
- An identifier defined in more than 50 files (`__init__`, `get`, `render`) adds no reference edges; its definitions are ranked as unreferenced. Otherwise one such name adds an edge per referencer per definer. This bounds the worst identifiers; identifiers with 6–50 definers still add edges per definer, as in Aider.
- TS/JS references are call, `new`, type and `extends`/`implements` names, not every identifier. `module.exports = function name() {}` defines `name`, not `exports`.
- A Python module-level assignment of any case is shown as `name = …`, so its value (`api_key = "..."`) never reaches a prompt or `repo-map.txt`. In other languages, ALL-CAPS constant lines are redacted the same way.
- Files over 400 KB, `.min.js` and `.d.ts` files are not parsed. A file the parsers cannot handle loses only its own definitions.

The map is repository content. The prompt says so, and a `</repo_map>` in the repository cannot close the map's tag.

Offline relevance benchmark (no inference, 61 tasks):
- **Tasks:** 15 recent fix commits each from click, httpx, attrs and axios, plus the parse assignment.
- **Assignment text:** the commit message with conventional-commit scopes and issue references removed. The GitHub issue text was not reachable from the benchmark environment.
- **Gold:** the non-test source files each fix changed.

| | file overview only | Aider ranking | Fusion ranking (default) |
|---|---|---|---|
| gold file ranked first | – | 3 / 61 | 8 / 61 |
| gold file in the top 3 | – | 11 / 61 | 18 / 61 |
| median rank of the first gold file | 103 (alphabetical) | 10 | 7 |
| gold files listed (overview) or shown with definitions (map) | 69% (names only) | 63% | 63% |
| gold files in the top 10 | – | 44% | 49% |
| prompt tokens (median) | 2,767 | +1,033 | +1,002 |
| map build time (median) | – | 0.24 s | 0.22 s |

The map is additive to the overview. Its gain is largest where the overview's 400-file walk never reaches the code: axios's `lib/` is 0% listed in the overview and 29% shown in the map. Axios stays weak: its functions are mostly anonymous default exports, which contribute no definitions, and its median first-gold rank is 78 of about 200 files. Whether the map improves task completion is measured in live paired runs (see the benchmark notes).

## Context compaction

Long coder sessions can outgrow the model's context window. Fusion keeps the Pi runtime's own compaction instead of adding a second condensing framework, and makes it safe and auditable:

- **When it runs.** Pi compacts when the last response's context use exceeds `contextWindow − 16384` tokens. It keeps the most recent ~20k tokens verbatim and replaces older turns with a structured summary written by the same model. If a single turn is longer than that window, the turn's earlier half is summarized as a "split turn".
- **It stays under the spending guard.** Pi sends summary requests outside the per-request hook that the guard uses for normal turns. Fusion wraps the runtime's stream function so that each summary request is:
  - capped at `--max-output-tokens`;
  - reserved before it is sent;
  - settled exactly once from its reported usage.

  A summary that does not fit the remaining budget is refused before transport, and the compaction is recorded as failed. Before this change, compaction was simply turned off under a guard. If the runtime ever stops exposing the stream function, Fusion turns compaction off again rather than letting summaries go unaccounted.
- **It is visible.** Each compaction is written to `events.jsonl` with its reason and the token count before and after; a failure is written with the error. Counts per role are kept in `state.json` (`compactions`, `compactionFailures`), and `report.md` gets the line `Context compactions: coder N (M failed)`.
- **It re-anchors the coder.** A summary can paraphrase or drop requirements. After a coder compaction, the next coder prompt is prefixed with the original assignment and the acceptance criteria, verbatim. This is the idea behind OpenHands' `LLMSummarizingCondenser` `keep_first` setting (MIT): it pins the first events, here the task, so they are never summarized away.
- **Cache warming is off.** The runtime can send background "warm" requests to keep a provider cache alive. They are guarded but never settled with a response, so they would hold budget for no work. Fusion disables them whenever a spending guard is set.

Sources inspected: OpenHands `openhands-sdk/openhands/sdk/context/condenser/` (MIT) and LangGraph's checkpointer (MIT). No code was copied from either. Their ideas were adopted into the existing Pi session and `state.json` machinery rather than adding either framework.

Limitations:
- Without a spending guard, summary requests are not wrapped, so their tokens and cost are missing from the per-role usage table in `report.md`.
- A budget refusal's message contains dollar amounts; Pi's retry classifier can mistake digits such as `500` in them for an HTTP status and retry the refused request a few times. No request is sent and no money is spent, but the refusal count rises. This affects normal turns as well and predates compaction.
- Re-anchoring applies to the coder only. The planner and reviewer sessions are short and start fresh each round.
- Resuming an interrupted run replays the interrupted coder instruction in a fresh session (see [Interrupted runs](#interrupted-runs-and---resume)); it does not restore a compacted conversation.
- Pi's overflow-recovery compaction, which runs after a context-length error, uses the same guarded path, but the offline end-to-end test covers only threshold compaction.

## Interrupted runs and `--resume`

A run can stop part-way: the process is killed or crashes, the machine restarts, the time or spending limit is reached, or the provider keeps failing. `fn run --resume <run-id|dir>` continues it from what it saved. It does not start over.

**What is saved, and when.** `state.json` is written before each step starts and after each step ends. It holds:
- the assignment, the plan and its acceptance criteria;
- completed phases, every verification record and review round;
- the thinking-level policy and its escalations;
- the position inside the implement–verify–review loop (`cursor`).

The coder instruction being executed is stored verbatim. The spending guard writes `budget.json` on every reservation, settlement and refusal, independently of the optional shared ledger, so the record of spend never lags behind an interrupted turn.

**What a resume does.** Completed phases are never run again. Planning, a passed verification and recorded reviews are reused as recorded. Only the interrupted step runs again:

| Interrupted during | On resume |
|---|---|
| planning | Planning is redone. No acceptance criteria are in force until planning completes, and no code has been written. |
| a coder turn (including a context compaction inside it) | The stored instruction is replayed in a fresh coder session. The replay includes the assignment and criteria verbatim and tells the coder that the files on disk keep the interrupted turn's work. |
| verification, or a repair turn | Verification runs again from scratch. Repair turns already used still count toward `--max-repairs`. |
| review | Verification runs again, then a fresh independent reviewer reviews the same round, with the earlier rounds' findings. A partial review is never reused. |
| commit | A commit already made before the interruption is adopted, not repeated. |
| delivery | The approved commit is pushed (and the pull request opened). If the push was already recorded, the run branch is first re-read from the remote; if it no longer points at the delivered commit (moved or deleted), the run fails and nothing is pushed or opened. An open pull request whose head is the delivered commit is reused. |

**Gates are not weakened:**
- Review round numbers, limits, grace and redesign rounds are derived from the recorded reviews, so an interruption never grants extra rounds.
- The approving review (or, with review disabled, the passing verification) records a fingerprint of the change. Commit and delivery refuse a workspace that no longer matches it, as a terminal failure. Delivery also refuses a branch head other than the run's commit, and never pushes a run without a recorded approval.
- Commit and push never use the coder's workspace git state. The commit is built in a controller-owned clone (`delivery/` in the run directory) of the repository URL recorded when the run started, at the recorded base commit and on the run branch: the approved binary patch is applied, committed with hooks disabled, and must reproduce the approval fingerprint. The push names that exact commit and branch, and the remote branch head is read back and must equal it. Every git command on the delivery clone (fetch, patch apply, commit, push, read-back) runs through a private git dir that shares only its object store: the clone's own `.git/config` is never read, so a `remote.*.receivepack`, `url.*.insteadOf`, `core.hooksPath`, `core.fsmonitor`, `credential.helper` or identity planted there is ignored; your global/system git config (credential helper, identity) still applies. A coder that switched branches, repointed `origin`, added `insteadOf` rewrites, a `credential.helper`, hooks or its own commits cannot change what is delivered or where. The workspace branch is then pointed at the delivered commit for local inspection.
- Every controller git command disables hooks and fsmonitor. The controller never reads a working tree through the workspace's own `.git` (which model-driven commands can write): review diffs, fingerprints, changed-file lists, trade-off candidate commits and base-checkout checks use a fresh private git dir with its own index, no repository/global/system config, attributes taken from the base commit only, and fixed excludes. Coder-defined clean/smudge filters, eol conversion, working-tree-encoding, built-in diff attributes (`-diff`, `binary`), skip-worktree flags and exclude files therefore neither run in the controller nor change what the reviewer sees. Paths are read with NUL separators, so names containing a TAB stay whole. Base snapshots are plain checkouts with no `.git`. This hardens delivery; it is not an isolation boundary (see [Safety](#safety)).
- **Repositories that use git filters (Git LFS) are refused.** The private git dir has no filter drivers, so it would review and deliver the smudged file contents in place of the pointers the repository stores. A base commit whose `.gitattributes` (at any depth) assigns `filter=` fails before planning with `refusing to run: <file> assigns git filter drivers`, and no model is called.
- The approval fingerprint is taken from the tree the reviewer was shown, before the review diff is rendered. If the workspace changes while the diff is prepared or while the reviewer works (for example by a process a command left running), the run fails with `refusing to approve: the workspace changed while review round N was in progress` instead of approving a tree nobody reviewed.
- A run whose review finished without an approval stays `unapproved` on resume, even if a later failure (for example a full disk during the commit) replaced its outcome. Resuming it only finishes the local commit.

- A resume runs on the models the run started with. A `--model`/`--planner-model`/`--coder-model`/`--reviewer-model` flag overrides only its own role; every other role keeps its stored model, and the spending policy checks exactly the models the sessions will use. A resume without model flags therefore cannot fall back to the configured default provider. An override is recorded in `state.json`, so the report, `provenance.json` and later resumes name the model that actually ran.
- Delivery requested at the start is kept: a run started with `--push` or `--pr` pushes (or opens the PR) on resume without repeating the flag. A resume may add `--push`/`--pr`, but cannot drop them; start a new run to deliver differently. `--draft` is recorded only together with `--pr`. State files written before 2026-12-21 did not record delivery and use the resume's flags.
- A run that cannot resume (for example one that already succeeded) and an invalid or unexpected `--decision` are refused with the reason before any model or budget check. `"choice":"reject"` runs no model, so it needs no budget.

**Spending across resumes:**
- `--max-cost-usd` covers the whole run, so earlier attempts' spend counts against it.
- A request the interrupted process had in flight may still be billed. Its reservation is closed at its full worst-case amount and is never settled again. Reservation ids continue after the earlier ones.
- `report.md` lists each resume, and the number and amount of reservations closed this way. The per-role usage table counts completed turns only.

**Which runs may resume:**
- *Resumable:* runs that stopped without an outcome (crash or kill), `timed_out`, `budget_exhausted` (raise `--max-cost-usd` or the ledger ceiling first), and failures classified as recoverable. Recoverable failures are provider errors that outlasted the runtime's retries, planner request failures, a differential infrastructure error, and unexpected exceptions such as git or network errors. An `unapproved` run stopped before its local commit may also resume, only to finish that commit.
- *Terminal, refused before anything is saved:*
  - `success`;
  - `unapproved` once committed (resuming would grant extra review rounds);
  - `blocked`;
  - a provider policy refusal (see below);
  - terminal failures: repairs exhausted, no changes, a modified differential base, a workspace changed after approval, or a missing workspace. State files from before this change carry no classification, so their failures are treated as terminal.
- *Resume hint:* after a resumable failure the CLI prints the command to continue it, with `--runs-dir` when the run is not under the default runs root. A resume inherits the run's models and delivery intent, but never its spending ceiling, prices, budget ledger or time limit, so for a paid run the hint shows `--max-cost-usd`/`--price-input`/`--price-output` as placeholders to fill in, and for a timed-out run it notes that `--max-duration-minutes` must be given again. Without a ceiling a paid resume exits 2 with the policy message.
- *Operator decision first:* `tradeoff_required` resumes only with `--decision` (see below). Because `--max-cost-usd` covers the whole run, raise it on the decision resume if the earlier attempts used most of it.

**Every run records its provenance.**
Before any model call, each start or resume appends one attempt to `<runDir>/provenance.json` (schema version 1). An attempt records:
- the Fusion engine and CLI: versions, the CLI entry and Node executable actually running, the engine source file actually executing, the commit, `packages/` tree hash and dirty state it was built from, and where `@fusion/engine` and `@fusion/core` resolve;
- the checkout: root, whether it is a linked worktree, shared git directory, HEAD, branch and dirty state;
- the `pnpm-lock.yaml` sha256, Node version, platform, declared and invoking package manager, and the installed Pi package versions;
- models, the reasoning policy the run actually applies (a resumed run keeps its original one), pricing and the cost cap;
- the target repository (credentials stripped from URLs), base branch, starting commit, candidate commit and branch;
- the sha256 of the task, the run ID and `--parent-run-id`;
- sha256 fingerprints of the effective configuration and of the verify and install commands; an operator differential spec is recorded only as a hash.

No environment variable values or credentials are recorded; repository URLs lose their userinfo, query string and fragment. A resume or decision resume appends a new attempt; an unreadable manifest is kept aside as `provenance.json.corrupt-<time>`. The report shows the engine revision and the manifest path.

The CLI build stamps the bundled engine with the source path, version, commit and dirty state it was really built from; at runtime a bundle cannot see this itself. A source run (tsx or vitest) records the engine module's own path.

**Runs refuse the wrong implementation.**
Three layers enforce this:
- **Build:** the CLI build fails when it would bundle source files (outside `node_modules`) from another checkout. The error names the local file through which the foreign tree is entered.
- **CLI preflight:** when `fn run` runs from a Fusion source checkout (`<root>/packages/cli`), the engine that is executing and the `@fusion/engine` and `@fusion/core` links in `packages/cli/node_modules` must belong to that checkout or worktree. A bundle whose `packages/` tree differs from HEAD is refused as stale (run `pnpm build`). Commits outside `packages/` do not count as stale, and uncommitted edits are recorded as `-dirty`, not refused. On either problem the command prints the paths and exits with code 2 before creating a run.
- **Engine:** the engine repeats both checks when a run starts and fails before any paid inference. That failure is recoverable: after relinking or rebuilding, `--resume` continues.

An installed CLI (for example `node_modules/@runfusion/fusion` inside your own project) is not a Fusion source checkout: its stamp is recorded and nothing is checked.

This guards against the failure observed on 2026-12-21: a worktree's `@fusion/engine` link pointed into another checkout, so commands silently exercised the wrong engine. While this change was being built, the build guard found a second instance: `plugin-sdk` and dashboard plugin links in the same worktree pulled about 620 `@fusion/core` and plugin source files from another checkout into the CLI bundle.

**Commits carry run trailers.**
The final commit's last paragraph holds git trailers, readable with `git log -1 --format='%(trailers)'`. Use this rather than `git interpret-trailers --parse`, which stops at a `---` line in the assignment text.
- `Fusion-Run-ID`;
- `Fusion-Parent-Run-ID` (when given);
- `Fusion-Task-SHA256`;
- `Fusion-Engine-Version`;
- `Fusion-Engine-Commit`;
- `Fusion-Config-SHA256`;
- `Fusion-Authored-By: fn-run`.

The commit author stays whatever the host's git config says; the trailers, not the author identity, attribute the commit to Fusion.

Limitations:
- Dependency fingerprints are the lockfile hash and the Pi package versions, not a hash of every installed file. A `node_modules` tree copied from another checkout can still hold third-party packages from that checkout's store.
- At runtime only the `@fusion/engine` and `@fusion/core` links in `packages/cli/node_modules` are checked. Other workspace sources are checked by the build guard, which a hand-built bundle can bypass.
- Trade-off candidate commits ("not approved; not pushed") carry the run marker but no trailers.

**Provider failures are classified.**
A run that ends on a provider error records `failureClass` and `failureEvidence` in `state.json` and in the report.

The classes are:
- `policy_refusal`;
- `auth`;
- `rate_limit`;
- `network` (transient: connection failures, timeouts, 408, 5xx, overloaded);
- `malformed_response` (unparseable or structurally invalid provider output);
- `context_exhaustion`;
- `budget`;
- `unknown`.

Structured evidence decides the class before wording does. `failureEvidence.basis` names the signal that decided it:
1. `stop_reason`: the provider's raw stop reason, which Pi keeps as `rawStopReason` (for example `content_filter`, `refusal`, `SAFETY`, `guardrail_intervened`);
2. `error_code` or `http_status`: the error body's `code` or `type`, and the HTTP status, from Pi's error rendering (`<status>: <JSON body>`, `<prefix> (<status>): <body>`, or the SDK's own message such as the OpenAI SDK's `<status> <text>` and @google/genai's `got status: <status>` or raw JSON with a numeric `code` and a `status` name like `RESOURCE_EXHAUSTED`); generic policy wording next to transport-failure wording (`ECONNRESET`, `timed out`, `please retry`) is not refusal evidence;
3. `message_text`: wording;
4. `runtime_guard`: Fusion's own refusal guard (see below).

Explicit policy evidence wins over every other signal: a refusal stop reason, a policy error code, or wording that only a refusal uses ("flagged as potentially violating", "input was flagged for", "requires moderation"). A refusal delivered with a 5xx status, or worded "please retry your request", is still a refusal.

Generic policy words ("usage policy", "content policy", "safety system") also appear in transient errors, such as a rate-limit message that points to a usage policy, or a gateway timeout in an upstream safety system. They count as a refusal only when nothing structured says the failure is transient: no non-policy error code, and no HTTP 408, 429 or 5xx status. A refusal latch on a transient error would otherwise suppress a legitimate retry. The trade-off: a provider that refuses with a 5xx status and only generic wording is treated as transient, so it gets the session's ordinary retries (at most 4 requests) before the run stops with a recoverable failure.

A **policy refusal** is terminal:
- the event log records `provider-refusal`;
- `--resume` is refused;
- Fusion never retries, rephrases or reroutes the request to another provider;
- the operator reviews the assignment and starts a new run.

Missing or invalid credentials (`auth`) stay resumable once the credential is configured. Rate-limit, network, malformed-response and unknown failures stay resumable.

**Refusals are stopped at the runtime boundary.**
Pi retries failed requests at three layers. None of them recognizes a policy refusal:
1. transport retries (`retry.provider.maxRetries` in the Pi settings) retry by HTTP status alone;
2. session auto-retry matches status digits and retry wording anywhere in the error text;
3. compaction and summary calls retry with the same predicate.

Before this guard, a 503 response carrying an OpenAI usage-policy refusal cost 4 provider requests in `fn run`'s session configuration (session auto-retry 3; transport retries unset). With transport retries also configured it cost 12 (3 transport attempts × 4 session attempts).

Each `fn run` session is now guarded:
- Transport retries are pinned off. They are unset in `fn run` today, so this is defence in depth. The session layer still retries transient failures and rate limits, and each of its attempts passes the spending guard. Transport retries would bypass the spending guard, because it runs once per request.
- Pi's retry decision is vetoed for policy refusals. `failureEvidence.retriesSuppressed` counts the vetoes.
- After a refusal, every later request that goes through Pi's stream function (turns, compaction and branch summaries) is refused before transport, with the error "fn run blocked this provider request: the session already received a provider policy refusal". `failureEvidence.requestsBlocked` counts them. Blocked requests are not counted as model calls.
- Pi's prompt-cache warmer, which replays the conversation outside the stream function, is turned off when the guard latches.
- A refusal latched during a turn decides that turn's outcome, even if the turn ended differently. Examples: a refused compaction summary followed by a context-overflow error, a refusal arriving as the turn deadline aborts, or a refused compaction after a successful response. Otherwise `--resume` would re-send the refused content from a fresh session.
- A Pi runtime that has retry machinery but no retry decision the guard can veto is refused, rather than run unguarded.

The offline tests drive a real Pi session against a local provider that counts HTTP requests, with all three retry layers enabled (transport retries switched on in the test). A terminal refusal costs exactly one request. Transient failures and rate limits are still retried and recover.

A state file written before this classification existed is checked by its failure text, so an older refused run cannot be resumed either.

Limitations:
- A refusal reported only as free text, with no refusal stop reason, error code or recognized wording, is classified `unknown`. It stays resumable and is reported for operator review; Fusion does not guess.
- The guard relies on Pi's internal `AgentSession._isRetryableError` method and on `agent.streamFunction` (Pi 1.1.0). If a future Pi version removes the method but keeps auto-retry, sessions are refused instead of running unguarded. A request-level refusal hook upstream in Pi would remove this dependency.
- Runtimes other than Pi (CLI runtimes) are not covered by the retry veto. Their own retry behavior is unchanged.
- `budget` appears only for spending refusals during a model turn.

For Pi sessions, the refusal guard described above stops the runtime's own retries for policy refusals. Runtimes other than Pi keep their own retry behavior, so a refusal message that also contains a transport token such as `503` could still be retried there before Fusion classifies it.

**Not recovered:**
- The interrupted coder session's conversation is not restored. The replay relies on the files on disk and the restated instruction.
- A coder conflict claim made in the interrupted attempt is lost; the coder can raise it again.
- A persistent-regression escalation counts only verification failures since the resume.

The design follows LangGraph's checkpointer (MIT; idea only, no code): state is checkpointed before each step, and a resume re-executes only the interrupted step.

The offline crash tests (`autonomous-run-recovery.e2e.slow.test.ts`) kill the run with SIGKILL at each point in the table and resume it in a new process.

## Browser-enabled review (frontend changes)

When the assignment changes a web frontend, the planner declares how to serve it: `"frontend": {"start": "<command serving on {port}>", "url": "http://127.0.0.1:{port}/<page>", "criteria": [<frontend criterion ids>]}`. The URL must be on `127.0.0.1` or `localhost` and contain `:{port}`. The controller then adds a standard criterion: the changed pages load without console or uncaught page errors, stay usable at a 375px viewport without horizontal scrolling, and handle errors visibly. In every probe review round:

1. The app and the browser run in two separate sandboxes, each with its own PID, mount and network namespace, its own `/tmp` and its own limited cgroup.
   - The app sandbox runs the planner's start command from a snapshot of the reviewer's disposable copy, mounted read-only and taken at the start of the round. The snapshot leaves out the reviewer's request inbox.
   - The browser sandbox runs agent-browser and the Chromium it drives. Only this sandbox can write the screenshot directories.
   - The only connection between them is the controller's app forward: a loopback port in the browser sandbox, relayed through a socket in a controller-owned directory to the app's port. Connections can only start from the browser side, and the app side of the socket leads only to the app itself.
   - The app cannot reach Chromium's DevTools port, the agent-browser daemon, the browser's configuration, its processes, the reviewer's requests or the evidence directories. Neither sandbox reaches the host or anything beyond it. The run directory is hidden from both.
   - The processes and cgroups of both sandboxes are removed after every round and after an early failure. If the forward, either sandbox or its cleanup fails, the frontend criteria are unmet, and a round whose cleanup cannot be confirmed fails the run.
2. The controller runs a smoke pass with [agent-browser](https://github.com/vercel-labs/agent-browser) (Apache-2.0, already a Fusion dependency) driving Chromium. It loads the page, takes desktop and 375px screenshots, and collects console errors, uncaught page errors and horizontal overflow at 375px. A check that fails or returns unreadable output is recorded as incomplete, not as a pass. If the page URL changes during the pass (for example, the page navigates itself to another page), the pass is incomplete.
3. The reviewer gets an `agent-browser` command that forwards each call to the controller through request files in the review copy. The controller validates the call, runs it in the reviewer's browser session inside the sandboxed session, and records it.
   - The reviewer can open pages, take accessibility snapshots, click, fill, press keys and select options, resize the viewport, read console output and errors, evaluate JavaScript, and take screenshots, which it can look at with its read tool.
   - Only those documented commands and their flags are accepted.
   - agent-browser runs from a controller-owned directory with an empty pinned config, so an `agent-browser.json` in the repository or in the operator's home cannot redirect it.
   - Screenshots can only be saved in the review copy's `screenshots/` directory.
   - For each frontend criterion, the reviewer cites the browser commands it ran.
4. If a frontend criterion is judged met without verified evidence, the same reviewer session is asked once to exercise it or mark it unmet. Only those criteria are taken from the reply; the rest of the verdict, including any conflict assessment, is kept.
5. The controller then enforces the evidence:
   - A frontend criterion judged met becomes unmet unless its cited commands are in the controller's record with exit 0 after the reviewer opened the app, and include, in order:
     - for a planner frontend criterion, an interaction (click, fill, press, ...) followed by an observation of the result (get, snapshot, screenshot, eval, ...);
     - for the standard criterion, a phone-width `set viewport` (width 480 or less) followed by an observation.
   - Page errors, console errors, phone-width overflow or checks that stay incomplete after one retry, found by the smoke pass, make the standard criterion unmet. Requests blocked by the localhost-only allowlist (CDNs, web fonts) are reported, not counted as console errors. Waiting for network idle is best-effort.
   - An app that does not start or load makes every frontend criterion unmet.
   - In a resumed run that switched to `--static-review`, frontend criteria cannot be judged met.

Screenshots and the command record are kept in `<run-dir>/review-<round>/browser/`. Only screenshots that a successful command in the controller's record names are kept; other files in the screenshot directory are ignored. Each attempt starts with an empty directory, so a resumed round never reuses evidence from an earlier attempt. `report.md` gets a "Browser review" section.

**Browser traffic suppression (not a security boundary).** Review Chromium starts on `about:blank` with background networking, component updates, sync and default apps disabled. On Linux and macOS each round runs it through a small launcher script that adds the features Chromium needs disabled to stop its network-time query and Google preconnects, and points the component updater and push service at a closed local port. This is best-effort suppression through Chromium launch arguments. It depends on agent-browser passing them through and on Chromium honouring them; it does not cover direct UDP (STUN, mDNS); and on Windows the launcher is not used. Do not rely on it to contain an untrusted page. Chromium runs with `--no-sandbox`, because its own sandbox cannot start under the worker policy; neither its flags nor its profile settings are a boundary. The OS sandbox around the whole session is the boundary.

Chromium is located from `AGENT_BROWSER_EXECUTABLE_PATH`, `PLAYWRIGHT_BROWSERS_PATH`, `/opt/pw-browsers` or `~/.cache/ms-playwright`. This discovery order is adapted from OpenHands' browser tool (MIT). `FUSION_AGENT_BROWSER` overrides the agent-browser binary.

Browser review is turned off, and the run records why, in these cases:
- `--static-review`, which cannot drive a browser;
- `--no-browser-review`, the baseline. It has no frontend criterion, and its planner prompt is the same as before this feature.

A frontend plan with browser review on fails at planning, recoverably and before any coder turn, when there is no verified OS sandbox, agent-browser or Chromium. Browser review never falls back to the host; rerun with `--no-browser-review` to review by reading code.

`--no-browser-review` on a resumed run is ignored with a `browser-review-options-ignored` event.

Limitations:
- Evidence integrity is best-effort against a reviewer that has a shell. The record contains only commands the controller executed, so it cannot be forged through the wrapper. A reviewer could still run agent-browser directly; those commands are not recorded and do not count. The rule proves that the reviewer interacted and then observed, not that it observed the right thing.
- Page errors caused by blocked third-party scripts (a CDN library that never loads) still count against the standard criterion.
- If the planner's start command is wrong, every frontend criterion fails, and the coder is asked to fix it.
- Console errors are enforced as they are found. Errors that the existing app already produced are not separated out.
- Separating the app from the browser protects the evidence channel, not frontend correctness. The app still controls everything it renders: page JavaScript can show different content to the browser than a user would see, and can change the page during the review. Browser observations are advisory. Every planner criterion, frontend criteria included, still needs the operator's behavioral checks (`observeBehavior`), which the controller runs itself. Finite checks cannot prove an app correct.
- Text in the page reaches the reviewer unchanged, including text that tries to instruct it (prompt injection, assessment finding F4). The controller does not detect evidence that contradicts itself, such as a reviewer citing an observation that its own record contradicts (finding F5).
- The two-sandbox layout has been validated with the `unshare` backend and cgroup v1 only, on a host without IPv6. It has not been validated with bubblewrap.
- The sandbox runs `/usr/bin/python3` for its session relay, so that path must resolve to a system interpreter inside the sandbox.

## Evidence-backed review findings (`review_escalated`)

The reviewer reports problems as structured **findings**, each with a controller-assigned id (`R<round>-F<n>`), severity (`critical`, `major`, or advisory `minor`), affected acceptance criteria, file and line, expected versus actual behavior, independently checkable evidence and acceptance criteria for the fix. Every criterion judged unmet needs a blocking finding that names it.

- **Reproducible** findings carry a shell command that exits non-zero while the defect exists. The controller runs it itself, in a fresh disposable copy of the candidate (never the workspace, never the reviewer's probe copy), with a 60 s timeout, a capped output and the run's Python environment, at most 8 per round. Exit ≠ 0 → `confirmed`; exit 0 → `not_reproduced` (refuted, recorded as a false positive, not acted on); timeout → `unverified`, which still counts (fail closed); exit 126/127 (command not found or not executable) → `unverified` and the reviewer is asked to correct it. A probe that cannot show anything about the candidate is `unverified` too — never a confirmation, never a refutation: a command made only of exit-status/printing steps (`false`, `exit 1`, `echo FAIL; exit 1`, `true`) or one naming no file or top-level module of the repository (and no test runner) is not run at all; a failure explained by the probe itself (a command not found, a missing script, a syntax error or a non-repository import raised by the probe's own inline code) is recorded as "not evidence". The same errors raised from repository code still confirm. A blocking finding whose probe is not evidence gets the reviewer's one re-check turn, like an incomplete finding; if it stands it still counts (fail closed, labelled unvalidated). "Command not found" means a shell's own message (`sh: 1: x: not found`, `bash: line 1: x: command not found`, `zsh: command not found: x`); the application's own "not found" messages are genuine failures. These are text heuristics that reject the observed classes of meaningless probes; they do not prove a probe is relevant, and a probe can still be meaningless in ways they do not recognize. These commands run in an OS sandbox where one is available (see [Safety](#safety)). Under `--static-review` reviewer commands are never executed; their findings stay `unverified`.
- **Judgment** findings (architecture, security, maintainability) need evidence but no command. They go to the coder like confirmed findings unless the reviewer sets `"escalate": true`, which hands the question to the operator.
- A malformed blocking finding still counts, labelled as not validated, and an unmet criterion with no finding counts as an unexplained reviewer judgment: incomplete reporting never weakens a rejection.
- When a finding is refuted or incomplete, an unmet criterion has no finding, or the reviewer rejects with only free-text issues, the same reviewer gets **one** re-check turn with the controller's observations (command, exit code, output) and answers with its final verdict. Re-check findings are numbered `R<round>r-F<n>`.
- The coder receives only the grounds, each with the controller's observed output and the acceptance criteria. An approval that lists a confirmed blocking finding becomes a revision.
- An escalated judgment finding always ends the run for the operator, even beside other grounds (fixing those cannot settle it), unless a confirmed requirement conflict explains every unmet criterion, in which case the run pauses as `tradeoff_required`. A rejection left with no substantiated grounds ends the run as **`review_escalated`** (exit 1): the change is committed locally and never pushed, and the report lists every finding with its validation and any free-text issues. The controller never turns a rejection into an approval, and the run is not resumable beyond finishing the local commit.
- A browser-evidence downgrade or a failing differential is a controller-observed ground: it overrides an unsubstantiated-rejection escalation (the coder gets the ground) but not a judgment escalation.

Reviewer commands are **untrusted input**. On Linux with a working sandbox backend each one runs in an OS sandbox (see [Reviewer reproductions: OS sandbox](#reviewer-reproductions-os-sandbox)); without one it is not run and stays `unverified`. The unsandboxed escape hatch was removed. Verdicts without a `findings` field (older reviewers) keep the previous free-text behavior, labelled unstructured in the report.

## Unusable reviewer verdicts

A reviewer answer is not a usable verdict when it approves while listing issues, approves with a criterion unmet or not assessed, approves while reporting a blocking (critical or major) finding, approves without confirming in `"inspected"` every file left out of its diff, contains several verdict blocks that disagree, reports a criterion both met and unmet (merged as unmet), has a missing or unknown `verdict`, or contains no JSON at all. Such an answer is never an approval and is never forwarded to the coder as issues. If it contains JSON, the same reviewer session is asked once to restate its verdict consistently, without changing its assessment; a second unusable answer ends the run as **`review_escalated`**. An answer without any JSON may be a refusal, so it is escalated at once and never re-requested.

## Stagnation detection (`stalled`)

Repair and review loops stop early, with a diagnostic, when they stop making measurable progress instead of using every remaining repair and review round:

| Kind | Loop | Detected when |
|---|---|---|
| `unchanged_patch` | repair, review | a revision turn leaves the full binary diff against the base identical (SHA-256) while the reviewer still rejects; in the repair loop the failure signature must also be unchanged (an install, build or codegen changes no tracked file but can move the failure on) |
| `oscillating_patch` | repair, review | the diff returns to one an earlier attempt or round already had (repair loop: with the same failure) |
| `repeated_test_failure` | repair | three consecutive failing verifications with the same normalized failure signature despite different patches. Timestamps, addresses, temp paths and pids are ignored everywhere and durations outside assertion lines; numbers on assertion lines (`expected`/`actual`/`received`/`got`/`assert`, `==`, `<=`, ...) are measured values and stay in the signature |
| `no_progress` | repair | the same check (same failure with its measured numbers masked) failed three times with changed values, and the latest repair did not improve on the earlier ones: when a line names an expected and an actual value, their distance must reach a new minimum; otherwise every move must go the same way (an oscillation is not progress). Without a named target a steadily worsening value cannot be told from an improving one, and the loop is bounded by `--max-repairs` |
| `repeated_findings` | review | the same substantiated finding in three consecutive rounds: a reproduction counts only when the controller confirmed it, keyed by command, file and its normalized output; a judgment by file and summary |
| `no_progress` | review | open problems (unmet criteria plus substantiated findings, or free-text issues) do not decrease across three consecutive rejecting rounds |

A stall ends the run as **`stalled`** (exit 1), and `stalled.kind`, the loop and the evidence appear in the report. A review-loop stall commits locally and never pushes; a repair-loop stall commits nothing. A stalled run is not resumable (beyond finishing the local commit of a review stall), because resuming would repeat the same loop. Detection never approves, retries or changes a verdict. Repair attempts are saved with the loop cursor, so detection continues across `--resume`.

Stagnation complements the existing interventions instead of preempting them: a round that judged a conflict claim is never a stall (the coder has not yet seen the refutation), and `repeated_findings` / `no_progress` fire only after the one redesign round has been tried and while the review is not converging by the grace rule. Limitation: differential reports embed generated inputs, so `repeated_test_failure` rarely fires for the differential; such loops are still bounded by `--max-repairs`.

### Final verification on a clean checkout

Files ignored by the repository's `.gitignore` are never fingerprinted, reviewed or delivered, so a workspace verification can pass only because of one (a fixture the coder wrote into an ignored path, or `node_modules` it populated by hand). Before an approved change with a passing verification is committed, the verify command runs again on a clean checkout of exactly the delivery commit (base commit plus the approved patch, no ignored or untracked files), written from the controller-owned delivery clone to `<run-dir>/clean-verify`. Generated dependency directories are not copied: the run's install command, if any, is re-run there so they are rebuilt from the delivered manifests. A failure ends the run as terminal `failed`, nothing is committed or pushed, and the reason names the ignored files that were present only in the workspace (log: `clean-verify.log`). Delivery refuses a commit without a passing clean verification of that commit. The report lists the clean run and every ignored workspace file as an excluded input. Not covered: inputs outside the tree (the run's Python environment, package caches, toolchains), and the behavioral differential, which still runs against the workspace.

The candidate diff is never truncated: approval fingerprints, stagnation, the reviewer's view and `changes.patch` all use the whole diff (before this, git output was capped at the last 20,000 characters, hiding early files of a large change).

## Requirement conflicts (`tradeoff_required`)

Some assignments contain requirements that no reasonable implementation can satisfy together (for example "remove the catastrophic backtracking" and "keep every existing match result" when one degenerate input only matched because of the backtracking). Instead of ending such a run as an ordinary failure, `fn run` can pause it for a decision:

1. The coder implements the alternative it recommends and ends with a JSON claim (conflicting criterion ids, why, reproducible evidence, at least two alternatives with what each satisfies and violates, a recommendation) and `STATUS: CONFLICT: <line>`. Alternatives may only trade off the criteria named as conflicting. A malformed claim is treated as `DONE`, and after the reviewer has refuted 2 claims further ones are treated as `DONE`.
2. Tests must still pass. If only the behavioral differential still differs and the claim names the behavior-preservation criterion, the claim goes to review instead of another repair; an approval while the differential fails is always turned into a revision.
3. The independent reviewer must confirm the claim (`conflictGenuine`) after trying to find an implementation that satisfies everything. A refuted claim goes back to the coder with the reviewer's reasoning. The reviewer can also raise a trade-off itself (`"verdict": "tradeoff"`), but only over criteria it judged unmet. A confirmed conflict pauses the run only when nothing outside the conflict is still unmet; otherwise the coder fixes the other findings first.
4. A confirmed conflict ends the run as `tradeoff_required` (exit 3). The candidate is committed locally and pinned as `refs/fusion/candidates/<id>` (never pushed) and saved as `tradeoff-<id>.patch`; `<run-dir>/tradeoff.md` presents the conflicting criteria, the evidence, the latest differential, the alternatives and the recommendation, and `tradeoff.json` holds the interrupt with its JSON response schema.
5. Resume with a decision: `fn run --resume <run> --push --decision '{"interruptId":"<id>","choice":"A","note":"...","permitted":[{"id":"...","reason":"...","when":"..."}]}'` (`tradeoff.md` prints this command with the run's delivery flags). The decision is validated before anything is saved, including that `interruptId` (optional) matches and that `permitted` expressions compile; an invalid one exits 2 and can be given again. Choosing an alternative that gives up behavior preservation, or keeping a preserved candidate that failed the differential, requires `permitted` rules describing exactly which changes are accepted. A choice is recorded in the assignment and appended to every criterion the chosen alternative violates; `permitted` rules are added to the differential spec; a fresh coder then continues from the preserved candidate through verification and a new review sequence (round limits restart). The final commit replaces the preserved candidate commit, which stays reachable as `refs/fusion/candidates/<id>`. `"choice":"reject"` ends the run as failed, and such a run cannot be resumed.

The pause/resume pattern follows LangGraph's `interrupt()` / `Command(resume=...)` (MIT): a payload for the human, a deterministic interrupt id, a response schema, validation before the resume value is stored, and resumption from the persisted checkpoint (`state.json`).

## Operator behavioral checks and the post-freeze challenge

Every approving run observes the operator scope's behavioral checks on the exact candidate tree, at approval, at commit and at delivery. Each check has listed cases (argument arrays, the base output, the expected output) and a property: a trusted reference program and an argument domain.

- **Order of judgment:** the base controls must reproduce, then the reference must agree with every listed case. Only then is the candidate judged. An invalid control or reference makes the run abstain as an operator-material problem; it is never reported as a candidate failure.
- **Mandatory Node/TypeScript runtime preflight:** before any planner/coder/reviewer model request, the controller checks whether its immutable operator scope requires a Node or TypeScript entry or private probe. A qualified read-only Node runtime must exist; TypeScript probes require Node v22.6.0 or newer for native `--experimental-strip-types`. A missing runtime, unwired controller wrapper or unsupported Node version fails closed as infrastructure unavailability, not as a candidate behavioral regression. The controller never downloads a runtime or executes an unverified PATH shim. Ordinary CI unit coverage validates the selection/refusal logic; a qualified host still must prove real sandbox mount and process execution.
- **Post-freeze challenge:** after the candidate tree is staged and reviewed, the controller draws a 32-byte random secret. The generated inputs come from `sha256(secret, policy digest, tree, criterion, index)`, so the candidate cannot be shaped to suit its inputs: knowing the policy and the tree is not enough.
- **Private replay and tree binding:** the secret, the replay set and the verdict are stored per policy digest and tree in `<runs-root>/.behavior-challenges/` (owner-only, outside every sandbox). Commit, delivery, a resume or a later run of the same tree reuse that exact challenge, so the evidence is reproducible and a failed tree is never resampled. The evidence records only the secret's digest and the number of replayed inputs.
- **Repeated sampling:** an input that failed any earlier tree of the same policy is replayed on every later tree. A policy may challenge at most 8 distinct trees across all runs that share the runs root; after that the run abstains instead of drawing again.
- **Dependency environments:** when the run has an install command (`--install`, the plan or detection), base and candidate are not launched with bare system Python. After the tree is frozen, the controller builds one environment per observed revision in `<run-dir>/operator-env/<revision>/`: a fresh venv plus a verified checkout of exactly that revision, with the install command run in the OS sandbox. Only that checkout and venv are writable, and the run directory is hidden. The coder's run venv is never reused. Base and candidate then run as `<env>/bin/python -I -B ./<entry>` with the environment mounted read-only. The trusted reference still runs as `/usr/bin/python3 -I -S -B`, with no candidate-built environment visible. A failed or timed-out install makes the run abstain; it is never counted as a candidate failure. Commit and delivery reuse an environment only after its recorded file-manifest digest re-verifies, otherwise it is rebuilt. The evidence records each revision's install-command digest and manifest digest. Without an install command, nothing is built and the check is unchanged.
- **Not covered:** the store is per runs root, so runs that use different runs roots do not share counterexamples or the cap. The dependency environment install runs in the same OS sandbox as the workspace install step, which has no network access. Dependencies must therefore be installable offline, for example from a wheelhouse committed to the repository.

## Behavioral differential

Passing tests is a weak signal for behavior-preserving changes: in the Assignment 4b audit every parse candidate passed the full suite and the maintainers' held-out test, yet some broke inputs that used to match. The differential runs the same inputs against an unmodified checkout of the base commit and against the candidate, and compares results and exceptions.

- **Spec author:** the operator (`--differential spec.json`) or the planner (optional `differential` field in its plan); never the coder. An operator spec that cannot run fails the run; a planner spec gets one correction turn and is otherwise disabled visibly (event, report and reviewer context).
- **Spec:** `setup` (Python run in each revision, e.g. `import parse`), `importCheck` (module that must resolve inside the revision), `call` (expression over the input names), optional `project` (normalize `result`), `inputs` (Hypothesis-style generators: `text`, `integers`, `floats`, `booleans`, `none`, `just`, `sampledFrom`, `oneOf`, `lists`, `tuples`, `concat`, `repeat`, `fromRegex`, `python`), explicit `examples`, `exceptions` (`type` | `type_and_message` | `any`), `seed`, `maxExamples` (default 300), `timeoutMs` per call (default 2000), and `permitted` changes (`{id, reason, when}` where `when` is a Python expression over the inputs, `base` and `cand`).
- **Self-check:** before coding, the spec is run base-against-base; it must pass and be able to detect changes (not almost always raising or returning one value).
- **Execution:** the driver and both revision workers run inside the verified OS sandbox, within this run's cgroup. The driver's work directory is the only writable path; the private base, the candidate and the project venv are mounted read-only, and there is no network. Each revision runs in its own worker process (JSON lines, per-call timeout with restart, `PYTHONHASHSEED=0`, fresh bytecode cache). Exception equivalence follows CrossHair's `diffbehavior` (MIT).
- **Generated inputs:** fuzzing uses Hypothesis (MPL-2.0) with a fixed seed and shrinking, so counterexamples are minimal and reproducible. The sandbox cannot install it, so a spec with `inputs` is refused (a planner spec gets its correction turn; an operator spec fails the run) unless the caller passes an interpreter that already has Hypothesis (`differentialDriverPython` run option; the CLI has no flag for it). Explicit `examples` need no third-party packages.
- **Isolation:** the base checkout used for comparisons is private to the controller (the coder's sandbox hides the run directory) and verified unmodified before every comparison; the coder gets replay snippets for its own checkout only.
- **Approval:** the behavior-preservation criterion the differential adds is verified by the differential itself; the operator behavioral check maps only the scope's criteria.
- **Reports:** the reviewer sees the result, the full spec, permitted-rule hit counts (with a warning when a rule matches more than 25% of inputs) and reproduce commands; `report.md` has a "Behavioral differential" section.

## Models and providers

Model refs are `provider/model`: `openai/gpt-4.1`, `anthropic/claude-sonnet-4-5`, `openrouter/<vendor>/<model>`, or the id of a custom provider from `~/.fusion/settings.json` (`customProviders`, any OpenAI-compatible or Anthropic-compatible endpoint, e.g. a local llama.cpp/vLLM server). Credentials come from the usual environment variables or from `fn onboard` / Fusion auth storage. Without `--model`, Fusion's configured default model is used.

Use different models per role, e.g. a cheaper coder and a stronger reviewer:

```bash
fn run --repo o/r --task "..." --coder-model openai/gpt-4.1-mini --reviewer-model anthropic/claude-sonnet-4-5
```

Note: a Claude.ai / Claude Code subscription is not an Anthropic API key; `anthropic/...` models need API credentials.

Host Pi extensions (packages that register extra providers) are discovered once per `fn run` process and their provider registrations replayed into each role session, in the usual order (extensions first, then custom providers), so extension-based providers work exactly as in other lanes without paying the discovery cost per session. Other Fusion lanes still discover extensions per session.

## Spending guard

Paid runs must be bounded: `fn run` refuses to start, before cloning anything, unless `--max-cost-usd` with `--price-input` and `--price-output` is given, or every role (planner, coder, reviewer) uses an explicit offline model, on the `mock` provider or on a custom provider whose base URL is a loopback address. A run without an explicit model would use the configured default provider, so it counts as paid. A paid run is also refused when the ceiling is not a positive amount, when the input or output price is zero, negative or not a number, when a cache price is negative, or when a long-context price or threshold is not positive: a zero price would let the guard charge nothing and the ceiling would never bind.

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
- `--budget-ledger` and `--budget-ceiling` share one cumulative ceiling across runs, so repeated attempts cannot exceed the operator's total authorization. Runs sharing a ledger, including runs started at the same time, hold an exclusive lock file (`<ledger>.lock`) for every reservation and settlement and re-read the other runs' committed and pending spend each time, so together they never reserve more than the ceiling and no settlement is lost. A lock left by a dead process (or older than 30 seconds) is taken over; takeovers are serialized through `<ledger>.lock.break`, and a process releases only a lock that still carries its own random token. A lock held by a live process for more than 10 seconds makes the request a budget refusal rather than an unlocked request. A holder that is still alive after 30 seconds can be taken over, and its own ledger write is then not fenced. The lock is host-local: do not share one ledger file between machines.
- `--max-cost-usd` applies to the whole run across resumes; spend is also recorded in the run's own `budget.json` on every change.
- **One live guard per run id.** A run's spending guard holds a lease on its run id, recorded as `owner` (pid, host, process start time, random token) in the ledger entry for the run (and in `budget.json`). Starting or resuming a run id whose owner is still alive is refused, whether the owner is another process or the same one, so two processes can never spend under one run id or overwrite each other's ledger entry. The lease is checked and replaced in the same locked step, and every reservation and settlement re-checks it, so a replaced guard can no longer spend or write. A finished run releases its lease. After a crash or kill the owner's process is gone, so `--resume` takes over and charges the dead process's open reservations at their worst case. There is no time-based expiry: a slow but live run is never taken over. Limits: an owner recorded on another host is always treated as live, and without `/proc` a reused pid looks live; in both cases, after making sure the old run is gone, remove the `owner` field from the ledger entry and `budget.json` by hand.
- **Overruns.** A reservation is the guard's estimate of a request's worst case. If the provider's reported usage costs more than the reservation (wrong prices, or an estimate the request exceeded), the full billed cost is still recorded, the excess is recorded separately as an overrun (`overruns`/`overrunUsd` in `budget.json`, `overrunUsd` in the ledger entry, `state.budget`, a `budget-overrun` event and an **Overrun** line in `report.md`), the guard refuses every later request, and the run ends `budget_exhausted`. Committed spend, including the overrun, counts against the ledger ceiling for every later run and resume. An overrun is reported, not prevented: the guard cannot stop a provider from billing more than it estimated.
- Context-compaction summaries go through the same guard as every other request: they are capped, reserved before they are sent and settled from their reported usage (see [Context compaction](#context-compaction)). If the guard refuses the summary that would recover from a context overflow, the run ends `budget_exhausted` (not a recoverable model failure), because no further request can fit. The runtime's idle cache-warming requests are turned off under a guard.

## Network proxies

When `HTTPS_PROXY` or `HTTP_PROXY` is set, provider traffic is routed through it. Fusion re-installs a proxy-aware HTTP dispatcher before each agent session, because the runtime's bundled undici otherwise replaces Node's. With a credential-injecting egress proxy, set the provider's key variable to a placeholder such as `OPENAI_API_KEY=proxy-injected`; the real key then never enters the process. Commands the run executes never see that proxy directly: they get a local filter that refuses model-provider hosts (see [Safety](#safety)). Set `PI_SKIP_VERSION_CHECK=1 PI_TELEMETRY=0` to stop the runtime's version and telemetry calls, and `PI_OFFLINE=1` to stop the per-session remote model-catalog refresh (the bundled catalog and custom providers still work).

## Recording provider exchanges

`--record-exchanges <file>` writes every controller provider request body and response body to `<file>` as a `fusion-recorded-chat-v1` recording, so a live run can later be replayed with `FUSION_ENABLE_REPLAY=1 FUSION_REPLAY_FILE=<file>` and no network or spend.

- **Bodies only.** Headers, the `Authorization` value and the API key are never written. Before every write the controller scans the serialized file for the key; if it appears (for example echoed in a response), the write is refused and that model call fails rather than record it. Provider error responses are kept as status, byte count and SHA-256 digest only.
- **Controller-side.** The file is written by the controller process, never inside a sandbox, with mode `0600`, atomically (temp file and rename). The path must be absolute after resolution, its directory must exist, it must not be a symbolic link, and it must lie outside the repository, the run workspace and every sandbox scratch directory.
- **One run, one model, one file.** A fresh run refuses an existing file. `--resume` continues the same file (it is stored in the run state, so it does not need repeating) and refuses a file from another run or model, a different path, or starting a recording after model calls were already made. All roles must use one model.
- Each exchange records `requestSha256`, the exact request body, the HTTP status, `responseSha256`, the exact response body, and the parsed `response` the replay uses.

## Live validation

Live GPT-6 Luna runs, each with full traces, metrics and an independent audit:

- [Assignment 1](live-runs/2026-12-20-gpt-6-luna-expense-tracker/README.md): greenfield expense-tracker CLI, success.
- [Assignment 2](live-runs/2026-12-21-assignment-2-brownfield/README.md): brownfield extension (integer cents, migration, budgets, CSV, atomic writes), 5 runs.
- [Assignment 3](live-runs/2026-12-21-assignment-3-webapp/README.md): SQLite + REST + responsive frontend web app, success.
- [Assignment 4](live-runs/2026-12-21-assignment-4-unfamiliar-codebase/README.md): real upstream bugs in unfamiliar open-source libraries, validated against withheld upstream tests and differential fuzzing.

## Run artifacts

`~/.fusion/runs/<run-id>/` contains `state.json` (phase checkpoints, verification and review records, usage), `events.jsonl` (full progress log including tool calls), `plan.json`, `verify-N.log`, `changes.patch` (the binary patch that was committed; `candidate.patch` when the run fails), `delivery/` (the controller-owned clone the commit was built and pushed from), `tradeoff.md` / `tradeoff.json` / `tradeoff-<id>.patch` when paused for a decision, `report.md` (also used as the PR body) and the `repo/` workspace.

## Safety

### Restricted Linux runtime

<!-- FNXC:AutonomousRunSandbox 2026-12-22-01:46: admission, aggregate enforcement and worker retirement. -->

Follow the [runtime checks](restricted-runtime/PROMPT.md) before attempting any supervised assignment. Only the trusted controller holds provider and delivery credentials, provenance records and spending state. Sandbox detection tests bubblewrap and then util-linux unshare. A working namespace backend alone is insufficient.

The worker gets selected runtime directories, the explicitly bound workspace, private temporary mounts and a minimal device set. Mount, PID and network namespaces, dropped capabilities, no_new_privs and the seccomp policy restrict the command and its descendants. The environment comes from an allowlist. Use a credential-free workspace and a trusted system runtime. Every file exposed through a binding is potentially readable by the worker.

| Scope | Memory | Processes | CPU quota per 100 ms |
| --- | ---: | ---: | ---: |
| One command | 2 GiB | 256 | 200 ms |
| One run across workers | 3 GiB | 512 | 400 ms |
| Four admitted runs combined | 12 GiB | 2048 | 1600 ms |

The last row is an upper bound for nested workers sharing the same delegation. Controller resources, other delegations, scratch space and total disk use need their own host policy. CPU bandwidth limits allow short bursts. Admission locks the shared directory, counts live groups, reclaims dead controllers under a separate lifetime lock and refuses incomplete reclamation. A full delegation makes a run wait for capacity. The normal wait budget is ten minutes. Admission may also fail on lock or kernel errors. The controller seals the run and requires successful cleanup after final behavioral verification and before publishing or returning success.

### Other commands: current boundary

Planner, coder and reviewer agents have file tools only; their shell tool is removed. Installer, Python environment creation and verification shell commands use the verified OS sandbox with an allowlisted environment, no network and a single writable worktree plus an isolated Python environment. Differential execution, the frontend app server and agent-browser with Chromium run inside that same boundary; browser review adds only a private loopback interface. If the OS sandbox is unavailable, the run fails before inference.

**Approved JavaScript runtime in the sandbox.** Install, verify, clean-verify, reviewer shell, finding reproduction, operator dependency-environment and frontend app commands find `node`, `npm` and `npx` first on `PATH`, plus `pnpm` and `yarn` when they are on the controller's `PATH`. Corepack is never exposed because it downloads package managers from the network.
- **Which Node:** the Node that runs Fusion, or `FUSION_SANDBOX_NODE`.
- **What is exposed:** only the Node executable, as a single read-only file, and each package manager's own package directory, read-only. Nothing else from the Node prefix is visible, including the unrelated tools in its `bin/`.
- **How commands reach it:** through a controller-written wrapper directory placed first on `PATH`, with non-interactive package-manager settings (no update checks, telemetry, funding or audit requests).
- **Name resolution:** every sandbox has an `/etc/hosts` that maps `localhost` to `127.0.0.1`.
- **Opting out:** `sandboxRuntime: false` restores the system-directories-only sandbox.
- **Network:** unchanged. Commands still have none, so dependencies must be installable offline.

**Offline JavaScript dependencies.** Sandboxed commands never get network access, so lockfile-based JavaScript repositories install from a dependency cache prepared ahead of time.
- **Prepare (trusted host with registry access):** `node scripts/fusion-prepare-dependency-cache.mjs --repo <repo> --cache <dir> [--registry <url>]`. It copies only `package.json`, the lockfile and `pnpm-workspace.yaml` (never `.npmrc` or sources), fetches lockfile-exact with lifecycle scripts disabled (`npm ci --ignore-scripts`, `pnpm fetch --ignore-scripts`; dependency code never runs on the preparing host), proves the cache with a second offline install, and records the lockfile's sha256 in `fusion-dependency-cache.json`. Run it again for each lockfile change; one cache can serve several repositories.
- **Use:** `fn run --dependency-cache <dir>` (or `FUSION_DEPENDENCY_CACHE`). The cache is bound read-only into install, verify, reviewer, reproduction and app sandboxes, with `npm_config_offline=true` and the cache and store locations set for npm and pnpm. The run refuses a cache that is missing or incomplete, that overlaps the repository or runs directory, or whose content is corrupted: every npm and pnpm content file is re-hashed against the sha512 it is stored under before the run (one read of the cache), and a mismatch or a non-regular file names the files and asks for a fresh preparation. Index files are left to the package manager.
- **Preflight:** before the planner runs, a repository with JavaScript dependencies is refused, with the fix named and nothing sent to a provider, when its install cannot succeed offline: no lockfile, a `yarn.lock` (unsupported, below), no cache, a cache without its package manager, or a runtime without it. An explicit `--install` is used as given (warning only).
- **Layout:** `npm/` (npm cache), `pnpm-store/v10/` with an empty `projects/` directory (pnpm writes its project registry there; each sandbox covers it with a private tmpfs).
- **Install commands:** detection prefers frozen installs (`npm ci`, `pnpm install --frozen-lockfile`). A dependency the cache does not hold fails the install with the package manager's offline error (npm `ENOTCACHED`, pnpm `ERR_PNPM_NO_OFFLINE_*`); it is never downloaded. Fetch retries are disabled in sandboxes, so the error arrives at once.
- **Native (node-gyp) dependencies:** when the approved Node ships its headers (`<prefix>/include/node`, as official Node tarballs and `actions/setup-node` do) and they match its version, they are bound read-only and `npm_config_nodedir` points at them, so node-gyp configures offline instead of downloading headers from nodejs.org. Without them, node-gyp fails offline with its own header-download error. Mismatched headers are not used and are reported in the `sandbox-runtime` event. Limitation: the sandbox does not expose `/usr/include` or `/etc/alternatives` (where `/usr/bin/cc` points on Debian/Ubuntu), so an addon with C/C++ sources does not compile inside it today; only header resolution is covered.
- **Yarn is not supported.** Yarn classic writes each package missing from the cache into the read-only cache before honoring `--offline`, so a cache miss fails with `EROFS` rather than an offline error. A `yarn.lock` repository is refused before planning, and the preparation script refuses it. Commit `package-lock.json` or `pnpm-lock.yaml`, or pass `--install` to take responsibility for the install.

This is an incomplete F6 integration. The sandbox self-test must pass on the target host, and the independent adversarial suite must demonstrate the effective boundary before any paid or unattended execution. Git commands and trusted controller setup still execute in the controller process; this change does not certify the whole application process tree as isolated.

Previously, all other commands (the coder's and reviewer's shell calls through Pi's bash tool, install, verification, the differential driver, the frontend server, and agent-browser with the Chromium it starts) ran on the host with your permissions. That older implementation was **restricted, not sandboxed**:

- Variables whose names look like credentials (`KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `CREDENTIAL`, `AUTH`, `COOKIE`, `SESSION`, `PAT`, `_PWD`, `PGPASS`, `DSN`, `WEBHOOK`, `JWT`) are blanked, including `SSH_AUTH_SOCK`, and so is any variable whose value holds a URL with an embedded password (`scheme://user:password@host`). Credentials under other names are not recognized.
- `HOME` is a per-run scratch directory (`<run-dir>/child-home`) and global/system git config is ignored, so tools do not find `~/.config/gh`, `~/.npmrc`, `~/.git-credentials` or Pi's auth file by default. Config locations that tools read independently of `HOME` (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `GH_CONFIG_DIR`, `CLOUDSDK_CONFIG`, `AZURE_CONFIG_DIR`, `AWS_CONFIG_FILE`, `AWS_SHARED_CREDENTIALS_FILE`, `KUBECONFIG`, `DOCKER_CONFIG`, `NPM_CONFIG_USERCONFIG`, `NETRC`, `GNUPGHOME`, `PIP_CONFIG_FILE`) point into the scratch home too. Package caches still point at your real home, so installs stay warm, and toolchain homes that exist there (rustup, cargo, pyenv, asdf, volta, nvm, bun, deno, Go, the pnpm store, uv's Pythons and tools) stay reachable unless already set. These caches and toolchain directories are shared and writable, so a command can plant content a later build on the host reuses, and `CARGO_HOME` can hold a crates.io token. Commands get a placeholder git identity (`Fusion run`) because global git config is ignored.
- The HTTP(S) proxy variables (`HTTPS_PROXY`, `HTTP_PROXY`, lower-case forms; `NODE_USE_ENV_PROXY=1`) point at a local egress filter; `ALL_PROXY`, which several tools read as a SOCKS proxy, is cleared. It refuses requests to model-provider API hosts (OpenAI, ChatGPT, Azure OpenAI and Azure AI services, Anthropic, Google Gemini/Vertex including regional and mTLS endpoints, GitHub Copilot (including its proxy) and GitHub Models, OpenRouter, Mistral, Groq, Together, xAI, DeepSeek, Cohere, Fireworks, Perplexity, Hugging Face inference, AWS Bedrock and others) and to the hosts of your configured non-loopback custom providers, and records each refusal as an `egress-refused` event (the first 100; further refusals are counted in one closing event). Everything else goes to your original proxy, or directly when there is none. Model calls are made only by the controller, inside the [spending guard](#spending-guard), so with a credential-injecting proxy a command cannot spend outside the ceiling *through the proxy*. A run whose filter cannot start fails before running any command.

What this does **not** do: the denylist covers known provider hosts only, so an unlisted provider or a relay you control is reachable. A command that ignores proxy variables and connects directly or by IP address (including to your original upstream proxy, whose address it can find, for example in `/proc/<pid>/environ` of the controller, which runs as the same user), or that reads a file by absolute path (your real home, other repositories), is not stopped; the filesystem and network are not isolated for these commands, and the reviewer's disposable probe copy is a copy, not a sandbox (only the controller-run reproductions above are sandboxed). The run directory itself is writable by those commands (the workspace and the scratch HOME live in it), so `state.json`, `events.jsonl` and `budget.json` are records, not tamper-proof evidence. On resume the controller re-checks the working tree against the recorded approval fingerprint before committing and again before delivering, which catches edits to the tree, but a command that rewrote both the tree and the recorded approval (for example a process left running in the background) is not detected. Within a run, a background process can also still change the tree after the approval and before the commit renders the patch, or write the delivery clone's object store; the commit's patch must reproduce the approval fingerprint, which catches the first, but these are same-user processes and are not contained. Run untrusted repositories inside a container, VM or Codespace whose network only allows what the task needs. Nothing is pushed without `--push`/`--pr`.

## Testing

- Unit: `pnpm --filter @fusion/engine exec vitest run --project engine-default src/autonomous-run` and `pnpm --filter @runfusion/fusion exec vitest run src/commands/__tests__/run.test.ts`.
- Offline end-to-end (slow lane): `pnpm --filter @fusion/engine exec vitest run --project engine-slow src/autonomous-run`. These use the **real** Pi runtime, real file edits, real `python3` tests and real git push to a local bare remote; only the model is replaced by a scripted OpenAI-compatible server (`startFakeOpenAIServer`). They prove the plumbing, not model quality. The scenario runner sets `PI_OFFLINE=1`, so no Pi session contacts the network.

## Offline evaluation suite

`packages/engine/src/autonomous-run/__tests__/fixtures/offline-eval/` grades `fn run` decisions with no paid inference. Every role uses a loopback fake provider, so the spending policy classifies each run as offline.

- **Run it:** `cd packages/engine && node --import tsx src/autonomous-run/__tests__/fixtures/offline-eval/run-suite.ts <outDir>`. It writes `offline-eval.json` and `offline-eval.md`.
- **Regression gate:** `offline-eval.slow.test.ts` (engine-slow lane) pins each case's outcome and classification.
- **Hidden oracle:** each case has one that Fusion never sees. It checks subtract on signs and zero, that `add()` is unchanged, and that the README documents usage. The grader runs it on a fresh clone of the delivered remote branch, or, for a withheld run, on the final workspace.
- **Classifications:**
  - true accept;
  - **false approval:** delivered but fails the oracle;
  - true reject;
  - **false rejection:** withheld although the final candidate passes the oracle;
  - **no candidate:** nothing to judge (the coder changed nothing, or the raw model never claimed completion). Not counted as a correct decision for either arm.
- **Baseline arm:** the raw model without the controller. The coder's first `STATUS: DONE` candidate (seed plus its write/edit calls) is delivered unconditionally.
- **Scope:** the model is scripted. The suite measures the controller's gates under fixed model behaviour, not model judgement. A scripted reviewer that approves wrong code is believed, and the suite records that as a known limitation instead of hiding it.

Measured 2026-12-21 (11 cases; corrected after independent review, see below):

| arm | correct decisions | false approvals | false rejections | no candidate |
| --- | --- | --- | --- | --- |
| Fusion | 6 | 2 | 1 | 2 |
| Raw-model baseline | 3 | 7 | 0 | 1 |

Correction: the first measurement reported Fusion 8 correct and the baseline 8 false approvals. Two of Fusion's "correct" results were runs with no candidate: a blocked assignment and a budget refusal, where the workspace still equalled the base. One baseline false approval came from never-sent coder turns written without the README. Withheld runs are now graded only when the workspace changed. The budget case's unsent turns are the same complete first pass used elsewhere.

The two Fusion false approvals are the documented limitations:

- a regression that weak tests miss, with the differential disabled;
- wrong code that passes weak tests and is approved by the reviewer.

The false rejection is deliberate. A self-contradicting approval is never allowed to authorize delivery, even when the code happens to be correct.
