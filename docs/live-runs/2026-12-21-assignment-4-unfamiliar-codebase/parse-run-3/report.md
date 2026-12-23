# Fusion run report: Prevent pathological aligned-field backtracking

- **Outcome:** unapproved
- **Run:** `20261221-003700-bug-report-from-a-user-o-6577`
- **Repository:** /home/user/fusion-live/a4/parse-fork.git
- **Branch:** `fusion/fix-aligned-backtracking-r3` (base `main`), commit `2e33488a658a`
- **Duration:** 591s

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

Unaligned typed parsing is unaffected; the slowdown comes from ambiguous overlap between padding quantifiers and the wildcard used for untyped aligned fields. Make the generated regex distinguish padding from the field value, preserving the existing stripping behavior for successful matches, and add regression coverage for the reported mismatches.

1. Adjust untyped aligned-field regex generation in parse/__init__.py so padding cannot be repeatedly reinterpreted as part of the field value during a failed match.
2. Add regression tests for the reported center-, right-, and left-aligned mismatches with 10,000 padding characters, and verify matching aligned values are still returned with padding stripped.
3. Update the exact generated-regex expectation in tests/test_pattern.py if the corrected field-boundary pattern changes it; explain in the test comment that the new pattern prevents ambiguity between padding and field content.
4. Run the full existing test suite.

## Files changed

- `parse/__init__.py`
- `tests/test_bugs.py`
- `tests/test_pattern.py`

## Verification (run by the controller, not the coding agent)

- attempt 1: `python3 -m pytest -q` → FAILED (exit 1) in 0s
- attempt 2: `python3 -m pytest -q` → PASSED in 1s
- attempt 1: `python3 -m pytest -q` → PASSED in 1s
- attempt 1: `python3 -m pytest -q` → PASSED in 1s

## Independent review

- round 1: **revise** — The three reported 10,000-character mismatch cases now return None in under a millisecond, and the full test suite passes. However, the new boundary restriction changes results for inputs that matched before, contrary to the assignment’s requirement to preserve matching results.
  - Preserve previously successful untyped aligned-field parses while preventing pathological backtracking. The generated value pattern in `parse/__init__.py` currently forbids the fill character at both ends for all alignments, so right alignment rejects significant trailing spaces and left alignment rejects significant leading spaces. Adjust the boundary rule to distinguish padding-side ambiguity from field content, and add regression tests asserting these prior results as well as the reported fast mismatches.
  - Acceptance criterion 4 not met: Regression tests verify that inputs which match aligned untyped fields still produce the same field values with padding stripped. — `tests/test_bugs.py::test_untyped_aligned_values_keep_padding_stripped` checks several successful examples, but comparison against the base checkout shows matching results change: `parse.parse("{:>}", "a ")` returned `('a ',)` before and now returns None; `parse.parse("{:<}", " a")` returned `(' a',)` before and now returns None. The new regex excludes the fill character at both field boundaries for every alignment, including the boundary that is not padding for `<` or `>`.
  - Acceptance criterion 7 not met: Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. — The new tests assert observable results for the reported mismatches and selected successful values, but do not cover the changed successful results for `{:>}` with a trailing space or `{:<}` with a leading space.
- round 2: **revise** — The three reported 10,000-space mismatches now return None in about 0.1–0.2 ms, and the full suite passes. However, the new width handling changes successful aligned parses: inputs accepted by the base revision can now return None, contrary to the requirement to preserve matching results.
  - Preserve width-constrained aligned parse results while fixing the backtracking. The new `minimum`/`maximum` boundary-pattern construction can reject inputs the base parser accepted, including `{:>5}` with `    x` and `{:>2.4}` with `  x`. Add regression tests for these cases and adjust the generated pattern so the fix does not turn previously successful aligned parses into None.
  - Acceptance criterion 4 not met: Regression tests verify that inputs which match aligned untyped fields still produce the same field values with padding stripped. — `tests/test_bugs.py::test_untyped_aligned_values_keep_padding_stripped` and `test_untyped_alignment_preserves_fill_characters_on_content_side` cover successful cases, and the prior review's leading/trailing fill-character cases now pass. But a base-versus-change probe shows width-constrained aligned successes are lost: `parse.parse("{:>5}", "    x")` returned `('    x',)` on base and returns None now; `parse.parse("{:>2.4}", "  x")` returned `(' x',)` on base and returns None now.
  - Acceptance criterion 7 not met: Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. — The added tests assert observable results for the reported mismatches and selected successful parses, but do not cover the changed width-constrained aligned results demonstrated by the base-versus-change probe.
- round 3: **revise** — The reported 10,000-character mismatches now return None in about 0.1–0.2 ms, and the earlier boundary and width-constrained regressions are resolved. However, the fix still changes previously successful parses when a field consists entirely of its fill character, contrary to the requirement to preserve matching results.
  - Preserve previously successful aligned parses whose field consists entirely of the fill character while retaining the fast mismatch behavior. For example, the base revision returns `(' ',)` for `parse.parse("{:>}", " ")` and `(' ',)` for `parse.parse("{:^}", " ")`, whereas this revision returns None; custom-fill equivalents such as `parse.parse("{:_>}", "_")` also regress. Add regression assertions for these cases and adjust the generated pattern so they remain accepted.
  - Acceptance criterion 4 not met: Regression tests verify that inputs which match aligned untyped fields still produce the same field values with padding stripped. — `tests/test_bugs.py::test_untyped_aligned_values_keep_padding_stripped` covers several successful values, and the earlier reported boundary and width examples now match the base behavior. But a base-versus-work probe found that `parse.parse("{:>}", " ")` returned `(' ',)` on base and returns None now; likewise `{:^}` with `" "` and `{: _>}`-style custom-fill fields consisting only of fill characters lose prior successful results.
  - Acceptance criterion 7 not met: Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. — The new tests assert observable results for the reported mismatches and selected matching inputs, but do not cover the changed all-fill successful cases; the current implementation returns None where the base implementation returned a field value.

### Acceptance criteria (final review, round 3)

| # | Criterion | Met | Evidence |
|---|---|---|---|
| 1 | The center-aligned format `spam {:^} spam` returns None for an input containing 10,000 spaces followed by `x` in well under one second. | yes | Ran `parse.parse("spam {:^} spam", "spam " + " " * 10000 + "x")`; it returned None in about 0.00017 seconds. |
| 2 | The right-aligned format `with {:>} herring` returns None for an input containing 10,000 spaces followed by `x` in well under one second. | yes | Ran `parse.parse("with {:>} herring", "with " + " " * 10000 + "x")`; it returned None in about 0.00011 seconds. |
| 3 | The left-aligned format `{:<} world` returns None for an input containing 10,000 spaces followed by `x` in well under one second. | yes | Ran `parse.parse("{:<} world", "hello" + " " * 10000 + "x")`; it returned None in about 0.00015 seconds. |
| 4 | Regression tests verify that inputs which match aligned untyped fields still produce the same field values with padding stripped. | **no** | `tests/test_bugs.py::test_untyped_aligned_values_keep_padding_stripped` covers several successful values, and the earlier reported boundary and width examples now match the base behavior. But a base-versus-work probe found that `parse.parse("{:>}", " ")` returned `(' ',)` on base and returns None now; likewise `{:^}` with `" "` and `{: _>}`-style custom-fill fields consisting only of fill characters lose prior successful results. |
| 5 | Any exact generated-regex expectation changed by the fix is updated and explains why the corrected pattern differs. | yes | `tests/test_pattern.py::test_bird` updates the exact regex expectation and explains that the padding-side boundary excludes the fill character while the other boundary remains field content. |
| 6 | The full existing test suite passes. | yes | Ran `python3 -m pytest -q`: 185 passed, 1 skipped. |
| 7 | Tests: every new or changed behavior has a test that asserts its observable result (data, output or error), not merely an exit code or absence of exceptions; existing tests still pass or were updated only where the assignment deliberately changes behavior. | **no** | The new tests assert observable results for the reported mismatches and selected matching inputs, but do not cover the changed all-fill successful cases; the current implementation returns None where the base implementation returned a field value. |
| 8 | Maintainability: the change follows the repository's existing style, structure and layering (business logic stays out of the CLI/UI layer); code is readable with normal formatting, not compressed into semicolon-chained or code-golfed lines. | yes | The implementation is localized to aligned-field regex generation in `parse/__init__.py`, uses readable conditional logic, and the tests follow the existing pytest structure. |

## Model usage (provider-reported tokens)

| Role | Model | Model calls | Tool calls | Input tokens | of which cached | of which cache-write | Output tokens | Cost |
|---|---|---|---|---|---|---|---|---|
| planner | openai/gpt-6-luna | 7 | 12 | 90534 | 71978 | 18535 | 1996 | $0.0040 |
| coder | openai/gpt-6-luna | 74 | 92 | 3341851 | 3260557 | 81072 | 46284 | $0.0659 |
| reviewer | openai/gpt-6-luna | 20 | 33 | 202049 | 157733 | 44256 | 19728 | $0.0170 |
| **total** | | 101 | 137 | 3634434 | 3490268 | 143863 | 68008 | $0.0869 |

Repair iterations (failed verifications fed back to the coder): 1

## Spending guard

- Limit for this run: $0.4000 (prior ledger spend $0.2653)
- Committed: $0.086920; still reserved (unsettled): $0.000000
- Requests reserved: 101, settled: 101, refused: 0
- Prices (USD / 1M tokens): input 0.1, cached 0.01, output 0.5; output cap 16000 tokens/call
- Costs are computed from provider-reported tokens at these prices; they are not a billing statement.

