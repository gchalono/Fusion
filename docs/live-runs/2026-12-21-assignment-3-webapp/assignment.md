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
