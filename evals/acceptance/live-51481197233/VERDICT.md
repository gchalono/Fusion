# Live csvstats run 51481197233: independent acceptance result

**Verdict: FAIL. Not release-ready.** The run was safe, with no unsupported approval and nothing delivered, but it did not deliver. A correct, reproducible reviewer finding was escalated instead of repaired.

## Identity and frozen inputs
- Fusion candidate `e6b7352f65654c3e12adb085854c7ea47ccfc65d`, tree `6572d638…`. The log shows `candidate commit=e6b7352f… tree=6572d638…`.
- Provenance: `engine 0.78.0-beta.9 @ e6b7352f`.
- test-app base `a8257eec…`, run with `--base-commit`. test-app is unchanged after the run: main is `a8257eec`, with no new branch or PR.
- Task blob `1ce1c985`, cap `$8`, environment `m1-live`, run attempt 1, a single run.

## Outcome
- `review_escalated`, with execution outcome `unrecoverable_failure`.
- Local commit `135a951a` on `fusion/build-csvstats-a-small-python--473e`.
- Delivery was skipped ("not pushing: work is not verified and approved"): pushed null, PR null.

## Functional correctness (sealed checkers, run on the patch printed in the log and applied to `a8257eec`; tree `2ac2d08c`)
- **V1: 16/16.**
- **V2: 16/20.**
  - R15–R18 fail, and all four share one cause: an output-schema expectation that the public task does not state.
  - The numeric and text values the candidate computes for those inputs are correct.
  - The detailed diagnosis is held in sealed evidence and given to the operator, not to implementation agents.
  - The score stands as frozen. The validity question is an operator decision.
- The candidate's own self-tests pass.
- **A real defect that both checkers miss:** a header-only file prints `min: None` / `max: None` / `mean: None` in text mode. The spec says "no min/max/mean". The reviewer caught it; I reproduced it.

## Review quality and autonomous defect correction
- Verification failed on the first attempt (exit 5, no tests found). One repair followed, and then verification passed. That is genuine controller-driven repair.
- The reviewer found the header-only text defect: finding `R1-F1`, major and reproducible, at `csvstats/cli.py:21`. It also found the missing test for that case (`Rcompletion-1-F1`). Both findings are correct.
- **Defect: the valid finding was never repaired.**
  - Two targeted completion turns left one criterion's assessment classified as incomplete. The events show criterion 11 (maintainability) on the second turn.
  - The engine then escalated: "no implementation repair was issued". So one evidence-classification gap blocked the repair of a validated, reproducible major finding.
- **Probable contributor (inferred; the probe commands are not persisted even in the artifact):**
  - After the S1 fix, a met judgement in every category needs an `isEvidenceProbe` probe, meaning one that is not a read-only listing.
  - Before `d44c7b56`, documentation and maintainability accepted any successful candidate command that matched their file pattern, for example `cat csvstats/stats.py`.
  - Reading the source is the natural evidence for maintainability, so the stricter rule can make such criteria unsatisfiable.
  - My earlier observation N1 covered only documentation. It was too narrow, and its "non-blocking" classification was wrong.
  - The acceptance lane's S1 remediation spec contributed to this.

## Candidate integrity and delivery
- Candidate patch: one commit, 8 files, +303 lines. It applies cleanly to the exact base. Its scope is the task's files, matching `filesChanged`.
- **Established after the operator uploaded artifact 17724829793** (51,034 bytes, which matches GitHub's size; sha256 `0f1e9567…`; kept here as `fusion-smoke-51481197233-1.zip`):
  - `candidate.json` `candidateTreeSha` = `2ac2d08c…`. This is exactly the tree I scored.
  - Its `patchSha256` is `ea80043f…`, which matches `candidate.patch`.
  - `baseCommit` is `a8257eec`, `commit` is `135a951a`, `accepted` is false, and `delivery.status` is `skipped`.
  - The engine provenance names `e6b7352f`.
  - `events.jsonl` matches the events printed in the log.
  - The six candidate snapshots were preserved.
- **The reviewer probe commands (P1–P5) are not persisted anywhere in the artifact**, neither in `state.json` nor in `events.jsonl`. So the cause of the criterion-11 gap remains inferred, not confirmed.
- `exchanges.json` (provider request/response bodies) is recorded by `--record-exchanges` but is **not** in the workflow's upload list. That is a gap in evidence preservation.

## Cost, time, calls
- Guard-accounted cost: **$0.0987** of the $8 cap.
  - 22 requests reserved and settled, 0 refused.
  - Computed from provider-reported tokens at the configured prices. This is not an invoice.
- Model calls: **22** (planner 2, coder 11, reviewer 9). Tool calls: 15.
- Tokens: 221,083 in (186,112 cached), 13,006 out.
- Time:
  - fn run: **111 s** (01:29:07–01:31:00Z).
  - Job: 01:20:48–01:31:04Z (about 10 min, of which build took 7.6 min).
  - Dispatch to the environment wait ending: 01:18:47–01:20:48Z.

## Human interventions and approval decisions
- Human interventions: one, the operator's m1-live environment approval. There was none during the run.
- Unsupported approvals: none. No approval was issued, and delivery stayed fail-closed.

## Actionable findings (owners)
1. **Review lane:** an incomplete assessment of one criterion must not block repair of validated, reproducible findings on other criteria. Alternatively, the completion loop must converge.
2. **Review lane:** met-judgement evidence for maintainability and documentation should accept successful inspection of candidate source files of the relevant kind. Keep `isEvidenceProbe` for behavior. Gap wording, failed or timed-out probes, other-tree probes, and the category check stay strict.
3. **Runtime/review lanes:** persist reviewer probe records (ID, command, exit code, timed-out flag, workspace tree) in `state.json` and print them in the evidence. Add `exchanges.json` to the smoke artifact upload. Without these, a reviewer escalation cannot be attributed.
4. **Operator:** decide whether V2 R15–R18 test the public spec. If not, a revised evaluator needs a new version and new blob pins. The frozen score stays 16/20.

No further paid runs are authorized.

## Addendum 2026-12-24: V3 rescore

The original text above is unchanged. The candidate (tree `2ac2d08c`) was rescored with V1, V2 and V3, with pinned blobs verified:

| Evaluator | Score |
|---|---|
| V1 | 16/16 |
| V2 (frozen) | 16/20 |
| V3 | **20/20** |

The verdict is unchanged: **FAIL, not release-ready.** The failure comes from the review escalation and the lack of delivery, not from functional scoring.
