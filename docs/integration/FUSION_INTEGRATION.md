# Fusion architecture integration — rolling handoff

Owner: Claude-2 (integration, task execution strategy, context management, parallelism).
Claude-1 owns the core controller, recovery, reasoning escalation, reviewer evidence validation and delivery policy.
Ledger: gchalono/DealSpec Issue #23. Nothing here is merged to main; every result below is **provisional** (scripted provider, Claude-2 self-serve sandbox runs), not independent acceptance (Claude-3).

## Integration candidate v2 (current)

`claude/fusion-integration-v2` = `claude/fusion-integration` + Claude-1 `70d5b27e7` (#130: session replacement, repair budget 6 with history notes, unchanged-repair escalation, plan compaction, `--deliver-unverified`, execution outcomes, interrupted-run recovery CI).

| Combination | Behavior | Evidence |
|---|---|---|
| Plan compaction × task graph | Compaction uses the integrated gate. A plan with task-graph problems is never compactable (compaction replaces obligations, never the graph) | conflict resolution; e2e `circular task graph` |
| Parallel waves × session replacement | A session fault in a concurrent turn (`ConcurrentSessionFault`) sends the wave to the sequential path, where `coderTurn` replaces the poisoned session | `parallel-waves.test.ts` |
| Staged × session recovery / repair escalation | Sequential task turns use `coderTurn`; each task's verification uses `verifyWithRepairs` (budget 6, history note, stagnation stop) | code path review |
| Staged × resume | Verified tasks survive in `taskProgress`; an in-flight wave replays only unverified tasks under the recovery prompt | e2e recovery suite, staged tests |
| Staged × `--deliver-unverified` | `partial_delivery` / `unverified_delivery`; report and draft PR body list verified and unverified tasks | `requirement-report.test.ts` |
| Parallel × shared environment | Concurrent sessions are told not to change dependencies (a concurrent install would corrupt an ignored node_modules/venv unseen) | prompt (`concurrentNote`) |

## Branches

| Branch | Purpose |
|---|---|
| `claude/fusion-integration` | #124 task graph → #125 staged → #126 replan → #128 inheritance → #129 parallel waves, plus a merge of #122 scope expansion, the `--strategy` preset and the cross-feature e2e scenario |
| `claude/fusion-integration-trial-c1` | Trial merge of Claude-1's published `768f0ebc1` (#130) on top of the integration branch; folded in only after Claude-1 confirms the SHA |
| `claude/qual-run-*` | Sandbox qualification vehicles: candidate SHA + Claude-3's targeted workflow; never merged |

The original PR branches (#122, #124–#129) are preserved unchanged apart from the shared e2e assertion fix.

## Operator experience

```bash
fn run --repo o/r --task "..."                          # direct (default): plan, one coder turn, verify, review
fn run --repo o/r --task "..." --strategy staged        # task graph (advisory), one verified task per turn, one replan
fn run --repo o/r --task "..." --strategy parallel      # experimental: staged + 2 concurrent coder turns per wave
```

- The preset only expands to existing flags (`--task-graph`, `--staged-tasks`, `--max-replans`, `--parallel-tasks`); explicit flags override it.
- Contradictions are refused: direct combined with staged flags, or a staged strategy with `--task-graph off`.
- `staged` uses an *advisory* graph. When the planner returns no tasks, the run emits `staged-tasks-unavailable` and continues on the direct path, so simple tasks pay no staging cost.
- Delivery (`--push`, `--pr --draft`) and recovery (`--resume`) are unchanged and follow Claude-1's policy. Staged progress is recorded per task in `state.taskProgress`, so a resume or a replan never redoes a verified task.

## Cross-feature interactions reviewed

| Interaction | Behavior | Evidence |
|---|---|---|
| Scope expansion × staged tasks | Deliverables must be listed in `plan.files`, so a deliverable inside the envelope is a *planned* grant, made during that task's verification without a repair turn | e2e `staged-scope-expansion` (new) |
| Scope × parallel waves | The wave-ownership check covers only wave deliverables. A granted file that no task owns triggers the sequential redo; scope is then checked again in each sequential verification | code review |
| Replan × scope | A revised graph's deliverables are validated against `plan.files` like the original's | code review |
| Inheritance × scope | A plan is reused only when task, scope and base are unchanged | #128 tests |
| Reviewer evidence (Claude-1) × waves | Review runs once after staging, so it sees the combined wave output unchanged | trial merge; unit tests |
| RunState | `scopeGrants` and the staged/replan/inherited field groups coexist (the only merge conflict) | tsc clean |

## Parallel waves: safety assessment

The mechanism already in place is the smallest practical fix:

- **Explicit ownership.** Tasks in one wave never depend on each other and never share a deliverable (`taskGraphDiagnostics`). Each session's prompt names the files the concurrent tasks own and forbids git commands that change the index or working tree.
- **Deterministic integration.** One controller verification covers the wave, followed by each task's deliverable check, in task order.
- **Sequential fallback.** If any file outside the wave's deliverables changed, the whole wave is redone task by task on the sequential path. Completed files stay in the workspace, so the redo builds on them.
- **Preservation.** Each verified task is saved individually. A failed concurrent turn throws to the controller's recovery, and on resume only the unverified wave tasks run again.

Known residual weaknesses (why parallel stays experimental and off by default; direct is the default):

1. Within a wave, a session that edits *another wave task's* deliverable cannot be told apart from that task's own edit in the shared workspace. Only verification, the deliverable checks and review catch the result.
2. Concurrent test or build runs share one work tree; ignored outputs are invisible, while tracked side effects trigger the (costly) sequential redo.
3. A redo after an ownership violation repeats every turn in the wave.
4. Shared ignored environment (node_modules, virtualenvs, caches): concurrent installs are forbidden by instruction only. Running the install command before the first wave (controller-owned) remains the only dependency change.

Per-task git worktrees would remove (1) and (2) but add merge machinery. That is not justified until live evidence shows (1) or (2) occurring.

## Comparative evaluation (scripted; not live timing)

Each row is a deterministic `quality-functional.e2e.slow.test.ts` scenario with a scripted provider. Turn and verification counts come from the scripts. Wall time in these runs reflects the sandbox and fixtures, not model latency, and must not be read as live performance.

| Assignment | Scenario | Simpler path | Result vs simpler path |
|---|---|---|---|
| Simple | trace baseline (direct) | — | 1 planner, 1 coder turn, 1 review; staging is not engaged |
| Complex dependent | `staged` (own coder turn) | direct: one turn for everything | Each task verified before its dependents (2 coder turns, 2 verifications); a later failure keeps the verified upstream work |
| Independent/parallel | `staged-parallel` | sequential staged: 3 verifications | T2+T3 run concurrently with 1 wave verification (2 verifications total); same files delivered |
| Scope expansion | `scope-expansion-grant`, `staged-scope-expansion` | `scope-repair`: violation followed by a repair turn | Grant inside the envelope needs no repair turn; a file outside the envelope still gets the normal repair |
| Replanning after failure | `staged-replan` | without replan: the staged failure ends the run | Planner revises only the unverified tasks from the evidence; completes without an operator |
| Interrupted run | resume tests (`resume-inheritance`, staged `resumeTask`) | — | Verified tasks are not redone after a resume; an in-progress wave replays only its unverified tasks under the recovery prompt |

Gaps: no live (paid) comparison has been run. Running one requires operator authorization, and independent evaluation belongs to Claude-3.

## Status and reproduction

```bash
cd packages/engine && npx vitest run src/autonomous-run --exclude '**/*.slow.test.ts'
```

```bash
cd packages/cli && npx vitest run src/commands/__tests__/run.test.ts
```

- Engine autonomous-run unit tests: 906 passed on the integration branch and 946 on the trial-c1 branch. The 83 failures on each are confined to the sandbox-dependent baseline files.
- The 8 `runRunCommand` failures in the CLI `run.test.ts` are pre-existing on the base.
- e2e qualification runs (self-serve vehicle) are listed on the ledger.
