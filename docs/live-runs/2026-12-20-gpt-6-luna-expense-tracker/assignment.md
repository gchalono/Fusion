Build a Python command-line expense tracker in this repository.

Requirements:
1. Commands: add an expense, list expenses, delete an expense (by id).
2. Each expense has an id, amount, category, description, and date (YYYY-MM-DD; defaults to today).
3. Categories: support a category on every expense and filtering the list by category.
4. Persistence: store expenses in a JSON file (path configurable, with a sensible default); data must survive between runs. Handle a missing or empty file gracefully.
5. Monthly summaries: a command that shows the total and per-category totals for a given month (YYYY-MM).
6. Input validation and error handling: reject non-positive or non-numeric amounts, invalid dates, empty categories, and unknown ids with clear error messages and a non-zero exit code; never crash with a traceback on bad input or a corrupt data file.
7. Unit tests covering the storage layer, the business logic (add/list/delete/summary/validation), and the CLI entry point, runnable with `python -m unittest discover -s tests` using only the standard library.
8. A README.md documenting installation, every command with examples, the data file format, and how to run the tests.

Use only the Python standard library (argparse, json, datetime, unittest). Target Python 3.10+.
