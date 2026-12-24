# Staged-execution architecture qualification (gchalono/Fusion#124–#129)

Owner: Claude 3 (execution reliability). Ledger: `gchalono/DealSpec#23`. Branch: `claude/arch-qualification`, based on the release candidate `e6b7352f`.
This is experimental qualification work. It is not part of the immediate R-A/R-B release candidate, and nothing here is merged to main.

## Verified facts

- **The whole stack is already in the release candidate.** The #129 head `4c0ed17c` is an ancestor of `e6b7352f`, and so of the integrated successor `7be8f13f`. Every module is present: task graph, staged tasks, replanning, context inheritance and parallel waves.
- **All of it is opt-in.** These defaults keep the default single-turn path unchanged, so release-candidate users who do not pass these flags are not exposed to the defects below:
  - `taskExecution` defaults to `"single"`;
  - `taskGraph` defaults to `off`;
  - `maxReplans` defaults to 0;
  - `parallelTasks` defaults to 1;
  - `inheritFromParent` defaults to false.
- **The stack's own suites pass on hosted Linux.** These are `staged-tasks`, `parallel-waves`, `replan` and `task-graph` (run 51553829195).

## Defects found and fixed on this branch

| ID | Area | Defect (reproduced failing-first) | Fix |
|---|---|---|---|
| D1 | Resume of a partially completed staged task | A staged run interrupted during a task's repair turn re-issued the task's whole implementation prompt and overwrote the cursor. That replayed a finished model turn, dropped the failing verification output, and reset the repair budget on every interruption. The single-turn loop never did this. | `runStaged` continues verification, or replays the interrupted repair, using the persisted `repairs`/`attempts`. The cursor is reset whenever the in-progress task changes, so a crash between tasks cannot make the next task look already implemented. Test: `staged-resume.test.ts` (real scripted runs). |
| D2 | Verified upstream work becoming invalid; cross-task ownership | The wave ownership check compared only files still changed after the wave. A concurrent turn that restored a verified upstream file to its base content was therefore invisible to it. `record()` then re-fingerprinted the lost content, and the staged phase finished with that task marked verified while its deliverable was gone. A sequential downstream deletion did the same. | The ownership comparison covers before ∪ after. An earlier task whose deliverable is no longer changed is invalidated (a `task-invalidated` event names it) instead of being re-recorded. One bounded redo pass follows (`MAX_STAGED_PASSES = 2`); a second loss raises `StagedTaskFailure`, which carries replan evidence, with every other verified task kept. Test: `staged-ownership.test.ts`. |

## Readiness assessment by focus area

| Focus | Finding | Status |
|---|---|---|
| Incorrect dependency ordering | If a planner declares dependent tasks independent, they run in the same wave. One whole-project verification and the shared repair loop cover the wave, so correctness is preserved; the cost is a repair turn. Cycles and unknown ids are refused at plan time (`taskGraphDiagnostics`). | Adequate |
| Verified upstream becoming invalid | D2 (fixed). A legitimate downstream edit still refreshes the fingerprint (existing rule kept, tested). | Fixed |
| Cross-task ownership violations | Sequential ownership is advisory, by design: the operator file scope is enforced by the scope repair and the delivery gate. Waves fall back to sequential execution on any outside change; D2 closes the restore-to-base hole. | Fixed |
| Concurrent edits and races | Concurrent sessions share one work tree. They are told not to touch each other's files, the index or dependencies, and any outside change sends the wave back to sequential execution. A concurrent overwrite of a file *inside* another wave member's deliverables is not detected by ownership (both files are owned), but the wave's verification and deliverable checks still run. | Acceptable for opt-in; see open item O1 |
| Replanning discarding valid work | `replanProblems` refuses a revision that removes or changes any verified task. Progress is filtered only for tasks that no longer exist, and those can only be unverified ones. | Adequate |
| Resuming a partially completed wave | A wave interrupted during its verification replays all of its concurrent coder turns, because the cursor cannot tell "turns finished" from "turns in flight". This is safe but repeats work. | Open item O2 |
| Budget accounting under concurrency | Each concurrent turn uses its own agent with its own usage snapshot (`addUsage(agent, before)`), and `BudgetGuard` is the single spending authority. I found no double counting. | Adequate (not stress-tested) |
| Candidate identity after parallel execution | Approval and delivery fingerprint the final tree (fp2), independent of how it was produced. | Adequate |
| Task-level vs whole-project verification | Every task and wave verification runs the whole-project verify command. The final whole-change verification and review always run after the staged phase. | Adequate; see efficiency item E1 |

## Open items (not fixed)

- **O1:** concurrent overwrites inside the wave's owned set are not attributed to a task. A fix would be per-session write tracking, which needs a sandbox-level file-write audit. That is a speculative mechanism, deliberately not built.
- **O2:** wave resume repeats the concurrent turns. A fix needs `fx.verify` to mark "wave turns complete" in the cursor before verification, plus a persisted ownership baseline. It is safe to defer while waves stay opt-in.
- **E1 (efficiency, measured by construction):** after the staged phase, the main loop re-runs the verification on the same tree that the last task's verification just passed. A staged run with N tasks therefore runs at least N + 1 verifications. Skipping the duplicate requires recording the verified tree fingerprint on `VerificationRecord`. This is not implemented, because the final verification also re-runs the scope and interface-coverage checks and the differential.

## Recommendation

The stack is fit for opt-in use once D1 and D2 are integrated. It should stay opt-in until O2 is addressed and a live, paid comparison has been authorized and run; I have not run one.
D1 and D2 change only opt-in paths. They are safe to fold into a successor, but are not required for the R-A/R-B release.
