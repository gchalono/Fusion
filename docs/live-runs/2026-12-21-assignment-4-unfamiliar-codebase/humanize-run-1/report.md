# Fusion run report: Handle out-of-range time conversions

- **Outcome:** success
- **Run:** `20261221-001140-bug-report-from-a-user-o-c506`
- **Repository:** /home/user/fusion-live/a4/humanize-fork.git
- **Branch:** `fusion/fix-far-future-overflow` (base `main`), commit `01e7f45278c5`
- **Pushed:** yes
- **Duration:** 66s

## Assignment

Bug report (from a user of this library):

`naturaltime` and `precisedelta` crash with `OverflowError` for dates/durations far in the future instead of returning a human-readable string.

Reproduction (Python 3.13):

    >>> import datetime as dt, humanize
    >>> humanize.naturaltime(dt.datetime(9999, 12, 31))
    OverflowError: date value out of range
    >>> humanize.naturaltime(dt.timedelta(days=-800_000))
    OverflowError: date value out of range
    >>> humanize.precisedelta(dt.timedelta(days=-800_000))
    OverflowError: date value out of range

Expected: the same kind of output these functions already give for smaller values (e.g. "N years from now" for naturaltime, and a "N years, M months and D days" style string for precisedelta).

Please investigate the root cause, fix it in the library, and add regression tests to the existing test suite. Keep the existing test suite passing and follow the project's conventions. Install the package and its test dependencies yourself (the project declares them as the `tests` optional dependency group).

## Plan

Both failures originate in `_date_and_delta`: it constructs a date by adding or subtracting the input duration from the current datetime, and `_abs_timedelta` repeats date arithmetic to make negative durations positive. Those operations overflow for otherwise valid large durations or datetimes. Update the shared conversion logic to compute timedelta magnitudes directly and let `naturaltime` and `precisedelta` format durations without requiring an in-range date, then add regression coverage in the existing time tests.

1. Inspect the remaining `naturaltime` and `precisedelta` implementation to preserve their existing tense, rounding, localization, and formatting behavior while avoiding date arithmetic for duration-only formatting.
2. Refactor `_date_and_delta` and/or its callers so an out-of-range datetime can still produce a duration and a large negative timedelta can be made positive without constructing an intermediate datetime.
3. Add regression tests in `tests/test_time.py` for `naturaltime(datetime(9999, 12, 31))`, `naturaltime(timedelta(days=-800_000))`, and `precisedelta(timedelta(days=-800_000))`, checking readable year-based output.
4. Run the relevant time tests and the full test suite.

## Files changed

- `src/humanize/time.py`
- `tests/test_time.py`

## Verification (run by the controller, not the coding agent)

- attempt 1: `python3 -m pytest -q` → PASSED in 6s

## Independent review

- round 1: **approve** — The change fixes the reported overflow paths while preserving readable, correctly-tense output for large values. The added regression tests assert exact results for all three reproductions, and the reported full-suite run passed.

### Acceptance criteria (final review, round 1)

| # | Criterion | Met | Evidence |
|---|---|---|---|
| 1 | `naturaltime(datetime.datetime(9999, 12, 31))` returns a human-readable future-relative string instead of raising `OverflowError`. | yes | `naturaltime` now derives datetime tense from the input date and formats its delta without requiring an in-range constructed date. Running `python -c` probes returned `'7,978 years from now'` for `datetime(9999, 12, 31)`; the new frozen-time test asserts `'7,995 years from now'`. |
| 2 | `naturaltime(datetime.timedelta(days=-800_000))` returns a human-readable future-relative string instead of raising `OverflowError`. | yes | `_date_and_delta` catches overflow when representing a timedelta as a datetime, and `naturaltime` determines timedelta tense from its sign. A runtime probe returned `'2,192 years from now'` for `timedelta(days=-800_000)`. |
| 3 | `precisedelta(datetime.timedelta(days=-800_000))` returns a readable year/month/day-style string instead of raising `OverflowError`. | yes | `_abs_timedelta` now uses direct timedelta negation rather than datetime arithmetic. A runtime probe returned `'2,191 years, 9 months and 10 days'` for `timedelta(days=-800_000)`. |
| 4 | Regression tests for all three reported reproductions are present in the existing test suite and assert the returned strings. | yes | `tests/test_time.py::test_naturaltime_large_future_values` and `test_precisedelta_large_negative_timedelta` assert exact returned strings for all three reproductions. |
| 5 | Existing time formatting behavior and the full test suite remain passing. | yes | The supplied verification reports `746 passed, 134 skipped`. Additional runtime probes confirmed outputs at timedelta bounds and preserved the expected past tense for a large positive timedelta. |
| 6 | Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. | yes | Each new regression test asserts the observable output string; the diff adds tests without deleting or weakening existing tests. |
| 7 | Maintainability: the change follows the repository's existing style, structure and layering (business logic stays out of the CLI/UI layer); code is readable with normal formatting, not compressed into semicolon-chained or code-golfed lines. | yes | The fix is confined to `src/humanize/time.py` and `tests/test_time.py`, follows the existing helper/public-function organization, and keeps business logic in the library. |

## Model usage (provider-reported tokens)

| Role | Model | Model calls | Tool calls | Input tokens | of which cached | of which cache-write | Output tokens | Cost |
|---|---|---|---|---|---|---|---|---|
| planner | openai/gpt-6-luna | 3 | 3 | 23461 | 13323 | 10129 | 591 | $0.0017 |
| coder | openai/gpt-6-luna | 12 | 13 | 173884 | 140343 | 33505 | 1648 | $0.0064 |
| reviewer | openai/gpt-6-luna | 7 | 6 | 56560 | 45745 | 10794 | 1293 | $0.0025 |
| **total** | | 22 | 22 | 253905 | 199411 | 54428 | 3532 | $0.0106 |

Repair iterations (failed verifications fed back to the coder): 0

## Spending guard

- Limit for this run: $0.4000 (prior ledger spend $0.1831)
- Committed: $0.010570; still reserved (unsettled): $0.000000
- Requests reserved: 22, settled: 22, refused: 0
- Prices (USD / 1M tokens): input 0.1, cached 0.01, output 0.5; output cap 16000 tokens/call
- Costs are computed from provider-reported tokens at these prices; they are not a billing statement.

