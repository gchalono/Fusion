# Run 7 prospective bounded-supervisor continuation

This is a new design, not a retry of Run 6. The candidate produced by Run 6 may
have passed a separate retrospective check; its original INCOMPLETE status and
all spending reservations remain immutable. Run 7 uses the unused registered
stable-toposort:B run identity, the same public objective but no prior candidate
or independent feedback. Results are not independent tasks or the older Pi arm.

The bounded supervisor makes two separate file-generation requests, validates
both in a no-network local sandbox, makes at most one repair request containing
only the objective, current candidate, immutable local tests, and aggregate
local failure counts, and independently grades the candidate. No model closing
message. The old 4-request, 300-second signed ceilings, 16,000 conservative
aggregate token bound, $0.12 per run and $2 cumulative cap are unchanged.
Controller maximum three requests. The controller checks a 60-second generation
deadline between calls; gateway/transport enforce the run/request deadline, and
the local checker has a separate five-second wall-clock ceiling. No provider-side
hard cap is established. This is still a restricted two-file coding workflow,
not general repository editing or the Pi runtime.

Retain every historical document and reservation; Run 6's two signed documents
must expire before the new nonoverlapping authority is signed. Verify all
historical receipts, previous INCOMPLETE status, immutable ledger and original
model/price contract. No replay, substitution, new ledger or cap renewal.
The original signing and launching commands remain human-only.

The independent grade reporting now counts passed outer unittest cases rather
than subtracting every failing subtest event (which can yield negative counts).
The frozen acceptance tests and wasSuccessful() decision are unchanged;
historical artifacts must not be rewritten.

## Verify offline only
```sh
python -B evals/controlled-coding/harness.py verify
PYTHONPATH=evals/controlled-coding python -B -W ignore::ResourceWarning -m unittest \
  test_bounded_supervisor test_bounded_tls test_grade_counts test_run7_authorization
```
Run the offline matrix in BOUNDED_SUPERVISOR_PROTOTYPE.md again against this
exact prospective checkout. The Run 7 TLS test uses disposable synthetic
authority and local TLS, real local sandbox checks, and the independent grader.
These are tests of plumbing, not model performance. A cloud development
environment which cannot create real Bubblewrap network namespaces cannot
establish full offline integration.

Only after these pass and the human operator explicitly approves a paid run:
operator uses sign --run7, preflight --run7 (read-only and no provider call),
then separately launch --run7 with the original private authority directory
and a new private output path. All three steps must be run by the operator.
The sign operation checks availability/pricing evidence and retains the original
internal limits; do not sign if the exact model or prices cannot be verified.
