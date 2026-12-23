# Validated checkpoints

## Phase 2N offline baseline — 2026-11-08 America/Los_Angeles

Implementation: `9736d67e40c8656b56206eafd6b7bc615c1c5c3f`.
Branch: `eval/phase2n`. Tests: controlled-coding unittest suite (14 passed),
planning-collector suite (33 passed), comprehensive native mock integration
(seven local mock requests) and independent evidence verification passed.
Historical native integration needed bubblewrap outside the agent sandbox.

Environment inspected during persistence work: Git 2.52.0 (also recorded in local
snapshot inventory), Python 3.12.14, Node v24.22.1. PATH pnpm 11.25.0 differs from
the repository-pinned pnpm 10.33.0; use the pinned version for dependency recovery.
Artifact reference: `evals/artifact-manifest.json` and controlled-coding/evidence.
Remote backup: INCOMPLETE, fork write denied HTTP 403; no remote eval/phase2n tip
confirmed. Snapshot/bundle is local-only. Phase 2M remains missing.

Future records reference preceding validated implementation commits. The remote
branch tip, independently verified after push, is authoritative for recovery.

## Validated checkpoint 2026-11-09T04:09:29.339600+00:00

Implementation: `15fad6de69f42565e9e230e5edd08a649a401b0d`; branch `eval/phase2n`.
Tests: controlled-coding, collector and persistence unittest suites passed; frozen inputs and manifest verified.
Environment: Python 3.12.14; Git git version 2.52.0.
Manifest: `evals/artifact-manifest.json`. Remote: pending independent verification; remote tip is authoritative.

## Validated checkpoint 2026-11-09T04:12:29.520901+00:00

Implementation: `db6cf1deacbbb7c38ebcfa663062cd2bde7fa71d`; branch `eval/phase2n`.
Tests: controlled-coding, collector and persistence unittest suites passed; frozen inputs and manifest verified.
Environment: Python 3.12.14; Git git version 2.52.0.
Manifest: `evals/artifact-manifest.json`. Remote: pending independent verification; remote tip is authoritative.

## Validated checkpoint 2026-11-09T04:24:54.193948+00:00

Implementation: `463bf2a3d1538f3a5c141df474993cee835fa40e`; branch `eval/phase2n`.
Tests: controlled-coding, collector and persistence unittest suites passed; frozen inputs and manifest verified.
Environment: Python 3.12.14; Git git version 2.52.0.
Manifest: `evals/artifact-manifest.json`. Remote: pending independent verification; remote tip is authoritative.

## GitHub backup and fresh remote recovery — 2026-11-08 Pacific

Independently verified remote checkpoint:
`2d5e2577b822e72bc1abc99d9a6db5fa9544af7a`, eval/phase2n on gchalono/Fusion.
Validated implementation: `463bf2a3d1538f3a5c141df474993cee835fa40e`.
GitHub reconnection resolved the prior 403. Fresh GitHub clone: preflight, manifest,
frozen checks and all 56 unit tests passed (14 coding, 33 collector, 9 persistence).
Native dependency install/core+engine builds and PostgreSQL/initdb loader checks
passed with genuine ICU 60; full native interview awaits the retained rate window.
Environment: Python 3.12.14, Git 2.52.0, Node 24.22.1, pinned pnpm 10.33.0.
Manifest: evals/artifact-manifest.json. Evidence: persistence/REMOTE_RECOVERY.md.
Raw sensitive artifacts remain VM-local; Phase 2M remains missing.

## Validated checkpoint 2026-11-09T05:09:23.477540+00:00

Implementation: `ab571b9aa0115079a8866e3e9b0348c82253a881`; branch `eval/phase2n`.
Tests: controlled-coding, collector and persistence unittest suites passed; frozen inputs and manifest verified.
Environment: Python 3.12.14; Git git version 2.52.0.
Manifest: `evals/artifact-manifest.json`. Remote: pending independent verification; remote tip is authoritative.

## Validated checkpoint 2026-11-09T05:22:42.141148+00:00

Implementation: `1976dfbc9f5dd7aea85a7d6ce19e5029415b7691`; branch `eval/phase2n`.
Tests: controlled-coding, collector and persistence unittest suites passed; frozen inputs and manifest verified.
Environment: Python 3.12.14; Git git version 2.52.0.
Manifest: `evals/artifact-manifest.json`. Remote: pending independent verification; remote tip is authoritative.

## VERIFIED native/isolation readiness — 2026-11-08 Pacific

VERIFIED: code checkpoint c8a302767001910b188d734b5f55f435319ea08b on eval/phase2n.
VERIFIED: 66 unit tests pass (20 coding, 37 collector, 9 persistence); 20 scoped
namespace cases pass with local controls. Genuine native comprehensive fixture
and independent verifier pass: seven local model HTTP attempts, only
project.ai_sessions changed, empty MCP, all exposure retained under missing usage.
VERIFIED: immutable prior rate entries, same fusion-phase2a-pilot identifier,
three starts/hour cap; no provider requests or paid inference. The earlier verifier
shadowing bug was reproduced, fixed under evals and covered by two regression tests.
VERIFIED: isolation overall PARTIAL; untested live wiring/protocol/resume/pricing
controls remain UNVERIFIED. No original Phase 2M evidence or approvals recovered.
VERIFIED: evidence hashes and full limitations are in controlled-coding/readiness-evidence.json
and controlled-coding/PHASE_2N_READINESS.md. Raw artifacts remain private/local.

## Validated checkpoint 2026-11-09T10:02:08.066188+00:00

Implementation: `f7a5698477e26771966cc09da58346e335bde6e0`; branch `eval/phase2n`.
Tests: controlled-coding, collector and persistence unittest suites passed; frozen inputs and manifest verified.
Environment: Python 3.12.14; Git git version 2.52.0.
Manifest: `evals/artifact-manifest.json`. Remote: pending independent verification; remote tip is authoritative.

## Independent smoke evaluation checkpoint — 2026-12-23

This is an evaluation checkpoint, not a Phase 2N implementation checkpoint.

- Fusion smoke run `51424720342`, candidate `1a535a7077d822ded1e910647322163b26af81d1`.
- Candidate reconstructed from exact test-app base `a8257eec7f306e452f62bc7308f5143e72ab4f46`. Seven of seven patch blob prefixes match. The workflow's generated candidate commit `33a35ded4d1a8bcd144bcbdcd58292833c88e2d8` was unpushed; commit-object identity is not independently verified.
- Existing Claude 3 evaluator `check_csvstats.py`, DealSpec blob `81923ce7cd7f661fd00870685559ddecefba3cb6`, scored **16/16**. Candidate self-tests pass **12/12**.
- The evaluator omits exponent-form values. A direct spec test shows `1e2` classified as text although it parses as float; this is one independently established uncovered task defect. Review evidence otherwise misattributed the README probe and left criteria 10/11 unsupported.
- Full account: `evals/smoke-51424720342/INDEPENDENT_EVALUATION.md`. Evaluator source and raw results remain in `/private/tmp/fusion-smoke-eval-51424720342/`, outside the implementation workspace.
- Practical baseline status: direct-live run `51424430265` completed all seven task arms with `direct exit=0`, recorded usage, and no task hitting the $2 ceiling. Five candidate result pushes were rejected for workflow-file changes because the token lacks `workflows` scope (H-BUG/H-PAR/S-FEAT/T-DISC/T-RECOV); only F-FULL and F-DEP branches persisted. Their records preserve task metadata, timings, usage, sanitized event types, and final messages, but the other five candidate patches are lost and cannot be recovered from current logs/artifacts. F-FULL/F-DEP were reconstructed from exact task base and remote changed-file blobs; isolated candidate tests pass **32/32** and **30/30**. CPython 3.13.3 PyPI provisioning now works safely with `SSL_CERT_FILE=/etc/ssl/cert.pem` and pip `--cert /etc/ssl/cert.pem`; verification remains enabled. Reference tests pass: Humanize H-BUG base **732 passed / 134 skipped**, H-PAR base **724 passed / 112 skipped**, Tablib T-DISC base **182 passed**, T-RECOV base **179 passed**. Shared pinned Python test-tool lock: `evals/practical-v1/python313-eval-deps.lock`. This proves dependencies can be installed; identical runner provisioning across direct/Fusion still needs integration. The five missing candidates require an authorized replacement run. Times were 19/19/118/94/32/25/46 seconds (353 summed); telemetry estimates total $0.3977, diagnostic only. No extra run was dispatched. Preflight run `51423582347` reached the placeholder-key 401 with one call and recorded reservation settlement `$0.1660565625`; original published verdict is `error`, while the current corrected `preflight-verdict.py` classifies the sanitized state as `pass` because this was an auth rejection settlement only. This corrected check was local and non-billable.
- Sealed next-candidate review cases: `/private/tmp/fusion-review-acceptance-20261223.md`.

### Numeric evaluator V2

- Original Claude-3 evaluator remains V1 at DealSpec blob `81923ce7cd7f661fd00870685559ddecefba3cb6`; original candidate score remains **16/16**.
- V2 extends that evaluator by four task-derived numeric parse-boundary probes and is stored separately in DealSpec branch `claude/csvstats-evaluator-v2` at commit `6444f43fda575e3bcced73ccac4ee09cfada3237`, blob `8341a1c25da7211252513a4a575b10ac3bd48b79`.
- Same unchanged candidate: V2 **19/20**, failure exponent-form numeric classification. No V1 test or historical result was overwritten.
- V2 source and raw results remain in `/private/tmp/fusion-smoke-eval-51424720342/`, not the shared implementation workspace.

### Review-recovery candidate checkpoint

- Candidate `9c5592ebb2510e2f0ab1bae602023e31dc963d80` (PR #131; implementation changes through `262ce5d80`).
- Independent focused checks: review-assessment helpers **5/5**; pure finding assessment **3/3**.
- The broader three-file run was **56 passed / 8 failed** on macOS. Hosted Linux run `51434761026` then completed with offline scripted E2E **47/67 failed**, interrupted-run recovery **12/13 failed**, and autonomous-run unit suite **63 failed / 1,004 passed / 1 skipped**; focused provider-errors + probes passed **117/117**. Logs confirm a candidate defect: review completion ran even when no criteria were missing, consuming unnecessary reviewer responses and exhausting scripted scenarios. Fix commit `a09b5e39680885aeb10f8081bf1df5a1e2c809b4` statically addresses that condition and adds a regression test. Hosted run `51439534319` completed failure at that commit; full sandbox unit suite reported **62 failed / 1,006 passed / 1 skipped**. Review finding/recovery and delivery/resume fixtures still fail; the implementation agent was notified. Follow-up `691731aac0cf450bc792d60e8ce6dba96d914e38` updates the deterministic reviewer scripts and its hosted validation is pending. The candidate is not independently accepted.
- Static control-flow review: missing assessments and irrelevant probes are sent through bounded reviewer completion, not directly to coding; unsupported judgments/no finding escalate; confirmed candidate reproductions flow to code remediation. This remains **not end-to-end verified** pending Linux/hosted evidence. PR #131 had no workflow runs at the last check.
- Sealed acceptance oracle remains in `/private/tmp/fusion-review-acceptance-20261223.md`; no expected results were copied into Fusion or sent to implementation.
- Ledger issue #23 was updated in comments `8008572018`, `8008639088`, `8009037853`, `8009091417`, `8009144404`, and `8009801462`; the latest records independent scores, safe TLS resolution, reference test outcomes, and the hosted failure.
- Direct baseline delivery failure and five unscorable outputs were reported to the implementation Codex and ledger issue #23 comment `8008854827`. No permission expansion or repeat model run was attempted.
