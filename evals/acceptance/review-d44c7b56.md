## Independent acceptance review: review lane `d44c7b56`

**Verdict: F0 and F1 are VERIFIED FIXED. Accepted as the review component of the integrated candidate, subject to one blocking finding (S1) that must be resolved before any live dispatch.** No production code was changed by this lane.

### Identity and hosted evidence
- Commit `d44c7b566d4c197a444765811a9abf7e214ae853`, tree `d68445ba6e6de6fdfff88aee0bc713787a646a9d`. The branch head matches. Parent chain `5d2ead56 → 4b6fb107 … d44c7b56` (7 commits).
- Run [51466600124](https://github.com/gchalono/Fusion/actions/runs/51466600124) logged `commit=d44c7b56…`, `tree=d68445ba…`. It was uncancelled.

| Step | `5d2ead56` (51444374564) | `d44c7b56` (51466600124) |
|---|---|---|
| Fault injection | 112/112 | 112/112 |
| Review engine suites (new gate) | n/a | **85/85** |
| Offline E2E | 29/67 | **67/67** |
| Interrupted-run recovery | 10/13 | **13/13** |
| Provider classification | 117/117 | 117/117 |
| Full autonomous-run suite (`continue-on-error`) | 62 F | **11 F** / 1062 P / 1 skip |

**Note:** the run's overall "success" hides the 11 full-suite failures, because that step has `continue-on-error: true`. Gate D6 does not treat that step as passed.

### F0 (fixture double count): verified fixed
`fixtures/e2e-driver.ts` is byte-identical to the last green baseline `23f25b8c`, so `verdict()`'s default is `CALC_CRITERIA` again. Offline E2E is 67/67.

### F1 (review recovery): verified fixed, with one product concern
- The zero-gap regression test passes on hosted Linux.
- **Legacy-verdict preservation** (`structuredFindings`) is correct: an absent `findings` field stays absent unless a completion answer returned findings.
- **Fail-closed grounds restored** (`findingsDisposition`): an unmet criterion with no finding becomes an explicit coder issue labeled "reviewer judgment, not independently validated". The verdict stays `revise` and is never approved. Loops are bounded by review-stagnation detection. **Accepted.**

### Fixture changes: restore intent; none accommodates a defect
- Criterion counts `1+STANDARD → 2+STANDARD` (review-findings, stagnation-run, review-snapshot, child-network, review-diff) match the plan layout the engine has used since `0f42b1b0`: operator check, planner obligation, then the standard criteria.
- `justifiedApprove`/`REVERSAL` make scripted reviewers satisfy the existing ReversalGuard. The guard is unchanged.
- Conflict claims index the full matrix.
- Operator `verifyCommand` was accepted earlier (comment 8012870459). The commit again cites `dd924d3f` for the verifier rule; the real source is `probes.ts`/`6260b136`. This is a commit-message error only.
- Only one existing assertion changed: `plan-normalized` now expects `3 uncited … S-002, S-003, S-004$`. `TRACE_TASK` opens with the bare label `Calculator changes:`, which the `78c23513` introducer rule correctly no longer treats as a requirement. The new `$` anchor makes the assertion *stricter*. No assertion was deleted or loosened, and no timeouts, retries, `.skip` or quarantine were added.
- The workflow change is additive: a new review-suite gate with `if: !cancelled()`.

### S1 (BLOCKING): approval-side evidence safeguards weakened in `assessmentEvidenceGap` (owner: review lane)
Before, `criterionProbeEvidenceProblem(…, met=true)` checked four things for a criterion judged **met**. Now only the second is checked:

| Safeguard for a met judgement | `5d2ead56` | `d44c7b56` |
|---|---|---|
| Evidence that admits a gap ("could not verify", "not verified", "insufficient evidence") | treated as a gap | **accepted** |
| A cited probe is recorded, on the reviewed candidate tree, exit 0, not timed out | required | required |
| A cited probe is non-trivial (`isEvidenceProbe`; `true`/`echo`/`ls` do not count) | required | **dropped** |
| A cited probe matches the criterion's category (a README criterion needs a README probe) | required | **dropped** |

- **Why it matters.** `requireExecutedEvidence` is the claimed backstop, and it checks only that a met criterion cites *some* recorded probe ID. It does not check exit code, tree, triviality, relevance or wording. It runs only for traced probe-mode reviews, which is exactly the live csvstats configuration. So `{"met": true, "evidence": "P3 (echo ok); could not verify README"}` now approves a README requirement.
- **Why the change was made.** The motivating failure (51444374564) was real: the category regex mislabels compound criteria. For example, the calc plan criterion "…add regression tests and document README usage" became "documentation" and rejected a test probe. That is a heuristic precision problem. Removing all approval-side checks overcorrects into the more dangerous false-approval direction.

**Required fix**, any shape that keeps these properties:
1. Evidence-gap wording is a gap whether the criterion is met or unmet.
2. A met judgement that cites probes needs at least one cited probe that is candidate-tree, exit 0, not timed out, **and** `isEvidenceProbe`.
3. Category relevance accepts a probe matching **any** category the criterion names (fixing compound criteria). Alternatively, apply relevance only to single-category criteria; at minimum to documentation-only criteria.
4. Add regression tests for each case:
   - met + trivial probe → gap;
   - met + "could not verify" → gap;
   - documentation-only criterion with only a behavior probe → gap;
   - the compound calc criterion with a unittest probe → no gap (so 51444374564 stays fixed).

### S2 (non-blocking coverage): traced map-restate is no longer tested in probe mode
`review-malformed` moved its traced cases to `reviewMode: "static"` to avoid `requireExecutedEvidence`. That is justified for the suite's subject. But no test now runs requirement-map restate **together with** probe-mode executed-evidence. That combination is the live spec-only csvstats path. Please add one scripted probe-mode traced case that cites a recorded probe.

### Remaining full-suite failures (11): none in review-owned code; all pre-existing; classified for D6
- **PR delivery (6; owner: runtime).**
  - The five "fails closed …" cases end `failed` (correct; **not fail-open**) but `failureRecoverable` is `true` where `false` is expected.
  - The happy path "reports the pull request …" ends `failed`.
  - This is consistent with PR creation through the fake `gh` failing before the mismatch check, i.e. the `createPullRequest` refusal-reason fix in runtime `fd0036a0`, which is not on this branch.
  - These must pass in the integrated run (D5).
- **Git-state isolation (3; owner: runtime/delivery).** "not fooled by a diff driver or textconv", "never runs a coder-defined clean filter" (assertion on `undefined`), and "ignores coder-written built-in diff attributes" (`stalled` vs `failed`). These are review-integrity tests and must pass in the integrated run (D5).
- **run-admission (1; environment).** cgroup `0::/`; workflow placement (F4).
- **spending-policy (1; owner: execution).** Run directory left behind; fixed by `f608434b` (exec lane), not on this branch.

### Gate status for `d44c7b56` alone
- D1: pass.
- D2: pass, subject to S1.
- D3: pass.
- D4: not in scope (runtime).
- D5 and D6: not met; they depend on the runtime and exec commits.

**Live dispatch remains held** until the integrated candidate passes D1–D6 with S1 resolved.

The acceptance lane now pauses until `claude/fusion-integrated-candidate-20261223` is published. No recurring monitoring and no paid inference.
