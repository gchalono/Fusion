# M1 engineering handoff — Artifex / Fusion `fn run` (2026-12-23 ~04:15 UTC)

This document is self-contained. A successor agent (Codex, a new Claude session, or anyone else) can resume from it without reading earlier conversations. The author was Claude-1, the lead coordinator and M1 integration owner.

## 1. Objective and constraints

- **Project.** Fusion (`gchalono/Fusion`) is an autonomous coding orchestrator. `fn run` plans, codes, verifies and reviews in a bwrap sandbox, then delivers a draft PR.
- **Milestones.** Production comes before research.
  - **M1:** the installed CLI completes the Ledgerline external-repo assignment with a verified draft PR.
  - M2: reliability.
  - M3: production qualification.
  - M4: research, only after M3.
- **M1 authorization.** The operator authorized one live Ledgerline assignment:
  - $4 internal reservation ceiling, $2 target;
  - sequential requests, bounded outputs, no automatic paid reruns;
  - conservative pre-request reservations retained.
- **Live runs already spent.** Run 51223296713 cost $0. Run 51236857612 cost $0.0239.
- **Any further live run needs fresh, explicit operator approval.** No paid inference is authorized now.
- **Standing rules.**
  - No merges into `main` or `claude/production-successor`. The production merge freeze holds until the #88 CI trigger line lands, which is deferred until after M1.
  - No publishing.
  - No weakening of sandbox, verification or acceptance.
  - No changes to DealSpec or Ultra code. The DealSpec repo is used only for the ledger issue.
  - No protected evaluation leakage.
  - Never ask the operator to paste secrets.
  - Draft PRs #41, #45, #96, #110, #111 and #112 are never merged. Mark evidence VOID rather than deleting it.

## 2. Exact identifiers

| What | Where |
|---|---|
| Engine fix branch | `gchalono/Fusion` `claude/m1-planner-obligations`, tip **`1c7cd1f63e4eb975d6bb9ac057772e98b8b554f9`** (tree `810ba4c4…`). Two commits on base `374192597730d64bbae7c1f6cf9687deec1b7b28` (`claude/production-successor`, tree `4108c2e6…`). This file adds a third commit. |
| M1 workflow branch | `ci/m1-live-run` (draft PR #96), tip **`bb3cb23c02fc1949ea4a681b2aa76741d56275d1`**. Workflow `.github/workflows/m1-live-run.yml`. Inputs live in `.github/m1/ledgerline/` (SPEC.md, source-scope.json, dispatch.json, checks/, tests/). |
| CI run in progress | **https://github.com/gchalono/Fusion/actions/runs/51244619251**. Build-only, credential-free, candidate `1c7cd1f6`. |
| Failed live run | 51236857612 (candidate `37419259`), failed at planning, $0.0239028. |
| Claude-2 regression controls | Draft `gchalono/Fusion#112` (`claude/m1-planning-regression-controls` @ `95f30f9b`). |
| Shared ledger | `gchalono/DealSpec` issue #23. Key comments:<br>• 7978369339: Claude-2 audit P1–P4<br>• 7978456226: Claude-2's S-ID recommendation<br>• **7978724433: local Claude's empirical diagnostic of the recorded exchanges**<br>• 7978811855: Claude-1's remediation and review request<br>• final status: see end of thread |
| Live-run evidence | `m1-live-evidence` artifact of run 51236857612, held on the operator's machine at `~/m1-diagnostics/51236857612/` (exchanges.json sha256 `e7812581…`, events.jsonl, state.json, ledger.json, report.md). This host cannot reach the artifact's Azure blob host. |
| M1 execution payload | SPEC.md plus the generated permitted-files list, sha256 `4401470d…`. A copy is at `packages/engine/src/autonomous-run/__tests__/fixtures/ledgerline-execution-task.md`. |

## 3. Root cause (confirmed from the recorded exchanges, ledger comment 7978724433)

**What happened.**
- The original plan (exchange 2) had **33** acceptance criteria. The only reason it was rejected was `planned.length > 24` (plan-quality.ts).
- The correction said *"limit the plan to 24 distinct, concrete review obligations"*. No prompt had ever used the term "review obligation", the correction did not name `acceptanceCriteria`, and it did not give the count.
- The model applied the limit to **steps**, expanding them from 7 to exactly 24 and retitling the plan "Build Ledgerline with 24 obligations". It cut criteria only from 33 to 32, so the run failed.

**Contributing factors.**
- The 24-criterion limit was hidden from the first prompt.
- The system prompt demanded "one criterion per requirement (split compound requirements)", which conflicts with the limit, and it was resent unchanged with the correction.

**Losses during regeneration.** These would have passed the old gate if the count had fit:
- the general error-envelope criterion was dropped;
- the GET-by-id success case was lost;
- the PATCH "unspecified fields unchanged" clause was lost;
- amountCents went from "non-positive-integer" to "invalid" (softened);
- the literal-string criterion moved into steps only.

**Gaps in both plans.** Neither plan was complete. Missing from both: register 201, the `{"expenses":[...]}` shape, summary-route precedence, `note` included when set, the DATA_FILE default, and the summary body shape. Compound items were also under-split.

**The 24 limit itself.** `MAX_REVIEW_OBLIGATIONS` came from aggregate commit `6260b1369` with no recorded rationale. In practice it bounds the reviewer's per-criterion verdict list. The limit was kept; it was not raised.

**Classification.** Prompt and representation defect, plus a missing coverage check. It was not a validator bug or a model-capability limit.

## 4. Remediation now on `claude/m1-planner-obligations`

1. **Requirement inventory (`requirement-inventory.ts`).**
   - Deterministic IDs `S-001…`, one per list item and paragraph, each with verbatim text, line, section and nesting.
   - Compound bullets stay whole. Fenced code attaches to the preceding requirement.
   - A parent item with nested items (an "introducer") is implied when its children are cited.
   - M1 payload: 70 items, 5 introducers, so **65 requirements must be cited**.
2. **The planner cites IDs.** Each `acceptanceCriteria` entry starts with `[S-…]`. `planGate` (structural checks plus `traceDiagnostics`) is the exact function the pipeline applies to the first and the corrected plan. It deterministically rejects:
   - entries with no ID;
   - unknown IDs;
   - more than 4 IDs per entry;
   - required IDs that no entry cites.
3. **Feedback names the field and the counts.** For example: "acceptanceCriteria has 33 entries but at most 24 are allowed (the limit applies only to acceptanceCriteria; steps are not limited…)". Missing IDs are listed with line and text. The inventory is repeated in the correction. Planners are told which operator checks (OP-*) are judged separately.
4. **Capacity failure.** If required IDs exceed 24 × 4 = 96, the run fails before any model call.
5. **Reviewer.**
   - The plan carries the inventory verbatim.
   - The reviewer adds `"requirements":{"S-…":true|false}` to each grouped criterion. `parseReview` counts it as met only if every cited ID is literally `true`.
   - An approval that omits an ID is malformed, which triggers the existing single restate; there is no new model call.
   - Traced reviews bound evidence to about 25 words per cited requirement.
6. **Prompt cleanup.** "Split compound requirements" is removed. Duplicates are now detected ignoring case, whitespace and punctuation.
7. **Records.** `RequirementRecord.covers` holds each entry's cited IDs.
8. **Untraced assignments.** Single-requirement assignments (all CALC and web e2e scenarios) keep their old prompts and behavior.
9. **Not introduced.** No hierarchical planning, no extra model calls, no model change.

**Structural vs semantic coverage.**
- Citation proves only that an ID is referenced. A test pins this: a hollow plan of "[S-…] handled" passes the gate.
- Semantic coverage rests on the reviewer judging each cited ID against its verbatim text.
- This is the main residual risk; see §8.

**Why 4 requirements per entry (provisional, not optimal).**
- At k=4 the M1 payload needs at least 17 of 24 entries (7 spare). At k=3 it needs 22.
- Reviewer budget: the per-call cap is 12000 output tokens, and **reasoning tokens count toward it**. A truncated answer is an "incomplete provider response", which fails the run.
- A worst-case 29-criterion, 65-ID verdict with one quoted probe per requirement measured about 8.4k–9.8k tokens (chars/3.5 to chars/3). That leaves too little room for reasoning, hence the 25-word evidence bound.
- With the bound, the estimate is roughly 4.5k–5k tokens. **This is not yet asserted by a test.** It is deferred item D2.
- Evidence from the recorded run: the planner's completion tokens were ≤1456 per call at default effort.

## 5. Test status

**Local, on this host (no bwrap or cgroup delegation).**
- New `__tests__/review-traceability.test.ts`, which uses the real M1 payload.
- Ported `__tests__/plan-capacity.test.ts`. The `fixtures/plan-capacity.ts` oracle is byte-identical to PR #112, and every documented gap is converted into a rejection or an explicit capacity outcome.
- Existing `plan-quality.test.ts` and `requirement-trace.test.ts`.
- 42/42 pass. `tsc --noEmit` is clean.
- The autonomous-run unit suite at the first commit compared with base: base 769 pass / 80 fail, candidate 802 / 80, with **identical failing identities**. All 80 are environmental (bwrap/cgroup).
- The second commit (wording changes) was re-run only on the targeted tests.

**Not yet run anywhere.** The e2e scenarios `trace-plan-corrects` and `trace-over-capacity` in `quality-functional.e2e.slow.test.ts`. CI run 51244619251 runs them.

**Reproduce locally:**

```bash
cd packages/engine && npx vitest run src/autonomous-run/__tests__/review-traceability.test.ts src/autonomous-run/__tests__/plan-capacity.test.ts src/autonomous-run/__tests__/plan-quality.test.ts src/autonomous-run/__tests__/requirement-trace.test.ts
```

```bash
cd packages/engine && npx tsc --noEmit -p .
```

**Reading CI run 51244619251** (workflow at `bb3cb23c`):

- **`build` job.** Pack, sandbox canary, zero-spend check, exact live command refused at $0, dispatch boundary, realistic verdict on the `happy` e2e, behavioral probes, acceptance controls. All of these must be green.
- **`planning-regression` job (new).**
  - Step "Traceability e2e scenarios…" runs the whole `quality-functional.e2e.slow.test.ts`, including the two new cases. It must pass.
  - Step "Failing test identities" runs `.github/m1/ledgerline/checks/failing-identities.py`. It compares the vitest JSON of the candidate and of base `37419259` (autonomous-run, default plus slow projects, on the same runner) and **fails on any new failing identity**.
  - Full lists are in artifact `m1-planning-regression-<sha>-<run>` (`identities.txt`).
- **Live jobs.** `m1-run`, `m1-acceptance` and `m1-verdict` are **skipped** in build-only mode. Nothing needs approving.

**If a new failure appears,** check whether it is a test that encoded the old wording ("review obligation", "24 distinct") or a fixture whose task is now multi-requirement. Fix the fixture or assertion. Never weaken the gate.

## 6. Coordination state (do not assume any agent is still available)

| Agent | State |
|---|---|
| Claude-1 (author) | Ending due to the operator's credit exhaustion. |
| Claude-2 | Asked to independently review the branch (message sent; ledger 7978811855). **Review outstanding.** Owns PR #112 (tests only). |
| Local Claude | Delivered the empirical diagnostic (7978724433). Holding. Can supply sanitized recorded `acceptanceCriteria` arrays on request. |
| Claude-3, Claude-4 | Paused. |
| Claude-5 | Paused (last task: PASS review of the M1 workflow, 7977481349). |
| Codex / AltCodex | On DealSpec. Do not read AltCodex's private branch `codex/rc3-independent-release-acceptance-20261221`. Harness `codex/independent-acceptance-v2` stays untouched. Original Codex is unavailable; the operator waived its pre-execution review for M1, and that waiver is not acceptance. |

**Alternative independent reviewer** (if Claude-2 is unavailable), with no implementation duplication. Read-only review of `git diff 37419259 <tip>` on `claude/m1-planner-obligations`, checking:
- the inventory parser on adversarial Markdown;
- whether `planGate` or `parseReview` can be satisfied without coverage beyond the documented structural limit;
- that the PR #112 oracle is unchanged and the gap conversions are honest;
- the k=4 and evidence-budget reasoning;
- the CI 51244619251 identity report.

Post the verdict to DealSpec#23.

## 7. Acceptance criteria before another M1 live run (all required)

1. CI 51244619251 (or a later build-only run on the final tip) is green. That means the build job, both traceability e2e scenarios, and **zero new failing identities** against base.
2. An independent review (Claude-2 or an alternative reviewer) posts PASS, or posts findings that are then fixed, on the exact tip.
3. Recorded-plan regression (D1 below) passes: the recorded 33- and 32-criterion plans are refused by `planGate`, with the expected count message and missing IDs.
4. The reviewer output budget is confirmed by an automated sizing test (D2), or the operator explicitly accepts the residual risk or raises `MAX_OUTPUT_TOKENS`. Raising it changes the authorized "bounded outputs", so it is the operator's decision.
5. Before dispatch, `ci/m1-live-run` `dispatch.json` is set to `mode: live`, `confirm: SPEND-AT-MOST-4-USD-ONCE`, `supersede_run_id: 51236857612`, and candidate_sha/tree equal to the reviewed tip, which must be on `CANDIDATE_BRANCH`.
6. **Fresh explicit operator approval** of the protected `m1-live` environment job. Never self-approve.

## 8. Outstanding defects and deferred work, ordered by marginal value

| # | Item | Severity |
|---|---|---|
| D1 | Add the recorded planner plans as a real-model regression fixture. Ask local Claude or the operator for exchanges[2] and [3] `acceptanceCriteria` (33/32 entries), and the `steps` arrays, sanitized via the ledger. Assert `planGate` refuses both and that the new correction text names `acceptanceCriteria` and "33". Optionally also assert Claude-2's oracle reports their losses. | High (acceptance #3) |
| D2 | Add a unit test sizing a worst-case 65-ID verdict at the 25-word bound against `maxOutputTokensPerCall` with reasoning headroom. The prototype is in this handoff's §4 numbers (the measurement script built 29 criteria and 5 findings). | High (acceptance #4) |
| D3 | Semantic-coverage residual: the planner's wording can be hollow, and the reviewer is the only semantic check. Possible cheap mitigation with no model call: require each entry's text to share key tokens with its cited requirements. Not implemented; judge value against false refusals. | Medium |
| D4 | Planner wrote `/tmp/plan.json` through the worker although it was told the repository is read-only. This is harmless, cost one call and about 1.2k tokens, and is not a sandbox defect. Optionally reword the planner prompt. | Low |
| D5 | Byte-level replay of the recording works only against the unchanged engine `37419259`, because prompt hashes changed. Use it to reproduce the old failure if needed (`FUSION_ENABLE_REPLAY=1`, recorded-provider.ts). | Low |
| D6 | Post-M1: refine evidence-scan deletion behavior; cherry-pick the #88 CI trigger line (this lifts the merge freeze). | Deferred |

**Prioritized roadmap.**
1. Read CI 51244619251 and fix any new failing identity.
2. D1 and D2.
3. Get the independent review.
4. Return to the operator for live-run authorization (§7).
5. After M1: M2 reliability items, then D3.

## 9. Files changed on the engine branch

- `packages/engine/src/autonomous-run/requirement-inventory.ts`: new; inventory, `planGate`, trace diagnostics, capacity.
- `plan-quality.ts`: `MAX_REVIEW_OBLIGATIONS`, `MAX_REQUIREMENTS_PER_OBLIGATION`, guide and correction text.
- `prompts.ts`: planner and reviewer prompts, `Plan.requirementInventory`, per-ID review parsing, evidence bound.
- `pipeline.ts`: inventory and capacity check before the planner, `planGate`, inventory attached to the plan.
- `requirement-trace.ts`: trace check and `covers`.
- `__tests__/`:
  - `review-traceability.test.ts`, `plan-capacity.test.ts`;
  - `fixtures/plan-capacity.ts` (from #112), `fixtures/ledgerline-execution-task.md`;
  - e2e driver scenarios `trace-plan-corrects` and `trace-over-capacity`, with assertions in `quality-functional.e2e.slow.test.ts`.

## 10. Addendum (2026-12-23 ~04:20 UTC): ownership, CI result, Claude-2 review

**Ownership.** Local Claude is now the **primary Artifex implementation engineer**. The operator directed this on 2026-12-23. Claude-1 has moved to DealSpec independent review and will not create competing Artifex implementations, PRs or CI runs.

**CI run 51244619251 on candidate `1c7cd1f6`: FAILED, for a real reason that needs triage.**
- Preflight and the `build` job passed (all existing M1 credential-free checks).
- Both new e2e scenarios **passed on the qualified runner**, along with the 4 existing quality-functional cases (6/6):
  - `trace-plan-corrects` (12.1 s);
  - `trace-over-capacity` (8.2 s).
- The failing-identity comparison against base `37419259` (autonomous-run, default plus slow, same runner) found:
  - base: 851 passed, 83 failed;
  - candidate: 883 passed, 86 failed;
  - **3 new failing identities:**
    1. `autonomous-run.e2e.slow.test.ts > … fails fast on a refusal whose amounts look like an HTTP status, without the runtime retrying it`
    2. `autonomous-run.e2e.slow.test.ts > … refuses a request whose worst-case cost exceeds the remaining budget before it is sent`
    3. `provider-errors.test.ts > a provider failure during a run keeps a latched refusal terminal when the turn itself ended by deadline after the run deadline`
- **Hypothesis, unverified:**
  - (1) and (2) are budget and refusal e2e cases sized against reservation bytes. `PLANNER_SYSTEM_PROMPT` changed for every task because the shared `REVIEW_OBLIGATION_GUIDE` is now longer, so byte-sized reservations shifted across a fixture threshold.
  - (3) may be timing-sensitive; check whether it passes in isolation.
  - Fix the fixture sizing, not the gate, per AGENTS.md "A Behavior Change Owns Every Test".
  - The full lists are in artifact `m1-planning-regression-1c7cd1f6…-51244619251`, file `identities.txt`.

**Claude-2 review of `429dae82` (DealSpec#23 comment 7978928182)**
- Failing-first tests are in draft **gchalono/Fusion#113** (base: this branch).
- **R1 (high, fix before live): introducers carry real requirements but were exempt.**
  - S-015 and S-021 define the register/login body `{"email","password"}`; S-042 says the filters "combine".
  - Fix: require introducers too (70 IDs, at least 18 of 24 at k=4).
  - An **untested draft patch** follows. Tests still assert 65/17 and the "introducer needs no citation" case, so they must be updated to 70/18, and #113 rerun.
- R3 (medium, general, not M1): an unclosed fence swallows the rest; tables, `a.` lists and `> -` lists collapse to one ID. Fail closed on an unclosed fence or unrecognized structure.
- R2 (medium): evidence is per criterion, not per ID. Require evidence to mention each cited ID, or use a per-ID evidence map.
- R4 (low): duplicate normalization erases `<`/`>`. Keep operator characters (the draft patch does).
- Nit: when comparing with the #112 oracle, pass `MAX_REQUIREMENTS_PER_OBLIGATION` (4); the oracle defaults to 3.
- The 12000-token reviewer cap is still unmeasured at SPEC scale (D2).
- The inventory adds about 7 KB to every planner, coder and reviewer prompt (≈$0.007 reservation per call).

**Untested draft patch for R1 and R4** (apply with `git apply`, then update tests):

```diff
--- a/packages/engine/src/autonomous-run/requirement-inventory.ts
+++ b/packages/engine/src/autonomous-run/requirement-inventory.ts
-/** Requirements an obligation must cite: every requirement except an introducer, which is implied by its nested requirements. */
-export const requiredRequirements = (inventory: readonly InventoryItem[]) => inventory.filter(item => !item.introducer);
+/** Claude-2 R1: introducers carry real requirements that no child restates, so every inventory item must be cited. */
+export const requiredRequirements = (inventory: readonly InventoryItem[]) => [...inventory];
-(an item that introduces nested items is covered by citing those items)
+(including items that introduce nested items)
--- a/packages/engine/src/autonomous-run/plan-quality.ts
+++ b/packages/engine/src/autonomous-run/plan-quality.ts
-  if (new Set(planned.map(x => typeof x === "string" ? x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() : x)).size !== planned.length)
+  if (new Set(planned.map(x => typeof x === "string" ? x.toLowerCase().replace(/[\s.,;:!?]+/g, " ").trim() : x)).size !== planned.length)
```

**Updated priorities for local Claude:**
1. Triage the 3 new failing identities.
2. R1 (with test updates), then rerun #113.
3. R3 fail-closed on an unclosed fence.
4. D1 (recorded-plan fixture) and D2 (reviewer budget test).
5. Rerun build-only CI on the new tip. In `ci/m1-live-run`, update `dispatch.json` candidate_sha/tree. The workflow's `planning-regression` job does the identity comparison.
6. Independent re-review.
7. Operator authorization (§7).
