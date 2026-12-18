# Guided repair — Codespaces validation, 2026-12-18

Validated source: `4a2e8aa6cc9a787b64ab4b88296f7b8e59d9e14c`, on `wip/repository-feedback-controller`. Remote ref independently matched; fresh isolated worktree, clean before and after tests. Python 3.14.2, real Bubblewrap/seccomp.

- Repository unittest suite: 50/50 passed, exit 0 (23.058 s), including the real guided sandbox and independent acceptance integration.
- Separate guided CLI: exit 0; state REVIEW_REQUIRED; 8 synthetic loopback TLS requests, all reserved before contact; 2 local test runs, final 4/4 passed; 24/24 independently generated acceptance cases passed. Changed policy.py and scheduler.py; controller auto-review; private audit, patch and observation files mode 0600. No patch applied to source.
- Credential pattern scan: 10 introduced blob versions, zero findings. Provider credentials excluded from test process environment; 0 paid model requests and $0.00 provider spend.

Classification: synthetic model test double with real isolation and independent acceptance, not genuine model performance. Private raw logs and review artifacts remain Codespace-local.

Persistence preflight remains FAILED solely on nine historical artifact-manifest hash mismatches. Phase 2M artifacts remain missing. Do not alter historical manifests, authority or ledger to clear a gate. This checkpoint records measured repository results only; it does not authorize live inference. A separately signed successor, reconciled provenance and explicit bounded live approval remain required.


## Historical manifest reconciliation (offline only)

<!-- FNXC 2026-12-18T21:49:33.558153+00:00 -->

The predecessor Phase 2N manifest is preserved unchanged. At its original commit `d4ba7558fe28ada43c8bb5fe71e22387558b5b18`, all 65 of 65 required artifact blobs matched their recorded SHA-256 digests and byte lengths. The nine required artifacts that diverged at the successor source tip also had exact matching historical blobs. This demonstrates historical recoverability, not validity of the old manifest against the successor working tree. The legacy preflight still fails `ARTIFACT_VERIFICATION_FAILED`. The validated repository-agent source is pinned separately by commit `4a2e8aa6cc9a787b64ab4b88296f7b8e59d9e14c`. A new independently reviewed, versioned manifest and fresh signed successor authority are required before any live provider request; no historical record, spend ledger, or authority was changed.
