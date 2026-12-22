# Live validation: GPT-6 Luna builds an expense tracker in test-app (2026-12-20)

This is the first real, model-driven `fn run` against a real GitHub repository.
Every planning, coding and review decision was made by `openai/gpt-6-luna` through live inference.
The controller ran the tests independently, committed, pushed and opened the PR.
No human edited the target repository, and Claude Code did not write any of the application code.

**Result:** https://github.com/gchalono/test-app/pull/1. Branch `fusion/expense-tracker`, commit `440fbda`. The run also created `main` on the empty remote.

## Configuration

| Setting | Value |
|---|---|
| Fusion branch | `wip/autonomous-run` at `384fc5cc` |
| Model, all roles | `openai/gpt-6-luna` (Responses API), `--thinking low` |
| Model availability check | Model listed in the pi-ai registry (272k context window, 128k max output); `GET /v1/models/gpt-6-luna` returned 200 |
| Prices used by the guard (USD per 1M tokens) | input 0.10, cached 0.01, cache-write 0.125, output 0.50. Above 272k input: input 0.20, output 0.75 |
| Spending guard | `--max-cost-usd 1.0` per run, `--max-output-tokens 16000`, shared ledger with a `$2` ceiling (the operator authorization) |
| Time limit | `--max-duration-minutes 45` |
| Credentials | The OpenAI key is a network secret on the cloud environment and the egress proxy injects it. The process only sees the placeholder `OPENAI_API_KEY=proxy-injected`, so the key never enters the process, the logs or the repository. |

Command (assignment in [`assignment.md`](assignment.md)):

```bash
OPENAI_API_KEY=proxy-injected PI_SKIP_VERSION_CHECK=1 PI_TELEMETRY=0 fn run \
  --repo https://github.com/gchalono/test-app --task-file assignment.md \
  --model openai/gpt-6-luna --thinking low --branch fusion/expense-tracker --max-review-rounds 3 \
  --max-cost-usd 1.0 --price-input 0.10 --price-output 0.50 --price-cached 0.01 --price-cache-write 0.125 \
  --long-context-threshold 272000 --price-long-input 0.20 --price-long-output 0.75 \
  --max-output-tokens 16000 --budget-ledger ledger.json --budget-ceiling 2 \
  --max-duration-minutes 45 --pr
```

## Timeline and orchestration defects found

| # | What happened | Defect | Fix (Fusion commit) |
|---|---|---|---|
| Probes 1–4 | Minimal one-message probes failed with `Connection error` / `getaddrinfo ENOTFOUND api.openai.com` | Loading the Pi runtime loads undici@8. Its `global.js` replaces Node 22's proxy-aware dispatcher with a plain `Agent`, so all provider traffic bypassed `HTTPS_PROXY`. | `98302f2f`: `ensureProxyAwareDispatcher()` before session creation, plus a regression test that routes through a local proxy |
| Probe 5 | First successful live call. The guard charged $0.001804, but the provider-reported cost was $0.002255. | The guard billed 18k **cache-write** tokens at the input rate, so it undercharged. | `98302f2f`: cache writes get their own price, reservations use the higher rate, and settlement never charges less than the provider-reported cost |
| Run 1 | App built, tests passed, review round 1 fix applied. Round 2 raised **new** issues. Outcome `unapproved`, correctly not pushed. | Each round's fresh reviewer sampled different issues; one had existed in round 1 already. Findings drip-fed and never converged. | `384fc5cc`: the reviewer must report every blocking issue in one pass; follow-up rounds receive earlier findings and must verify them first |
| Run 2 | Approved in round 1. Verified, committed, pushed, PR opened. Outcome `success`. | none | — |

Human intervention: none in either run. Between runs I fixed Fusion's orchestration code and committed the regression tests. Neither run's output was edited.

## Metrics: successful run (run 2)

Duration 44.1 s wall-clock. Raw records are in [`run-2-success/`](run-2-success/).

| Role | Model calls | Tool calls | Input tokens | of which cached | of which cache-write | Output tokens | Cost |
|---|---|---|---|---|---|---|---|
| planner | 2 | 1 | 2,183 | 1,075 | 1,102 | 488 | $0.0004 |
| coder | 5 | 5 | 18,445 | 11,791 | 6,639 | 4,698 | $0.0033 |
| reviewer | 1 | 0 | 5,875 | 0 | 5,872 | 62 | $0.0008 |
| **total** | **8** | **6** | **26,503** | **12,866** | **13,613** | **5,248** | **$0.0045** |

- Repair iterations: 0. The first controller verification passed: `python -m unittest discover -s tests`, 8 tests OK.
- Reviewer: approved in round 1, with no findings.
- Spending guard: 8 reservations, 8 settled, 0 refused, $0 pending at the end.
- Delivery: 10 files (`expense_tracker/{__init__,__main__,cli,models,service,storage}.py`, `tests/test_{cli,service,storage}.py`, `README.md`).

## Metrics: unapproved run (run 1)

Duration 63.1 s, 27 model calls, 24 tool calls, 152,680 input tokens (127,452 cached, 25,147 cache-write), 7,274 output tokens, **$0.0081**.
There were 2 controller verifications, both passing, and 2 review rounds, both "revise". The coder fixed the round-1 finding (NaN/Infinity in the data file) and added a test for it.
The work was committed locally but not pushed, as designed. Raw records are in [`run-1-unapproved/`](run-1-unapproved/).

## Spend

| Item | Guard charge |
|---|---|
| Probes 1–4 (no request reached OpenAI; the guard kept the full reservations) | $0.0222 |
| Probe 5 (charged at the old, undercharging rate; provider cost $0.0023) | $0.0018 |
| Run 1 | $0.0081 |
| Run 2 | $0.0045 |
| **Ledger total** | **$0.0365 of the $2.00 authorization** |

Estimated actual provider spend is about **$0.015**. The ledger overstates it on purpose, because the guard charges failed requests their full worst-case reservation.
The final ledger is [`budget-ledger.json`](budget-ledger.json).

## Independent audit of the delivered code

I cloned the pushed branch fresh and checked it without modifying it:
- The unit tests pass: 8/8, using only the standard library.
- Every requirement works in black-box CLI testing:
  - add, list, delete, and `summary YYYY-MM` with per-category totals; filtering by category;
  - JSON persistence, including missing, empty and nested paths;
  - validation rejects negative, zero, non-numeric and NaN amounts, impossible dates, bad months and unknown ids, each with a clear message and exit 1;
  - a corrupt JSON file, NaN records and a directory used as the data path all produce clean errors with no traceback;
  - argparse usage errors exit 2 with no traceback.
- The README documents every command, the data format and how to run the tests.

Non-blocking weaknesses the reviewer did not flag:
- `summary` groups categories case-sensitively, so "food" and "Food" are separate totals, while `list --category` matches case-insensitively.
- Amounts are stored as binary floats rather than `Decimal` or integer cents.
- Writes are not atomic (no temp file plus rename).

These are within the letter of the assignment, but they show the limits of a single cheap-model review pass.

## Classification of evidence

| Kind | Coverage |
|---|---|
| Mocked inference | Unit tests (`autonomous-run.test.ts`, `budget.test.ts`, `network.test.ts`) |
| Deterministic integration | `autonomous-run.e2e.slow.test.ts`: real Pi runtime, real git, real tools, scripted model server |
| **Live autonomous execution** | This record: two `fn run` executions with real GPT-6 Luna inference on gchalono/test-app |

## Next assignment (recommended)

Greenfield work in an empty repository is the easiest case. The next step should test what real repositories demand: **changing existing code under existing tests, with backward compatibility**. Run it on the same repository, against the merged expense tracker:

> Extend the expense tracker:
> (1) Store amounts as integer cents instead of floats. Existing data files written by the current version must keep loading, migrated transparently on the next write.
> (2) Make category handling consistently case-insensitive, so `summary` merges "Food" and "food" and displays the first-seen spelling.
> (3) Add per-category monthly budgets (`budget set <category> <amount>`, `budget list`), and have `summary` report remaining or overspent amounts per category.
> (4) Add `export --format csv` and `import <file.csv>`, with row-level validation errors that report the line number.
> (5) Make writes atomic.
> All existing tests must keep passing unless a test asserts behavior this assignment explicitly changes; update the README.

This exercises:
- a data migration and backward compatibility;
- a deliberate behavior change that obliges the coder to update the old tests;
- fixing a bug that review missed;
- multi-file feature work;
- adversarial input parsing.

Expect 2–4× the tokens of this run, which is still well under $0.10 with Luna. After that, move to a real third-party repository: reproduce and fix an open bug in a small Python or TypeScript library behind its existing CI test command.
