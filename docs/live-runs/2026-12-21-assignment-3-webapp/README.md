# Assignment 3: personal-finance web application, 2026-12-21

**Goal:** extend the Assignment 2 expense tracker (base `fusion/expense-tracker-v2-r5`) into a working web application:
- a persistent SQLite database, plus an import command for CLI data;
- a REST API: expense CRUD with search, filter and sort, budgets, a monthly summary, and a spending series;
- a responsive frontend with charts;
- automated backend and frontend tests behind a single test command;
- a README.

The brief is [`assignment.md`](assignment.md). The model was `openai/gpt-6-luna` (`--thinking low`) for every role.
Fusion was at `8f8abe0f`, with the criteria contract, probing reviewer, convergence grace and invariant-level revisions.

**Delivered:** https://github.com/gchalono/test-app/pull/5 (branch `fusion/finance-webapp`), in one run.

## Metrics

| Duration | Model calls | Tool calls | Input tokens (cached / cache-write) | Output tokens | Cost | Verifications | Review rounds |
|---|---|---|---|---|---|---|---|
| 170 s | 47 (planner 3, coder 25, reviewer 19) | 56 | 656,348 (580,576 / 75,631) | 20,549 | **$0.0255** | 2/2 passed, 0 repairs | revise (11 issues) → approve |

Stack Fusion chose: Python standard library (`http.server`, `sqlite3`) for the backend, vanilla JS with `<canvas>` charts and no build step for the frontend, and Node's built-in test runner with `jsdom` for frontend tests.
Verify command: `python -m unittest discover -s tests -v && npm test`. The plan had 15 acceptance criteria.

The probing reviewer's round 1 found 11 issues, including two it observed by running the code: `DELETE /api/expenses/nope` raised outside a handler, and a malformed date range returned 200. Round 1 also flagged that the coder had compressed the API code into semicolon chains again. One revision fixed all 11.

## Independent audit

Full trace: [`run-1/`](run-1/). Audit script and screenshots: [`audit/`](audit/).

- **Tests:** 21 backend tests (5 new API/DB tests) and 3 frontend tests pass with the documented single command.
- **Import:** `python -m expense_tracker.import_json` loads legacy float CLI files into SQLite. The import is transactional, and case variants collapse to the first-seen spelling.
- **REST API, driven live with curl.** Everything I tried behaved correctly:
  - create returns 201; invalid amount, empty category, impossible date and non-JSON body return 400 with JSON errors;
  - search is case-insensitive substring matching; category filtering, `sort=amount`, inclusive `from`/`to` and `month` all work, and an invalid sort returns 400;
  - get, update and delete work, returning 404 for missing ids and 400 for non-integer ids;
  - budget set, list and delete work;
  - the summary reports spent, budget and remaining/overspent amounts;
  - the series zero-fills months with no spending;
  - path traversal on `/static` returns 404.
- **Browser (Playwright, Chromium) at 1280 px and 390 px:**
  - add, edit, search, set a budget, both charts and delete all work;
  - zero horizontal overflow and zero console errors;
  - the layout collapses to one column on the phone.

Weaknesses Fusion did not catch:
- **Errors are invisible in the UI.** A 400 from the API becomes an unhandled promise rejection in the console; the user gets no message. The reviewer probed the API with curl but never drove a browser.
- **Bare charts:** no values, axes or legend, and 6 px labels.
- **Partial UI:** no controls for sorting or date ranges, although the API supports both.
- **Thin frontend tests:** 3 tests cover the main flows; failure paths are not tested.
- **Minified frontend sources:** the HTML and CSS are on a handful of lines.

## Architectural findings

- **Minimum-viable bias.** With criteria phrased as capabilities ("supports search", "renders a chart"), a cheap model implements the minimum that satisfies each one. Fusion's quality gate checks presence, not depth. Criteria about UX qualities (error feedback, legible charts) only get enforced if the planner writes them, and it didn't.
- **Probing is bounded by the reviewer's tools.** It caught API defects with curl, but a UI defect needs a browser. Giving the reviewer a headless browser (one is available in this environment) is the natural next step for web work.
- **The coder still compresses code first.** The prompt rule did not stop it; only the maintainability criterion enforced at review did.
- **No breaking point at this size.** About 900 new lines in one coder session did not stress the turn, tool or time limits. Fusion's single-coder architecture handled it.
