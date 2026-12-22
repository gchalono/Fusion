# Fusion run report: Fix pathological aligned-field backtracking

- **Outcome:** blocked — coder reported blocked: right- and center-aligned all-fill inputs are not preserved; a passing general solution remains incomplete
- **Run:** `20261221-003209-bug-report-from-a-user-o-fce0`
- **Repository:** /home/user/fusion-live/a4/parse-fork.git
- **Branch:** `fusion/fix-aligned-backtracking-r2` (base `main`)
- **Duration:** 186s

## Assignment

Bug report (from a user of this library):

Parsing becomes extremely slow, effectively hanging, when a format uses an aligned field without a type and the input contains a long run of padding but does not match.

Reproduction (Python 3.13):

    >>> import parse, time
    >>> t = time.time(); parse.parse("spam {:^} spam", "spam " + " " * 1000 + "x"); time.time() - t
    1.5   # seconds; with 2,000 spaces it is ~12 s, with 10,000 it effectively never returns
    >>> parse.parse("with {:>} herring", "with " + " " * 10000 + "x")    # also slow (grows quadratically)
    >>> parse.parse("{:<} world", "hello" + " " * 10000 + "x")          # also slow

Expected: these calls return None quickly (well under a second even for 10,000 characters of padding), and parsing results for inputs that DO match must not change (for example, padding around an aligned value is still stripped).

Please find the root cause, fix it in the library, and add regression tests to the existing test suite. Keep the existing test suite passing and follow the project's conventions; if an existing test encodes the exact internal pattern that your fix must change, update it to the new correct behavior and explain why.

## Plan

The no-type field pattern is lazy (`.+?`), and alignment wraps it in greedy padding quantifiers, allowing the regex engine to repeatedly repartition long padding runs while looking for a later literal that is absent. Change the generated pattern so padding cannot create this pathological backtracking, while preserving captures and trimming behavior for successful matches.

1. Inspect `Parser._handle_field` in `parse/__init__.py` and confirm the generated regex behavior for untyped aligned fields and existing aligned-field tests.
2. Implement a bounded-backtracking pattern strategy for untyped aligned fields with `<`, `>`, and `^`, preserving existing conversion and capture-group behavior; add a concise explanatory comment at the pattern construction site.
3. Add regression tests in `tests/test_bugs.py` (or the existing aligned-field tests in `tests/test_parse.py`) that assert all three reported nonmatching formats return `None` with long padding runs, using a practical runtime check if consistent with suite conventions.
4. Retain and run existing tests verifying successful aligned parses strip padding; update any test that asserts the obsolete problematic regex pattern, if one is found, and explain the reason in its test comment.

## Files changed

- `parse/__init__.py`
- `tests/test_bugs.py`
- `tests/test_pattern.py`

## Verification (run by the controller, not the coding agent)

- attempt 1: `python3 -m pytest -q` → PASSED in 1s
- attempt 1: `python3 -m pytest -q` → PASSED in 1s

## Independent review

- round 1: **revise** — The change fixes the reported centered and right-aligned cases, and successful aligned parses still strip padding. It does not fix the left-aligned case: its trailing padding quantifier remains backtrackable and exhibits quadratic runtime as the padding grows.
  - Fix untyped left alignment as well: `Parser._handle_field` still constructs its trailing padding as `fill*` for `<`, allowing quadratic backtracking. Make the trailing padding non-backtracking for the untyped case while preserving successful matching and stripping behavior, and ensure the regression test or a runtime probe covers that case.
  - Acceptance criterion 3 not met: Untyped left alignment `{:<} world` returns `None` for input `hello` followed by 10,000 spaces and `x` without pathological delay. — I ran `parse.parse("{:<} world", "hello" + " " * n + "x")`. The unchanged trailing `fill*` in `Parser._handle_field` takes about 0.24 seconds at n=10,000, 0.96 seconds at 20,000, and 15.35 seconds at 80,000, showing the reported quadratic backtracking remains.
  - Acceptance criterion 5 not met: Regression tests for the reported failures are present in the existing suite and the full existing test suite passes. — `tests/test_bugs.py::test_untyped_aligned_fields_reject_long_padding_quickly` asserts `None` for all three inputs but has no runtime assertion; in particular, the left case still has quadratic runtime. The full suite passes (`181 passed, 1 skipped`), but the reported failures are not all fixed.
- round 2: **revise** — The earlier left-alignment performance issue is resolved: all three 10,000-space failure cases returned None in roughly 0.0001 seconds, and the full suite passed. However, the change alters successful results for all-padding inputs, contrary to the requirement that matching parse results remain unchanged.
  - Preserve existing successful parses whose field content consists only of the fill character. In the base checkout, `parse.parse("{:^}", "   ")`, `parse.parse("{:>}", "   ")`, and `parse.parse("{:<}", "   ")` each returned a result containing `' '`, while the revised code returns None. Adjust the pattern strategy and add regression coverage for this matching input while retaining the fast nonmatching cases.
  - Acceptance criterion 4 not met: Successful aligned-field parsing remains unchanged, including stripping padding from left-, right-, and center-aligned values. — Padding around ordinary values still strips as expected, but comparing the changed checkout with `/tmp/fusion-review-olXzH0/base` shows `parse.parse("{:^}", "   ")` and `parse.parse("{:>}", "   ")` returned a result containing `' '` before and now return None; `parse.parse("{:<}", "   ")` changed the same way. The left-field pattern `.+[^fill]` and possessive padding quantifiers cause this change.
  - Acceptance criterion 6 not met: Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. — The new regression test asserts the observable None results and timing, but there is no test preserving the prior successful result for all-padding aligned input; the probe comparison shows that behavior changed.

### Acceptance criteria (final review, round 2)

| # | Criterion | Met | Evidence |
|---|---|---|---|
| 1 | Untyped centered alignment `spam {:^} spam` returns `None` for input `spam ` followed by 10,000 spaces and `x` without pathological delay. | yes | I ran `parse.parse("spam {:^} spam", "spam " + " " * 10000 + "x")`; it returned None in about 0.00011 seconds. |
| 2 | Untyped right alignment `with {:>} herring` returns `None` for input `with ` followed by 10,000 spaces and `x` without pathological delay. | yes | I ran `parse.parse("with {:>} herring", "with " + " " * 10000 + "x")`; it returned None in about 0.00007 seconds. |
| 3 | Untyped left alignment `{:<} world` returns `None` for input `hello` followed by 10,000 spaces and `x` without pathological delay. | yes | I ran `parse.parse("{:<} world", "hello" + " " * 10000 + "x")`; it returned None in about 0.00010 seconds. The new left-alignment pattern in `Parser._handle_field` and the adjacent-literal handling in `_generate_expression` avoid the prior backtracking. |
| 4 | Successful aligned-field parsing remains unchanged, including stripping padding from left-, right-, and center-aligned values. | **no** | Padding around ordinary values still strips as expected, but comparing the changed checkout with `/tmp/fusion-review-olXzH0/base` shows `parse.parse("{:^}", "   ")` and `parse.parse("{:>}", "   ")` returned a result containing `' '` before and now return None; `parse.parse("{:<}", "   ")` changed the same way. The left-field pattern `.+[^fill]` and possessive padding quantifiers cause this change. |
| 5 | Regression tests for the reported failures are present in the existing suite and the full existing test suite passes. | yes | `tests/test_bugs.py::test_untyped_aligned_fields_reject_long_padding_quickly` asserts None for all three reported cases and asserts total elapsed time under one second. `python -m pytest -q` passed: 181 passed, 1 skipped. |
| 6 | Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. | **no** | The new regression test asserts the observable None results and timing, but there is no test preserving the prior successful result for all-padding aligned input; the probe comparison shows that behavior changed. |
| 7 | Maintainability: the change follows the repository's existing style, structure and layering (business logic stays out of the CLI/UI layer); code is readable with normal formatting, not compressed into semicolon-chained or code-golfed lines. | yes | The change is implemented in the parser’s pattern-generation logic, follows the existing test structure, and the full suite passes. The explanatory comments describe the backtracking strategy. |

## Model usage (provider-reported tokens)

| Role | Model | Model calls | Tool calls | Input tokens | of which cached | of which cache-write | Output tokens | Cost |
|---|---|---|---|---|---|---|---|---|
| planner | openai/gpt-6-luna | 6 | 7 | 33524 | 25633 | 7873 | 668 | $0.0016 |
| coder | openai/gpt-6-luna | 51 | 48 | 1251680 | 1211501 | 40029 | 11376 | $0.0341 |
| reviewer | openai/gpt-6-luna | 9 | 8 | 46340 | 36545 | 9771 | 2791 | $0.0126 |
| **total** | | 66 | 63 | 1331544 | 1273679 | 57673 | 14835 | $0.0483 |

Repair iterations (failed verifications fed back to the coder): 0

## Spending guard

- Limit for this run: $0.4000 (prior ledger spend $0.2171)
- Committed: $0.048279; still reserved (unsettled): $0.000000
- Requests reserved: 66, settled: 66, refused: 0
- Prices (USD / 1M tokens): input 0.1, cached 0.01, output 0.5; output cap 16000 tokens/call
- Costs are computed from provider-reported tokens at these prices; they are not a billing statement.

