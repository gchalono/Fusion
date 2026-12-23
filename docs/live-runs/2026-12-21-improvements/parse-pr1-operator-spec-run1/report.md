# Fusion run report: Fix pathological aligned-field backtracking

- **Outcome:** failed — behavioral differential still failing after 3 repair attempts
- **Run:** `20261221-013530-bug-report-from-a-user-o-6c44`
- **Repository:** /home/user/fusion-live/a4/parse-fork.git
- **Branch:** `fusion/fix-aligned-backtracking-pr1-opspec` (base `main`)
- **Duration:** 228s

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

The slowdown comes from the regular expressions generated for untyped aligned fields: a lazy `.+?` value is combined with greedy padding repetitions, creating excessive backtracking on long near-matches. Adjust the generated pattern to avoid that pathological interaction while preserving capture and padding-stripping behavior, then add regression coverage for the reported failures and matching cases.

1. Inspect the generated expressions and existing aligned-field tests to identify the safe pattern change; update the field-pattern construction in `parse/__init__.py` to avoid excessive backtracking for untyped aligned fields.
2. Add regression tests in `tests/test_parse.py` asserting the three reported 10,000-padding non-matches return `None` promptly, and retain assertions that matching aligned values have padding stripped.
3. Run the relevant tests and the complete pytest suite; update any test that asserts an internal pattern only if the corrected expression necessarily changes it, with an explanatory comment.

## Files changed

(none)

## Verification (run by the controller, not the coding agent)

- attempt 1: `python3 -m pytest -q` → FAILED (exit 1) in 0s
- attempt 2: `python3 -m pytest -q` → PASSED in 1s
- attempt 3: `python3 -m pytest -q` → PASSED in 1s
- attempt 4: `python3 -m pytest -q` → PASSED in 1s

## Behavioral differential (base vs candidate, run by the controller)

Spec source: operator. Self-check (base vs base): 1503 inputs, clean.
- run 1: FAILED, 40 inputs in 2.09s
- run 2: FAILED, 89 inputs in 2.17s
- run 3: FAILED, 93 inputs in 2.24s

```
Differential check FAILED: 93 inputs compared (seed 0, 3 explicit examples, 90 generated).
Minimal generated counterexample (shrunk):
  input {"fmt":"{:<}","text":" 1"}
    base:      returns ((' 1',), {})
    candidate: returns None
  reproduce: '/home/user/fusion-live/runs/20261221-013530-bug-report-from-a-user-o-6c44/venv/bin/python' '/home/user/fusion-live/runs/20261221-013530-bug-report-from-a-user-o-6c44/differential/driver.py' 'repro' '--spec' '/home/user/fusion-live/runs/20261221-013530-bug-report-from-a-user-o-6c44/differential/spec.json' '--base' '/home/user/fusion-live/runs/20261221-013530-bug-report-from-a-user-o-6c44/differential/base' '--candidate' '/home/user/fusion-live/runs/20261221-013530-bug-report-from-a-user-o-6c44/repo' '--python' '/home/user/fusion-live/runs/20261221-013530-bug-report-from-a-user-o-6c44/venv/bin/python' '--args' '{"fmt":"{:<}","text":" 1"}'
Permitted behavioral changes (from the specification, not editable by the coder):
  - mismatch-no-longer-hangs (1 hits): The bug: non-matching input with long padding hung; it must now return None quickly. [when: base.kind == 'timeout' and cand.kind == 'value' and cand.value == 'None']
Base outcomes: 92 values (22 distinct), 0 exceptions, 1 timeouts.
```

## Independent review

No review was performed.

## Model usage (provider-reported tokens)

| Role | Model | Model calls | Tool calls | Input tokens | of which cached | of which cache-write | Output tokens | Cost |
|---|---|---|---|---|---|---|---|---|
| planner | openai/gpt-6-luna | 4 | 5 | 28484 | 18304 | 10168 | 548 | $0.0017 |
| coder | openai/gpt-6-luna | 44 | 40 | 671485 | 647692 | 23661 | 5735 | $0.0123 |
| reviewer | openai/gpt-6-luna | 0 | 0 | 0 | 0 | 0 | 0 | $0 (not reported or free) |
| **total** | | 48 | 45 | 699969 | 665996 | 33829 | 6283 | $0.0140 |

Repair iterations (failed verifications fed back to the coder): 1

## Spending guard

- Limit for this run: $0.4000 (prior ledger spend $0.3802)
- Committed: $0.014044; still reserved (unsettled): $0.000000
- Requests reserved: 48, settled: 48, refused: 0
- Prices (USD / 1M tokens): input 0.1, cached 0.01, output 0.5; output cap 16000 tokens/call
- Costs are computed from provider-reported tokens at these prices; they are not a billing statement.

