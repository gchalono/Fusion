# Fusion run report: Fix backtracking in aligned fields

- **Outcome:** unapproved
- **Run:** `20261221-001832-bug-report-from-a-user-o-c686`
- **Repository:** /home/user/fusion-live/a4/parse-fork.git
- **Branch:** `fusion/fix-aligned-backtracking` (base `main`), commit `b54e6d61741e`
- **Duration:** 170s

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

The aligned-field regex puts a repeatable padding expression beside a lazy value expression. When the rest of the format fails, the regex engine repeatedly repartitions a long padding run, causing excessive backtracking. Make the padding repetition possessive so failed matches do not retry equivalent splits, while preserving value capture and padding stripping for matches.

1. Update aligned-field regex generation in `parse/__init__.py` so padding repetitions cannot backtrack into the value expression; apply the change consistently to left, right, and center alignment.
2. Update `test_bird` in `tests/test_pattern.py` to expect the new generated regex pattern, explaining that the assertion covers the intentional internal change that prevents padding backtracking.
3. Add regression tests in `tests/test_bugs.py` for all three reported format/input pairs using 10,000 padding characters followed by a mismatch; assert each returns `None` promptly.
4. Add or retain matching-input coverage that verifies aligned values are still captured without surrounding padding, including right, left, and center alignment.

## Files changed

- `parse/__init__.py`
- `tests/test_bugs.py`
- `tests/test_pattern.py`

## Verification (run by the controller, not the coding agent)

- attempt 1: `python3 -m pytest -q` → FAILED (exit 1) in 0s
- attempt 2: `python3 -m pytest -q` → PASSED in 2s
- attempt 1: `python3 -m pytest -q` → PASSED in 1s
- attempt 1: `python3 -m pytest -q` → PASSED in 1s

## Independent review

- round 1: **revise** — The change makes the centered and right-aligned reproductions fast, and the matching-value and pattern tests pass. The left-aligned reproduction remains quadratic: it took about 0.73 seconds at 10,000 spaces and 2.93 seconds at 20,000, so the required prompt failure is not reliably achieved.
  - Fix the remaining quadratic failure for left-aligned fields followed by a literal. The possessive trailing-padding quantifier does not prevent the lazy value expression from repeatedly expanding against the literal; adjust the generated expression so the reported 10,000-character mismatch returns promptly, and add a regression assertion that reliably covers this case.
  - Acceptance criterion 1 not met: The generated alignment regex prevents the padding quantifier from backtracking over alternate splits with the field value. — In `Parser._handle_field`, the alignment padding quantifiers are possessive. However, the left-aligned mismatch still exhibits quadratic behavior because the lazy value expression continues to expand against the following literal. A probe of `parse.parse("{:<} world", "hello" + " " * n + "x")` took 0.73 seconds at n=10,000 and 2.93 seconds at n=20,000.
  - Acceptance criterion 4 not met: `parse.parse("{:<} world", "hello" + " " * 10000 + "x")` returns `None` promptly. — The probe `parse.parse("{:<} world", "hello" + " " * 10000 + "x")` returned `None` but took about 0.73 seconds, which is not well under a second; doubling the padding to 20,000 took about 2.93 seconds, confirming the remaining quadratic behavior.
  - Acceptance criterion 7 not met: Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. — `tests/test_bugs.py::test_unmatched_aligned_field_with_long_padding_is_fast` asserts `None` and elapsed time below one second, but the left-aligned case measured about 0.73 seconds at 10,000 characters and scales quadratically. The test does not establish the required prompt behavior for that case.
- round 2: **revise** — The earlier left-alignment performance issue is resolved: all three 10,000-character mismatch probes returned None in under a millisecond. However, the left-alignment workaround changes valid matching behavior when the field value contains consecutive spaces, contrary to the requirement that matching results not change.
  - Revise the left-alignment workaround in Parser._generate_expression/Parser._handle_field so preventing quadratic backtracking does not make valid field values containing consecutive spaces unmatchable. Add a regression test asserting that `parse.parse("{:<} world", "hello  there world")[0]` is `"hello  there"` while retaining the long-mismatch performance test.
  - Acceptance criterion 5 not met: Regression tests verify that matched aligned values are still returned with surrounding padding stripped. — The new tests verify simple padding stripping, but the implementation changes other matching results: probe `parse.parse("{:<} world", "hello  there world")` returned None, whereas the field value `hello  there` followed by the literal separator should remain matchable. The negative-lookahead value pattern in Parser._handle_field prevents consecutive spaces in the value.
  - Acceptance criterion 7 not met: Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. — `tests/test_bugs.py::test_aligned_values_are_returned_without_padding` covers simple values only; it does not catch the changed behavior for left-aligned values containing consecutive spaces. The full suite passed (`185 passed, 1 skipped`), but lacks a regression assertion for this valid input.
- round 3: **revise** — The earlier left-alignment performance issue is resolved: the three 10,000-character mismatch probes returned `None` in under a millisecond, and the consecutive-spaces value regression now passes. However, the separator workaround introduces a new matching regression for formats whose literal separator contains multiple spaces, so not all previously matching inputs are preserved.
  - Fix the left-alignment separator rewrite in `Parser._generate_expression` so it preserves the full run of literal separator spaces rather than only one. Add a regression test asserting that `parse.parse("{:<}  world", "hello   world")[0] == "hello"` while retaining the long-mismatch performance test.
  - Acceptance criterion 5 not met: Regression tests verify that matched aligned values are still returned with surrounding padding stripped. — `tests/test_bugs.py::test_aligned_values_are_returned_without_padding` verifies stripped padding and the consecutive-spaces case, which now passes. But the change does not preserve all matching inputs: the probe `parse.parse("{:<}  world", "hello   world")` returned `None`, although the field value `hello` followed by the format's two literal spaces should match.
  - Acceptance criterion 7 not met: Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. — The reported mismatch cases and matched-value cases have observable-result assertions. However, there is no test for the multiple-space literal regression: in `Parser._generate_expression`, the left-alignment rewrite preserves only one separating space, and the probe `parse.parse("{:<}  world", "hello   world")` returned `None`.

### Acceptance criteria (final review, round 3)

| # | Criterion | Met | Evidence |
|---|---|---|---|
| 1 | The generated alignment regex prevents the padding quantifier from backtracking over alternate splits with the field value. | yes | `Parser._handle_field` generates possessive padding quantifiers (`*+`) for left, right, and center alignment. The long-mismatch probes completed promptly. |
| 2 | `parse.parse("spam {:^} spam", "spam " + " " * 10000 + "x")` returns `None` promptly. | yes | Probe `parse.parse("spam {:^} spam", "spam " + " " * 10000 + "x")` returned `None` in about 0.0001 seconds. |
| 3 | `parse.parse("with {:>} herring", "with " + " " * 10000 + "x")` returns `None` promptly. | yes | Probe `parse.parse("with {:>} herring", "with " + " " * 10000 + "x")` returned `None` in about 0.00007 seconds. |
| 4 | `parse.parse("{:<} world", "hello" + " " * 10000 + "x")` returns `None` promptly. | yes | Probe `parse.parse("{:<} world", "hello" + " " * 10000 + "x")` returned `None` in about 0.0003 seconds. |
| 5 | Regression tests verify that matched aligned values are still returned with surrounding padding stripped. | **no** | `tests/test_bugs.py::test_aligned_values_are_returned_without_padding` verifies stripped padding and the consecutive-spaces case, which now passes. But the change does not preserve all matching inputs: the probe `parse.parse("{:<}  world", "hello   world")` returned `None`, although the field value `hello` followed by the format's two literal spaces should match. |
| 6 | The pattern-generation test expects the corrected regex and documents why the prior exact pattern changed. | yes | `tests/test_pattern.py::test_bird` expects `r" *+(.+?)"` and comments that possessive padding prevents backtracking into alternate value splits. |
| 7 | Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. | **no** | The reported mismatch cases and matched-value cases have observable-result assertions. However, there is no test for the multiple-space literal regression: in `Parser._generate_expression`, the left-alignment rewrite preserves only one separating space, and the probe `parse.parse("{:<}  world", "hello   world")` returned `None`. |
| 8 | Maintainability: the change follows the repository's existing style, structure and layering (business logic stays out of the CLI/UI layer); code is readable with normal formatting, not compressed into semicolon-chained or code-golfed lines. | yes | The implementation is in the parser's regex-generation logic, and the added tests follow the existing pytest structure and style. |

## Model usage (provider-reported tokens)

| Role | Model | Model calls | Tool calls | Input tokens | of which cached | of which cache-write | Output tokens | Cost |
|---|---|---|---|---|---|---|---|---|
| planner | openai/gpt-6-luna | 6 | 8 | 60679 | 46195 | 14466 | 980 | $0.0028 |
| coder | openai/gpt-6-luna | 36 | 36 | 638719 | 610240 | 28371 | 9796 | $0.0146 |
| reviewer | openai/gpt-6-luna | 11 | 13 | 73257 | 47334 | 25890 | 4693 | $0.0061 |
| **total** | | 53 | 57 | 772655 | 703769 | 68727 | 15469 | $0.0234 |

Repair iterations (failed verifications fed back to the coder): 1

## Spending guard

- Limit for this run: $0.4000 (prior ledger spend $0.1937)
- Committed: $0.023379; still reserved (unsettled): $0.000000
- Requests reserved: 53, settled: 53, refused: 0
- Prices (USD / 1M tokens): input 0.1, cached 0.01, output 0.5; output cap 16000 tokens/call
- Costs are computed from provider-reported tokens at these prices; they are not a billing statement.

