# Assignment 2: extend an existing application (brownfield), 2026-12-21

**Goal:** test whether Fusion can understand, modify and extend an existing codebase without breaking it.
The codebase is the expense-tracker CLI that Fusion generated in Assignment 1 (`gchalono/test-app`, branch `fusion/expense-tracker`).
The work: integer-cent money, backward-compatible migration of existing data, case-insensitive categories, per-category monthly budgets, CSV import/export, line-numbered CSV validation errors, atomic writes, regression tests, and README updates. The brief is [`assignment.md`](assignment.md).

**Model:** `openai/gpt-6-luna` (`--thinking low`) for every role, through live inference. Every run used the same assignment and base branch. Between runs, Fusion's orchestration was improved based on what the previous run exposed.
**Delivered:** run 5, https://github.com/gchalono/test-app/pull/4 (branch `fusion/expense-tracker-v2-r5`). This branch is the base for Assignment 3.

## Runs

| Run | Fusion change under test | Outcome | Duration | Model / tool calls | Tokens in (cached / cache-write) / out | Cost | Review rounds (issues) | PR |
|---|---|---|---|---|---|---|---|---|
| 1 | Baseline (`384fc5cc`) | success | 106 s | 44 / 59 | 418,713 (368,043 / 50,538) / 10,720 | $0.0154 | revise(1), revise(1), approve | [#2](https://github.com/gchalono/test-app/pull/2) |
| 2 | + acceptance-criteria contract (`f6b53434`) | success | 111 s | 43 / 64 | 498,798 (448,154 / 50,515) / 14,062 | $0.0178 | revise(5), approve | [#3](https://github.com/gchalono/test-app/pull/3) |
| 3 | + probing reviewer in a disposable copy (`6854c56d`) | unapproved | 134 s | 61 / 79 | 868,010 (795,124 / 72,703) / 17,050 | $0.0256 | 10 → 6 → 2, limit reached | not pushed |
| 4 | + mandatory probing, convergence grace (`b2477e4d`) | unapproved | 233 s | 94 / 110 | 1,615,666 (1,503,410 / 111,974) / 28,734 | $0.0434 | 8 → 4 → 3 → 2 → 4, grace exhausted | not pushed |
| 5 | + invariant-level revisions (`8f8abe0f`) | **success** | 133 s | 45 / 56 | 542,252 (490,934 / 51,183) / 15,025 | $0.0188 | revise(6), approve | [#4](https://github.com/gchalono/test-app/pull/4) |

Every run passed every controller verification; there were zero repair iterations. Assignment 2 total: **$0.121**. Full traces are in `run-1/` … `run-5/` (state, events, plan, verify logs, patches, report, console).

## What each run exposed

1. **Run 1: approval on impression.** All 8 requirements worked, but:
   - the model rewrote the previously clean modules as semicolon-chained one-liners;
   - it moved CSV import logic into the CLI layer;
   - it delivered 13 thin tests (the CSV round-trip test checks only the exit code).

   The reviewer judged requirements as a whole, so "comprehensive tests" and "don't break the codebase" were never actually checked.
   *Fix:* every operator requirement becomes a numbered acceptance criterion. Two standard criteria are always added: test adequacy and maintainability. The reviewer must mark each one met or unmet with evidence, and any unmet or unanswered criterion forces a revision.
2. **Run 2: reading is not observing.** The code came out formatted normally and properly layered, and the reviewer judged 16 criteria with evidence. Yet "the first-seen category spelling is displayed" was marked met while migrated legacy records still displayed their own casing. Run 1 shipped the same bug.
   *Fix:* the reviewer works in a disposable copy of the workspace with shell and write access. The copy is deleted after each round, and the e2e test proves it never reaches the delivered branch.
3. **Run 3: tools unused, and a converging review cut short.** The reviewer used its shell only to `cat` files and re-run the suite. Findings converged (10 → 6 → 2, all legitimate), but the run was discarded one fix short of approval.
   *Fix:* evidence for behavioral criteria must come from probes the reviewer actually ran. One extra round is granted while findings strictly decrease, at most 2 extra.
4. **Run 4: symptom patching.** The reviewer now genuinely probed: it wrote Python scripts that drive the CLI and storage, caught the legacy-casing bug, and got it fixed. But the coder fixed each reported case only where it was observed. Category spelling was patched separately in `add`, then budgets, then `list`, so each round found the same rule broken on another path, and findings rose again (2 → 4).
   *Fix:* each revision must name the violated invariant, enforce it in one shared place for every path, and test it across paths. The unapproved message now reports the true round count.
5. **Run 5: converged in 2 rounds.** Round 1 found 6 issues (budget-only categories missing from summaries, inconsistent category spelling, and others). One invariant-level revision fixed them all, and round 2 approved.

## Independent audit of the delivered run (run 5)

I cloned the pushed branch fresh and black-box tested it without modifying it:
- **Tests:** 16 pass, up from 8, using only the standard library. The code has normal formatting (2 semicolons across all modules) and 607 lines.
- **Migration:** v1 float files load. `0.30000000000000004` becomes 30 cents, and `19.99` becomes 1999. The file is rewritten as `{"expenses": [...amount_cents...], "budgets": {...}}`.
- **Categories:** migrated case variants display the first-seen spelling ("food" shows as "Food"). A budget created as `GROCERIES` keeps that spelling when an expense is added as `groceries`. Filtering is case-insensitive.
- **Budgets and summaries:** the monthly summary shows spent, budget, and remaining or overspent amounts.
- **CSV:** export quoting round-trips commas, quotes and newlines. Import is all-or-nothing and reports every invalid row with a reason and a non-zero exit code.
- **Atomic writes:** same-directory temp file, then `fsync`, then `os.replace`, with a fault-injection test that the original file survives.

Weaknesses the reviewer did not catch:
- A CSV without an `id` column is rejected. "id optional/ignored" is ambiguous, and run 4's reviewer read it the opposite way.
- Line numbers count records, not physical lines: after a quoted multi-line field, the error on physical line 6 is reported as "line 5".
- `1e3` and 20-digit amounts are accepted.
- `budget set` prints nothing on success.

## Architectural findings

- **The cheap model is a capable coder but a lenient, unsystematic reviewer.** Fusion's quality gate, not the model, set the bar. Each tightening (criteria, probing, invariant revisions) changed the outcome.
- **A strict reviewer exposes a coder that patches symptoms.** Strict review with symptom-patching revisions diverges. Strict review with invariant-level revisions converges.
- **Ambiguous requirements are a separate failure class.** Two reviewers resolved "id optional/ignored" differently. Fusion has no step that surfaces ambiguities back to the operator before coding.
- **Cost is dominated by cached input.** In run 4, 93% of input tokens were cache reads. Luna's low cached-input price is why a 94-call run costs 4 cents.
