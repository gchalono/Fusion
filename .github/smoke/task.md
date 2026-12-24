Build `csvstats`, a small Python 3 command-line tool (standard library only) that summarizes a CSV file.

Requirements:
- `python3 -m csvstats PATH` reads the CSV file at PATH (first row is the header) and prints one summary block per column, in header order.
- A column is numeric when every non-missing value parses as a number (int or float). A value is missing when it is empty or only whitespace.
- For a numeric column print: count of non-missing values, missing count, min, max and mean (mean rounded to 2 decimals).
- For a text column print: count of non-missing values, missing count, number of distinct values and the most frequent value (ties broken by the value that appears first in the file).
- `--columns a,b` restricts the output to the named columns, in the order given; an unknown column name prints an error to stderr and exits with status 2.
- `--json` prints the same summary as a single JSON object keyed by column name instead of text.
- A missing file, or a file with no header row, prints a clear error to stderr and exits with status 2. A header-only file prints counts of 0 and no min/max/mean (null in JSON).
- Quoted fields containing commas and newlines must be handled correctly.
- Put the logic in an importable module (`csvstats/stats.py`, with a `summarize(rows, header)`-style function) separate from argument parsing (`csvstats/cli.py`), with `csvstats/__main__.py` as the entry point.
- Add unittest tests under `tests/` (runnable with `python3 -m unittest discover -v`) covering numeric and text columns, missing values, ties, `--columns`, `--json`, quoted fields and the error cases.
- Document installation-free usage with examples in `README.md`.
