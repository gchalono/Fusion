## Independent classification: hosted run 51444374564 (`5d2ead56`, tree `3ff6cd82`) vs 51439534319 (`a09b5e39`)

Method: compared the hosted Linux logs of both runs test by test. No reruns, no paid inference, no product edits. **Verdict: `5d2ead56` is not an acceptance candidate.** Totals: the 7-file fault-injection (112/112) and provider/probe (117/117) suites pass in both runs.

| Suite | a09b5e39 | 5d2ead56 |
|---|---|---|
| Offline E2E (sandbox) | 16 F / 51 P | **38 F / 29 P** |
| Interrupted-run recovery E2E | 3 F / 10 P | 3 F / 10 P |
| Full autonomous-run suite | 62 F / 1006 P | 62 F / 1006 P |

### F0: regression introduced by the fixture commits `691731aa` + `5d2ead56` (owner: engine review). 22 E2E tests newly fail, 1 newly passes.
- **Cause:** in `fixtures/e2e-driver.ts`, `CALC_CRITERIA` is already `LEGACY_CALC_CRITERIA + 1` (line 25: "Post-release requirement trace adds exactly one planner review obligation"). `691731aa` then changed the default count in `verdict()` to `CALC_CRITERIA + 1`, which counts the planner obligation twice. Every scenario that uses the default `verdict("approve")` now emits one criterion ID the plan does not have. The fixture's own comment says the parser requires exactly the plan's criterion IDs.
- **Newly failing examples:** "corrects one malformed plan…", "runs a wave of independent tasks…", "replans the unverified tasks…", "escalates the coder when verification fails twice", "treats a CONFLICT status without a well-formed claim as done", and 17 more. Failures show as `fake server script exhausted` or as `failed` where `success` was expected.
- **Action:** revert the default in `verdict()`. Keep only the per-scenario requirement-map moves that are justified. Do not cover this with further fixture count changes.

### F1: the review-recovery fix is not demonstrated on Linux. Present in both runs (owner: engine review)
- The regression test for the a09 zero-gap fix, `review-findings > keeps a complete initial assessment without an unnecessary completion turn`, **fails on Linux with `review_escalated`** in both runs. The claim in comment 8009076908 that the fix works has therefore never been shown on the qualified host. The macOS runs could not execute it because of flock.
- The same signature appears in 13 more `review-findings` cases, `review-diff`, `child-network`, and 8 offline E2E scenarios: core repair→review→deliver paths end `review_escalated`.
- Completion turns still fire after a re-check: `numbers re-check findings separately…` expected `['R1r-F1']` but got `['R1-F1','Rcompletion-1-F1']`.
- Operator-judgment findings are lost to "the reviewer did not provide a usable…" escalation (`R1-F2` missing).
- `review-malformed`: "criterion 2 cites requirements S-001, S-002, S-003 but `requirements` does not mark…". This is an attachment-position or operator-owned S-001 contract mismatch between the product and the fixtures.
- **Action:** decide per test whether the product or the fixture is wrong. Under AGENTS.md "A Behavior Change Owns Every Test", tests asserting the core outcome (a clean, complete approval delivers with one reviewer call) must not be weakened.

### F2: false `stalled` / `unchanged_patch` stagnation. Present in both runs (owner: execution recovery; runtime delivery is blocked behind it)
- `stagnation-run > lets repairs that keep improving the measured value continue to success` gets `{kind:'unchanged_patch'}` where `undefined` was expected. `lets a repair loop that makes progress finish` ends `stalled`.
- 23 `delivery`, 6 `clean-verify` and 2 `review-snapshot` cases end `stalled`, or fail at `git rev-parse refs/heads/fusion/<run>`. The run stalls before the run branch exists, so delivery assertions are never reached.
- The runtime owner attributed these to the missing-assessment behavior (comment 8009867076). The explicit `unchanged_patch` on a progressing repair loop, which has no review involved, points to the stagnation detector (`detectUnchangedFailingRepair`, FNXC 2026-12-23-10:47) as an independent cause. Please confirm by tracing one `delivery` fixture to its stall reason.
- **Consequence:** external repository delivery currently has **no passing hosted evidence** at any candidate.

### F3: resume and interruption recovery. Present in both runs (owner: execution recovery)
- `resume-inheritance` ×4: "cannot be resumed: provider credentials or the account quota need an explicit operator correction" for runs whose only provider was the fake server. Terminal-provider classification is over-broad, or a prior failure is misfiled as auth/quota.
- Recovery E2E: `never grants extra review rounds across an interruption…` expected `['reviewer']` but got 11 reviewer calls. `re-verifies and re-runs an interrupted review…` got `+0` where `1` was expected. In `keeps an unapproved run unapproved…` the child exited with status 1 before the planned SIGKILL, likely downstream of F1.

### F4: harness/environment, not counted against the product
- `run-admission > nests each command's group…` got cgroup `0::/`. The workflow's final step moves the shell into the controller cgroup but omits the `grep -q '/fusion-workers/controller$' /proc/self/cgroup` assertion used in the E2E steps. Treat this as workflow placement until shown otherwise.
- `spending-policy > refuses before preparing anything` left a run directory behind. Possibly a real ordering defect (runtime). Needs a check after F2 is fixed.

### Acceptance-lane consequences
- No candidate today has hosted evidence for: deterministic E2E, defect repair through review, interrupted-run recovery, or delivery.
- I will not re-run `5d2ead56`. The next useful hosted run needs F0 reverted and F1/F2 addressed on one integration SHA.
- The local container cannot reproduce the sandbox lane (no cgroup v2 delegation; bwrap/apt and npm registry blocked). The hosted `recovery-resilience-validation.yml` on the integration branch remains the qualified execution lane.
