# Matched-context execution supervisor

Source-only successor of the validated matched-context benchmark branch.
The normal rehearsal remains entirely offline. The separate live module is
implemented but has not been armed, signed, launched, or tested against the
provider. No production Fusion graph/settings or historical ledger is changed.

## Supervisor

- One global write-once reservation ledger, bounded by 100 initial requests
  and four additional repair requests **per arm** (108 total). Alternating
  trial order and frozen objective, source, editable scope and case digests.
  Each arm consumes only its own extra allowance; round limits can differ
  later in the run if one arm has exhausted its own allowance.
- The trusted checker validates the complete disposable workspace against a
  shadow candidate rebuilt from the baseline and decoded edits. Only bounded
  public-test identities and counts enter the observation.
- Before each contact, replay prior tool replies for that trial, validate
  request/response hashes and reservations, reconstruct the exact codec
  payload, and require the next trial/round and a fresh reservation. A
  transport or protocol failure consumes its reservation and stops the run;
  there is no automatic retry or refund.
- The live worker independently checks the fixed root, existing historical
  accounting, Ed25519 signature, active claim, preflight and reconstructed
  request before reading the existing credential and permitting a single HTTPS
  contact. A recorded contact denotes possible exposure, not confirmed billing.
  The parent bounds the subprocess timeout and never receives the credential.
- Outcomes record independent review-only acceptance, reservations, contacts,
  request bytes, gateway latency and provider-reported usage by arm. Usage is
  unverified provider telemetry, not a billing receipt; missing records are
  visible through the record counts. The controller does not apply patches.

## Offline verification

From the repository-agent directory:

```sh
python -B -m unittest -q test_matched_context_supervisor test_matched_context_live
python -B matched_context_supervisor.py --output "$(mktemp -d)/pilot" --seed 20261220 --pairs 4
```

The 14 new controls passed locally, including a real temporary Ed25519
signature and a simulated worker contact/replay rejection (the HTTP forwarder
was mocked). Forty focused tests passed in 5.217 seconds. The pilot needs the
existing isolated sandbox; the local source-drafting environment cannot
establish its real isolation. The full preflight checks all 50 pairs with
authored responses and a different seed from the signed live plan.

## Live prerequisites (not performed)

`matched_context_live.py prepare` creates an *unsigned* payload only when
historical reservation receipts are consistent, the checkout is clean, and a
new explicit aggregate ceiling and model/price verification references have
been supplied. It does not generate or load a signing key. A separate
operator must sign the exact payload with the pre-existing operator trust
anchor. `preflight` requires that valid signature, runs the full offline
control and records its result. `launch` requires the same active signature,
the preflight, a fresh one-use claim, and an exact typed confirmation.

The maximum incremental reservation using the **historical doubled rates**
is 799,092 micro-USD ($0.799092), not a current price quote or a provider-side
hard cap. Fresh model access and pricing verification and explicit approval
for the new cumulative ceiling are required before signing; the prior $2.38
approval was for an earlier run only. If prior run records disagree, refuse
rather than reset exposure. No credentials, private cases, signed documents,
raw wire payloads or run artifacts belong in Git.

This is an experimental synthetic-repository evaluation, not the production
Pi execution or merge gate. Full native Pi egress isolation and production
integration are not established. The older artifact validation issue is still
unresolved. The unit tests exercise the worker with an in-process fake HTTP
forwarder, not the subprocess-to-provider path.

## Verified Codespaces checkpoint

Source commit f81357b344300e4494f999fe2b6f829627a82e7d fetched from the fork into the separate validation worktree. Scan passed all six introduced source blobs. Combined regression suite: 56/56 passed in 50.696 seconds. Isolated pilot: 8/8 accepted, 96/96 independent cases, 8 mock dispatches, zero paid requests. Full unsigned paired control: 100/100 trials accepted, 1200/1200 independent cases, 100 mock reservations and dispatches, zero paid requests, no terminal failure; 37.493 seconds wall time. Standalone summed wire bytes 298081; adaptive 257591 (13.58 percent fewer). These are authored-control results, not AI accuracy, provider tokens, latency or cost. Read-only reconciliation returned 2337641 micro-USD prior reservations; new maximum internal reservation 799092 micro-USD. Authenticated model metadata lookup confirmed access to gpt-6-luna; published standard short-context pricing verified against official model and pricing pages. No paid inference, signed authority, or production settings change was made in this checkpoint.
