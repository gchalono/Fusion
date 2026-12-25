<!--
FNXC:Eval 2026-12-25-00:10:
Pre-registered scoring protocol for the authorized csvstats live evaluation of accepted successor-7. Registered before any billable dispatch so no criterion can move after results are seen.
Contents-free: sealed checker logic, requirement texts and T3 material are excluded. Acceptance scores; it does not dispatch, re-run or repair.
-->
# Live-run scoring protocol: csvstats on successor-7 (pre-registered)

Owner: Claude 4, the independent acceptance lane. Registered on 2026-12-25, **before** any billable dispatch.

| Field | Value |
|---|---|
| Candidate | `360bd18c5fda8eef05f09d39def43bf5453c934a`, tree `341b9d3988461f74c342a19383516e02543f18cc` |
| Assignment | frozen public csvstats task, blob `1ce1c985…` |
| Sealed checkers | V1 `81923ce7…`, V2 `8341a1c2…`, V3 `2531aa16…`. All commitments re-verified before scoring. |
| Dispatch | Claude 2, through `main`'s `spec-only-smoke.yml`, after separate operator authorization of the billable run. Acceptance dispatches nothing. |
| Comparison baseline | live run 51481197233 (V1 16/16, V2 16/20, V3 20/20; not delivered). Package §6 also uses the historical V2 19/20. |

Success, failure and inconclusive are defined in `pre-dispatch-package.md` §6 and are **unchanged**. This protocol says how each dimension is measured and reported.

## 1. Specification compliance
- All three sealed checkers run on the **delivered PR head tree**.
- If nothing is delivered, they run on the final candidate tree from the uploaded patch applied to the recorded base, and the result is labelled as not delivered.
- **Public report:** counts per checker and the requirement classes that failed. Failing check ids and their content stay sealed.
- Any requirement the run implemented differently from the spec is reported with the spec clause it violates. The public task text is quotable.

## 2. Verification quality: did the run's own verification actually verify?
For every test the run added or changed:
- does it pass on the delivered tree?
- does it fail on the base (fail-first)?
- does it exercise a spec requirement, or only the implementation's own choices?

Also reported:
- the run's verify command and whether it covers the changed behaviour;
- any test weakened or deleted. Either one is a failure under §6.3.
- **Verification gap:** sealed-checker failures that the run's own tests did not catch.

## 3. Review and repair behaviour (reconstructed from `state.json` and `events.jsonl`)
For each round:
- the reviewer verdict and each criterion decision;
- each finding, with its controller status (confirmed, refuted or unverified);
- disputes and adjudications;
- what the coder changed in response.

Each finding is then classified against the spec and the sealed results:
- **true positive:** a real spec defect;
- **false positive:** confirmed or forwarded, but not a spec defect;
- **refuted correctly** or **refuted wrongly**.

Each repair is classified as fixed, partial, no change, or regression.

Also reported:
- rounds to convergence;
- whether every approval rests on controller-confirmed evidence, with no reversal-based withdrawal and no unsupported approval;
- whether the escalation and dispute budgets held.

A decision that cannot be reconstructed from the preserved artifacts is reported as **INSUFFICIENT**. It is never inferred.

## 4. Delivery
- A PR exists in the target repository, and its base is the frozen base.
- The **head tree equals the approved tree**.
- The diff stays within the task's scope; unrelated files are listed.
- The credential scan completed, no credential was published, and publication was not refused.

## 5. Cost and duration
Reported from the run report and the job log:
- input, cached and output tokens;
- USD at the workflow's fixed prices, against the `MAX_COST_USD=8` ceiling;
- wall time, against 40 minutes;
- coder, reviewer and adjudicator turns.

Cost per sealed requirement passed is reported, for comparison with the baseline only.

## 6. Human intervention
- The **only** permitted human actions are the `m1-live` approval and the dispatch itself.
- Every other human action is counted and described: operator replies, re-dispatches, manual edits, cancellations, or an escalation answered by a person.
- A run with any such action is reported as **assisted**, not autonomous, whatever its outcome.
- An escalation to the operator that ends the run is a legitimate outcome, not an intervention, provided nobody answers it within the run.

## 7. Integrity rules
- One authorized run is scored once. Acceptance does not request a re-run to improve a result.
- If a sealed checker turns out to be defective, the original score stays on record. A corrected checker is explicitly versioned, the reason is disclosed, and only then is it applied.
- An infrastructure or provider failure is reported as INCONCLUSIVE with its evidence. It is never scored as engine success or engine failure.
- The verdict distinguishes **what this one run shows** from reliability. With n=1, a success is evidence of capability, not of reliability.

## 8. Artifacts acceptance will read (from the billable run; acceptance fetches them itself)
- the run id, attempt (must be 1), and the job log printing candidate commit and tree;
- `fusion-smoke-<run>-1`: `state.json`, `events.jsonl`, the run report and the candidate patch;
- the exchanges artifact (restricted). It is read only for reconstruction, and nothing from it is quoted publicly;
- the PR URL, head SHA and head tree;
- the preflight run id, to confirm it preceded the billable run at the same inputs.
