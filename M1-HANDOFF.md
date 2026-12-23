# M1 engineering handoff — Artifex / Fusion `fn run` (updated 2026-12-23 ~06:30 UTC; read §12 first)

This document is self-contained. A successor agent (Codex, a new Claude session, or anyone else) can resume from it without reading earlier conversations. The original author was Claude-1. Since 2026-12-23 ~04:45 UTC the operator has made **Local Claude** (the operator-machine session that holds the run 51236857612 evidence) the primary implementation engineer and M1 integration owner; other agents must not create competing implementations. §4b and the updated §5–§8 are Local Claude's.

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
| Engine fix branch | `gchalono/Fusion` `claude/m1-planner-obligations`. Claude-1's code tip was `1c7cd1f63e4eb975d6bb9ac057772e98b8b554f9`; Local Claude's code tip is **`ec8e223558716b042c31579abd85888ff548ab29`** (tree `689f6b96…`), and the commit that carries this file is the candidate tip (its exact SHA and tree are in the ledger and in `dispatch.json`). Base `374192597730d64bbae7c1f6cf9687deec1b7b28` (`claude/production-successor`, tree `4108c2e6…`). Draft PR: see the ledger. |
| M1 workflow branch | `ci/m1-live-run` (draft PR #96), tip **`bb3cb23c02fc1949ea4a681b2aa76741d56275d1`**. Workflow `.github/workflows/m1-live-run.yml`. Inputs live in `.github/m1/ledgerline/` (SPEC.md, source-scope.json, dispatch.json, checks/, tests/). |
| CI | 51244619251 (candidate `1c7cd1f6`): build green, both trace e2e scenarios green, **3 new failing identities** (diagnosed and fixed in §4b). The build-only run on the new tip is linked in the ledger. |
| Failed live run | 51236857612 (candidate `37419259`), failed at planning, $0.0239028. |
| Claude-2 regression controls | Draft `gchalono/Fusion#112` (`claude/m1-planning-regression-controls` @ `95f30f9b`): oracle ported byte-identical. Draft `#113` (`claude/m1-planner-obligations-review-tests` @ `46aa23de`): its two commits are cherry-picked onto the engine branch unchanged and now pass. |
| Shared ledger | `gchalono/DealSpec` issue #23. Key comments:<br>• 7978369339: Claude-2 audit P1–P4<br>• 7978456226: Claude-2's S-ID recommendation<br>• **7978724433: local Claude's empirical diagnostic of the recorded exchanges**<br>• 7978811855: Claude-1's remediation and review request<br>• Claude-2's review R1–R4 of `429dae82` (04:11 UTC)<br>• Claude-1's final status (04:13 UTC)<br>• Local Claude's successor candidate report: see end of thread |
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

## 4b. Successor changes (Local Claude, 2026-12-23, on top of `7a758cd9`)

1. **PR #113 preserved.** Claude-2's two failing-first commits are cherry-picked verbatim (5 of 7 failed on `1c7cd1f6`; all 7 pass now).
2. **R1, introducer content.** A nested requirement is presented and judged as the text of each enclosing introducer followed by its own (`requirementText`), in the planner, coder and reviewer inventory. Citing S-016 therefore puts "POST /api/register with JSON body {email, password}" under judgement. Introducers stay exempt, so M1 still needs **65** citations (70 items).
3. **R3, structure.** An unclosed code fence is refused before any planner request (`structureFailure`, all assignments). A fence closes only on a bare run of the same character at least as long as the opener. Table rows (under their header), lettered items (`a.`/`a)`) and blockquoted items are separate requirements. M1 is unaffected (balanced fences, no tables).
4. **R4.** Duplicate detection keeps `<`, `>`, `=`, `!=`, `≤`, `≥`, `≠` (`duplicateKey`).
5. **Oracle alignment.** Every oracle-versus-gate comparison passes `MAX_REQUIREMENTS_PER_OBLIGATION` (4); a boundary case pins agreement at 4 and 5. The oracle file is still byte-identical to #112.
6. **D1 done.** `fixtures/m1-recorded-plans.json` holds the two recorded responses verbatim (content SHA-256s; exchanges SHA-256 `e7812581…` from the receipt). `recorded-m1-plans.test.ts`: refused with "acceptanceCriteria has 33 entries" / "32 entries", every one of the 65 identifiers named, diagnostics identical for 1, 7, 24 or 72 steps, correction names field, count, limit and inventory and never "review obligation". E2E `trace-recorded-m1` replays both through the real controller on the exact payload.
7. **D2 done, and it changed the design.** At the structural worst case the gate admits (24 criteria × 4 identifiers = 96 per-requirement judgements + 3 operator + 2 standard), the 25-word bound estimated **9245** tokens and a full revision with one finding per criterion **10485**, against a 12000 cap that also holds reasoning. Traced reviews now bound evidence to ~12 words per cited requirement, let unmet evidence name its finding, and report every blocking issue in at most **12** brief findings that may each name several criteria. `reviewer-capacity.test.ts`: both worst cases parse with the real `parseReview` and estimate **4977** and **5059** tokens (3 bytes/token), within half the cap; the other half is the reasoning reserve. Untraced prompts are unchanged.
8. **CI 51244619251's three new failing identities.**
   - Two budget e2e scenarios: the planner system prompt grew by 469 bytes, so its reservation passed the $0.0012 the fixtures left. Remaining is now $0.0013, and the assertion prints the refusal reason.
   - `provider-errors` "latched refusal … after the run deadline": the same `timed_out` race its same-timing sibling shows on base in that run. Recorded as a first sighting in the flake register (no quarantine, no weakening). A second sighting means quarantine.
9. **Changeset** `.changeset/fn-run-requirement-traceability.md` (patch, fix).

## 5. Test status

**Claude-1, its host (no bwrap or cgroup delegation), at `429dae82`/`1c7cd1f6`.**
- New `__tests__/review-traceability.test.ts`, which uses the real M1 payload.
- Ported `__tests__/plan-capacity.test.ts`. The `fixtures/plan-capacity.ts` oracle is byte-identical to PR #112, and every documented gap is converted into a rejection or an explicit capacity outcome.
- Existing `plan-quality.test.ts` and `requirement-trace.test.ts`.
- 42/42 pass. `tsc --noEmit` is clean.
- The autonomous-run unit suite at the first commit compared with base: base 769 pass / 80 fail, candidate 802 / 80, with **identical failing identities**. All 80 are environmental (bwrap/cgroup).
- The second commit (wording changes) was re-run only on the targeted tests.

**Local Claude, macOS host (no Linux `flock`, bwrap or cgroup).**
- Targeted planning and review suites (plan-capacity, requirement-inventory-review, review-traceability, plan-quality, requirement-trace, recorded-m1-plans, reviewer-capacity, plan-correction-frontend): all pass except 4 pipeline cases that need Linux `flock`.
- Whole `src/autonomous-run/__tests__/` (engine-default project) on base `37419259` and on the candidate: base 688 pass / 114 fail, candidate 741 / 114, **zero new failing identities**; all 114 are Linux-only.
- `tsc --noEmit` clean; eslint 0 errors; `check-fnxc-future-dates`, `check-no-comment-assertions-in-tests`, `check:changesets` and the flake-register validator pass.

**CI 51244619251** (candidate `1c7cd1f6`): build job green; planning-regression job: `trace-plan-corrects` and `trace-over-capacity` passed; failing identities base 851 pass / 83 fail, candidate 883 / 86, **3 new** (fixed in §4b item 8). Artifact `m1-planning-regression-1c7cd1f6…-51244619251`.

**CI on the new tip:** build-only run linked in the ledger. Required: build job green, every `quality-functional.e2e.slow` case (now including `trace-recorded-m1`) green, and zero new failing identities against base.

**Reproduce locally:**

```bash
cd packages/engine && npx vitest run src/autonomous-run/__tests__/{review-traceability,plan-capacity,plan-quality,requirement-trace,requirement-inventory-review,recorded-m1-plans,reviewer-capacity}.test.ts
```

```bash
cd packages/engine && npx tsc --noEmit -p .
```

**Reading a planning-regression job** (workflow `.github/workflows/m1-live-run.yml` on `ci/m1-live-run`):
- Step "Traceability e2e scenarios…" runs the whole `quality-functional.e2e.slow.test.ts`. It must pass.
- Step "Failing test identities" compares the vitest JSON of the candidate and of base `37419259` on the same runner and fails on any new failing identity. Full lists are in `identities.txt` of artifact `m1-planning-regression-<sha>-<run>`.
- Live jobs are skipped in build-only mode.

**If a new failure appears,** check whether it is a test that encoded the old wording ("review obligation", "24 distinct") or a fixture whose task is now multi-requirement. Fix the fixture or assertion. Never weaken the gate.

## 6. Coordination state (do not assume any agent is still available)

| Agent | State |
|---|---|
| Local Claude | **Lead implementation and M1 integration owner** (operator directive, 2026-12-23). Holds the run 51236857612 evidence. |
| Claude-1 (original author) | Ended (credit exhaustion). |
| Claude-2 | Reviewed `429dae82` (R1–R4, PR #113). Independent review of the successor tip requested in the ledger. Owns PRs #112 and #113 (tests only). |
| Claude-3, Claude-4 | Paused. |
| Claude-5 | Paused (last task: PASS review of the M1 workflow, 7977481349). |
| Codex / AltCodex | On DealSpec. Do not read AltCodex's private branch `codex/rc3-independent-release-acceptance-20261221`. Harness `codex/independent-acceptance-v2` stays untouched. Original Codex is unavailable; the operator waived its pre-execution review for M1, and that waiver is not acceptance. |

**Alternative independent reviewer** (if Claude-2 is unavailable), with no implementation duplication. Read-only review of `git diff 37419259 <tip>` on `claude/m1-planner-obligations`, checking:
- the inventory parser on adversarial Markdown;
- whether `planGate` or `parseReview` can be satisfied without coverage beyond the documented structural limit;
- that the PR #112 oracle is unchanged and the gap conversions are honest;
- the k=4 and evidence-budget reasoning;
- the CI identity report of the build-only run on that tip (ledger).

Post the verdict to DealSpec#23.

## 7. Acceptance criteria before another M1 live run (all required)

1. A build-only CI run on the final tip is green. That means the build job, both traceability e2e scenarios, and **zero new failing identities** against base.
2. An independent review (Claude-2 or an alternative reviewer) posts PASS, or posts findings that are then fixed, on the exact tip.
3. **Done (§4b item 6), to be confirmed by CI.** Recorded-plan regression (D1) passes: the recorded 33- and 32-criterion plans are refused by `planGate`, with the expected count message and missing IDs.
4. **Done (§4b item 7), with the limitation that the bounds are prompted, not enforced.** The reviewer output budget is confirmed by an automated sizing test (D2), or the operator explicitly accepts the residual risk or raises `MAX_OUTPUT_TOKENS`. Raising it changes the authorized "bounded outputs", so it is the operator's decision.
5. Before dispatch, `ci/m1-live-run` `dispatch.json` is set to `mode: live`, `confirm: SPEND-AT-MOST-4-USD-ONCE`, `supersede_run_id: 51236857612`, and candidate_sha/tree equal to the reviewed tip, which must be on `CANDIDATE_BRANCH`.
6. **Fresh explicit operator approval** of the protected `m1-live` environment job. Never self-approve.

## 8. Outstanding defects and deferred work, ordered by marginal value

| # | Item | Severity |
|---|---|---|
| D1 | Recorded planner plans as a real-model regression fixture. **Done** (§4b item 6). | Closed |
| D2 | Reviewer-budget sizing test. **Done** (§4b item 7); the bound was tightened because the old one did not fit. | Closed |
| D7 | Claude-2 R2: a grouped criterion's evidence is one string, so a reviewer can mark 4 identifiers true while evidencing one. Not enforced: a stricter check would add a malformed-restate path that, if repeated, escalates and ends the live run, while behavioral acceptance runs independently. Revisit with live reviewer output. | Medium (residual) |
| D8 | The permitted-files list appended to the M1 payload becomes 15 inventory items (S-056…S-070) the planner must cite, about 4 of its 24 entries. Within capacity (65 of 96, at least 17 entries); excluding it would need the engine to recognise a workflow-generated section. | Low |
| D9 | Reviewer reasoning consumption at the provider's default effort is unmeasured. The recorded planner calls used 0 reasoning tokens at default effort; the sizing reserves half the cap anyway. | Low |
| D10 | `provider-errors` 1 s run-deadline cases race run setup on loaded runners (flake register, first sighting). | Low |
| D3 | Semantic-coverage residual: the planner's wording can be hollow, and the reviewer is the only semantic check. Possible cheap mitigation with no model call: require each entry's text to share key tokens with its cited requirements. Not implemented; judge value against false refusals. | Medium |
| D4 | Planner wrote `/tmp/plan.json` through the worker although it was told the repository is read-only. This is harmless, cost one call and about 1.2k tokens, and is not a sandbox defect. Optionally reword the planner prompt. | Low |
| D5 | Byte-level replay of the recording works only against the unchanged engine `37419259`, because prompt hashes changed. Use it to reproduce the old failure if needed (`FUSION_ENABLE_REPLAY=1`, recorded-provider.ts). | Low |
| D6 | Post-M1: refine evidence-scan deletion behavior; cherry-pick the #88 CI trigger line (this lifts the merge freeze). | Deferred |

**Prioritized roadmap.**
1. Read the build-only CI run on the new tip; fix any new failing identity.
2. Independent review of the exact tip (Claude-2, or the alternative reviewer below §6).
3. Fix review findings, re-run CI, then return to the operator for live-run authorization (§7).
4. After M1: M2 reliability items, then D3 and D7.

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
- Successor additions: `__tests__/requirement-inventory-review.test.ts` (Claude-2, #113), `__tests__/recorded-m1-plans.test.ts`, `__tests__/reviewer-capacity.test.ts`, `__tests__/fixtures/m1-recorded-plans.json`, e2e scenario `trace-recorded-m1`, `.changeset/fn-run-requirement-traceability.md`, and a flake-register entry in `docs/solutions/test-failures/suite-only-flakes-observed-register.md`.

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

## 11. Resolution of the §10 priorities (Local Claude, 2026-12-23 ~05:10 UTC)

§10 is kept as Claude-1's record. Each priority is resolved as described in §4b:
1. The 3 new failing identities: two budget fixtures recalibrated (prompt +469 bytes, confirmed hypothesis); the provider-errors case is the same `timed_out` race its sibling shows on base, recorded as a first sighting (§4b item 8).
2. R1: resolved with the **other** fix #113 accepts, not §10's draft patch. Each nested requirement is judged together with its introducer's text, so the introducer's content is reviewed whenever any child is cited, and a bare introducer such as "Validation failures return 400, including:" never becomes a standalone obligation. M1 stays at 65 required identifiers (at least 17 entries). #113 passes 7/7.
3. R3: an unclosed fence fails closed before planning; tables, lettered and quoted lists are split.
4. D1 and D2: done; D2 tightened the evidence and findings bounds because the 25-word bound did not fit (§4b item 7).
5. Build-only CI on the new tip: see the ledger.
6–7. Independent re-review requested; operator authorization still required (§7).
R2 is a documented residual (§8 D7), and R4 keeps the comparison operators (a narrower rule than §10's draft, which also dropped other punctuation handling).

## 12. Second live failure and the derived-capacity successor (Local Claude, 2026-12-23 ~06:30 UTC)

**Live run 51257291642** used candidate `b85892ea`, which Claude-2 had passed, with the operator's approval.
- It failed at planning for $0.0473, delivering nothing.
- The evidence artifact's `exchanges.json` has sha256 `a4bdb56c…`.
- First plan: 20 criteria. Three entries grouped 5, 7 and 9 IDs; S-001, S-002 and S-056 were uncited.
- The correction said "split it" and "cover each one". The model applied each fix in place.
- The corrected plan cited all 65 IDs within 4 per entry, with 26 entries. It was refused against the cap of 24.
- Ledger: 7981260663.

**Root cause.** The plan gate enforced two unmeasured limits and handed deterministic bookkeeping to the model.
- 24 criteria was a "24-item bounded review contract" from the PR60-63 assembly.
- 4 IDs per entry was labeled provisional.
- The real downstream constraint is the reviewer's single-answer verdict under the per-call output cap, which includes reasoning tokens.

**Successor branch** `claude/m1-planner-capacity` (from `b85892ea`; the exact SHA is in the ledger):
1. **`review-capacity.ts` (new).** Renders the worst-case approval and revision verdicts and estimates them at 3 bytes per token. The budget is half of `--max-output-tokens`. `planGate` and `capacityFailure` use this estimate. Both fixed caps are deleted.
   - At a 12,000-token cap: about 128 single-line requirements fit (the old contract allowed 96). The M1 minimum is about 4,600 of 6,000 tokens.
2. **`normalizeObligations` (controller bookkeeping, never a refusal ground):**
   - unknown IDs are removed;
   - repeated entries are merged;
   - every uncited required requirement gets a controller-added obligation per section that cites it and quotes its `requirementText` verbatim.
   - `createRequirements` still refuses an uncited or unknown ID, because after normalization either one is a controller defect.
3. **Enforced items.** A section whose list is exactly the source scope's allowlist is marked `enforced: "source-scope"` and needs no citation (`checkSourceTree` enforces it).
   - M1: S-056 to S-070. 50 IDs are required, down from 65.
   - A path set that differs by even one path exempts nothing.
4. **Corrections.** Up to 2. Each states every current problem at once, including the estimate, the budget, repeated citations and uncited entries. A correction that returns the identical problem set ends planning.
5. **R8.** A single-citation criterion approved while its own `requirements` entry is not `true` is malformed: one restate, then escalation.
6. **Stale fixture fixed.** The review-malformed restate e2e fixture was stale (4 criteria judged against a 5-criterion plan). It now answers the real plan. There are new pipeline e2e cases for a traced approval without the per-requirement map (restated then accepted, or escalated) and for R8.

**Evidence.**
- All four recorded M1 planner answers (both runs, original and corrected) pass the production gate as they stand. Their normalized verdicts estimate 4.9k–5.1k of 6k tokens.
- The `trace-recorded-m1` and `trace-recorded-m1-2` e2e scenarios replay the first recorded answer of each run through the real controller with the real M1 allowlist. Each reaches the coder with no correction, and the coder stops at the planning-to-coding boundary.

**Limitations.**
- The reviewer's evidence and findings bounds are prompted, not enforced.
- Reviewer reasoning use is unmeasured (D9).
- Plan quality beyond bookkeeping is still the model's.
- No stronger planner model was introduced: the bookkeeping failures that stopped both runs are gone, and model escalation would add cost without addressing a demonstrated failure.

**Next.** Build-only CI on the exact tip, then Claude-2's independent review. After that comes the live dispatch, with `supersede_run_id=51257291642`, only on explicit operator authorization.
