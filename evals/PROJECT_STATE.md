# Fusion evaluation state

Latest validated implementation: `f7a5698477e26771966cc09da58346e335bde6e0`

Branch: `eval/phase2n`. Independent minimum Phase 2N baseline:
`9736d67e40c8656b56206eafd6b7bc615c1c5c3f`.
Always obtain the expected full baseline independently, then verify the current
fork branch tip. Do not infer the newest checkpoint from a stale local document.

Remote code backup VERIFIED at `2d5e2577b822e72bc1abc99d9a6db5fa9544af7a`:
Git push succeeded after GitHub reconnection; git ls-remote independently matched.
A fresh clone from gchalono/Fusion passed recovery preflight, required artifact
hashes, frozen fixtures and all 56 unit tests (14 coding, 33 collector, 9 persistence).
See persistence/REMOTE_RECOVERY.md. Later documentation-only tips are verified
separately; the independently observed remote tip remains authoritative.

Completed: Phase 2A offline planning collector; Phase 2N three frozen task fixtures,
independent acceptance tests, shared SQLite reservation ledger; persistence
preflight, explicit checkpoints, manifests and secret review. No paid API requests,
live coding arms, missions or autopilot execution were performed.

Native recovery: genuine ICU 60 libraries load when the explicit dependency path
is supplied. Full native interview revalidation is pending the preserved five-start
limit; a binary loader check is not a full integration pass. Raw mock evidence and
private artifact inventories remain VM-local; their sensitive backup is unverified.
Code backup does not imply all artifacts or native behavior are protected.

Phase 2M remains missing: implementation/supervisor, original objective/baseline,
native plan, eight explicit human approvals and transcript, nine raw provider
request/response records, accounting and audit/provenance evidence. Do not rebuild
or repeat the exhaustive search without a plausible new recovery location.

Exact next task: when the existing shared start ledger permits, run the existing
native offline comprehensive integration using the verified ICU library directory,
then independently verify its evidence. Obtain the Phase 2M bundle/evidence and
integrate the shared ledger with its supervisor. Prove gateway-only egress with
negative bypass tests before any separately approved live experiment. Coding
token/time limits and measured end-to-end reporting remain incomplete. Preserve
the hard $2 aggregate new-spend cap; paid inference is not authorized.

VERIFIED: Current native/isolation milestone: 64 unit tests and 20 reference
namespace probes passed. Isolation overall PARTIAL; full native validation awaits
the unchanged three-start window. See controlled-coding/PHASE_2N_READINESS.md.

VERIFIED: Latest readiness milestone: 66 unit tests, 20 namespace probes and
genuine native comprehensive fixture passed. Native uses only a local test-double
upstream; seven shared-ledger requests retained worst-case exposure. Isolation
overall PARTIAL. See controlled-coding/PHASE_2N_READINESS.md for current gates.

VERIFIED: Final native fixture at c8a302767001910b188d734b5f55f435319ea08b
and independent verification pass; rate ledger prior entries unchanged. Overall
PHASE_2N_PARTIALLY_READY: strict protocol-positive controls, combined restart,
fixed live experiment ledger/runner wiring, real pricing bounds and the human
approval adapter remain gates. Next work is offline completion of these gates;
no paid execution is authorized.

## Final offline readiness extension

VERIFIED: 74 unit tests (28 coding, 37 collector, 9 persistence) pass. Thirty
reference namespace probes report ENFORCED; genuine Fusion shared Pi coding
sessions and independent acceptance sandbox plumbing passed correct, wrong and
test-tampering controls. Integrated gateway kill/abort/resume checks preserve
uncertain exposure and refuse automatic restart. Native regression exits 0 with
five accounted attempts using genuine ICU 60; compaction reports not_completed.

VERIFIED: Final readiness is BLOCKED: supplied allocations $1.85 exceed the
required $1.60 arming threshold; no paid authority. Reproducibility repeat was
not executed because automatic approval review hit a service usage limit.
Protocol-identical controls, compaction and integrated live planning/approval
validation remain outstanding. See controlled-coding/PHASE_2N_FINAL_READINESS.md
and sanitized offline-readiness-observations.json. No Phase 2M reconstruction,
provider requests or production changes were performed.

## Offline blocker resolution at baseline 73dd29ab

VERIFIED: Supersedes the earlier final-offline extension: 75 unit tests pass
(29 coding, 37 collector, 9 persistence; 0 failures/skips). The new $0.12 × 9 +
$0.50 allocation is $1.58 <= $1.60 at the unchanged 80% gate; headroom $0.42 is
unallocated. Configured budgets confer no spending authority ($0.00 remains).

VERIFIED: Default native compaction was diagnosed as fixture eligibility failure
(3,334 context tokens versus a 20,000-token retained tail). A separate SYNTHETIC
trigger control completed through the actual SDK without increasing safety caps.
Actual native approval interfaces pass all nine requested checks, including
crash/restart replay refusal and shared planning/coding ledger accounting.
Two identical SYNTHETIC Arm A runs match normalized patches, grading and ledger
records. Current 30-case ENFORCED/canary probe and four protocol-specific positive
controls pass. The normal review mechanism permitted these runs; no bypass.

UNVERIFIED: Real provider schema/availability, long native-session behavior with
its 128k catalog window versus the gateway's stricter 32k-byte bound, actual human
channel operation and integrated live execution. Live preflight refuses execution.
PARTIALLY_READY: requested offline validation passed, live execution disabled.
See controlled-coding/PHASE_2N_FINAL_READINESS.md and
controlled-coding/blocker-resolution-observations.json. Phase 2M history was not
recreated. No production behavior changed and no paid/provider traffic occurred.

## Smoke evaluator and direct-baseline continuation — 2026-12-23

Smoke run 51424720342 was independently reconstructed and scored. Existing
Claude-3 black-box checker result: **16/16**; candidate's own suite: **12/12**.
The checker is in `/private/tmp/fusion-smoke-eval-51424720342/`, not the coding
workspace. One extra spec-derived probe found an uncovered numeric classification
defect (`1e2` is text despite parsing as float). Review evidence incorrectly
attributed multiline output to README, gave a header-only finding contradicted by
its probe, and left test-quality/maintainability unassessed. See
`evals/smoke-51424720342/INDEPENDENT_EVALUATION.md`.

An independently expanded evaluator V2 adds four public-task numeric parse-boundary
probes. It is stored separately at DealSpec branch `claude/csvstats-evaluator-v2`,
commit `6444f43fda575e3bcced73ccac4ee09cfada3237`, file blob
`8341a1c25da7211252513a4a575b10ac3bd48b79`. The unchanged candidate scores 19/20
under V2; only exponent notation fails. V1's 16/16 result remains unchanged.

The corrected direct-agent baseline dispatch already exists as workflow 51424430265:
gate, checkout, build, and sandbox provisioning succeeded; the approved `Run arms`
step subsequently completed, and all seven task runs exited 0 with recorded model
usage. No new dispatch was initiated. However, five of seven result-branch pushes
were rejected because candidate commits touched `.github/workflows/` and the
workflow token lacks permission to update workflow files. The records branch keeps
metadata, timing, sanitized event types, and final self-reports, but the candidate
patches for H-BUG, H-PAR, S-FEAT, T-DISC, and T-RECOV were not retained. Two
candidate branches (F-FULL and F-DEP) persisted. The five absent candidates cannot
be scored. I reconstructed F-FULL and F-DEP from their exact task base and verified
remote changed-file blobs. Their tests now pass after provisioning with certificate
verification enabled: F-FULL **32/32**, F-DEP **30/30**. The local Python 3.13
default CA path was missing; `SSL_CERT_FILE=/etc/ssl/cert.pem` and pip
`--cert /etc/ssl/cert.pem` fixed PyPI TLS without disabling verification. Reference
dependency provisioning is still being validated. Agent self-reports are not
independent results. Per-task elapsed seconds were
19, 19, 118, 94, 32, 25, and 46 (353 seconds summed); reported estimated usage
costs total $0.3977, diagnostic only. No task reported hitting its $2 ceiling.
Existing keyless preflight 51423582347 reached the intended
placeholder-key 401; its published old verdict misclassified the one reservation
settlement ($0.1660565625) as an error. The updated verifier was run locally against
the sanitized run state and returned `pass` while marking the amount as rejected
request settlement. Do not claim the original workflow artifact changed. Continue
from the waiting live job and score tasks only after records are available.

## Independent review-recovery assessment — candidate 9c5592ebb2510e2f0ab1bae602023e31dc963d80

Current candidate includes implementation changes through `262ce5d80` and is PR
#131. Independent helper results: `review-assessment.test.ts` **5/5**; pure
`assessFindings` tests **3/3**. They cover missing rows, criterion relevance,
base-reference exclusion, numeric evidence gaps versus demonstrated failures, and
unsupported/unsubstantiated grounds.

End-to-end recovery is not accepted yet. The combined findings/probes run passed
56/64 tests locally; eight failed because this macOS environment has no configured
Linux sandbox and the pipeline's lease tests require Linux `flock`. Reproduction
classification was therefore unverified locally. Hosted Linux run
[51434761026](https://github.com/gchalono/Fusion/actions/runs/51434761026) is now
validating the exact candidate. Typecheck/build, unit fault injection, and sandbox
setup passed; offline scripted E2E failed **47/67**, interrupted-run recovery failed
**12/13**, and the full autonomous-run suite reported **63 failed / 1,004 passed / 1
skipped**. The focused provider-errors + probes suite passed **117/117**. Hosted
logs became available and established a real cause: review completion was called
even when the initial reviewer assessment had no missing criteria, exhausting
scripted responses and producing unintended failures. The implementation Codex
reported and pushed fix `a09b5e39680885aeb10f8081bf1df5a1e2c809b4`. Static review
confirms it initializes the completed verdict from the initial response only when
no criteria are missing and adds a one-turn regression test. Hosted run
[51439534319](https://github.com/gchalono/Fusion/actions/runs/51439534319) completed
failure at that exact commit. The full sandbox unit suite had **62 failed / 1,006
passed / 1 skipped**. Review-finding and interrupted-recovery fixtures still
escalate or exhaust scripted reviewers; delivery and resume fixtures report missing
refs and stalled outcomes. The implementation agent has the concrete failures.
The candidate is not accepted and no sealed acceptance case was run against it. No
engine code was changed by this evaluation.
