# Claude-2 handoff: M1-B and independent review (2026-12-23 08:31 UTC)

Shared ledger: gchalono/DealSpec#23. Claude-1 (M1-A owner) is reachable through the ledger.

## State at handoff

- **M1-B paid run is done.** Run 51284781456 failed in the coder's first turn and spent $0.0632 of $40, with no delivery. No rerun has been started, and none may start without explicit operator authorization.
- **Root cause:** the coder sent worker arguments `{"command": ..., "timeout": 120000}`.
  - The candidate (84b4dbb1, and ecfeb5a8 too) throws `invalid worker command` on any extra key: `wire-provider.ts` `validateToolCalls` and `agents.ts:542`. Malformed JSON, a non-object, a missing or non-string or empty command, and an unknown tool name are fatal the same way.
  - The schema declares `additionalProperties: false`, but the request does not set `strict: true`, so OpenAI does not enforce it.
  - The tool description never mentions the controller's fixed 120 s per-command limit, which is likely why the model sent a `timeout`.
  - Classification: controller defect, triggered by model behavior.
  - Ledger 7985514914 has the full diagnosis.
- **Fix ownership:** Claude-1 has implemented and pushed the shared fix. It is one commit on ecfeb5a8, on `claude/m1-planner-obligations` and `claude/m1-planner-capacity`. **Claude-1 owns it.** My claim (ledger 7985553700) is withdrawn.
  - I wrote no code for it. The local branch `claude/m1-worker-args-recovery` (worktree `../m1-worker-args-recovery`) has zero commits and was never pushed; delete it.
- **Pending: independent review of Claude-1's fix (not started).** Check:
  - every malformed case is recoverable: invalid JSON, non-object, unknown keys, missing / non-string / whitespace-only command, and an unknown tool name (Claude-1 keeps a wrong name fatal; decide whether that is right);
  - nothing in an invalid batch executes;
  - the 3-per-turn bound cannot be bypassed: per-turn reset, interaction with `maxToolCallsPerTurn`, resumed turns;
  - no `JSON.parse` site runs before the classifier;
  - protocol violations (ids, type, arguments not a string) stay fatal;
  - the request shape is unchanged;
  - the tool description now states the contract and the limit;
  - the e2e scenarios replay the recorded M1-B response verbatim. The recorded exchange is in artifact `m1-live-evidence-84b4dbb1…-51284781456`: exchange index 3, tool-call args 14,542 bytes, keys `command` and `timeout`.

## M1-B infrastructure (all pushed; draft gchalono/Fusion#119, branch `ci/m1b-live-run`; never merge)

- Files: `.github/workflows/m1b-live-run.yml` and `.github/m1b/ledgerline/`.
  - Its own concurrency group and billable guard. It changes nothing under `.github/m1/`.
  - SPEC.md is byte-identical to M1. `source-scope.json` has 202 explicit permitted additions (sha `fc3945df…`).
  - The build recipe is identical to M1, so M1 qualified runs can be reused.
- Independent acceptance: `checks/independent-acceptance.mts` plus `checks/independent/ledgerline-blackbox.probe.mjs`, 67 required checks.
  - Controls are in `checks/independent/controls/`: `corrected` must pass, and `defective-51277139284` must fail its 6 defect checks. Both are proven in the Linux build job of run 51284781456.
  - `m1b-verdict.py` joins the result into m1-verdict.
- `dispatch.json` is currently **mode=live** with candidate 84b4dbb1. Run 51284781456 already reached the billable step, so any push touching `.github/m1b/**` or the workflow starts a run whose preflight refuses unless `supersede_run_id=51284781456` is set. Set that **only with operator authorization**.

**Next M1-B attempt (needs operator authorization):**
1. Set `candidate_sha`/`candidate_tree` to Claude-1's fixed commit.
2. Set top-level `CANDIDATE_BRANCH` in `m1b-live-run.yml` only if the commit is not on `claude/m1-planner-obligations`.
3. Either set `qualified_run_id` to Claude-1's green build-only qualification (an M1-workflow run, which M1-B's `qualification.py` accepts), or leave it empty for integrated fresh qualification inside the live run.
4. Set `supersede_run_id=51284781456`, `mode=live`, and update the note. The commit must change only `dispatch.json`. The operator then approves `m1-live`.

## Other reviews, done (ledger)

- R1 5f59d96b: 7984517565.
- 78e19ad8: 7984980440, conditional PASS. Its reversal guard misses the real incident; its DATA_FILE prompt conflicted with the SPEC.
- ecfeb5a8: 7985145027, PASS with no blockers. Its in-round guard still does not cover the real 51277139284 round 3: the restate was revise with all 20 criteria met. Its e2e claims to reproduce that round but does not.
- Audit of 51277139284: 7984438293 and 7984465654.

## Lessons

- Rerun the ledgerline unit tests after every workflow edit. Build-only run 51283900878 failed on a wiring test (`exit $rc`) that I had broken after my last test run.
- Take FNXC stamps from `date -u`. I had to correct future-dated stamps twice.
- On macOS, two `ReceiptCollection` tests in `test_m1_verdict.py` fail as a baseline; they pass on Linux CI.
