# Evaluation report

> **Status: staged draft, not yet final.** Sections marked **PENDING** are filled from independent results once they are recorded. Nothing in this report is a production-readiness, correctness or reliability guarantee.

## How to read this report

The evidence below comes in different kinds. They support different claims and are never combined.

| Kind of evidence | What it shows | What it does **not** show |
| --- | --- | --- |
| **Internal regression tests** (offline, scripted models, run in CI) | The deterministic controller behaves as designed: routing, refusal, delivery classification, spending and credential checks. | Anything about model intelligence or the quality of generated code. |
| **Engine qualification** (hosted CI on an exact frozen commit, plus failing-first controls and a private acceptance suite run by an independent evaluator) | A specific engine version keeps its established guarantees and fixes a named failure mechanism. | How a live assignment will turn out. |
| **Successful execution** | The run finished and produced a change without crashing or exceeding its limits. | That the change is correct. |
| **Unverified delivery** | A change was published as an explicitly unverified **draft** PR because review did not approve it. | Correctness. The PR says it is not approved. |
| **Verified delivery** | The engine's own review approved and verification passed, and the PR was published as verified. | Independent correctness. That is judged separately, below. |
| **Independent acceptance** | An evaluator who did not build the engine ran held-out behavioral checks that the engine could not see or change. | Performance on other tasks. |
| **Genuine autonomous repair** | The engine found a real defect in its own candidate and fixed it without breaking other requirements. | Not counted: reviewer disagreements, rewording, or "fixes" of false-positive findings. |

Each live assignment gets two separate verdicts: the engine's own delivery classification, and the independent acceptance score.

## Engine under evaluation

| Field | Value |
| --- | --- |
| Final successor | **PENDING**: frozen release candidate RC2 `adddb68a8d4fc68fa7915fef911a96eeb3e6e1ab` (tree `adf495e1b8a88946bb0551a07dd0bd1756ed1f4e`), awaiting qualification. |
| Previous qualified engine | successor-10, `114a7edcad0838a9dc6752a93dc4dd37c0649268` (tree `ba6f4395560fa9f088f2770a67bfab390448384f`). |
| Hosted CI | **PENDING** for the final successor. Successor-10: full offline unit suite 1287 passed, 0 failed, 1 skipped. |
| Independent qualification | **PENDING** for the final successor. Successor-10 passed. |

## Live assignment record

Every live run is listed, including unsuccessful ones. Runs on different engine versions or model configurations are reported separately and never aggregated.

### L1: Greenfield CSV statistics CLI (successor-10)

| Field | Value |
| --- | --- |
| Task category | Greenfield CLI built from a written specification. |
| Target repository / base | `gchalono/test-app` @ `a8257eec7f306e452f62bc7308f5143e72ab4f46` |
| Engine | successor-10 `114a7edc` |
| Models | All roles: `openai/gpt-5.4-mini-2026-03-17`; reasoning `off` per the workflow configuration |
| Limits | $8 internal spending ceiling, 40-minute duration limit |
| Workflow run | [Actions run 51752158510](https://github.com/gchalono/Fusion/actions/runs/51752158510) |
| Engine execution time | about 217 s (3 min 37 s) |
| Inference cost | $0.2867 (planner $0.0069, coder $0.1058, reviewer $0.1739) |
| Model calls | 62 (planner 2, coder 20, reviewer 40) |
| Human interventions | 2: the workflow dispatch and the deployment-environment approval. No human coding intervention. |
| Verification | The repository's test command passed in all 4 verification runs. |
| Review | 4 review rounds, 2 of them grace rounds. Approval was **withheld**: one acceptance criterion was still unassessed. |
| Delivery | **Unverified delivery**: draft [test-app#8](https://github.com/gchalono/test-app/pull/8), explicitly marked not approved and not verified, with 7 outstanding items listed. Not merged. |
| Independent correctness | 19 of 20 held-out behavioral checks passed. The one failure: for a header-only CSV, `--json` output did not report the specified zero counts with null min/max/mean. (This task is retired from evaluation; the checker stays sealed.) |
| Verification quality | Withholding approval was correct. The review **missed** the genuine defect. |
| Autonomous repair | **Misdirected.** The controller confirmed a reviewer finding that was reproducible but contradicted the written specification. The coder "fixed" it, and that change most likely introduced the edge-case defect. |
| Classification | **Autonomous unverified delivery.** Not verified success. |

This run led to the remediation in the final successor. In the final successor, a reproducible finding whose expectation quotes no task text is checked against the verbatim specification before any coding. A finding that quotes the task but misreads it is still routed directly (see Known limitations).

Independent regression controls later showed that successor-10 could also route and apply a specification-contradicting finding and then approve the result. The final successor's specification check addresses this case.

### Demonstration campaign (final successor): PENDING

Three independently selected assignments, frozen before execution by the independent evaluator. Each row is filled with the same fields as L1.

| ID | Category | Engine / model configuration | Delivery classification | Independent acceptance | Repair |
| --- | --- | --- | --- | --- | --- |
| A | Greenfield CLI application | PENDING | PENDING | PENDING | PENDING |
| B | Bug fix in an existing repository | PENDING | PENDING | PENDING | PENDING |
| C | Multi-file feature in an existing application | PENDING | PENDING | PENDING | PENDING |

If a stronger reviewer or adjudicator model is used, those runs are labelled with the exact model for each role and reported as a separate configuration.

## Historical runs (earlier engine revisions)

These came before the current engine, used different orchestrator revisions, and were reported by the development supervisor, not by an independent evaluator. They are context, not evidence about the current version.

| Task | Attempts | Pipeline outcome |
| --- | ---: | --- |
| Greenfield expense tracker CLI | 2 | 1 approved |
| Brownfield expense tracker extension | 5 | 3 approved |
| SQLite web application | 1 | 1 approved |
| humanize upstream bug | 1 | 1 approved to a local fork |
| parse backtracking bug: original attempts | 3 | 0 approved |
| parse PR1: planner vs operator specification | 2 | 1 approved, 1 failed |

7 of these 14 runs were pipeline successes, not 7 independently verified correct solutions. In at least one approved run, the review missed incorrect behavior: a parse run was approved despite 259 behavioral differences from the original, where upstream had 21.

## Known limitations

- **Approval is only as reliable as the reviewer model.** In a regression control, a reviewer that quoted a requirement verbatim but misread it had its finding applied and then approved the result. The run was delivered as verified although an independent check failed it. The controller checks that findings are reproducible and grounded in quoted text; it cannot check that the quoted text was read correctly.
- **Review is fallible in both directions.** It has missed genuine defects (L1, and historical runs). It has also produced findings that contradicted the specification.
- **Autonomous repair has not yet been shown reliably.** In L1 the only corrective change was misdirected.
- **Abstention is common on harder assignments.** The engine prefers an unverified draft over an unsupported approval. That is the designed behavior, not a success.
- **Small sample.** Evidence covers a handful of assignments with one model family. It does not establish general autonomous coding competence and is not a benchmark comparison.
- **Spending limits are engine-enforced reservations** based on configured prices. They are not a provider billing cap.
- **Workspace isolation depends on the host sandbox.** See [Security](../SECURITY.md).
