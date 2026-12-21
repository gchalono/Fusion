# `fn run` reliability audit and backlog (2026-12-21)

This audit checks the technical memo "Fusion: Research-Informed Engineering Improvements" against the code. It is read-only: nothing in this document changes behavior.

## Scope and baseline

- **Audited revision:** `fn-run/integration` at `f0cbc1d6`. That revision is the head of the linear stack of open PRs #1–#10. The remote branch was confirmed to match.
- **Gates verified on that revision:**
  - engine `test:core`: 464/464;
  - autonomous-run suite: 219/219;
  - core `test:unit-gate`: 204/204;
  - CLI `run.test`: 12/12;
  - static gate: 16 of 16 validators passed.
- **Code audited:** `packages/engine/src/autonomous-run/` (4692 lines) and `packages/cli/src/commands/run.ts`.

## Research sources: not read

The six referenced arXiv papers could not be fetched: ASSAY 2612.17171, RSI-Exam 2612.12838, FantasticML 2612.03329, Reward Misalignment 2612.11961, Holt 2612.15270 and Syndex 2612.11649. `arxiv.org` is outside the session's network allowlist, and every fetch failed with `ENOTFOUND`.

Because of that:

- No methodology was verified.
- No finding from these papers is treated as demonstrated.
- No code or licence from them is used.

Every recommendation below rests on failures observed in Fusion's own runs. The papers are cited only as the memo's framing. If the papers become reachable, this section must be revisited before any claim is attributed to them.

## Observed failure modes behind each item

These IDs are referenced throughout the rest of the document.

| ID | Observation | Evidence |
|---|---|---|
| F1 | False approval: the reviewer approved, internal verification passed, and the external oracle failed. | DealSpec DS-00 run `fa71`: `--version --nope` exited 0. The oracle scored 7/8. |
| F2 | Review convergence failure caused by **reviewer false positives**. Two findings repeated across rounds, and the run ended `unapproved`. Offline analysis shows that neither reproduces on the final candidate: each exception came from the reviewer's own probe. | DealSpec DS-01 run `e15a`, candidate `676be945`. Finding 1's probe `{…, []: 1}` cannot be constructed in Python. Finding 2's `ValueError` came from printing a >4300-digit result, while `parse_ratio` itself returned the exact `Fraction`. The external oracle scored 79/79. The candidate stays unapproved: this is evidence about reviewer precision, not a reason to bypass review. |
| F3 | A provider policy refusal was recorded as a *recoverable* failure, so `--resume` would re-send the refused request. | DS-00 attempt `ac01`: `state.json` has `outcome: failed`, `failureRecoverable: true` and `planner model error: Invalid prompt: … flagged as potentially violating our usage policy`. |
| F4 | A missing credential was also recorded as a generic recoverable model error. Nothing distinguished it from a transient failure. | DS-00 attempt `bb29`: `planner model error: No API key found for openai`. |
| F5 | A worktree resolved `@fusion/engine` from another checkout, so CLI checks ran against the wrong engine. | Integration worktree: CLI `tsc` failed on `ResumeRefusedError` until the `@fusion/*` links were made local. Earlier per-PR CLI checks were affected. |
| F6 | Fusion-generated commits carry the global git identity, `Claude <noreply@anthropic.com>`, the same identity the supervising agent uses. The only distinction is the `Autonomous Fusion run <id>.` line in the message body. | DealSpec commits `7e7ac87f` and `676be945`. |
| F7 | One oracle had bugs, and other oracles had never been checked against a positive control. | The DS-00 hygiene check and the DS-02 offsets were wrong. Both were caught only by scratch reference implementations. |

## Classification

Each recommendation is classified as **Already**, **Partial**, **Missing** or **Unnecessary**.

### Priority I: failure-localized replay (A1–A4)

| Item | Status | What exists, and the gap |
|---|---|---|
| A1 checkpoint contract | **Partial** | See note A1. |
| A2 offline paired replay | **Partial** | See note A2. |
| A3 failure-state library | **Partial** | See note A3. |
| A4 experimental reporting | **Missing** | `report.md` describes a single run. Nothing aggregates paired arms. |

**A1.** What exists:

- `state.json` is written before every loop step.
- `LoopCursor` and `ResumeRecord` exist.
- `resumeDisposition` refuses unsafe resumes.
- An approval fingerprint (`approval.diffSha256`) is recorded.
- Budget state and the ledger persist.
- Review records persist.

Gaps:

- No stable checkpoint IDs.
- No engine, CLI or dependency fingerprint.
- No effective-config hash.
- No explicit compatibility check when resuming under a different engine.
- Tool results are not stored as a replayable transcript; Pi sessions are discarded on interruption by design.

**A2.** What exists:

- `fake-openai-server.ts` and `__tests__/fixtures/e2e-driver.ts` script full runs offline in disposable git workspaces.
- The baseline toggles `--no-differential`, `--no-repo-map`, `--no-browser-review` and `reviewMode: static` exist.

Gaps:

- No harness that starts two arms from an identical checkpoint.
- No proof that the two arms are isolated.

**A3.** What exists: scenarios for budget refusal, overflow compaction, interrupted runs (`recovery-driver.ts`), review grace and redesign.

Gaps:

- No stored DS-01-like reviewer-stagnation state.
- No context-exhaustion state as a reusable fixture.

### Priority II: independent acceptance verification (B1–B4)

| Item | Status | What exists, and the gap |
|---|---|---|
| B1 result schema | **Missing** | See note B1. |
| B2 offline runner | **Missing** in Fusion | See note B2. |
| B3 delivery integration | **Missing** | The delivery gate (`deliver()`) checks only `unapproved`, the approval fingerprint and the last verification. It has no external-acceptance fact. |
| B4 oracle validation | **Missing** in Fusion | Positive controls were run by hand for the pilot (F7). Fusion has no reference, defective-original or mutant tooling. |

**B1.** The behavioral differential (`DifferentialSummary`) is the closest existing structure. It already separates `infrastructureError` from candidate failure, and it records a vacuity diagnosis. Its tests, however, are authored by Fusion's planner or the operator and are visible to the agent, so it is not independent acceptance.

**B2.** The DealSpec pilot's `oracle/*/run_acceptance.py` already does what B2 describes: fresh export of a fixed commit, hidden tests and evidence hashes. It lives outside Fusion.

### Priority III: review convergence (C1–C4)

| Item | Status | What exists, and the gap |
|---|---|---|
| C1 finding persistence | **Partial** | See note C1. |
| C2 repair-progress detection | **Partial** | See note C2. |
| C3 finding-specific regression checks | **Missing** | No mechanism turns a finding's reproduction into a check that runs on later rounds. |
| C4 stagnation outcome | **Partial** | See note C4. |

**C1.** What exists:

- `state.reviews[]` persists every round across interruptions, with verdict, summary, `issues: string[]` and per-criterion results.
- Round limits derive from the recorded reviews, so a resume grants no extra rounds.

Gaps: findings are free text, and they have no stable ID, location, reproduction, expected behavior, verification method or status.

**C2.** `reviewStalled` and `grantGraceRound` compare only issue *counts*, so F2 cannot be detected as "the same finding repeated". Nothing checks whether a finding's reproduction actually fails because of the candidate.

**C4.** Stagnation already ends `unapproved` and is never auto-accepted, and one redesign round is granted. What is missing is an explicit stagnation reason naming the persistent findings, and an operator-input outcome.

### Priority IV: specification auditing (D1–D4)

| Item | Status | What exists, and the gap |
|---|---|---|
| D1 structured spec findings | **Partial** | The planner converts requirements into acceptance criteria, and standard criteria are appended. The planner does not report ambiguity or underspecification. |
| D2 offline fixtures | **Missing** | |
| D3 bounded audit stage | **Missing** | |
| D4 route through operator resolution | **Already** (mechanism) | `tradeoff_required`, with interrupt, operator decision and resume, is the route. D3 would feed it. |

### Priority V: executable controller invariants (§8)

| Invariant | Status | Where it is enforced today, and the gap |
|---|---|---|
| Approval gates not bypassable | **Partial** | See note V1. |
| A rejected candidate is never approved | **Partial** | `unapproved` is terminal in `resumeDisposition`, and resuming only finishes the local commit. |
| Mandatory external verification is not omitted | **Missing** | Depends on B3. |
| Reservations are not settled twice | **Partial** | `BudgetGuard` settles by reservation ID, which `budget.test.ts` covers. No property test. |
| Denied requests never reach the provider | **Partial** | The pre-transport hook refuses before sending, and `budget-refusal-retry.test.ts` and `compaction.test.ts` cover it. No fault injection. |
| Recovery preserves spending obligations and the task definition | **Partial** | Prior spend counts against the cap on resume, and recovery tests cover it. The task text is not fingerprinted. |
| Terminal failure never triggers delivery | **Partial** | Delivery is reached only on the success path. No assertion of it. |
| The executing engine revision matches the reported one | **Missing** | F5. Nothing is recorded or checked. |
| Candidate evidence matches the exact commit | **Partial** | The approval diff hash is checked at commit and delivery. Verification and review records do not carry the commit or diff hash they judged. |

**V1.** What exists:

- `assertApproved` re-hashes the diff before commit and before delivery.
- The approval is recorded only on an approving round.
- An approval while the differential still fails becomes a revision.

Gap: there is no property or state-transition test.

### Priority VI: operational hardening and provenance (§9)

| Item | Status | What exists, and the gap |
|---|---|---|
| Policy-refusal classification | **Missing** | See note VI1. |
| Execution identity | **Missing** | The model ID per role, the base commit and the candidate commit are recorded. Engine commit, CLI commit, runtime and dependency versions, and the effective config are not. |
| Cross-worktree dependency regression test | **Missing** | F5. |
| Authorship provenance | **Partial** | Commits have a run-ID line in the body, and the report lists the run. There are no trailers, no run metadata naming the authoring agent, and no distinction from supervising-agent commits (F6). |

**VI1.** Every provider error becomes `failed` with `recoverable: true` (F3, F4). Pi's transient-retry pattern does not match the observed refusal text. A refusal whose message happens to contain a matched token, such as `500` or `timeout`, would still be retried by Pi; this is documented as a limitation.

### Items judged unnecessary or out of scope now

| Item | Reason |
|---|---|
| Autonomous harness self-modification | The memo excludes it at this stage. |
| Live-model replay presented as reproducible | Not claimed. Restored live execution is labeled separately from deterministic replay. |
| A new orchestration framework, training, latent context, KV-cache work or extra agent roles | The memo deprioritizes them, and no observed failure needs them. |

## Backlog

Each item is one small PR. Each PR needs:

- a failing test written first;
- a mutation check;
- an independent review;
- the repository gates;
- no inference.

PRs stack on `fn-run/compaction-budget-refusal`, which is PR #10.

### Immediate

| # | PR | Failure | Acceptance (offline) |
|---|---|---|---|
| 1 | Provider failure classification: `policy_refusal`, `auth`, `rate_limit`, `network`, `context_exhaustion`, `budget`, `unknown`. A policy refusal is terminal. Fusion never retries it, rephrases it or switches provider. | F3, F4 | See note 1. |
| 2 | Execution provenance: engine and CLI commit, Node and Pi versions, the resolved `@fusion/engine` path, an effective-config hash and model IDs in `state.json` and the report. A regression test detects an engine resolved from a foreign checkout. Commit trailers `Fusion-Run-Id` and `Fusion-Authored-By: fn-run`. | F5, F6 | A test reproduces a foreign engine resolution and expects it reported. Commits carry trailers. Old state files still load. |
| 3 | Structured review findings: stable ID, location, requirement, reproduction, expected behavior, verification method and status. Persisted across rounds and resumes. Free-text `issues` are kept for compatibility. | F2 | A DS-01-like scripted run keeps the same finding ID across rounds, and a resume does not lose it. |
| 4 | External acceptance result contract (types only, plus a delivery-eligibility function). It separates *internal verification passed*, *reviewer approved*, *external acceptance passed / failed / infrastructure error / absent* and *eligible for delivery*. | F1 | See note 4. |
| 5 | DS-00 and DS-01 offline regression fixtures that exercise items 3 and 4 end-to-end through the fake server. They are labeled *disclosed*, never held out. | F1, F2 | Both fixtures stay blocked. |

**Note 1.**

- A scripted refusal ends `failed` with class `policy_refusal`, and `resumeDisposition` refuses to resume it.
- Auth, rate-limit and network failures stay resumable but are classified.
- Budget remains `budget_exhausted`.

**Note 4.** Unit tests reproduce two patterns, both blocked when acceptance is mandatory:

- DS-00: internal pass, approval and external fail.
- DS-01: external pass with an unresolved finding.

### Next

| # | PR | Failure |
|---|---|---|
| 6 | Offline external acceptance runner, B2. It exports the immutable candidate commit to a fresh directory, runs an operator-supplied hidden command under its own time limit, records evidence hashes and verifier version, and separates infrastructure errors. Opt-in through `--acceptance-command`. When the flag is given, acceptance becomes a mandatory delivery gate (B3). | F1 |
| 7 | Stagnation detection from structured findings (C2 and C4). The same finding ID left open across N rounds produces a named stagnation reason and an `unapproved` outcome that lists the persistent findings. The run is never auto-accepted. | F2 |
| 8 | Finding-specific regression checks (C3). A finding's reproduction is executed in isolation, and the exception must originate in the candidate's code. An unreproduced finding is returned to the reviewer as such; it is never silently dropped and never auto-resolved. Reviewer precision is recorded. | F2 (both open DS-01 findings were unreproducible) |
| 9 | Checkpoint contract (A1): checkpoint IDs, fingerprints and a compatibility check on resume. An unsupported restore fails explicitly. A corrupted checkpoint is detected. | F5, plus replay prerequisites |
| 10 | Paired offline replay harness (A2) and failure-state fixtures (A3). | Evaluation infrastructure |
| 11 | Controller invariant tests: property and state-transition tests plus fault injection for the §8 invariants. | Defense in depth |
| 12 | Oracle validation tooling (B4): reference, defective-original and mutant controls. | F7 |
| 13 | Specification audit (D1–D3), bounded and optional. Material findings route to `tradeoff_required`. | DS-01 ratio-length gap |

### Later

- Experimental reporting (A4).
- Live paired experiments. These require separate spending authorization.

## Evaluation rules for every item

Every item in this backlog must:

- document its failure mode;
- have a reproducible failing test;
- report a positive result;
- run a negative control, meaning the mutation or the disabled feature restores the failure;
- assess resources and complexity;
- record its limitations.

Ledger rules:

- Incorrect, blocked, timed-out and incomplete attempts stay in the ledger.
- The DealSpec pilot ledger stays separate from Fusion's benchmark ledger.
