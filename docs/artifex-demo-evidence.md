# Artifex demonstration evidence: capture procedure

<!-- FNXC:ArtifexEvidence 2026-12-25-20:37: one consistent, reproducible, public-safe record per demonstration run, built from evidence the engine and the smoke workflow already produce. -->
<!-- FNXC:ArtifexEvidence 2026-12-25-22:45: schema artifex-evidence/2 records each role's model and prices separately, never substitutes a missing reviewer model, and lists missing or inconsistent evidence explicitly (operator-authorized correction before the paid RC2 smoke). -->

This procedure produces one evidence record per demonstration run. Every demonstration category uses the same procedure:

- greenfield CLI;
- bug fix in an existing repository;
- multi-file feature.

It reuses existing evidence:

- the engine's `state.json`, `events.jsonl` and `report.md`;
- the scanned evidence block that `spec-only-smoke.yml` prints into the job log;
- GitHub run, approval and pull-request metadata.

It never reads `exchanges.json` (private provider exchanges) or sealed acceptance material. Token-shaped strings are redacted.

## Fields recorded

| Field | Source |
|---|---|
| Input specification and title | `report.md` → `## Assignment` |
| Starting repository and base commit | `report.md` Repository; base commit from `state.json`, or the PR's `base.sha` |
| Engine commit, tree, workflow ref and commit, thinking level | job log identity lines and `report.md` Provenance |
| Model per role (`models.planner/coder/reviewer`, each with its `source`) | `state.json` `models`; else the executed `fn run` command printed in the job log (`--model` for every role, `--planner-model`/`--coder-model`/`--reviewer-model` override); else the workflow env block, flagged as configured-only. A role with no evidence stays `null` and is listed in `evidenceProblems`; a missing reviewer model is never filled with another role's |
| Prices per model identity (`pricing.schedulesUsdPer1M`, `pricing.scheduleByRole`) | executed command `--price-*`, `--long-context-threshold`, `--price-long-*` (planner's model) and `--reviewer-price-*` (reviewer's model); else the env block, flagged. Input, cached-input and output prices, plus the long-context tier where one exists |
| Per-role usage (`usageByRole`): calls, tokens, settled cost, cost bounds | `state.json` `usage` (tokens) or the evidence block (`modelCalls`, `costUsd`). Settled cost is checked against the token totals at the role's prices: standard rates as the lower bound, long-context rates as the upper bound |
| Inference cost by role, and budget | evidence block `costUsd`, `budget`; per-role costs must sum to the guard's committed total |
| Missing or inconsistent evidence (`evidenceProblems`) | every gap or disagreement found above, as `missing`, `inconsistent` or `warning` |
| Execution duration | `report.md` Duration (engine), plus event timestamps |
| Model and tool call counts | evidence block `modelCalls`; `agent-tool` events per role |
| Review rounds and grace rounds | evidence block `reviews`; `review-grace` events |
| Test executions and results | evidence block `verifications` |
| Corrective coding | coder turns after the first review; `prior-findings-recheck` events |
| Human interventions | run `triggering_actor` (dispatch) and environment approvals |
| Delivered commit and PR (draft, merged) | evidence block `commit`/`deliveredAs`; PR metadata |
| Final verification and approval status | `status.{execution,verification,review,delivery,outcome}`, `approval` |
| Unresolved findings | `status.outstanding` |
| Independent acceptance | **left empty for the independent evaluator.** A workflow success is never recorded as acceptance. |

## Steps for a smoke workflow run `<id>`

Fetch the scanned job log and the metadata. The PR number comes from the evidence block or the report.

```bash
gh run view <id> --repo gchalono/Fusion --log > run.log
```

```bash
gh api repos/gchalono/Fusion/actions/runs/<id> > run.json
```

```bash
gh api repos/gchalono/Fusion/actions/runs/<id>/approvals > approvals.json
```

```bash
gh api repos/<owner>/<repo>/pulls/<n> > pr.json
```

Build the record:

```bash
python3 -I scripts/artifex/evidence_record.py --job-log run.log --run-meta run.json --approvals approvals.json --pr-meta pr.json --json evidence.json --markdown evidence.md
```

For a local run, or a downloaded `fusion-smoke-<id>` artifact, pass the run directory. Add the job log when you have it: the run state supplies models and per-role tokens, and the job log supplies the executed command, prices and env.

```bash
python3 -I scripts/artifex/evidence_record.py --run-dir <runs-root>/<run-id> --job-log run.log --json evidence.json --markdown evidence.md
```

Before publishing a record, read `evidenceProblems`. Each `missing` or `inconsistent` item must be resolved from primary evidence, or stated next to the number it affects.

The tool's offline tests: `python3 -I scripts/artifex/test_evidence_record.py`.

## Known limits

- The job log prints the last 200 events, so tool-call counts are a lower bound for very long runs. The run-directory input has every event.
- The pre-repair candidate trees of a multi-round run are not in the job log. The engine publishes only the final commit. Statements about intermediate candidates must be labelled as inferences.
- Independent correctness comes from the independent evaluator (Claude 4) and is attached by reference. The script never computes it.
- The job log prints per-role calls and settled cost but not tokens. Token counts, and the cost-bound check, need the run state (`--run-dir`).
- Cost bounds use per-role token totals, so they bracket the cost between all-standard and all-long-context rates. Which individual requests crossed the long-context threshold is not in the totals.
- A reviewer schedule given with `--reviewer-price-*` has no long-context tier in RC2, so its configured rates apply to every request. The RC2 smoke workflow sets them at gpt-5.4's long-context rates on purpose, so the cap never under-counts.

## Reference record (live run 51752158510, successor-10)

Output of the command above:

- **Cost and duration:** $0.286689 (planner $0.0069, coder $0.1058, reviewer $0.1739; budget $8, 0 refusals). Engine duration 217 s.
- **Models and prices (schema 2):** planner, coder and reviewer are all `openai/gpt-5.4-mini-2026-03-17`, source "executed command". In $0.75 / cached $0.075 / out $4.50 per 1M, no long-context tier configured. The only evidence problem is `missing: usage.tokens`, because this run's job log prints calls and cost but not tokens.
- **Calls:** model calls planner 2 / coder 20 / reviewer 40; tool calls 1 / 16 / 28.
- **Review and tests:** 4 review rounds (2 grace); 4/4 verifications passed; 3 coder turns after the first review.
- **Human interventions:** the dispatch and the `m1-live` approval.
- **Delivery:** unverified draft gchalono/test-app#8 @ `51276caa`, base `a8257eec`, not merged.
- **Outcome:** `unverified_delivery`, approved false, 7 outstanding items.
- **Independent verdict:** recorded separately (DealSpec#23 8061347139).
