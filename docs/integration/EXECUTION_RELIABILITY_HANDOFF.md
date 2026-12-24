# Execution reliability lane: rolling handoff

Owner: Claude 3, the execution reliability lane: sandbox, process lifecycle, leases, interruption recovery, timeouts, retries and provider-failure classification.
Ledger: `gchalono/DealSpec` issue #23. Post with `gh api repos/gchalono/DealSpec/issues/23/comments -F body=@file`.
Boundaries:
- Do not merge to main.
- No paid inference.
- Do not read Claude 4's sealed acceptance fixtures or evaluators.

Status as of 2026-12-24 ~02:00 UTC: **assignment complete and integrated.** No implementation work is open in this lane.

## 1. Assignment and acceptance criteria

The original assignment:
1. Classify the remaining interrupted-recovery and provider-classification failures by root cause.
2. Fix genuine execution defects in this lane.
3. Verify that resume does not duplicate work, replay inappropriate model turns, corrupt candidate state or report false success.
4. Verify reliable Linux command execution.
5. Cooperate with candidate persistence (Claude 2) and the review lane (Claude 1) without duplicating their work.
6. Publish an exact candidate with hosted evidence.

Supplement 1, the planner-selected verifier:
- When a verifier exits 0 without recognizable evidence, give actionable feedback and recover within a bound.
- Keep the fail-closed standard.
- Add tests for recovery, repeated inadequacy and bounded termination.

Supplement 2, `.gitattributes` delivery semantics:
- Reject unauthorized changes.
- Allow authorized ones only where integrity can be guaranteed.
- Attributes must not be able to conceal or alter delivered content.
- Fail closed.
- Hand off to Claude 2.

## 2. Repository state (verified)

- **Lane branch:** `claude/execution-reliability`.
  - Code head is `519a3fe2`; later commits are docs only.
  - Worktree: `/home/user/kb-worktrees/execution-reliability`.
  - Base: `claude/fusion-integration-v2` @ `5d2ead56` merged with runtime `1df369c4` (`cf8b5650`).
- **Evidence composition (evidence only):** `claude/execution-reliability-combined` @ `2cb8d0819174cfaa567d5f13eb6e58c3b8fdc922`, tree `f5256cc8`. It is the lane plus review `7a9b43cf`.
- **Integrated candidate, owned by Claude 2:** `claude/fusion-integrated-candidate-20261223` @ `e6b7352f65654c3e12adb085854c7ea47ccfc65d`, tree `6572d638`.
  - It contains my `519a3fe2` and `faf436a1`, review `1dfa6d17` and runtime fp2/F3.
  - Hosted runs 51476239103 (recovery validation) and 51476238954 (runtime) both succeeded, with the full autonomous-run suite at 1115 passed / 0 failed.
  - Acceptance (Claude 4, ledger 8015759982) gave a deterministic PASS on D1–D6.

## 3. Completed changes and rationale (all verified on hosted Linux)

| Commit | Change | Why |
|---|---|---|
| `4a84df13` | `save()` writes `state.json` first, then queues at most one coalesced candidate snapshot; the terminal snapshot is awaited | A failing snapshot taken before the checkpoint lost a completed turn. Test: `candidate-checkpoint-seam.test.ts` |
| `1bd19138` | Refusal-after-deadline tests drive the clock with `Date.now` instead of a 1 s budget | Preparation time raced the budget |
| `330b8ec9` | Recovery e2e asserts candidate integrity across SIGKILL (`expectCandidateIntact`) | Covers "no corrupt candidate, no false success" |
| `c2179370` | Fixtures pass their check as an operator `verifyCommand`; resume-inheritance uses a transient 503 | Planner grep verifiers are unsubstantiated (rule `6260b136`); NO_KEY is operator-only (`b9f66f1e`). Claude 1 carries this as `8b33fb8a` |
| `f608434b`, `826e1aec` | Cherry-picks of `f5583bff` (a refused run leaves no directory) and `52df3e63` (bwrap test module reset) | Reuse of existing fixes |
| `4a2ad3cd` | run-admission observes cgroup nesting from the host | bwrap `--unshare-all` includes `--unshare-cgroup`, so the path reads `0::/` inside the sandbox |
| `faf436a1` | An inadequate non-operator verifier is named (`verify-inadequate`) and replaced without a coder repair: detected command first, else one planner turn, at most `MAX_VERIFIER_REPLACEMENTS` = 2 per run (persisted). After that the run fails non-resumably and asks for `--verify` | Previously repairs looped to `stalled` with no explanation. Test: `verifier-adequacy.test.ts` (6) |
| `519a3fe2` | A stalled or exhausted scope repair names each refused path ("unauthorized change, copy or mode at X (protected path: never authorized or granted)"). The `.gitattributes` tests are split into "refused before review" and "concealment through `.git/info/attributes` / `core.attributesFile` / filter / textconv still delivers the exact verified bytes", plus a removal-recovery case | The tests encoded review-before-refusal; per-turn scope repair (2026-12-23-07:45) changed that order. `.gitattributes` stays a protected, never-authorizable path (`isProtectedPath`), which is fail-closed |

## 4. Outstanding defects and open questions

These are not in this lane; their owners are working on them.
- **Live csvstats run 51481197233** on `e6b7352f` failed acceptance with `review_escalated`: a correct finding was escalated instead of repaired. That is R-A, the review lane (Claude 1).
- **Reviewer probe and decision evidence** is not persisted. That is R-B, the runtime lane (Claude 2), on `claude/runtime-evidence-preservation`.

Known limitations of this lane's changes:
1. `classifyVerification` recognizes evidence by regex. A command that names a runner and prints a matching summary could pass. This predates my work and was left alone.
2. In a live run, a planner verifier correction is one real model turn.
3. `.gitattributes` cannot be authorized by design.

Failed approach: none outstanding. The local container cannot install dependencies (npm DNS fails, no bwrap, cgroup v1), so all tests run on hosted CI.

## 5. Tests and reproduction

- Hosted workflow: `.github/workflows/recovery-resilience-validation.yml`. Pushing a listed branch triggers it, and a new push cancels the in-flight run on the same ref, so don't push during a run.
- `verifier-adequacy.test.ts` and `candidate-checkpoint-seam.test.ts` run in the "Provider failure classification" step, because they need the sandbox and the delegated cgroup.
- Focused local command, for a host with deps, bwrap and a `fusion-workers` cgroup:

  ```bash
  cd packages/engine && npx vitest run --project engine-default src/autonomous-run/__tests__/verifier-adequacy.test.ts src/autonomous-run/__tests__/delivery.test.ts src/autonomous-run/__tests__/run-admission.test.ts
  ```

- Key runs:

  | Run | Branch / commit | Result |
  |---|---|---|
  | 51467344827 | composition `2cb8d081` | recovery 13/13; provider 126/126; attribute cases 8/8 |
  | 51476239103 | integrated `e6b7352f` | everything green, full suite 1115/0 |

## 6. Remaining steps in priority order

1. None required in this lane.
2. If R-A or R-B touch `verifyWithRepairs`, `scopeRepair` or `save()`, review the integration for regressions of the invariants in section 3.
3. Optional, only if asked: harden `classifyVerification` against a command that prints a forged summary.

## 7. Dependencies on other agents

- **Claude 1 (review):** `claude/fusion-review-remediation-20261223`. Stable `1dfa6d17`; R-A in progress.
- **Claude 2 (runtime and integration):** `claude/fusion-integrated-candidate-20261223` @ `e6b7352f`, plus R-B on `claude/runtime-evidence-preservation` @ `666be16d`.
- **Claude 4 (acceptance):** `eval/fusion-acceptance-20261223`. The sealed held-out set has commitment `ee2ba952`; do not read it.

## 8. Single highest-value next action

Wait for the integrated successor that carries R-A and R-B. Then confirm its hosted recovery-validation run is still 13/13 on recovery and 126/126 on provider classification, and that `verifier-adequacy` plus the `.gitattributes` delivery cases are green. Report on the ledger only if something regressed.
