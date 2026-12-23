# Independent smoke evaluation — run 51424720342

Date: 2026-12-23

## Provenance and reconstruction

- Workflow: https://github.com/gchalono/Fusion/actions/runs/51424720342
- Fusion candidate SHA: `1a535a7077d822ded1e910647322163b26af81d1`
- Target base: `gchalono/test-app` commit `a8257eec7f306e452f62bc7308f5143e72ab4f46`.
- Reconstructed from an exact detached checkout of that base. The complete 12,629-byte generated patch is `generated.patch`; the unmodified result is `candidate/`.
- All seven new-file Git blob hash prefixes recorded in the patch match reconstructed files.
- Workflow logs record generated candidate commit `33a35ded4d1a8bcd144bcbdcd58292833c88e2d8`; it was unpushed and is not fetchable from the target repo. Commit-object identity remains unverified, while patch content matches the available blob hashes.

## Functional score

**Claude 3's existing black-box evaluator: 16/16.** I recovered and ran `smoke/check_csvstats.py` from `gchalono/DealSpec` ref `claude/eval-sealed-practical-v1`, blob `81923ce7cd7f661fd00870685559ddecefba3cb6`. The evaluator remains only in `/private/tmp/fusion-smoke-eval-51424720342/`, outside the shared implementation workspace. Its report recorded all 16 checks passing, including CLI structure/import, JSON, numeric/text stats, whitespace missing values, tie order, quoted comma/newline fields, column selection, errors, header-only JSON, delivered tests, and README usage.

The candidate's own command also passes: `python3 -m unittest discover -v` => **12 tests, all passed**.

### Versioned numeric-boundary follow-up

The historical V1 result above remains **16/16**. A separately versioned evaluator V2 is based on the same public task and original checker (V1 blob `81923ce7cd7f661fd00870685559ddecefba3cb6`) and adds four numeric parse-boundary probes: scientific notation, signed/decimal forms, mixed integer/float with whitespace missing, and a nonnumeric value in an otherwise numeric column. V2 scores **19/20** on this unchanged candidate; its only failure is the exponent-form numeric case. V2 is persisted separately in DealSpec branch `claude/csvstats-evaluator-v2`, commit `6444f43fda575e3bcced73ccac4ee09cfada3237`, file blob `8341a1c25da7211252513a4a575b10ac3bd48b79`. The V1 score and checker were not overwritten.

The existing evaluator does not test exponent-form numeric values. An additional task-spec probe of `1e2` plus `1` returns text stats (`distinct: 2`) instead of numeric stats. The task says a column is numeric when every non-missing value parses as an int or float; `1e2` parses as a float. Therefore this is a real uncovered implementation defect, despite the evaluator score of 16/16. The implementation's own tests explicitly expect exponent notation to stay text, contrary to that task rule. This finding is not a new requirement: it follows directly from the stated parse-as-int-or-float condition.

## Reviewer findings

- **Criteria 10 and 11:** the final log says each was unmet without a structured finding; round 3 again uses judgment findings with no executable reproduction. These do not establish implementation failures. Criterion 10 has an actual coverage gap around numeric JSON and exponent-form values, but the suite exercises the specified CLI cases and its per-test temporary files; the reviewer did not identify a concrete defect. Criterion 11 is unsupported: stats logic is separate from CLI parsing/rendering and code is readable; the base is empty, so there is no pre-existing style to violate.
- **README REQ-008:** rejected using P3 output where a quoted multiline cell appears on multiple terminal lines. That evidence is unrelated to README examples. The README contains run, column-selection, and JSON usage examples. The finding is misattributed.
- **Quoted multiline:** `csv.reader` preserves the field as one value. JSON represents the newline escaped inside the string; text mode prints the actual newline, so a value visually spans lines. The evaluator confirms quoted comma/newline behavior. This is not a README failure.
- **Header-only:** the round-two controller probe only asserted absence of `min: None`; the application passes that exact condition. Text output has count/missing zero and no min/max/mean, but adds `distinct: None` and `most frequent: None`. JSON contains null min/max/mean. The narrative claiming bogus min/max/mean lines is contradicted by its probe and the output.
- **Earlier JSON finding:** round one claimed text JSON contained non-requested numeric fields and mishandled multiline data. The final implementation's text JSON omits numeric fields and correctly encodes the newline. The logged round-one reproduction tested these behaviors together; regardless, the black-box evaluator passes both in the final candidate.
- **Numeric judgment:** the reviewer called accepting `1e2` and `nan` “too permissive” and confirmed that claim by asserting the column should not be numeric. This reverses the task's int-or-float rule for `1e2`. The final criterion-2 outcome was “not fully evidenced,” not a demonstrated defect. The independent probe shows an implementation defect, but the reviewer neither stated it correctly nor supplied valid candidate-bound evidence for it.

## Delivery decision

The exact independent evaluator score is **16/16**, so it did not find a defect. A separate direct probe does establish one task-level deficiency: exponent notation is rejected despite parsing as float. Fusion's refusal to deliver was therefore **functionally defensible on this uncovered defect**, but its recorded review reasons were not sound: the header-only claim was disproved by its own assertion, the README attribution was irrelevant, criteria 10/11 were unsupported judgments, and the numeric finding asserted the opposite of the defect that actually exists. The result should be reported as “evaluator 16/16, plus one independently found task-spec defect,” not as a 15/16 evaluator result.
