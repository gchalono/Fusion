# Fusion run report: Add a SQLite-backed personal-finance web app

- **Outcome:** success
- **Run:** `20261221-000631-extend-this-expense-trac-47a4`
- **Repository:** https://github.com/gchalono/test-app
- **Branch:** `fusion/finance-webapp` (base `fusion/expense-tracker-v2-r5`), commit `ca142bef316b`
- **Pull request:** https://github.com/gchalono/test-app/pull/5
- **Duration:** 170s

## Assignment

Extend this expense-tracker repository into a working personal-finance web application, keeping the existing CLI and its tests working.

Requirements:
1. Persistent SQLite database for the web application (expenses and per-category monthly budgets), with schema creation on first start. Reuse the existing domain rules (integer-cent amounts, amount/date/category validation, case-insensitive categories that keep their first-seen spelling) instead of duplicating them inconsistently.
2. Provide a command that imports an existing JSON data file (the format the CLI writes, including the legacy float format) into the database.
3. REST API (JSON) with proper status codes and validation errors:
   - expenses: create, list, get, update, delete;
   - list supports search (substring match on description), filtering by category, date range (from/to) and month, and sorting by date or amount;
   - budgets: set/update, list, delete;
   - monthly summary: total, per-category spent, budget, remaining/overspent for a given month;
   - monthly spending series for charts (totals per month over a range).
4. Responsive frontend served by the same application (works on phone and desktop widths) that lets a user add, edit and delete expenses, manage budgets, search and filter the expense list, and view monthly spending visualizations (at least a per-category chart for a selected month and a spending-over-time chart). No build step should be required to serve it.
5. Automated backend tests (API and database layer, including validation errors and search/filter behavior) and automated frontend tests that exercise the UI logic (for example with Node's built-in test runner plus jsdom, or a headless browser).
6. A single command, documented in the README, that runs all backend and frontend tests.
7. README: installation, how to start the server, how to import CLI data, API reference with examples, how to run the tests.

Use an appropriate lightweight stack (for example Python with the standard library or Flask for the backend, vanilla JavaScript for the frontend). Keep dependencies minimal and declare them (requirements file and/or package.json). Tests must not require network access other than installing declared packages.

## Plan

Keep the existing JSON-backed CLI and its behavior intact while adding a standard-library Python web application with persistent SQLite storage, JSON APIs, and a responsive frontend served by that application. Reuse the existing validation and CLI JSON-loading rules, including legacy float conversion, and document setup, migration, API usage, and one command for all backend and frontend tests.

1. Add a SQLite repository layer with schema initialization for expenses and per-category budgets, integer-cent storage, case-insensitive category matching that preserves first-seen spelling, and database-layer tests. Reuse existing model validators and JSONStorage parsing for imports rather than implementing conflicting domain rules.
2. Add a JSON-data-to-SQLite import command supporting both the current expenses/budgets object and legacy expense arrays; preserve valid IDs where possible, validate data, convert legacy amounts consistently, and make imports transactional.
3. Implement a standard-library HTTP server entry point and JSON REST handlers for expense CRUD, filtered/sorted expense listing, budget set/list/delete, monthly summaries, and monthly spending series. Return appropriate success, not-found, and validation status codes with JSON error bodies.
4. Serve a no-build HTML/CSS/vanilla-JavaScript frontend from the same server. Provide responsive expense CRUD, search and filters, budget management, selected-month per-category visualization, and a spending-over-time visualization.
5. Add automated API/database tests for persistence, JSON import formats, CRUD, validation errors, filtering/search/sorting, budgets, summaries, and series. Add frontend UI-logic tests using Node's built-in test runner and jsdom, declaring jsdom as a development dependency.
6. Document installation, server startup, JSON import, API endpoints with request/response examples, and the single test command in README; ensure the documented test command runs backend and frontend suites.

## Files changed

- `README.md`
- `expense_tracker/database.py`
- `expense_tracker/import_json.py`
- `expense_tracker/static/app.js`
- `expense_tracker/static/index.html`
- `expense_tracker/static/styles.css`
- `expense_tracker/web.py`
- `package-lock.json`
- `package.json`
- `tests/frontend.test.js`
- `tests/test_api.py`
- `tests/test_database.py`

## Verification (run by the controller, not the coding agent)

- attempt 1: `python -m unittest discover -s tests -v && npm test` → PASSED in 1s
- attempt 1: `python -m unittest discover -s tests -v && npm test` → PASSED in 3s

## Independent review

- round 1: **revise** — The change adds a working SQLite-backed API and frontend, and the existing test suites pass. However, some API validation and error paths are incorrect, and the automated tests do not exercise several required user-facing behaviors or observable edge cases.
  - Parse resource IDs before querying and ensure malformed IDs consistently return a JSON 400 response; `DELETE /api/expenses/nope` currently raises outside a handler, and GET behavior varies with whether expenses exist.
  - Validate provided date-range query parameters instead of accepting malformed values; `GET /api/expenses?from=zzz&to=aaa` currently returns 200.
  - Add observable API tests for inclusive date bounds, date and amount sorting, budget list/update/delete/persistence/validation, and missing or malformed resource IDs.
  - Expand frontend tests beyond formatting and canvas calls to exercise user-facing form, filtering, CRUD, and chart logic.
  - Reformat the compressed semicolon-chained API implementation and tests into readable conventional blocks.
  - Acceptance criterion 5 not met: The API supports expense create, list, get, update, and delete and returns JSON with appropriate success, validation, and not-found status codes. — `web.py` implements expense CRUD, but malformed item IDs are not consistently handled: `GET /api/expenses/nope` returned 404 when the database was empty, since the invalid ID is only converted inside the per-expense generator. With existing expenses that conversion can instead yield 400. `DELETE /api/expenses/nope` converts the ID outside an exception handler and can produce an unhandled server error. Add explicit ID parsing and consistent JSON validation responses, and test malformed IDs and missing resources.
  - Acceptance criterion 6 not met: Expense listing supports description substring search, case-insensitive category filtering, inclusive date-range filtering, month filtering, and sorting by date or amount; automated tests verify these behaviors. — `tests/test_api.py::test_crud_validation_filter_summary_series` checks search, month, and case-insensitive category filtering, but does not assert date-range filtering or sorting by date/amount. Also, probe `GET /api/expenses?from=zzz&to=aaa` returned HTTP 200 with an empty list rather than rejecting malformed date bounds. Validate supplied bounds and add observable tests for inclusive boundaries and both sort modes.
  - Acceptance criterion 7 not met: The API supports setting/updating, listing, and deleting budgets, with automated tests covering persistence and validation/error responses. — `tests/test_api.py` only posts one budget and does not assert budget listing, updating, deletion, persistence, or invalid-budget responses. Add tests that verify those observable results and errors.
  - Acceptance criterion 11 not met: Automated frontend tests exercise user-facing UI logic using the declared test dependencies and do not require network access other than installing those dependencies. — `tests/frontend.test.js` only asserts money formatting and that `drawBars` calls `fillRect`; it does not exercise UI logic such as submitting forms, filtering, editing/deleting, or rendering API-backed chart data. Add frontend tests that drive at least the required user-facing interactions using the declared jsdom dependency.
  - Acceptance criterion 14 not met: Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. — The new tests do not assert observable results for several changed behaviors: date-range and sorting filters, budget list/update/delete and errors, malformed resource IDs, and interactive frontend logic. The API test also does not assert a missing-resource response. Add focused assertions for these paths.
  - Acceptance criterion 15 not met: Maintainability: the change follows the repository's existing style, structure and layering (business logic stays out of the CLI/UI layer); code is readable with normal formatting, not compressed into semicolon-chained or code-golfed lines. — `expense_tracker/web.py` and the new API tests compress substantial logic into semicolon-chained statements and single-line handlers/tests, contrary to the maintainability requirement for readable, normally formatted code. Reformat these handlers and tests into conventional blocks.
- round 2: **approve** — The revised implementation resolves the earlier API-ID, date-bound, test-coverage, and frontend-interaction issues. The required persistence, import, API, frontend, documentation, and test behavior is present; the documented combined test command passes.

### Acceptance criteria (final review, round 2)

| # | Criterion | Met | Evidence |
|---|---|---|---|
| 1 | Starting the web application against a new database creates the SQLite schema and permits expenses and per-category monthly budgets to persist across server restarts. | yes | Database.__init__ calls initialize(), which creates the expenses and budgets tables. I ran a probe that created an expense and budget, reopened Database on the same path, and observed the expense persist with its category spelling intact. |
| 2 | Web expense and budget operations use integer cents and existing amount/date/category validation rules, and matching categories case-insensitively retain their first-seen spelling. | yes | web.py uses validate_amount and validate_date for writes, while database.py stores integer cents and uses case-insensitive lookups to retain existing category spelling. I probed a 101-cent expense and a case-variant budget; the reopened database and summary returned the original spelling and correct cent values. |
| 3 | The import command loads both the current CLI JSON object format and the legacy expense-array float format into SQLite with accurate cent conversion; invalid input does not leave a partial import. | yes | expense_tracker/import_json.py provides the documented import command, and Database.import_json uses JSONStorage.load before replacing rows in a transaction. tests/test_database.py covers current and legacy formats. I probed an invalid legacy date and observed StorageError while the pre-existing database row remained. |
| 4 | The existing CLI commands and all pre-existing CLI tests continue to work unchanged. | yes | The CLI entry point remains expense_tracker.__main__ -> cli.main, and the combined unittest run reported all 21 tests passing. |
| 5 | The API supports expense create, list, get, update, and delete and returns JSON with appropriate success, validation, and not-found status codes. | yes | web.py implements expense collection and item GET, POST, PUT, and DELETE routes, returning JSON success and error bodies. tests/test_api.py asserts create/get/update/delete, malformed IDs, invalid input, and missing-resource status codes. |
| 6 | Expense listing supports description substring search, case-insensitive category filtering, inclusive date-range filtering, month filtering, and sorting by date or amount; automated tests verify these behaviors. | yes | Handler.list_expenses implements search, case-insensitive category, month and inclusive date bounds, and date/amount sorting. tests/test_api.py asserts these behaviors and malformed/reversed ranges. I also probed a date-boundary query and observed the matching row. |
| 7 | The API supports setting/updating, listing, and deleting budgets, with automated tests covering persistence and validation/error responses. | yes | web.py supports budget POST/PUT/GET/DELETE; tests/test_api.py asserts listing, update, persistence, validation, and delete behavior. |
| 8 | For a requested month, the summary API reports total spending and per-category spending, budget, and remaining or overspent amounts. | yes | Handler.summary returns total cents and per-category spent, budget, remaining, and overspent fields. My probe observed a 101-cent spend against a 200-cent budget, with 99 cents remaining. |
| 9 | The monthly-series API returns spending totals per month over the requested range and has automated coverage. | yes | Handler.series returns each month in the requested range, including zero-spend months. My probe of January through February returned 101 cents for January and zero for February; tests/test_api.py also asserts the series result. |
| 10 | The same application serves a responsive frontend that enables expense add/edit/delete, budget management, expense search/filtering, a selected-month per-category chart, and a spending-over-time chart without requiring a build step. | yes | web.py serves the static application, and static/index.html, app.js, and styles.css provide expense and budget controls, filtering, charts, and a narrow-screen layout. tests/frontend.test.js drives expense create/filter/edit/delete, budget submission, and both chart controls. |
| 11 | Automated frontend tests exercise user-facing UI logic using the declared test dependencies and do not require network access other than installing those dependencies. | yes | package.json declares jsdom and runs tests/frontend.test.js through Node's built-in test runner. The tests mock fetch and exercise UI logic without external network access. |
| 12 | README documents one command that runs all backend and frontend tests, and that command exits successfully when all suites pass. | yes | README documents `python -m unittest discover -s tests -v && npm test`. The supplied verification reports that exact command passed. |
| 13 | README documents installation, server startup, JSON import, API endpoints with examples, and test execution. | yes | README documents installation, server startup, JSON import, API routes with an example request, and test execution. |
| 14 | Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. | yes | The added database, API, and frontend tests assert observable persistence, values, filtering, errors, and UI results. The combined backend and frontend suites pass. |
| 15 | Maintainability: the change follows the repository's existing style, structure and layering (business logic stays out of the CLI/UI layer); code is readable with normal formatting, not compressed into semicolon-chained or code-golfed lines. | yes | The revised web handlers and API tests use conventional blocks rather than the compressed semicolon-chained implementation called out previously; database and frontend responsibilities remain separated from CLI behavior. |

## Model usage (provider-reported tokens)

| Role | Model | Model calls | Tool calls | Input tokens | of which cached | of which cache-write | Output tokens | Cost |
|---|---|---|---|---|---|---|---|---|
| planner | openai/gpt-6-luna | 3 | 7 | 14058 | 7894 | 6155 | 1091 | $0.0014 |
| coder | openai/gpt-6-luna | 25 | 28 | 351854 | 321252 | 30527 | 14593 | $0.0143 |
| reviewer | openai/gpt-6-luna | 19 | 21 | 290436 | 251430 | 38949 | 4865 | $0.0098 |
| **total** | | 47 | 56 | 656348 | 580576 | 75631 | 20549 | $0.0255 |

Repair iterations (failed verifications fed back to the coder): 0

## Spending guard

- Limit for this run: $0.6000 (prior ledger spend $0.1576)
- Committed: $0.025548; still reserved (unsettled): $0.000000
- Requests reserved: 47, settled: 47, refused: 0
- Prices (USD / 1M tokens): input 0.1, cached 0.01, output 0.5; output cap 16000 tokens/call
- Costs are computed from provider-reported tokens at these prices; they are not a billing statement.

