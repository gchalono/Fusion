# Run 6 development candidate

This branch changes source and synthetic tests only. No live run or new authority
was created in its development environment. Do not sign or launch solely because
this branch exists. Validate the exact checkout in the operator's working
isolated Codespace first; the development environment cannot prove the real
Bubblewrap/Pi integration.

The successor is the registered fresh run `stable-toposort:A`, under the
distinct adaptive-self-test design, version 4 of the continuation chain.
Run 5 (`parse-duration:C`) must remain INCOMPLETE. Both of its signed documents
must be expired, valid, nonoverlapping with Run 6 and match immutable receipts.
All earlier signed history, the original contract, provider/model, ledger and
reserved exposure are preserved. The original cumulative budget is not renewed
or increased. No replay, substitution, automatic retry, refund or new ledger.

The live adapter requests up to 1,024 output tokens for generation, 768 for
a repair, and 96 for a closing response following writes to the expected files.
All requests remain subject to gateway validation and reservation: four requests,
300 seconds, the frozen aggregate coding token bound, and unchanged cumulative
and per-run dollar exposure. A longer answer or large input may still abort;
this is not proof that the model will solve the task.

## Offline verification (no inference)

Using the built runtime in an isolated worktree:

```sh
git diff --check
python -B -W ignore::ResourceWarning -m unittest discover -s evals/controlled-coding
node --test evals/controlled-coding/self-test-session.test.mjs
python -B evals/controlled-coding/harness.py verify
```

The Python suite includes the synthetic Run 6 continuation, local TLS control,
and the original four-request repair control. Check all results before any
authorization. Local TLS is not paid provider evidence.

Only after successful validation and explicit human approval, use the original
private authority directory in its original Codespace. Consult the earlier
runbook and verify current exact-model availability and original conservative
prices; do not use another model or change the original contract. No signing if
Run 5 authority is still active. Provider-side hard cap is unconfirmed.
The human operator's `reliability_operator.py sign --run6` creates only two
new documents (006); `preflight --run6` is read-only; `launch --run6` requires
a separate interactive confirmation. All take `--authority-dir` and a new
`--output` outside the runtime mounts. Keep private files, ledger and outputs
out of Git. If any step refuses, stop and inspect privately; no automatic retry.
