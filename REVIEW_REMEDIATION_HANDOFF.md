# Fusion review engine remediation — rolling handoff

Owner: Claude (review lane). Ledger: `gchalono/DealSpec` issue #23. Claude 3 owns general sandbox, provider and interruption recovery.

## Scope

Review engine behavior and its directly associated tests: review completion, requirement mapping, evidence attribution, scripted-session fixtures. No paid model run until deterministic review validation passes.

## Identity

- Base: stable review candidate `5d2ead560c9de47847044a6ff54136674d7177bc` (tree `3ff6cd82…`), `claude/fusion-integration-v2`, hosted run 51444374564 (failure).
- Branch: `claude/fusion-review-remediation-20261223`; work happens in a worktree off the primary checkout.
- Codex handoff `codex/fusion-review-handoff-wip-20261223` contains only docs/evals beyond `5d2ead56`, so there was no newer engine implementation to recover.

## Diagnosis (hosted logs)

The last green integration run is 51417769358 on `23f25b8c`: every blocking step was green, and the non-blocking unit suite had 58 baseline failures. Measured against it:

| Run | SHA | Offline e2e | Recovery | Unit suite (non-blocking) |
| --- | --- | --- | --- | --- |
| 51417769358 | 23f25b8c | 67/67 | 13/13 | 58 failed |
| 51439534319 | a09b5e39 | 16 failed | 3 failed | 62 failed |
| 51444374564 | 5d2ead56 | 38 failed | 3 failed | 58 + e2e failed |

### Engine defects (fixed in 4b6fb107)

1. **Legacy verdicts lost their shape.** `completeReviewAssessments` returned `findings: []` for verdicts with no `findings` field. `substantiateFindings` then treated each legacy rejection as an unexplained structured one, spent an extra re-check turn and escalated. Scripted reviewers ran out of responses (`fake server script exhausted`) or the run ended `review_escalated`.
2. **The evidence-gap heuristic re-opened complete matrices.** The keyword category check (README / tests / maintainability) applied to met criteria too. A met criterion citing a successful candidate `python3 -m unittest` probe became a "gap" whenever its text mentioned README. The heuristic now applies only to unmet judgements. A met judgement counts as a gap only when none of its cited probes is a successful probe of the reviewed candidate tree.
3. **Genuine defects were escalated instead of repaired.** `findingsDisposition` (bdafc742) escalated an unmet criterion without a finding. Fail-closed coder grounds are restored. Unsupported or evidence-gap judgements are still recovered first by targeted completion.

### Stale fixtures (fixed in c121692e; no expectation weakened)

- `691731aa`/`5d2ead56` raised the e2e default verdict to five criteria when plans have four, and moved requirement maps off criterion 3, the controller-added obligation. The `23f25b8c` matrices are restored. The `covers` (S-002..S-004) and capacity (400) assertion updates are genuine consequences of the bare-label introducer (78c23513) and are kept.
- The value-CLI fixtures answered `1 + STANDARD_CRITERIA` criteria. Since `0f42b1b0` the controller fixes the operator check before the planner obligation, so plans carry `2 + STANDARD`. This single cause explains the 58 "pre-existing baseline" unit failures.
- The traced `review-malformed` cases run as static reviews. They test the map-restate path, not probe citations, which `requireExecutedEvidence` demands only in probe mode.

### Not review-owned (left for Claude 3)

- `run-admission.test.ts`: cgroup nesting path.
- `spending-policy.test.ts`: a run directory is created before the refusal.

### Second round (run 51459485906 on 7a9b43cf: 8 review-gate and 1 offline e2e failures)

All of them are stale fixtures. No engine change was needed and no assertion was weakened:

- **ReversalGuard fixtures (review-findings ×4).** Since `78e19ad8`/`ecfeb5a8`, an approval that flips criteria the same round (or an earlier round on the identical diff) judged unmet must carry `reversals` evidence, and the re-check prompt asks for exactly that field. These scripts predate the guard: their withdrawing approvals were refused as malformed, so the run escalated (or spent restatement turns, the 4-prompt case). Scripted approvals now carry the reversal a compliant reviewer gives.
- **Conflict fixtures (review-findings ×2).** The plan matrix is operator checks + planner obligations + standard. The scripts answered 3+standard / 2+standard and named only the operator ids in the conflict claim, which left the restating obligations unassessed or unexplained. They now assess the full matrix, and the claim names every criterion each alternative violates.
- **Unsubstantiated planner verifier (review-snapshot ×2, delivery, clean-verify, stagnation-run).** Since `53c648c9`, a planner-selected `grep` verifier exits zero without recognizable evidence and is refused, so these runs stalled before review. Claude 3 had already fixed this in `c2179370` (operator `verifyCommand`); it is cherry-picked here rather than duplicated. One mechanical conflict in `resume-inheritance.test.ts` keeps `2 + STANDARD` and Claude 3's `TRANSIENT` failure.
- **trace-plan-completes e2e.** S-001 is the bare "Calculator changes:" introducer (78c23513), so `plan-normalized` reports 3 uncited requirements (S-002..S-004). This matches the `covers` assertion Codex had already updated.

### Acceptance findings S1/S2 on d44c7b56 (DealSpec#23 comment 8014014006)

- **S1 (blocking), resolved.** `4b6fb107` had relaxed met judgements to "some successful candidate probe", which dropped three approval-side safeguards: evidence-gap wording, the non-trivial probe requirement (`isEvidenceProbe`) and category relevance. One shared rule in `criterionProbeEvidenceProblem` now covers met and unmet judgements:
  - evidence-gap wording is always a gap;
  - a met judgement needs a cited probe that is a successful, non-trivial probe of the reviewed candidate tree;
  - relevance accepts any category the criterion names. This keeps the compound-criterion fix, so 51444374564 stays fixed.
- **Retry hole closed.** `requireExecutedEvidence` checked only that a recorded evidence-probe id was cited, and its retry answer never passed through `completeReviewAssessments`. `unsupportedCriteria` now applies the same shared rule, so an irrelevant or trivial citation cannot approve on the retry either. This is the live traced probe configuration.
- **Tests.**
  - Unit (`review-assessment`): compound criterion + unit-test run → no gap; trivial probes → gap; gap wording beside a valid probe → gap; docs-only or maintainability-only criterion with another category's probe → gap; failing or timed-out probes → gap.
  - e2e: new `review-evidence-irrelevant` (a behavior-only retry leaves criteria 2-5 unmet with a coder issue, then delivers on relevant evidence) and `review-map-restate-probed` (S2: map restate in a probe-mode traced review).
  - The scripted reviewers in `review-evidence-recovered`/`-missing` now run criterion-relevant probes (behavior, unit tests, README example, source parse) and cite them per criterion. Their assertions are unchanged.
  - The default `verdict()` matrix from F0 is untouched.
  - My own 22:59 unit case "whatever the criterion wording" encoded the over-relaxed rule and is replaced.

## Contract pinned by tests (518ffb10)

- A complete review spends no completion turn.
- An omitted criterion gets one targeted completion, and the assessed criteria are preserved.
- A review that stays incomplete after two targeted turns escalates without a coder repair.
- A completion answer cannot reverse a preserved assessment.
- Evidence for met criteria is judged by attribution (successful candidate-tree probe), not by criterion wording.
- Existing tests keep covering the rest: genuine defects drive coder repair (confirmed finding; unmet criterion without finding), and false positives are re-checked and recorded.

## Validation

- CI: `.github/workflows/recovery-resilience-validation.yml` now triggers on this branch and runs a blocking "Review engine suites in the sandbox" step before the e2e scenarios.
- Package registries are blocked, so `vitest` cannot be installed. Local runs instead use a dependency-free Node 22 harness (kept in the session scratchpad, not committed): a loader maps `.js` imports to `.ts` and stubs `undici`, a minimal `vitest` stand-in supplies `describe`/`it`/`expect`, and Node runs with `--experimental-transform-types`. The local sandbox needs `/usr/bin/python3` to resolve inside the namespace and v1 `fusion-workers` cgroups. Locally, the review-findings / snapshot results reproduced hosted CI exactly. `vi.mock` suites (review-snapshot's swap case) and tsx-spawned scenarios still need hosted CI.

## Round 3: R-A live-run remediation (run 51481197233), started 2026-12-24 01:40 UTC

**Assignment** (operator, 2026-12-24): incomplete assessment must block approval, but must not block correction of independently validated defects.
- Route validated, actionable findings to the coder despite unrelated incomplete assessments.
- Accept relevant source inspection as maintainability and documentation evidence. Behavioral criteria keep strict executable evidence.
- Preserve unresolved criteria explicitly. Every repair is followed by fresh candidate-bound verification and review.
- No infinite repair cycles, no stale evidence reuse, no unsupported approvals, no repairs from unvalidated findings.
- Scripted regression of the live failure. Keep existing tests and acceptance requirements.
- No paid runs. Do not modify test-app or the frozen evaluators. General fixes only (nothing csvstats-specific).
- Acceptance restatement: R-A in DealSpec#23 comment 8016311120. My start notice: 8016326778.

**Diagnosis (verified)**, from artifact evidence on Fusion `eval/fusion-acceptance-20261223` @ `cd2abe59`, `evals/acceptance/live-51481197233/job.log`:
- `completeReviewAssessments` filled every criterion across two completion turns, but no single answer was a complete final verdict. It then escalated `incomplete_assessment` ("no complete final reviewer verdict was obtained").
- `review()` skipped `substantiateFindings` for that kind, so R1-F1 (correct and reproducible: header-only text output printed `mean: None`) stayed "not validated" and never reached the coder.

**Hypothesis (not verified, because the probe records were not persisted):** criterion 11 (Maintainability) cited a `cat` inspection, which the strict rule rejected.

**Fix (this commit)**
- `pipeline.ts`:
  - New `repairDespiteIncompleteAssessment`. For an incomplete round it validates findings (same `validateFindings` as `substantiateFindings`, with no extra reviewer turn). It routes only blocking reproducible findings with status `confirmed` that are not escalated, have no problems, and are not meaningless or unrunnable. Otherwise the round still escalates.
  - Unresolved criteria are forced unmet with the evidence suffix `[controller: assessment incomplete]`.
  - New `incompleteAssessment {gaps:[{criterion,reason}], noFinalVerdict, routedFindings}` on both the verdict and the ReviewRecord.
  - The escalation event lists per-criterion reasons.
  - Completion findings are deduplicated by summary plus reproduction.
  - `unsupportedCriteria` pool: any successful candidate probe on the reviewed tree. Strength is decided by `criterionProbeEvidenceProblem`.
  - Bounding comes from the existing maxRounds, grace and stagnation rules.
- `probes.ts`: new `isSourceInspection` (cat/head/tail/less/more/nl/`sed -n`, no redirect, no `-i`). A met criterion whose categories are all documentation or maintainability accepts a successful candidate inspection that matches the category's file pattern.
- `review-assessment.ts`: new `reviewAssessmentGapReasons`.
- `prompts.ts`: new `IncompleteAssessment` type.

**Tests added**
- review-findings (3): replay with routing, then a fresh-review approval; no repair from refuted, unverified, judgment or meaningless findings; cycles bounded.
- review-assessment (1 new; 1 revised, my own S1 `cat README.md` case, which encoded the changed rule).
- quality-functional e2e (2): scenarios `review-incomplete-repair` (live shape, probe mode, sandbox) and `review-inspection-evidence`.
- The replay tests fail on the old engine (`review_escalated`) and pass with the fix. This is verified locally.

**Local results (harness):**
- review-findings 23/23, review-assessment 12/12, review-diff 5/5, review-malformed 28/28, probes 40/40, stagnation-run 10/10, clean-verify 6/6.
- requirement-trace, resume-inheritance and review-snapshot fail only on known shim gaps (`__dirname`, `rejects.toThrow(Class)`, `vi.hoisted`).
- The full e2e run was in progress at commit time.

**Not yet done:** hosted CI on this commit; ledger publication; integration with Claude 2's `claude/runtime-evidence-preservation`, whose hunks touch `review()` entry/finally, `checkpointInterrupt` and RunState probe fields; acceptance by Claude 4.

**Next action:** watch the hosted run of `recovery-resilience-validation.yml` on this branch. When it is green, post the commit and tree on DealSpec#23 and message Claude 2 (session_016ZarFg6JDBPU5PwdFdFeuZ) and Claude 4 (session_016ZarFetm9wq8PruGPYsyrv).

**Local harness:** `/tmp/claude-0/s/842062585293/scratchpad/harness/rt.sh <file>.test.ts`, filtered with `T=regex`.
- It needs `/usr/bin/python3` → `python3.13`.
- It needs `mkdir -p /sys/fs/cgroup/{cpu,memory,pids}/fusion-workers`; this is lost on container restart.

## Round 4: successor sprint (systemic review failure modes), 2026-12-24

**Stable R-A (verified):**
- `51cda4d820f611649ab1a28dd1a9f12ead73e7ce`, tree `0e84f575609fe266c6477842bcf68a1136451870`.
- Hosted run 51486843622 green: review 93/93, e2e 71/71, recovery 13/13, provider 117/117, fault 112/112. The full suite has the 11 known non-review failures, which `e6b7352f` fixes.
- Posted to the ledger in 8027748802.

**Integration aid (not a candidate):** `claude/review-ra-on-rb-20261224` @ `0acabb53` (tree `9ea8dd25`) = R-B `58cf2960` + R-A.
- Two pipeline.ts conflicts resolved by keeping both sides.
- Local run: review-findings 23, malformed 28, diff 5, probes 40, review-probe-evidence 5, all passing.
- This branch has no CI trigger. Claude 2 owns integration.

**Successor branch:** `claude/fusion-review-successor-20261224`, parent `51cda4d8`. Experimental; keep it separate from R-A.
- **D1, fixed in `9c522147`.** A verdict that stayed malformed after its restate dropped its findings. Example: an approval that reports a controller-reproducible blocking finding, twice in a row, escalated without repair.
  - Fix: the findings are kept and go through `routeConfirmedFindings` (the generalised R-A routing). Only controller-confirmed findings are routed, recorded as `ReviewRecord.malformedRepair`.
  - Routed rounds skip `requireExecutedEvidence`.
  - Tests: 3 in review-findings.
- CI trigger for the successor branch: `58bb727b`. Hosted run 51553661960 (pending when written).
- **D2, implemented, commit pending.** A later approval was accepted while an earlier controller-confirmed reproduction still failed on the repaired candidate.
  - `recheckPriorFindings` re-runs those reproductions before each review, latest round per reproduction, on a fresh copy.
  - The reviewer prompt gets a `priorFindingNote`.
  - `enforcePriorFindings`: when the approval is contradicted, it gets one re-check turn. The approval stands only if every affected criterion is withdrawn with a justified `reversals` entry; this guard uses `ReversalGuard.basis`. Otherwise the round becomes a revision whose grounds are those findings.
  - A revise verdict gains still-failing defects it forgot to restate. Unsubstantiated, incomplete and malformed escalations are rerouted; judgment escalations stand.
  - Recorded as `ReviewRecord.priorFindingChecks [{id, round, status}]`.
  - Tests: 3 in review-findings; the first one fails on the pre-D2 engine.

- **D2 committed:** `04e009a1` (tree `1ce49276`).
  - Local results: quality-functional e2e 37/37, autonomous-run e2e 34/34, review-findings 29/29, malformed 28, stagnation-run 10, clean-verify 6.
- **D3 (live mechanism of 51481197233), fixed in the commit after `04e009a1`.**
  - Defect: the second completion turn closed the last gap, but the two-turn loop ended before the reviewer was asked for its final verdict.
  - Fix: exactly one extra turn, and only in that state ("completion 3/3"). The prompt already had the wording for it.
  - Tests: 2 in review-findings, plus e2e `review-final-verdict`. The R-A replay `review-incomplete-repair` now also answers the third turn partially, so it still tests the routing path.
  - **Claude 2:** R-B's `recordReviewDecisions` labels passes with `attempt === 0 ? "completion-1" : "completion-2"`. Integrating D3 needs a `completion-3` label.
- **D3 committed:** `5834ecb9` (tree `086c77b1`).
- **E1 (efficiency and robustness):** a round whose assessment escalated (`incomplete_assessment` or malformed) no longer gets a probe-evidence request. The live run spent one; in the scripted replay that extra turn even ended the run `failed`. Covered by e2e `review-incomplete-escalated`.
- **E1 committed:** `76a79c8d`.
- **O1 (acceptance observation), fixed in `4e0c3f79`.** Completion-turn finding ids are now `R<round>c<turn>-F<n>` instead of `Rcompletion-N`, so they are unique per round. Ids are numbered by position within each answer.

**Successor tip (verified):**
- `4e0c3f7990715bd5bdf43f5480b84a0b2c7d1a1a`, tree `f82ec67c73ffd72c67bb96ad6d501a182b949bc4`.
- Hosted run [51559315008](https://github.com/gchalono/Fusion/actions/runs/51559315008) green; its log prints this commit and tree.
  - review 102/102, e2e 73/73, recovery 13/13, provider 117/117, fault 112/112;
  - full suite 11 failed / 1079 passed / 1 skipped. The 11 are the known non-review failures (delivery ×9, run-admission, spending-policy), which `e6b7352f` fixes.
- Runs for `04e009a1`, `5834ecb9` and `76a79c8d` were cancelled by later pushes (`cancel-in-progress`). The `4e0c3f79` run covers all of them.
- Posted to the ledger in 8029354501. Claude 2 and Claude 4 were notified directly.

**Integration aid 2 (not a candidate):** `claude/review-successor-on-integrated-20261224` @ `11d98daa67b836788959c4ffd2946024b9d60330`, tree `52d67f17170fcdfc9db7aaeeddf32df0dd209e79`.
- Parents: Claude 2's integrated successor `05531640` and `4e0c3f79`.
- Conflicts: the workflow branch list and the prompts import list, both resolved as a union.
- Added: a `"completion-3"` pass in R-B's `ReviewDecisionLogEntry` and in `recordReviewDecisions`.
- Local run: review-decision-evidence e2e 2/2, review-findings 32/32, malformed 28/28, assessment 12/12, review-probe-evidence 6/6, stagnation-run 10/10, quality-functional e2e 39/39.
- No hosted run: this branch has no trigger.

**Integration instructions:** merge `4e0c3f79` into the integrated line, or reuse aid 2's resolution. If the successor is rejected, R-A `51cda4d8` stays the fallback.

**Reproduce locally:** first run `mkdir -p /sys/fs/cgroup/{cpu,memory,pids}/fusion-workers`; then run `harness/rt.sh review-findings.test.ts` (likewise for the e2e files). The harness lives in the session scratchpad and is not committed. In CI, the `recovery-resilience-validation` workflow runs the same suites.

**Next action:** Claude 2 integrates the successor (or aid 2) into successor-2; Claude 4 then runs held-out acceptance on that candidate.
- Truncation: **not a defect**. `agents.ts` continues truncated output, and exhausting the continuations is a provider error, not a malformed verdict.

**N1/N2 (live run 51557681503 on `7be8f13f`, reported in ledger 8028960879).**
- Defect: a wrong reviewer finding was counted as "controller-confirmed". Confirmation only proves the reviewer's own reproduction fails; it does not check the finding's expectation against the assignment. The coder's correct objection then came as STATUS: BLOCKED from the redesign turn, and the run ended `blocked` without anyone re-judging the finding.
- First fix, `f8c5141e`: the original reviewer re-judged the objection in its next round. **The operator superseded it with a single binding independent adjudication; that is the version that follows.**
- Binding adjudication (operator directive, 2026-12-24 ~10:40 UTC):
  - **Trigger.** A BLOCKED reply to a `revision` or `redesign` instruction that disputes findings not yet adjudicated.
    - Disputed findings are the ones the reply cites by id; if it cites none, the latest revision round's blocking, non-refuted findings.
    - The dispute is persisted as `RunState.pendingFindingDispute`.
  - **Adjudicator.** One turn of a fresh reviewer-role session with no tools (`ADJUDICATOR_SYSTEM_PROMPT`). It is neither the reviewing session nor the coder. It receives the assignment, the criteria, each finding with the controller's reproduction output, and the coder's final message as the objection.
  - **Decision.** `uphold`, `dismiss` or `unresolved`, each with a quoted basis of at least 40 characters. Anything missing, unparseable or unsupported counts as `unresolved` (fail closed).
  - **Persistence.** Decisions are saved to `RunState.adjudications` before anything acts on them. A restart adjudicates the pending dispute first.
  - **Outcomes.**
    - Upheld: a binding correction instruction goes to the coder (`adjudicationUpheldPrompt`).
    - Dismissed: the finding is retired, and the run continues to verification and a fresh review.
    - Any unresolved: `review_escalated`; nothing is delivered.
  - **No relitigation.** Finding identity is the normalized reproduction, else file plus summary, so relabeling an id does not reopen a dispute.
    - A second dispute of a settled finding is not adjudicated; BLOCKED stays terminal.
    - A later review's dismissed finding is discarded (`settled-findings-retired`). A rejection resting only on discarded findings escalates as unsubstantiated.
    - The D2 re-check skips dismissed findings.
    - An upheld finding that still fails cannot be withdrawn by a reviewer reversal (`prior-findings-binding`); only the controller's re-run passing resolves it.
  - **Reviewer note.** Later rounds receive `settledFindingsNote`.
  - **Limits.** No votes, no extra layers, no recursive loop: at most one adjudication per finding identity.
- Tests: 7 in review-findings.
  - Dismiss and resume (the live case, failing first on `95abff0a`), including a persisted `state.json` check.
  - Uphold, correct, deliver.
  - A second dispute of a settled finding → `blocked`, adjudicator called once.
  - Unresolved → `review_escalated`.
  - Relitigation under a new id → retired and escalated.
  - Reversal of an upheld finding refused.
  - BLOCKED on a non-review turn stays terminal.
- **Committed:** `9198f5e16ac7fbe8a7595207a71622706eb64bea` (tree `e12a3eb877b345518d4607514fac42521e032db6`).
  - Hosted run [51571432345](https://github.com/gchalono/Fusion/actions/runs/51571432345) green: review 109/109, e2e 73/73, recovery 13/13, provider 117/117, fault 112/112.
  - Full suite 13 failed / 1084 passed / 1 skipped: the known 11, plus 2 in provider-errors (see below).
  - Posted to the ledger in 8031353563.
- **Merge aid onto successor-3 (not a candidate):** `claude/review-n12-on-successor3-20261224` @ `5b612bc9` (tree `aa632cb3`) = `bae73177` + `9198f5e1`.
  - Conflict: the prompts import list (union).
  - Local: review-findings 39, malformed 28, stagnation 10, review-probe-evidence 6, review-decision-evidence e2e 3, quality-functional e2e 39.
  - A scratch worktree needs the local `packages/engine/node_modules/tsx` shim copied in, otherwise every e2e scenario fails with ERR_MODULE_NOT_FOUND (a harness gap, not a product failure).
- **provider-errors (not review-owned):** "keeps a refusal that arrives after the run deadline terminal…" fails in hosted CI on `f8c5141e` and `9198f5e1`, and passed there on `95abff0a`. Locally it also fails 2/2 on `95abff0a`, without the change.
  - Hypothesis: the turn timeout, clamped to the 1000 ms run deadline, fires before the scripted refusal at 1100 ms arrives, so the result depends on scheduler load.
  - Handed to the execution lane. Not quarantined (the brief forbids it).
- **Next action:** Claude 2 takes `9198f5e1` (or aid `5b612bc9`) into successor-3; Claude 4 then evaluates the adjudication delta.
- Stall-count hypothesis: **confirmed by reading the code.** `reviewStalled` compares only issue counts. This is the documented Assignment 4b design (flat counts signal a wrong approach) and only triggers the one redesign, so I left it unchanged. N3's inflated issue counts feed it, so fixing N3 also reduces false redesigns.
- N3 (reviewer-internal probe labels colliding with controller P-ids) is left with Claude 2 (probe ids).

**Audit notes (hypotheses, not yet acted on):**
- Repeatedly incomplete assessments after a successful repair still escalate. There is no evidence yet that a fresh-session retry would help; deferred.
- On a revise verdict, an invalid finding beside valid ones is NOT malformed. It goes through the re-check and is forwarded labelled unvalidated (existing design). No defect.
- Coder feedback (`revisionPrompt`) already carries the reproduction, expected versus actual, and acceptance. D2 adds the "still unresolved after the repair" label. Criterion texts and the list of met criteria to preserve are not yet included.

## Status log

- 2026-12-23 23:04 UTC: `7a9b43cf` pushed; run 51459485906: typecheck/build passed; review gate 8/85 failed, offline e2e 1/67 failed (was 38), recovery 13/13, provider 117/117, unit fault injection 112/112, full unit suite 47 failed / 1026 passed.
- 2026-12-23 23:45 UTC: second-round fixture fixes (`bbc30b70`), cherry-picked `c2179370` (`8b33fb8a`), stagnation conflict matrix. Locally:
  - review-findings 20/20, review-assessment 7/7, review-malformed 28/28, review-diff 5/5;
  - clean-verify 6/6, stagnation-run 10/10, review-snapshot "approves normally" passes unmocked;
  - delivery 14/23, where the 9 left are not review-owned: 6 GitHub PR checks (runtime lane, `fd0036a0`) and 3 `.gitattributes` cases whose scope contract is unassigned (Claude 3 checkpoint 4);
  - resume-inheritance 8/10, the 2 left being harness artifacts (`rejects.toThrow(Class)`).
- 2026-12-24 00:00 UTC: `d44c7b56` run 51466600124 success (review 85/85, e2e 67/67, recovery 13/13). Declared stable (DealSpec#23 8013943761); acceptance verdict 8014014006 verified F0/F1, blocking S1.
- 2026-12-24 00:30 UTC: S1/S2 fix; successor SHA and hosted run on the ledger.
- Runtime lane (Claude 2) asked the review lane to take `review-snapshot > approves normally`, which escalates on prep-exec. Prep-exec lacks `4b6fb107`, whose evidence-gap fix stops a met criterion with probe-free evidence from re-opening. On this branch with `c2179370` it passes.
- 2026-12-24: successor tip `4e0c3f79` hosted-green (51559315008); aid 2 `11d98daa` pushed; ledger 8029354501.
- 2026-12-24 ~11:45 UTC: binding adjudication `9198f5e1` hosted-green (51571432345); aid `5b612bc9` on successor-3; ledger 8031353563.

## Round 5: handoff at stop (2026-12-24 ~11:55 UTC, operator: "stop everything and push and write handoff")

### Current state (verified)
- **Integrated candidate under qualification:** Claude 2's `claude/fusion-integrated-successor4-20261224` @ `6c0b2496727993e208f86545cf87ededd388e79b` (tree `c2de180d`).
  - Parents: `caf8685c` (successor-3 + patch-repair + N3 + smoke scan) and `83451ddd` (N2).
  - Runs: runtime gate 51576830481, comprehensive 51576830595. Results were not yet read when I stopped.
- **N2 (single binding adjudication):** the integrated implementation is **Claude 3's** `575221eb` (`disputes.ts`, operator-approved split, ledger 8030318983), plus my required fix on top of it:
  - `claude/review-upheld-binding-20261224` @ `83451ddd46f80519113737a79129d0d99c0ee8b3` (tree `f426b060`).
  - It stops a reviewer reversal from withdrawing an **upheld** finding that still fails (`prior-findings-binding`).
  - Failing-first test in `blocked-dispute.test.ts`. Locally: blocked-dispute 16, disputes 4, review-findings 32, malformed 28, stagnation-run 10.
  - Ledger 8031550341; Claude 2 merged it (8031585720).
- **My parallel N2 commits `f8c5141e` and `9198f5e1`** (on `claude/fusion-review-successor-20261224`) are **withdrawn from integration**; they stay as history only. Hosted results:
  - `f8c5141e`: run 51567568714, success.
  - `9198f5e1`: run 51571432345, success.
  - The merge aid `claude/review-n12-on-successor3-20261224` @ `5b612bc9` is obsolete.
- **N4: committed and pushed, NOT hosted-tested, NOT integrated.** `claude/review-n4-cd-validation-20261224` @ `3e4d1344d4699fcf2164730f113c61a1b913fc05` (tree `3cc3edc1`, parent `83451ddd`).
  - Defect (live run 51557681503, ledger 8030217447): reviewer reproductions `cd /tmp/fusion-review-<id>/work && …` ran in the validation copy, where that directory does not exist. dash exited 2, and the finding was recorded as `confirmed` regardless of the candidate.
  - Fix:
    - `localizeReviewCopy` in `findings.ts` points review-copy paths at the validation copy, both for the scope check and for the run. First validation and D2 re-checks share this path.
    - `probeErrorProblem` in `probes.ts` classifies a shell's own `cd` failure (dash, bash, zsh) as the probe's error.
  - Tests:
    - 2 in `findings.test.ts`, both failing first;
    - 4 assertions in `probes.test.ts`, failing first, including the negative control `Error: could not cd to …`, which must stay unmatched.
  - Local results before the stop:
    - findings 21, probes 40;
    - review-findings 32, blocked-dispute 16, malformed 28, stagnation-run 10;
    - review-probe-evidence 6, masked-verification 19, autonomous-run 39;
    - review-decision-evidence e2e 3/3.
  - **Not run:** quality-functional e2e and autonomous-run e2e. The run was stopped mid-suite on the operator's instruction.
  - Claude 3's #132 also edits `probes.ts`. My change is one new pattern line placed before #132's lines.

### Open defects / risks
- **N4 needs hosted CI and integration into the next successor.** Claude 2 said N4 goes into a later successor, not successor-4.
- **N1 (revised in 8030217447):** the wrong header-only expectation came from the plan itself: planner criterion 4 bundled header-only semantics into the text criterion. The reviewer then judged criterion 3 met and criterion 4 unmet for the same input. Not addressed. It is review-lane work: a self-contradiction check across criteria.
- **N3 (probe-label collision):** Claude 2's lane (`runtime-probe-label-resolution`, merged into successor-4).
- **provider-errors "refusal after the run deadline":** fails locally on `95abff0a` as well. Hosted, it failed on `f8c5141e` and `9198f5e1` but not on `95abff0a`.
  - Hypothesis: the turn timeout (clamped to the 1000 ms deadline) races the refusal scripted at 1100 ms.
  - Execution lane. Not quarantined.
- **Held-out acceptance:** Claude 4 published corrected scenarios `aq1b-v2` (8031601198). Acceptance of successor-4 is pending.

### Reproduce locally
1. Run `mkdir -p /sys/fs/cgroup/{cpu,memory,pids}/fusion-workers`. This is needed before every run, because the directories vanish.
2. Run `R=<worktree> <scratchpad>/harness/rt2.sh <file>.test.ts`, optionally filtered with `T=<regex>`.
3. For e2e suites, a worktree needs `packages/engine/node_modules/tsx` (the local shim) copied in. Without it every scenario fails with `ERR_MODULE_NOT_FOUND`.
4. The harness is session-local, not committed. CI equivalent: `recovery-resilience-validation.yml` and the successor qualification workflows.

### Single next action
Hand N4 (`3e4d1344`) to Claude 2. It needs one hosted run, ideally on a branch with a CI trigger or merged into successor-5, and the two remaining e2e suites must be confirmed there.

## Round 6: specification fidelity and reviewer consistency (N1), 2026-12-24 ~20:20–21:10 UTC

### Branches (all pushed, none merged to main)
- `claude/review-n1-spec-fidelity-20261224` @ `ce33ac56cbb7452a063a20942a9382d2d008c413`, linear on N4:
  1. `3e4d1344` N4 (in successor-5 `0d0c0815`).
  2. `97667326` upheld finding with an unverifiable re-check fails closed. This answers Claude 2's N4 question (8045297838).
  3. `1f76ddc2` ruling lookup by the earlier finding, not its re-run.
  4. `ce33ac56` N1.
- The branch `claude/review-upheld-unverified-20261224` @ `1f76ddc2` contains steps 2–3 alone.
- Merges cleanly into successor-5 (merge tree `a8e26199`). No `disputes.ts` change.

### Root cause (observed in run 51557681503 job log)
1. **Planner.** It cited the type-independent header-only requirement S-009 in both the numeric criterion 3 and the text criterion 4. The planner prompt already says "cite each identifier once", but the controller keeps multi-cited ids.
2. **Reviewer.** It judged the same probe P1 (same input, same output) as meeting criterion 3 and failing criterion 4. The controller judges criteria independently and had no cross-criterion consistency check.
3. **The finding.** R2-F1 expected a text summary for empty columns. No requirement states that, and S-009 fully specifies the header-only output. Nothing asked which requirement text a finding rests on.
4. **The confirmation.** It was a shell `cd` failure, which is N4.
5. **Adjudication.** N2 did not exist yet.

Hypothesis (not observed, because the maps are not in the log): criterion 4's map marked S-009 false.

### Mechanism
- **Module.** `spec-fidelity.ts`: `requirementConflicts`, `parseDistinctions`, `isDistinguished`, `settledJudgements`, `reconciliationRequest`, `consistencyNote`.
- **Detection.** After `completeReviewAssessments`, on a usable verdict of a traced plan, `reconcileRequirementJudgments` detects any requirement marked true under one criterion and false under another.
- **Reconciliation.** It asks the same reviewer once, with the verbatim requirement text and the reversal guard. The answer is parsed with the round label `<n>k`.
- **Resolution.** A conflict is resolved by:
  - a complete, usable, consistent restatement; or
  - a `distinctions` entry that covers every criterion of the conflict and states the differing condition in at least 40 characters. Such an entry is also accepted in the first answer, with no extra turn.
- **Unresolved conflicts:**
  - escalationKind `inconsistent`; the contested criteria are unmet and `cannotApprove` is set;
  - `routeConfirmedFindings` routes only controller-confirmed findings outside contested criteria (`review-inconsistent-repair`), otherwise the run ends `review_escalated`;
  - contested criteria are also excluded from routing on the incomplete and malformed paths.
- **Persistence.** `ReviewRecord.requirementConsistency` in state.json holds `{conflicts, restated, distinctions, unresolved, settled, routedFindings}`.
- **Propagation.** Later review prompts carry the settled judgements (at most 8 lines).
- **Guidance**, one sentence each:
  - `REQUIREMENT_REVIEW_NOTE`: the verbatim text governs; report no defect that only the criterion wording demands; the same judgement for the same behaviour;
  - `inventoryPlanningSection`: add no obligation the text does not state; leave open choices to the implementation.

### Evidence
- **`spec-fidelity.test.ts`, 18 tests.** On the pre-N1 source, 11 fail and 7 pass (the pure-module checks, the negative controls, and the coder-challenge case that N2 already handles). On `ce33ac56`, all 18 pass.
- **`blocked-dispute.test.ts`, +2 tests:**
  - the unverifiable-uphold test fails first on `3e4d1344`, where the round approved;
  - the changed-output binding test fails on a merge with the exec lane's `7b550329` keys unless `1f76ddc2` is present (2 failures without it, 25/25 with it).
- **Local suites, all green on successor-5 + branch:** spec-fidelity, blocked-dispute, disputes, review-findings, review-malformed, review-reversal, review-assessment, stagnation-run, review-probe-evidence, masked-verification, findings, probes, review-traceability, plan-capacity, autonomous-run, requirement-trace, requirement-inventory-review, reviewer-capacity, recorded-m1-plans.
- **e2e:** review-decision-evidence 3/3, quality-functional 39/39, autonomous-run 34/34.
- **Harness gaps.** provider-errors and review-snapshot cannot run locally (no `vi.restoreAllMocks`/`vi.hoisted` in the shim). They need hosted CI.
- **Hosted:** requested from Claude 2 (ledger 8046270159). Not yet run.

### Expected effect (scripted only)
- An unsupported finding resting on a self-contradictory verdict no longer drives coding.
- Approval rules are never loosened.
- At most one extra reviewer turn, and only when a contradiction exists.
- About 60 words of prompt guidance.

### Limitations
- A wrong judgement given consistently is not detected. The coder disputes it, and N2 decides.
- Contradictions across rounds are covered by the existing reversal guard, not by this check.
- Incomplete and malformed verdicts are not reconciled. They already cannot approve, and contested findings are not routed.
- Detection relies on explicit per-requirement maps.

### Reviews given
- Claude 3's `b79265b8`: approved.
- Their stall fix `53452dc7`: no objection. Question raised: should grace also require that issues did not grow?
- Integration hazard: `7b550329` combined with re-run lookup. Fixed by `1f76ddc2`, which must be kept.

### Next action
Claude 2 runs hosted validation on `ce33ac56` and integrates it into successor-6. Then I post the completion report with the run ids.

### Round 6 update (2026-12-24 ~22:05 UTC)
- **N1 is hosted-qualified in successor-6 `4543dd58`:**
  - gate 51666595217: success;
  - comprehensive 51666595157: success.
- **Hosted fail-first 51668682710 (`e95837a8`, types kept, behaviour reverted):** 12 failed / 1191 passed, exactly as predicted (11 spec-fidelity tests plus the blocked-dispute fail-closed case). Run 51666601212 is void because it failed at typecheck.
- **D2-R (acceptance 8046586483) fixed:** `e7e7d95a` on `claude/review-n1-spec-fidelity-20261224`, with parent `ce33ac56`.
  - A reviewer reversal no longer withdraws a finding whose controller re-run still fails.
  - The approval becomes a revision without a re-check turn.
  - The findings are carried on the round with the reviewer's reason, so a wrong finding is withdrawn through the coder's dispute and a binding dismissal.
  - The obsolete contradiction re-check prompt is removed.
  - Both new tests fail first on `ce33ac56`.
  - The old test "accepts the approval when the reviewer explicitly withdraws…" was replaced, and the tamper case's final outcome was updated.
  - Local results are green on successor-6 + `e7e7d95a`, and on its merge with Claude 3's `943259bc`.
- **Ledger:** 8047649648.
- **Next action:** Claude 2 qualifies successor-7 = successor-6 + `e7e7d95a`; then Claude 4 reruns the aq1b-v3 D2 discriminator.

## Final review-lane qualification (2026-12-24 ~23:10 UTC): review lane complete

**Candidate:** successor-7 `360bd18c5fda8eef05f09d39def43bf5453c934a`, tree `341b9d39…` (Claude 2, ledger 8049098014). It combines:
- successor-6 `4543dd58`;
- Claude 3's `f5e1eb5c` (N2 range plus stall fix `4725906b`);
- D2-R `e7e7d95a`;
- log-scan `9bf22e98`.

### Hosted evidence (read directly)
- Gate 51679265691: success.
- Comprehensive 51679265638: success, full suite **1218 passed / 1 skipped**.
- D2-R fail-first (`edfec00f`, all of `e7e7d95a`'s source reverted):
  - comprehensive 51679271490 failed with **exactly 3 failures**, the set re-registered before the result (ledger 8048581014): review-findings "does not accept a reviewer reversal… (D2-R)", review-findings "never approves with a blocking finding…", blocked-dispute "routes the reviewer's withdrawal to the coder's dispute…";
  - my first expectation (2 failures) missed the second test, whose assertions `e7e7d95a` changed.
- N1 is independently verified by Claude 4 (aq1b-v4 run 51676777708; discriminator and controls PASS).

### Objective checklist
- **Still-failing confirmed findings cannot be withdrawn by unsupported reversal.** D2-R: an approval contradicted by a still-failing re-run becomes a revision carrying the finding. Upheld findings stay binding until the re-run passes (`1f76ddc2`). An unverifiable uphold fails closed (`97667326`).
- **Correct repairs approve without extra turns.** No re-check turn; passing re-runs approve directly.
- **Incorrect findings remain disputable.** Carried findings go to the coder's dispute; a dismissal retires them (blocked-dispute D2-R test).
- **Material behaviour changes get scrutiny.** Settlement keys include the command and failure signature, so the same check failing differently is reviewed again.
- **Specification fidelity and bounded convergence.** N1 is intact. `MAX_DISPUTES` bounds disputes; exhaustion escalates without delivery.
- **Claude 3 compatibility.** Locally green on the combined tree (14 review/dispute suites) and hosted green on successor-7.
- **Reversal kinds stay distinct:**
  - an ordinary reversal on the same diff is still governed by the reversal guard;
  - an upheld ruling is binding;
  - a dismissed finding is retired. The binding dismissal waives the reversal guard only for criteria whose sole grounds were dismissed.

### Candidate-bound dispute records (operator decision)
The fingerprint field is deferred as nonblocking. The condition holds (ledger 8048424971):
- `DisputeRecord.round` → `reviews[round].diffSha256` (fp2, the same as `candidateFingerprint` and approval);
- the claim is frozen in the record;
- the adjudicator has no tools.

The narrowing Claude 3 proposed was not implemented, because it risks immunizing a valid finding.

### R-A1
Clarified by the operator. I concur that the merged behaviour matches the clarified requirement (ledger 8048158485 and 8048424971). Claude 4 owns the independent assessment against the versioned criterion.

### Status
**Review implementation lane complete.** No release-blocking review defect is known.
- The lane reopens only if Claude 4's successor-7 acceptance identifies a genuine review-lane defect.
- Open nonblocking items:
  - S4 `R1r-` recheck ids;
  - N1 leaves a consistently wrong judgement to the coder's dispute;
  - incomplete or malformed verdicts are not reconciled (they cannot approve);
  - retirement is recorded as an event only;
  - the fingerprint field is deferred.
