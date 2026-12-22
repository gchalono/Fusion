# Assignment 4: real bugs in unfamiliar open-source codebases, 2026-12-21

**Goal:** give Fusion a small, established open-source Python library it has never seen, with an existing test suite and a reproducible bug. Fusion must investigate, diagnose, fix and validate the bug in an isolated workspace.

**Method (SWE-bench style, no third-party contact):**
- Pick a real upstream bug-fix commit.
- Build a local bare "fork" holding only the history up to its parent. It is created with `git init --bare` plus a fetch of the parent commit alone, so the fix's objects are absent (verified with `git cat-file -e`).
- Give Fusion only a user-style symptom report: [`humanize-bug-report.md`](humanize-bug-report.md) and [`parse-bug-report.md`](parse-bug-report.md).
- Fusion delivers with `--push` to that local fork only. Nothing was sent to any upstream project.
- Audit by applying upstream's own withheld regression test, plus my own differential probes.

The model was `openai/gpt-6-luna` for every role. Python projects ran in a per-run virtual environment, except humanize run 1 (see defect 1 below).

## Results

| Run | Bug | Fusion | Thinking | Outcome | Duration | Model / tool calls | Cost | Review rounds | Held-out upstream test |
|---|---|---|---|---|---|---|---|---|---|
| humanize 1 | `OverflowError` for far-future dates ([upstream fix](https://github.com/python-humanize/humanize/commit/318888d)) | `8f8abe0f` | low | **success**, pushed to local fork | 66 s | 22 / 22 | $0.0106 | approve (round 1) | pass (749 passed, 134 skipped) |
| parse 1 | catastrophic regex backtracking with aligned untyped fields ([upstream fix](https://github.com/r1chardj0n3s/parse/commit/7418f8d)) | `fbfc5e14` | low | unapproved, not pushed | 170 s | 53 / 57 | $0.0234 | 4 → 3 → 3 | pass, but 5 matching regressions and a crash |
| parse 2 | same | `7bb2cda2` (redesign round + base snapshot) | low | blocked (honest), not pushed | 186 s | 66 / 63 | $0.0483 | 3 → 3 → redesign → BLOCKED | pass, but semantics changed |
| parse 3 | same | `7bb2cda2` | medium | unapproved, not pushed | 591 s | 101 / 137 | $0.0869 | 3 → 3 → redesign → 3 | **pass; nearly equivalent to upstream** |

Assignment 4 total: **$0.169**. The ledger stood at $0.3523 of the $2 ceiling after these runs ([`ledger-after.json`](ledger-after.json)). The guard refused nothing.

## humanize: success, and better than upstream on one edge case

Trace: [`humanize-run-1/`](humanize-run-1/).

Fusion found the root cause: `_abs_timedelta` builds `now - delta` dates, which overflow for extreme values. It made three changes:
- `_abs_timedelta` now returns `-delta` without date arithmetic;
- `_date_and_delta` catches the overflow;
- tense is decided from `value.days < 0`.

It added exact-output regression tests for all three reproductions. The probing reviewer approved in round 1 after running them.

Audit:
- Upstream's withheld test passes, and the full suite passes (749 passed, 134 skipped).
- Fusion's fix is **more robust than upstream's**: upstream still raises `OverflowError` for `timedelta(days=-3_000_000)`, while Fusion returns `"8,219 years from now"`.

## parse: where Fusion breaks

The bug: `parse.parse("spam {:^} spam", "spam " + " " * 1000 + "x")` takes 1.5 s, with cubic growth. The `>` and `<` alignments grow quadratically.

The aligned-field regex puts a backtrackable padding repetition (` *`) next to a lazy value (`.+?`). On a failed match the engine retries every way of splitting the padding run.

Upstream's fix adds a negative lookahead after leading fill and a negative lookbehind before trailing fill. That forces a single split, and it deliberately gives up one degenerate behavior: a field consisting only of fill characters (`parse("{:^}", "   ")`) used to return `' '` and now returns `None`.

**Run 1** (trace [`parse-run-1/`](parse-run-1/)):
- Fusion made the padding possessive (`*+`). That fixed `^` and `>` but not `<`.
- Each later revision bolted on a special case: a `.+?\S` value suffix, then a rewrite of the following literal's leading space.
- The suite and upstream's held-out test passed throughout, yet my differential probe of the final commit shows:
  - single-character left-aligned values no longer match (`parse("{:<} world", "a world")` returns `None`);
  - multi-space separators fail (`{:<}  world`, `{:^}  z`);
  - `{:<}|` on `"a   |"` fails;
  - `parse("{:x^} y", ...)` raises `ValueError` while the regex is built.
- The reviewer caught one of these per round. The unapproved gate correctly kept the broken fix off the branch.

**Orchestration defect found:**
- Flat findings (3 → 3) meant the approach was wrong, but Fusion kept asking for incremental patches.
- No agent could cheaply run the original code side by side.

Fixed in `7bb2cda2`:
- A stalled review triggers one **redesign revision**. It carries every finding from every round and asks for a root-cause redesign, a test for every finding, and a differential check against the original code. At the round limit it may use one grace round, within the existing cap.
- Fusion puts a read-only checkout of the base commit at `<runDir>/base` for the coder. The probing reviewer gets its own copy and is told to diff-test preserved behavior.
- Covered by a new offline e2e scenario (`stall`) and unit tests.

**Run 2** (trace [`parse-run-2/`](parse-run-2/)):
- The reviewer used the base checkout and found that the all-fill edge case had changed. The redesign round fired.
- The coder then reported `STATUS: BLOCKED`: right- and center-aligned all-fill inputs could not be preserved with its approach. This was honest, and the candidate patch is preserved.
- Audit: the candidate passes upstream's held-out test, but it made left-aligned values greedy. That changes ordinary splits: `parse("{:<},{}", "a , b, c")` returns `('a , b', ' c')` instead of `('a', ' b, c')`. It also still fails `{:<}  world`.

**Run 3** (medium thinking; trace [`parse-run-3/`](parse-run-3/)):
- The revisions fixed the boundary and width regressions the reviewer found, and the redesign round removed stacked workarounds.
- The final review's only remaining blocker was the all-fill edge case, the same behavior upstream gave up.
- Audit:
  - Upstream's held-out test passes; the full suite with that test reports 186 passed, 1 skipped.
  - All five 10,000-character cases (including custom fill) return in under 1 ms.
  - Every probe in [`parse-differential-probe.py`](parse-differential-probe.py) matches upstream.
  - On 3,600 random inputs over 12 formats ([`parse-differential-fuzz.py`](parse-differential-fuzz.py)), upstream differs from the original on 21 inputs, all degenerate all-fill or empty-value cases. Fusion differs on 25: the same 21, plus 4 changed split preferences for two adjacent centered fields (`{:^} {:^}` on `"c w aacx|"` gives `('c w', 'aacx|')` instead of `('c', 'w aacx|')`). The reviewer did not find those 4.

So at medium thinking, with the redesign round, Fusion produced a fix close to the maintainers'. The review gate then rejected it over the trade-off the maintainers themselves accepted, and missed a smaller real regression.

## Findings

1. **Global environment pollution (fixed).** In humanize run 1 the coder ran `pip install -e .[tests]` into the host Python. Commit `fbfc5e14` creates a per-run virtual environment for Python projects and activates it for the agents' shell and for verification. parse runs 1–3 installed only into `<runDir>/venv`.
2. **Passing tests is a weak signal for behavior-preserving fixes.** All three parse candidates passed the full suite and upstream's own held-out regression test, yet two of them broke ordinary inputs. Only differential checks against the original code (the reviewer's probes, my fuzzing) separate them. This is why the base snapshot now exists.
3. **Stacked workarounds are the main failure mode on hard algorithmic bugs.** At low thinking, GPT-6 Luna did not find the root-cause fix in two attempts; each revision patched the latest symptom. The redesign round plus medium thinking got there, at 3.7× the cost of run 1 and 3.5× the duration.
4. **The review gate has no trade-off arbitration.** "Results for inputs that DO match must not change" read literally conflicts with any fix of this bug for degenerate inputs. The reviewer (correctly, literally) refused; the maintainers chose the trade-off. Fusion needs an escalation outcome: a candidate that meets every criterion except a documented, unavoidable behavior change should go to the operator with the evidence, not be discarded like a broken one. Fusion's main engine has review-convergence arbitration (FN-149) that `fn run` could adopt. I did not loosen the gate in this session.
5. **Probing finds some regressions, not all.** The reviewer found 1 of 6 problems in run 1 and missed the 4 split-preference changes in run 3. A systematic property or differential fuzz step for bug fixes would be stronger than ad-hoc probes.
