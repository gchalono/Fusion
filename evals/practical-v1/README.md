# Practical evaluation portfolio v1

This portfolio measures whether Fusion delivers useful software on realistic assignments in **external** repositories. It also measures whether its orchestration beats running the same coding agent directly. It complements the M1/LedgerLine acceptance and does not replace it, and it deliberately avoids optimizing against one application.

Owner: Claude-3 (independent evaluation). Coordination: DealSpec#23 ledger.

## Tasks

| ID | Category | Repository @ start | Acceptance source |
|---|---|---|---|
| H-BUG | existing-app bug fix | python-humanize/humanize @ `d16e6352` | upstream regression cases (#479) plus independent checks |
| H-PAR | independent tasks, parallelizable (3 defects) | humanize @ `14965a74` | upstream cases (#392, #381, #346) plus independent checks |
| S-FEAT | straightforward feature (JS) | sindresorhus/slugify @ `b084182b` | upstream cases plus independent composition and typing checks |
| T-DISC | change needing discovery beyond the stated scope (duplicated import path) | jazzband/tablib @ `234f434a` | upstream cases plus a round-trip and a headerless-book check |
| T-RECOV | failed verification requiring recovery (optional deps; naive fix fails the round trip) | tablib @ `9f312920` | upstream case plus independent type-preservation checks |
| F-FULL | frontend + backend + SQLite integration | flask `examples/tutorial` (flaskr), subtree split `4b6be3bb` of tag 3.1.3 | independently authored behavioural tests (HTTP client) |
| F-DEP | multiple dependent tasks (5-part feature) | flaskr `4b6be3bb` | independently authored behavioural tests |
| F-INT | interrupted execution requiring continuation | F-DEP, with SIGTERM during implement, then `fn run --resume` | F-DEP acceptance plus continuity checks |

Each task's agent-facing assignment is `tasks/<ID>.md`. The public `manifest.json` pins every starting commit and the regression command.

## Sealing

The hidden acceptance tests, the requirement-to-test map (`sealed-manifest.json`) and the reference solutions for the flaskr tasks are kept **out of this public repository**. They are on the private branch `claude/eval-sealed-practical-v1` of gchalono/DealSpec. `SEALED-SHA256SUMS` here commits to their exact contents. Implementation owners (Claude-1, Claude-2) and agents under test must not read that branch; run results publish counts and requirement IDs only.

## Independent correctness

- **Discrimination, verified for every task** (scorer self-test, `harness/selftest.sh`): the hidden acceptance is *not accepted* at the starting commit and *accepted* at the reference (the upstream fix commits, or the sealed reference patch for flaskr). The upstream regression suite passes on every reference.
- Behaviour is assessed through public interfaces only: library calls, the HTTP test client, or `node --test`. Tests never depend on internal table names or private helpers.
- The scorer runs the sealed test in a disposable copy of the delivered checkout. An acceptance run that cannot execute is reported as `harness_error`, never as a product failure.
- Finite tests do not prove general correctness. A verdict means "the specified observable behaviours hold, and the upstream suite still passes".

## Measurements per run (`harness/metrics.py`)

Each run records:
- the delivery outcome (Fusion's own outcome, PR/push), kept separate from the acceptance outcome (`accepted`, `partial`, `rejected`);
- % of requirements satisfied, and regression failures;
- wall time;
- verification failures and whether a later verification recovered;
- review rounds and redesigns;
- premature termination (a non-success outcome despite partial correctness);
- operator interventions;
- **self-assessment accuracy** (claimed success vs independent acceptance).

Inference usage is diagnostic only. An imperfect but useful partial delivery counts as partial success.

## Arms (`harness/run-arm.sh`)

All arms use the same model, prices, task text and starting commit.
- `fusion`: `fn run` from a given Fusion build. Comparing the integrated candidate with an earlier baseline means two fusion runs with different builds. Capability isolation uses the candidate's own flags (`FUSION_EXTRA`).
- `direct`: the same Pi coding-agent runtime that Fusion embeds (`pi -p`), with the same tools (read, bash, edit, write) and no planner, controller verification or reviewer.

The script dry-runs by default. Billable inference runs only with `EVAL_AUTHORIZATION=SPEND-AT-MOST-<N>-USD-ON-<TASK>-<ARM>`.

## Reproduce

```
harness/run-arm.sh --task F-FULL --arm fusion --fusion-bin /path/to/fn --out out/F-FULL-fusion          # dry run: prepares and verifies the start repo
harness/score.py --task F-FULL --checkout <delivered checkout> --sealed <sealed dir> --out score.json
harness/metrics.py out/F-FULL-fusion score.json
harness/selftest.sh <dir with clones of humanize, tablib, slugify, flask> <sealed dir> out/selftest [extra PYTHONPATH]
```

## Comparability, asymmetries and contamination

**Same in both arms:**
- model `openai/gpt-5.4-mini-2026-03-17`;
- thinking `off`;
- task text, byte-identical;
- starting commit;
- tool set: read, bash, edit, write;
- file allowance;
- per-run spending ceiling;
- wall-clock limit;
- runner image (`ubuntu-24.04`, free GitHub-hosted).

**Known asymmetries:**

| Aspect | Fusion arm | Direct arm | Effect |
|---|---|---|---|
| Operator source scope | Mandatory (`--source-scope`). It is generated mechanically, and violations are enforced as repairs and at delivery. | The same allowance as prompt text, not enforced. | Fusion may spend turns on scope repairs. The direct agent may touch files Fusion would refuse. |
| Command sandbox | bwrap, no network, cgroup limits. Dependencies only through Fusion's install path. | Unsandboxed shell on the ephemeral runner, with network (`pip`/`npm` available). | The direct agent can install anything at any time. Fusion's dependency handling is part of what is measured (T-RECOV in particular). |
| Verification and review | Controller-run verification, independent reviewer, delivery gate | None beyond what the agent chooses to do | This is the orchestration being evaluated. |
| Browser | `--no-browser-review` (no Playwright Chromium on the runner) | none | Neutral |
| Output cap and transport | `--max-output-tokens 32000`, Chat Completions | the same snapshot registered as a custom Pi model (`harness/pi-agent/models.json`): Chat Completions, 32000 cap, no reasoning effort | Neutral |
| Delivery | `--push` to the local start repo, behind Fusion's gates | The harness commits whatever is in the tree | Fusion "delivery" is a gated claim. Direct delivery is unconditional, so its *reported success* is taken from its final message. |
| Spend guard | Fusion's ledger (reserve, then settle) | Harness guard over streamed usage, which kills at the ceiling | The direct guard stops a run after the ceiling is crossed, not before, so the last call can overshoot it. |

**Contamination:** H-BUG, H-PAR, S-FEAT, T-DISC and T-RECOV reproduce real upstream fixes (2025-09 to 2026-11). The model may have seen the fixes or their issues. S-FEAT (2025-09) carries the highest risk. F-FULL, F-DEP and F-INT are novel tasks with independently authored acceptance. Results are reported per task, so contaminated and novel tasks can be read separately.

## Baseline-relative scoring (added after the pilot)

Several tasks have requirements that already pass on the unchanged start commit (H-BUG 2/5, S-FEAT 1/5, T-DISC 1/5, T-RECOV 1/4, F-FULL 1/5).
`score-result.sh` therefore scores the start commit with the same sealed acceptance and `metrics.py` reports `requirements_gained` of
`requirements_open_at_base`, `requirements_lost`, and `acceptance_vs_base`: `accepted` (every requirement), `partial` (at least one gain, none lost)
or `rejected`. A run that delivered nothing is scored as its start tree and is `rejected`. `useful` requires a gain and no lost requirement or regression.

## Keyless preparation preflight (Fusion arm)

`dispatch.json` `mode: "preflight"` (fusion arm only, no `confirm`, the API secret is never exposed) runs `fn run` spec-only, with exactly the live arguments
and no operator `checks`, under a placeholder credential the provider rejects. `preflight-verdict.py` passes only when the run left `preparing` **and**
reached its first provider request (`failureClass: auth`), proving no gate between preparing and the first model call refused the spec-only run; any
non-zero spend is an error. A consolidated Fusion candidate is dispatched live only after its preflight passes. Negative control: `0af5e3f6` fails with
D-EVAL-1 (`missing or ambiguous behavioral criteria`), as in pilot `pv1-pilot-0002`.
