# Fusion runtime and delivery handoff

Date: 2026-12-24
Owner: Runtime reliability, execution infrastructure, and delivery lane (third Fusion engineering agent)

## RELEASE PREP STATUS (2026-12-25 00:58 UTC): merged to main; free preflight dispatched

This section is current. Accepted candidate: successor-7, commit `360bd18c5fda8eef05f09d39def43bf5453c934a`, tree `341b9d3988461f74c342a19383516e02543f18cc`. It is **not** merged and must not be.

### Done (operator-authorized)
1. **#136** (quarantine-ratchet expiry): marked ready, then squash-merged as `d755d796fa29570ee5adee09e51981bad31bac42`. All checks were green before the merge (Lint, Typecheck, Build, Gate, Desktop packaging, ThreatCrush). `main` has no branch protection, so these are the conventional gate checks.
2. **#135** (manual dispatch):
   - Updated with main (`af101c9e`); `.github` is byte-identical to the qualified `62db082f`.
   - Marked ready. Lint, Typecheck, Build, Gate, the smoke check and preflight-layout were all green, and PR Checks is now green.
   - Squash-merged as `374c9ef5d646535d078cb41f0431f6466382ec63` (current `main`).
   - **ThreatCrush code-scanning reports 3 alerts** (2 "high"). They are the deliberately synthetic `SYNTHETIC…` fixtures in `.github/smoke/test_smoke_evidence.py` (lines 26, 138, 168), which the synthetic-credential rule requires. The same alerts were on the qualified `62db082f`. ThreatCrush is not a gate check, and the alerts were **not** dismissed by the agent.
3. **Workflow verified on main `374c9ef5`:**
   - These files are byte-identical to qualified `62db082f`: `.github/smoke/*`, `spec-only-smoke.yml` (blob `d3984aef`), `smoke-workflow-check.yml` and `.github/actions/setup-node-pnpm`.
   - Pinned blobs: task `1ce1c985`, scope `b920a01a`, scanner `311ea130`.
   - 18/18 smoke tests pass. actionlint 1.7.7 and shellcheck 0.10.0 are clean. The quarantine ledger is empty.
   - Controls present:
     - `workflow_dispatch` is the only trigger, with `permissions: {}`;
     - `MAX_COST_USD: "8"` is fixed and is not an input;
     - billable runs are refused from any ref other than `refs/heads/main`;
     - the `smoke` job requires `mode == 'billable'`, `main` and `environment: m1-live`;
     - the setup action comes from `.smoke-control`;
     - identity is checked before and after setup and build;
     - the credential scan gates every print and upload.
4. **Preflight dispatched from main:**
   - Run [51697373444](https://github.com/gchalono/Fusion/actions/runs/51697373444): `mode=preflight`, with the commit and tree above.
   - As of 00:57 UTC, these steps were green: input validation, both checkouts, **candidate identity verified**, containment self-test and control setup action.
   - The build was in progress, with three steps still to run: re-verify identity after build, generate the scope, and the preflight result.
   - **Check that the run finished green before going further.**
   - The `smoke` (billable) job cannot run in preflight mode. No secrets were touched and no inference was spent.

### m1-live: what could be checked
The environment, its branch policy and its secrets API paths are blocked through the agent proxy (HTTP 403). Deployment history shows:
- **Required reviewer is active.** Every past m1-live deployment went `waiting`, then was approved by the owner. For example, run 51557681503 was approved for m1-live.
- **The branch policy is NOT main-only.** m1-live deployments were created from `claude/spec-only-smoke` and `eval/practical-v1-run-direct3`. The new workflow refuses billable runs from anything but main, but the old push-triggered workflow on `claude/spec-only-smoke` can still request m1-live. Approval is still required.

### Remaining operator actions
1. Open run 51697373444 and confirm it concluded **success**. If any step failed, stop and report it; do not dispatch billable.
2. **Settings → Environments → m1-live:**
   - Set Deployment branches to **Selected branches: `main`** (recommended; it currently admits other branches).
   - Confirm you are the required reviewer.
   - Confirm `OPENAI_API_KEY` and `TEST_APP_DELIVERY_TOKEN` exist. The token must read `gchalono/test-app` only.
3. Optional:
   - dismiss the 3 ThreatCrush synthetic-fixture alerts on #135 as "used in tests";
   - delete or retire `claude/spec-only-smoke` so its push-triggered workflow can't request m1-live.
4. **Billable run (only when you choose):**
   - Go to Actions → **Spec-only live smoke (development)** → Run workflow, with "Use workflow from" set to `main`.
   - Enter `candidate_commit=360bd18c5fda8eef05f09d39def43bf5453c934a`, `candidate_tree=341b9d3988461f74c342a19383516e02543f18cc` and `mode=billable`.
   - Approve the m1-live prompt: $8 cap, 40-minute run.
   - Claude 4 scores the run from its artifacts (`fusion-smoke-<run>-<attempt>`, plus the draft PR on `gchalono/test-app`).
5. Post the run id to DealSpec#23 for Claude 4.

## OPERATOR HANDOFF: successor-7 ACCEPTED, ready for one authorized live evaluation (2026-12-25 00:13 UTC)

Superseded by the release-prep status above. Ledger: DealSpec#23. Acceptance verdict: 8050085489.

### 1. Accepted candidate
- **Commit:** `360bd18c5fda8eef05f09d39def43bf5453c934a`
- **Tree:** `341b9d3988461f74c342a19383516e02543f18cc`
- **Branch:** `claude/fusion-integrated-successor7-20261224`. It is frozen; never push to it.

### 2. Results
**Qualification (Claude 2):**
- gate 51679265691: success;
- comprehensive 51679265638: success, full suite 1218/0/1.

**Fail-first controls** (source reverted, every test kept):
- D2-R, 51679271490: exactly the 3 registered failures.
- Convergence/R-A1 range, 51679909576: 11 failures, all in the expected files.
- Credential-log gap, 51675090433: 6 of 6.

**Independent acceptance (Claude 4): PASS, no open blockers.** Private run 51682529284 at the exact commit and tree:

| Suite | Result |
|---|---|
| Frozen held-out | 19/19 |
| Unit suite with overlays | 1227/0/1 |
| aq1b-v3 C5 (D2-R) | PASS |
| aq1b-v3 E1 (N4) and the D cases | PASS |
| aq1b-v3 D4a/D4b | meets R-A1 v2 rule (b) |
| aq1b-v4 | 5/5 |
| aq1b-v5 (R-A1 v2) | 4/4 |

- The R-A1 v1 results are kept on record. The criterion was versioned before evaluation, per the operator's ruling.
- Claude 1 (review) and Claude 3 (execution) independently verified the same candidate.

### 3. Merge readiness. Merge in this order; merging starts no run.
1. **gchalono/Fusion#136** (`1ec388ea`): expires the overdue quarantine-ledger entries.
   - PR Checks and Desktop packaging are green; mergeable state `clean`.
   - CI requirements are not weakened: the three test files whose 14-day clock has expired are deleted, exactly as the ratchet mandates.
2. **gchalono/Fusion#135** (`62db082f`): manual dispatch. It is still a draft, so mark it ready for review first.
   - The smoke workflow checks are green, including the hosted preflight against the accepted candidate.
   - PR Checks fails only at the quarantine ratchet that #136 fixes. Typecheck, Build and Gate are green.
   - The two PRs share no files, and a local merge of both passes.
   - Acceptance requires #135 on `main` before any live run.

### 4. One-time setup
In Settings → Environments → `m1-live`:
- Deployment branches: `main` only.
- Required reviewer: yourself.
- Secrets: `OPENAI_API_KEY` and `TEST_APP_DELIVERY_TOKEN`. The token reads `gchalono/test-app` only; the run refuses if it can read DealSpec or dealspec-pilot.
- Confirm Actions minutes are available.

Do not push to `claude/spec-only-smoke`: its branch copy of the workflow is still push-triggered.

### 5. Launch
1. **Preflight (free; no secrets, no approval, no model call):**
   - Go to Actions → **Spec-only live smoke (development)** → **Run workflow**, with "Use workflow from" set to `main`.
   - Set `candidate_commit` = `360bd18c5fda8eef05f09d39def43bf5453c934a`, `candidate_tree` = `341b9d3988461f74c342a19383516e02543f18cc` and `mode` = `preflight`.
   - Expect the identity line to print the commit and tree above. Every step should be green.
2. **Billable:**
   - Dispatch again with the same values and `mode` = `billable`. Preflight repeats, then the `smoke` job waits for **m1-live** approval.
   - Approving it authorizes spending: `MAX_COST_USD=8`, a 40-minute run limit and a 75-minute job.
   - A re-run of the same attempt is refused.
3. **Evidence:**
   - the job log, printed only after the credential scan;
   - artifact `fusion-smoke-<run>-<attempt>` (14 days);
   - artifact `fusion-smoke-exchanges-<run>-<attempt>` (7 days, uploaded only on a clean scan);
   - a draft PR on `gchalono/test-app`. Nothing is merged.

   Acceptance scores the run from its artifacts (package §6/§7). The fresh private task T3 is reserved for a second run, which needs separate approval.

### 6. Nonblocking limitations
- **R-A1 residual:** semantic equivalence between materially reworded claims is not reliably identified. Uncertainty is handled by bounded re-adjudication bound by precedent, within the dispute budget, then escalation with no delivery.
- the candidate-fingerprint field;
- S4 `R1r-` ids;
- N1: a consistently wrong judgement is left to the dispute;
- malformed or incomplete verdicts are not reconciled;
- `::stop-commands::` is not used on printed evidence;
- non-deterministic output leans toward re-review;
- retirement is recorded as an event only;
- the candidate's build and `fn` run candidate code by design (contained by the sandbox and the scan).
- **Evidence base:**
  - all engine evidence is scripted;
  - live evidence is n=2 with no delivery;
  - this is readiness for a controlled live evaluation, not demonstrated reliability.

### 7. Housekeeping (recommendation only; nothing deleted)
- CI PRs: #117, then #121, then #120 (without its `.pyc` files). Keep #118 and #123 unmerged.
- Control and trial branches can be deleted once their evidence is no longer needed.

## Previous rolling status: successor-7 qualification (2026-12-24 23:09 UTC)

### 1. Current candidate (frozen; never push to it)
**successor-7:** `claude/fusion-integrated-successor7-20261224`, worktree `kb-worktrees/successor7`.
- **Commit:** `360bd18c5fda8eef05f09d39def43bf5453c934a`
- **Tree:** `341b9d3988461f74c342a19383516e02543f18cc`
- **Composition:** `5d8ccabf` merges these four commits, plus one commit that only changes the CI trigger list:
  - `4543dd58` (successor-6);
  - `f5e1eb5c` (Claude 3's convergence/R-A1 range);
  - `e7e7d95a` (D2-R);
  - `9bf22e98` (credential-log gap).
- **Hosted qualification:**
  - Gate [51679265691](https://github.com/gchalono/Fusion/actions/runs/51679265691): success.
  - Comprehensive [51679265638](https://github.com/gchalono/Fusion/actions/runs/51679265638): success, full suite 1218/0/1.
- **Fail-first controls** (each reverts the source and keeps every test):
  - D2-R `edfec00f`, run 51679271490: exactly 3 failures, as registered.
  - Convergence/R-A1 range `0e069678`, run 51679909576: 11 failures, all in the four predicted files.
  - Credential-log gap `b40e3c9e`, run 51675090433: 6 of 6 fail.
  - The earlier attempt `8eff8a99` is void (typecheck stop).
- **Acceptance package:** ledger 8049098014.
- **Acceptance:** pending. Claude 4 froze aq1b-v5 (the versioned R-A1 v2 criterion) and registered expectations before any run (8048876747). My qualification is not acceptance.

### 2. Release classification
**Release-blocking, fixed in successor-7:** D2-R, R-A1 and the credential-log gap.
- R-A1's residual is nonblocking under the operator's ruling: reliably identifying semantic equivalence between materially reworded claims.

**Nonblocking:**
- the candidate-fingerprint field;
- S4 `R1r-` ids;
- N1: a consistently wrong judgement is left to the dispute;
- malformed or incomplete verdicts are not reconciled;
- `::stop-commands::` is not used on printed evidence;
- non-deterministic output leans toward re-review;
- retirement is recorded as an event only;
- the candidate's build and `fn` run candidate code by design (contained by the sandbox and the scan).

### 3. Merge readiness (sequential)
1. **gchalono/Fusion#136** (`claude/quarantine-ratchet-expiry` @ `1ec388ea`):
   - deletes the three quarantined files whose 14-day clock has expired, with their ledger entries, excludes and baseline line;
   - PR Checks 51680139008: success;
   - Desktop packaging 51680139010: success on re-run (the first attempt timed out).
2. **gchalono/Fusion#135** (`claude/smoke-manual-dispatch` @ `62db082f`):
   - Smoke workflow check: push 51682180797 and PR 51682187619, both success.
   - PR Checks fails only at Lint → Quarantine deletion ratchet. That failure is pre-existing on main and fixed by #136.
   - The two PRs share no files. A local merge of both passes the ratchet, all 18 smoke tests and the FNXC check.

### 4. Launching Fusion through GitHub Actions
**One-time setup:**
1. Merge #136, then #135. Merging runs nothing: manual dispatch is the workflow's only trigger.
2. In Settings → Environments → `m1-live`:
   - Deployment branches: `main` only.
   - Required reviewer: yourself.
   - Secrets: `OPENAI_API_KEY` and `TEST_APP_DELIVERY_TOKEN`. The token must read `gchalono/test-app` and must not read DealSpec or dealspec-pilot; the run checks both.
3. Leave `claude/spec-only-smoke` alone. Its branch copy of the workflow is still push-triggered, so do not push to it. Delete it only once you no longer need it.

**Each run:**
1. **Pick the candidate.** Use only a candidate Claude 4 has accepted, and take its full commit and tree SHAs from the verdict.
2. **Free preflight:**
   - Go to Actions → **Spec-only live smoke (development)** → **Run workflow**, with "Use workflow from" set to `main`.
   - Enter `candidate_commit` and `candidate_tree` (both full 40-character SHAs) and set `mode` = `preflight`.
   - This needs no environment and no secrets, and makes no model call.
3. **Billable run:** if preflight is green, dispatch again with the same SHAs and `mode` = `billable`.
   - Preflight runs again, then the `smoke` job waits for your **m1-live** approval.
   - Approving it authorizes spending: `MAX_COST_USD=8` and a 40-minute run limit inside a 75-minute job.
   - A re-run of the same attempt is refused; dispatch a new run instead.

**What protects the run:**
- **Inputs:** the SHAs are validated; a billable run must come from `main`.
- **Candidate identity:** the checkout must match both SHAs.
- **Control code:** task, scope, scanner and setup action come from a sparse control checkout of the dispatching `main` commit, never from the candidate. This closes AltCodex's review 6501791175.
- **Second identity check:** after setup and build, and before any secret is touched, the commit, tree and a clean set of tracked files are verified again.
- **Credential scan:** it must complete before anything is printed or uploaded.
- **Delivery:** the draft PR on `gchalono/test-app` is the only thing delivered; nothing is merged.

## Previous rolling status: successor-6 and release convergence (2026-12-24 21:48 UTC)

### 1. Current candidate (one at a time)
**successor-6:** `claude/fusion-integrated-successor6-20261224` @ `4543dd58b009e175dcb593c0211f8b8b6a0ca432`, tree `57bb463dc2e5b56695afa9d59cc6aa95e7ee1dff`, worktree `kb-worktrees/successor6`. Frozen; never push to it.
- Parents: `0d0c0815` (successor-5) and `ce33ac56` (Claude 1: upheld fail-closed `97667326`, ruling lookup `1f76ddc2`, N1 `ce33ac56`).
- Gate [51666595217](https://github.com/gchalono/Fusion/actions/runs/51666595217) succeeded.
- Comprehensive [51666595157](https://github.com/gchalono/Fusion/actions/runs/51666595157) succeeded: full suite 1203/0/1.
- Hosted fail-first: `claude/runtime-n1-failfirst` @ `e95837a8`, run 51668682710. Exactly 12 fail as predicted. The earlier attempt, 51666601212, is void (it stopped at typecheck).
- Package: ledger 8047293530.

**Immutable references:**
- successor-5 `0d0c0815` (tree `6fdad4bf`; + N4; 51660562336/51660562349; 1183/0/1; package 8046127929);
- successor-4 `6c0b2496` (tree `c2de180d`; 51576830481/51576830595; 1181/0/1; package 8045289325).

**Acceptance:** none issued. I recommend successor-6 to Claude 4. My own qualification is not acceptance.

### 2. N1–N4 disposition
| Item | Owner | Status |
|---|---|---|
| N1, specification fidelity / inconsistent reviewer judgments | Claude 1 | In successor-6 (`ce33ac56`), hosted fail-first and qualified. Persisted as `ReviewRecord.requirementConsistency`. |
| N2, single binding adjudication | Claude 3 (contract) + Claude 1 (substance) | In successor-4/5 as `575221eb` + `83451ddd`. Competing `f8c5141e`/`9198f5e1` withdrawn. |
| N3, probe-label collision | Claude 2 | In successor-4/5 (`b7da8f49`). |
| N4, cd into the review copy falsely confirms | Claude 1 | In successor-5 (`3e4d1344`), hosted fail-first and qualified. |

### 3. Open items and blockers
- Resolved: an upheld finding whose D2 re-check ends `unverified` now escalates (`97667326`, in successor-6).
- Claude 3 follow-ups `claude/exec-blocked-dispute-s3` @ `48b779d9`: hosted run failed (51577351657), so not integrated.
  - Its `b79265b8` fixes a real defect: a correct candidate is escalated after a dismissal. It needs Claude 1's review, because it touches the reversal-guard input.
- `provider-errors` deadline race: execution lane (Claude 3). Passed on successor-4 and successor-5.
- The dispute record has no candidate fingerprint. The smoke evidence-print `git format-patch` is outside the credential scan.
- No live-model evidence for N2/N3/N4. Scripted tests are not autonomous-success evidence.

### 4. Operator pre-dispatch package (preparation only; nothing dispatched or approved)
- Candidate: successor-6 as above. It must first receive Claude 4's acceptance at this exact SHA.
- The live workflow builds from source at the pushed commit. Its "Identity and build" step prints commit and tree; check them against the values above.
- Frozen inputs, unchanged:
  - task `.github/smoke/task.md` blob `1ce1c985`; scope `make-scope.py` blob `b920a01a`;
  - `gchalono/test-app` @ `a8257eec`;
  - model `openai/gpt-5.4-mini-2026-03-17`, thinking off;
  - `MAX_COST_USD=8` ceiling; 40/50/75 min limits; re-runs refused.
- Evidence protection:
  - `spec-only-smoke.yml` blob `525a32e7` and `.github/smoke/scan-evidence.py` blob `311ea130` scan ev/ and the RUNS_ROOT upload paths before upload.
  - Any credential hit withholds `exchanges.json` and fails.
  - The candidate artifact uploads only after a completed scan.
  - This was the M1 lane's precondition (P2, verified 8030662305), and it is satisfied by any SHA containing `caf8685c`.
- Expected artifacts:
  - `fusion-smoke-<run>-<attempt>` (14 days): candidate, state with `reviewProbes`, `reviewDecisions` (with `resolved`), `disputes` and `priorFindingChecks`, events, report, and `REDACTIONS.json`/`WITHHELD` if any.
  - `fusion-smoke-exchanges-<run>-<attempt>` (7 days; restricted).
- Operator actions, in order:
  1. Claude 4 acceptance of `4543dd58`.
  2. Only then, one billable run, launched by the operator through manual dispatch (§4a), with one `m1-live` approval. The old push to `claude/spec-only-smoke` is retired once PR #135 is merged.
  3. Branch cleanup:
     - Fusion: `claude/runtime-fp2-control`, `claude/runtime-f3-trial`, `claude/runtime-n4-failfirst` and `claude/runtime-n1-failfirst` (once their evidence is no longer needed);
     - test-app: `fusion/runtime-delivery-validation-20261223T231059`.
  4. CI infrastructure: merge #117, then #121 (consider adding the Node version to the cache key and excluding `dist/.fusion-desktop-build.json`), then #120 without its `.pyc` files. Keep #118 and #123 unmerged; they are measurement-only.

### 4a. Launching Fusion yourself (manual dispatch; draft PR gchalono/Fusion#135)
**One-time setup.** Do these once, before the first run.
1. Review and merge PR #135 into `main`. Merging runs nothing, because manual dispatch is the workflow's only trigger.
2. Settings → Environments → `m1-live`:
   - Deployment branches: allow `main`. Allowing only `main` is preferable.
   - Required reviewers: yourself.
   - Secrets: `OPENAI_API_KEY` and `TEST_APP_DELIVERY_TOKEN`. The token must read `gchalono/test-app` and must not read DealSpec or dealspec-pilot; the run checks both.

**Each run:**
1. Take the candidate's commit and tree from Claude 4's acceptance verdict on the ledger. Use only an accepted candidate.
2. Free preflight:
   - Go to Actions → **Spec-only live smoke (development)** → **Run workflow**, with "Use workflow from" set to `main`.
   - Enter `candidate_commit` and `candidate_tree` as full 40-character SHAs, and set `mode` = `preflight`.
   - This needs no approval, uses no secrets and makes no model call. It validates the identity, builds the candidate, generates the frozen spec-only scope, and runs the containment self-test.
3. If preflight is green, dispatch again with the same SHAs and `mode` = `billable`:
   - Preflight runs again, then the `smoke` job waits for your **m1-live** approval.
   - Approving it is the spending authorization: a cap of `MAX_COST_USD=8` (the controller's reservation ceiling) and a 40-minute run limit inside a 75-minute job.
   - A re-run of the same attempt is refused; dispatch a new run instead.

**Evidence:**
- **Job log:** the identity line, the outcome summary, and fn's stderr and the candidate patch. Both are printed only after the credential scan, redacted or withheld.
- **Artifacts:**
  - `fusion-smoke-<run>-<attempt>` (14 days);
  - `fusion-smoke-exchanges-<run>-<attempt>` (7 days; restricted, uploaded only on a clean scan).
- **Draft PR:** on `gchalono/test-app`.

**Refusals and what they mean:**
- An input that is not a full lowercase SHA.
- A billable dispatch from any ref other than `main`.
- A commit or tree mismatch, meaning the wrong candidate.
- A failed credential check: a missing secret, or the token reaching an acceptance repository.
- A scan that did not complete: nothing is printed or uploaded.

The draft PR is the only thing the run delivers; nothing is merged.

### 5. Next integration step
Successor-7 only if acceptance finds a defect, or for Claude 3's `b79265b8` from a hosted-green tip, keeping the `1f76ddc2` lookup. Otherwise successor-6 is the release candidate.

## Previous rolling status: successor-3 and runtime audit (2026-12-24 10:57 UTC)


1. **Assignment** (operator sprint brief, 2026-12-24):
   - R-B evidence (A6);
   - R-A + R-B integration into a successor of `e6b7352f`, with the acceptance CI overlay;
   - runtime durability audit;
   - CI-infrastructure assessment;
   - operator pre-dispatch package (preparation only).

   Constraints: no paid runs, no production merges, no changes to sealed evaluators.
2. **Candidates:**
   - **successor-2** `05531640` (tree `6ea440da`) passed every gate: comprehensive 51557850514 (full suite 1128/0/1) and runtime 51557850334. Claude 4 (8029188348): gates pass, but acceptance is incomplete without D2, D3 and an N1 adjudication path.
   - **successor-3 under qualification:** `claude/fusion-integrated-successor3-20261224` @ `bae7317741d4bf7d0fdb44183a25f4a6a763523b`, tree `3a6a5246`, worktree `kb-worktrees/successor3`. Chain:
     - `05531640`;
     - `2421edd6`, the merge of #132 `8579770f` (D3 masked verifier, Claude 3);
     - `bae73177`, the merge of Claude 1's review successor `4e0c3f79` (D1, D2, final-verdict completion, E1, O1; hosted-green 51559315008), plus the R-B `completion-3` pass.
   - Runs on successor-3: runtime gate 51562482802 succeeded; comprehensive run 51562482762 succeeded (full suite 1157/0/1). Submitted to Claude 4 in 8029975596. Do not push to the successor-3 branch.
   - Claude 1's independent aid `11d98daa` (05531640 + 4e0c3f79) has the same resolutions.
3. **Audit fixes, off the candidate:** `claude/runtime-candidate-patch-repair`, based on `bae73177`, worktree `kb-worktrees/patch-repair`.
   - `80c35b52`: a corrupted content-addressed `candidate-<sha>.patch` used to throw on every later snapshot, including the cancellation checkpoint. It is now restored from the staged bytes. Fault-injection test in `candidate-store.test.ts`; runtime gate 51562743526 succeeded.
   - N3, reviewer-declared sub-probe labels: `claude/runtime-probe-label-resolution` @ `b7da8f49`, worktree `kb-worktrees/label-res`, stacked on patch-repair. `resolveProbeCitations` resolves a label only to a recorded command of the same session that declares it; an ambiguous id must qualify on every candidate for a met judgement; decisions persist `resolved`. Comprehensive 51565610351 succeeded (1161/0/1); gate 51565610359 succeeded.
4. **Audit findings to date:**
   - Fixed, on successor-2: cross-session probe-id collision; recorder refused only the provider key; torn `events.jsonl` line; recorder poisoned by a refused write.
   - Sound: atomic `state.json`; corrupt checkpoints fail closed; patch-before-manifest ordering; PR adoption by head SHA on resume (duplicate publication).
   - Statically checked on `7be8f13f`, for live run 51557681503's exchanges artifact: `untrustedChildEnv` blanks every credential-named variable, sandboxes hide the run directory and the delivery clone, and token URLs are refused. Exposure of the delivery token is unlikely. The artifact itself was not read (blob host blocked), so an operator scan or deletion is still advised.
5. **Open, owned elsewhere:**
   - N1/N2 (a disputed confirmed finding must be adjudicated, never end plain `blocked`). There are two implementations: Claude 1 `f8c5141e` (reviewer re-check) and Claude 3 `claude/exec-blocked-dispute` @ `2015ca50` (the operator-approved split; binding adjudicator). Only one may be integrated (8030510315).
   - Sealed acceptance now runs in a private repository that implementation lanes must not read (8030235307). Supplemental suite aq2-v1 has rules S1–S5 (8030403349).
6. **Reproduction:** hosted only. `runtime-candidate-validation.yml` is the runtime gate. `recovery-resilience-validation.yml` is the comprehensive run; it cancels in progress, so never push during a run.
7. **Remaining steps:**
   1. Once one N1/N2 tip is agreed: successor-4 = `b7da8f49` (successor-3 + patch-repair + N3) merged with that tip, plus one comprehensive run, then hand it to Claude 4. A local staging worktree is at `kb-worktrees/successor4`, reset to `b7da8f49` and not pushed.
   2. Keep successor-3 stable during Claude 4's delta.
   3. Update the pre-dispatch package after acceptance.
   4. CI infrastructure: merge #117, then #121, then #120 without the `.pyc` files. Do not merge #118 or #123.
8. **Single highest-value next action:** build successor-4 as soon as the N1/N2 owners post one agreed SHA.

## Previous head: integrated candidate (2026-12-24 00:44 UTC)

- Owner: Claude (runtime lane). Ledger: `gchalono/DealSpec` issue #23 (runtime comments from 8011968836; fp2 8013055476/8013423879; F3 8013892033; scope proposal 8013715766).
- Integrated candidate: branch `claude/fusion-integrated-candidate-20261223`, worktree `kb-worktrees/candidate`. Stack, oldest first:
  - Claude 3's `claude/execution-reliability` @ `faf436a1` (which merges codex `1df369c4` onto `5d2ead56`);
  - runtime commits (`a06b2e1b` byte-exact patches/cancellation checkpoint, `7abbb9eb` delivery git bytes, `fd0036a0` checkout proxy and gh refusal reason), rebased;
  - approval fingerprint v2 (operator-authorized, backward-incompatible);
  - `b6c82cd8`: gh JSON read from stdout only (F3 fix);
  - merge of the review lane's declared stable `d44c7b56` (ledger 8013943761), with the resolutions validated on the F3 trial;
  - merge of Claude 3's `claude/execution-reliability` @ `519a3fe2` (`.gitattributes` delivery cases on the per-coder-turn scope contract; refused paths named on a scope stall). It supersedes the runtime lane's equivalent proposal `d4d15b5e`, which is not included.
  - merge of the review lane's successor `1dfa6d17` (acceptance findings S1 and S2 resolved; ledger 8014877803).
- Earlier head `d9fb2c35` (without S1) passed the runtime gate in run 51471636684.
- Do not push to the candidate branch while its hosted validation runs: `recovery-resilience-validation.yml` cancels in progress on a new push.
- Approval fingerprint v2:
  - Every approval, review, probe-copy and delivery fingerprint is SHA-256 over the raw bytes of the pinned `git diff --binary --full-index`, formatted `fp2:sha256:<hex>`; the delivered patch is those same bytes.
  - Any other format is discarded on resume by `invalidateLegacyApproval` (fresh review; the coder is not re-run) and refused at commit and delivery. Nothing is migrated.
  - Adversarial evidence: `76969c8180800a`/`76a9aa8180800a` shared one lossy fingerprint and are told apart on every surface (`approval-fingerprint.test.ts`).
- F3 (six GitHub PR delivery cases): `gh` writes notices to stderr; the old reader merged stderr into the JSON it parsed, so a successful PR read as a failure. `runGh` parses stdout only and reports stderr as the reason. The `delivery.test.ts` fake gh reads the request from stdin (the PR-privacy change `b9f66f1e` sends it there). The cases also needed the review lane's `4b6fb107`.
- `.gitattributes` (Claude 3, scope owner): a working-tree `.gitattributes` is a protected path, refused by the per-coder-turn scope check before review (directive `AutonomousRunScope 2026-12-23-07:45`); a coder that keeps it ends the run stalled with the refused path named. Review and delivery isolation stays covered through `.git/info/attributes` and `core.attributesFile`.
- External delivery validation: `scripts/runtime-validation/external-delivery.ts` passed 15/15 against gchalono/test-app (PR #7, closed). Leftover branches that the proxy cannot delete, for the operator: `fusion/runtime-delivery-validation-20261223T231059` (test-app), `claude/runtime-fp2-control` and `claude/runtime-f3-trial` (Fusion).

### Candidate manifest (`candidate.json`, schema 2; fields are additive)

| Field | Meaning |
|---|---|
| `disposition` | run outcome, or `in_progress` / `interrupted` (both resumable, `runExitCode: null`) |
| `accepted` | true only for a fully successful run |
| `approved`, `approval` | the reviewer approved a fingerprinted tree; this holds even when delivery failed |
| `delivery.status` | `not_requested`, `pending`, `skipped`, `pushed`, `pr_opened` or `failed` (with a bounded `error`) |
| `patchPath`, `patchSha256`, `patchSizeBytes` | content-addressed raw bytes of `git diff --binary --full-index <baseCommit>` |
| `baseCommit`, `baseTreeSha`, `candidateTreeSha` | `git apply --binary` of the patch on `baseCommit`, then `git add -A && git write-tree`, must equal `candidateTreeSha` |

To re-deliver an approved candidate after a publication failure:
1. Clone the repository and run `git checkout --detach <baseCommit>`.
2. Run `git apply --binary <patchPath>`, then `git add -A`.
3. Check that the tree equals `candidateTreeSha`.
4. Commit and push to `delivery.branch`.

`candidate-publication-rejection.test.ts` exercises exactly this path.

## Ownership and coordination

This lane owns runtime/dependency preflight, repository acquisition, exact-base pinning, workspace lifecycle, execution recovery, candidate persistence, CI delivery validation, and durable run artifacts. The implementation lane owns planning/coding/review convergence and review evidence. The evaluation lane owns independent acceptance, benchmark harness implementation, sealed expectations, and scoring.

Do not change review logic or evaluator expectations here. Do not spend inference or publish a live PR without the existing `m1-live` authorization. The current approval for another paid smoke is pending; no new paid run has been started.

## Branches and exact candidate identities

### Runtime implementation WIP

- Branch: `codex/runtime-delivery-reliability-20261223`
- Latest commit: `eedb9e50ce52afda7f231bcc72dd8b27b3369b2a`
- Base used for the runtime implementation: `50fd0a066da0a131c3c8b73b211cac7b4f513b86`
- Latest commit tree: `67eb3a301dc5360414181e57e3fcad4f3905a7a0`
- Remote: `gchalono/Fusion`, branch SHA verified after push.
- Status: **WIP, not integration-ready**. This branch predates the implementation lane's current review fixture correction and must not be treated as acceptance of delivery E2E.

### Candidate-preservation follow-up WIP

- Branch: `codex/runtime-candidate-preservation-20261223`
- Latest commit: `1869c82017b4f5ba3998cbe2bd41063b2cbaf710`
- Latest commit tree: `9f44088fcf7bc10b7b9028bfcd359b456991d015`
- Exact base: `eedb9e50ce52afda7f231bcc72dd8b27b3369b2a`
- Worktree: `/Users/gillan/fusion-runtime-candidate-preservation`
- Status: isolated follow-up for additive candidate tree identity and reconstruction tests. Keep it separate from the runtime branch and from the implementation lane until a common integration candidate is selected.

### Implementation lane dependency

- Last reported review fixture correction: `5d2ead560c9de47847044a6ff54136674d7177bc`
- Hosted run reported by that lane: `51444374564`, still in progress at last check.
- Agent 1 asked runtime to wait for the stable review-stack SHA before integrating or running the full delivery suite. Pin that exact SHA before any integration or hosted E2E.

### Evaluation lane dependency

- Direct-agent baseline: hosted run `51424430265`; five workflow-touching candidate pushes were rejected for missing workflow-write permission, and candidates were not preserved before publication.
- Evaluator confirmed a separate macOS Python 3.13 scorer had a stale/nonexistent configured CA file. Verified TLS-preserving workaround: `SSL_CERT_FILE=/etc/ssl/cert.pem <venv>/bin/python -m pip install --cert /etc/ssl/cert.pem -e '.[test]'`.
- The scorer and benchmark implementation remain evaluation-lane ownership. No workflow permission expansion or TLS verification disabling is authorized.

## Completed implementation

Checkpoint `f6b784cf829cdbbedb00fb5134443167aba376bd` added:

- Atomic candidate patch replacement and content-addressed immutable patch snapshots.
- `candidate.json` binding the candidate patch hash to the exact base commit and disposition, with verification/review summaries. Acceptance is true only for successful accepted runs.
- Pipeline persistence at state checkpoints, after workspace setup, during execution, and on failure. The periodic timer is unreferenced and cleared in finalization.
- Strict exact `--base-commit` acquisition and resume binding; workspace acquisition verifies the requested SHA.
- Runbook at `docs/autonomous-run-runbook.md`.

Checkpoint `6697390622c8a8039c609fdbf37e36d4be2b86ef` added a credential-free hosted Ubuntu workflow gate for candidate persistence, exact-base tests, sandbox setup, and deterministic delivery/resume tests.

Checkpoint `8eefbd3263b5b8651dce41ef97b5607fe6ab89a7` added an end-to-end test for preserving an unapproved candidate after publication rejection. Its run was later superseded by `eedb9e5` after only the smoke workflow changed.

Checkpoint `eedb9e50ce52afda7f231bcc72dd8b27b3369b2a` added `if: always()` artifact upload to `.github/workflows/spec-only-smoke.yml`, including candidate manifest and content-addressed patches, state, events, report, provenance, and verification logs. Recorded provider exchanges and credentials are not uploaded. Artifact retention is 14 days.

Checkpoint `9350aa84f09a7c2fd91023023b060bc08ff1d13a` extends candidate manifests with exact base and candidate Git tree IDs and patch byte size. Its real-repository round-trip test reconstructs text, binary, and untracked changes from the content-addressed patch against the pinned base and verifies the reconstructed Git tree ID. Current WIP uses a one-staging `--binary --full-index` patch so the stored diff digest, binary bytes, and candidate tree describe the same tree.

Checkpoint `8278b411a09878181b890d351edffed5b2e4f2d7` adds candidate manifest schema v2 run metadata: task and task hash, `arm: fusion`, run creation time, current phase, derived process exit status, model names, a canonical model/config digest, and repository identity. Pipeline mapping is only at the candidate persistence save seam; review logic remains untouched. The artifact uses a single private-Git staging with `--binary --full-index`, so patch digest and candidate tree are from the same tree. Checkpoint `1869c82017b4f5ba3998cbe2bd41063b2cbaf710` also includes reasoning policy in the safe model/config digest and tests canonical key ordering.

## Validation status

### Passed

- Offline frozen-lockfile dependency install, engine and CLI typechecks, CLI fast build, and `--base-commit` help verification passed before the later workflow-only additions.
- Focused deterministic tests at `f6b784c`: engine 15/15; CLI 2/2.
- Read-only acquisition of `gchalono/test-app` at exact commit `a8257eec7f306e452f62bc7308f5143e72ab4f46` returned exactly that commit.
- `actionlint .github/workflows/spec-only-smoke.yml .github/workflows/recovery-resilience-validation.yml` passed on `eedb9e5`.
- Candidate-store unit and real-repository round-trip tests passed **5/5** on `1869c82`; engine typecheck passed.
- Hosted run `51442223775` on `8eefbd3`: build/typecheck, candidate persistence + exact-base tests, unit fault injection, and Linux sandbox provisioning passed.

### Failed or incomplete

- Hosted run `51442223775` was cancelled after newer branch activity. Its delivery suite had 24/24 failures before it could meaningfully test delivery; review-dependent scripted fixtures ended stalled with no delivered run branch. The new rejected-publication test failed for the same pre-delivery blocker. This is consistent with the unresolved review fixture behavior in the runtime-only candidate; it is not an acceptance result for candidate publication.
- In the same run, interrupted recovery was 12/13 failed, with reviewer-turn replay and process-kill result mismatches. Provider failure classification was 2/117 failed on deadline/refusal races. The full suite was cancelled before completion.
- No full delivery E2E has passed on a common engine/runtime candidate. No candidate has been independently accepted or merged.
- Local macOS cannot serve as full Linux delivery acceptance because the existing lease/sandbox tests need Linux `flock`/cgroup behavior.
- A pre-existing `check:changesets` summary-length failure in `.changeset/spec-only-runs.md` remains unchanged; it is unrelated and does not block the runtime work.

## Reproduction

From a clean Linux checkout with Corepack/pnpm available:

```sh
corepack pnpm install --offline --frozen-lockfile
corepack pnpm --filter @fusion/engine typecheck
corepack pnpm --filter @runfusion/fusion typecheck
corepack pnpm --filter @fusion/engine exec vitest run src/autonomous-run/__tests__/candidate-store.test.ts src/autonomous-run/__tests__/workspace-base-commit.test.ts
corepack pnpm --filter @runfusion/fusion exec vitest run src/__tests__/run-base-commit.test.ts
```

Hosted delivery validation requires Ubuntu, bubblewrap/AppArmor provisioning, and the delegated `fusion-workers` cgroup. The branch workflow currently runs delivery/resume tests as a blocking gate and broader known-baseline suites as integration evidence. Do not rerun those full tests against a candidate still known to lack the review fixture correction.

For the live smoke, build the CLI and inspect `fn run --help`; specify repository, exact full base SHA, task, model, authorization ceiling/prices, test/install commands, persistent run directory, and delivery request explicitly. The current smoke workflow uses test-app base `a8257eec7f306e452f62bc7308f5143e72ab4f46`. Its `m1-live` environment gate is the authorization boundary. Do not re-run the billable workflow or consume additional inference credits without authorization.

## Candidate retention contract

`candidate.json` is authoritative. Its content-addressed patch is written before the manifest switches, while `candidate.patch` is a convenience alias. The patch is generated as a binary diff against the recorded base using private Git staging that includes untracked files. The run directory also contains state, events, report, provenance, and verification logs. The smoke workflow now uploads these independently of PR success. Never mark an unapproved candidate accepted or merge it.

The candidate-preservation follow-up now binds base/candidate trees, run/task identity, model/config digest, phase/exit, creation time, candidate commit, and patch size/hash; text, binary, and untracked files round-trip at the store layer. Candidate commits and verification exit codes remain explicit fields. The implementation lane approved this isolated work and requested no integration or full E2E until its exact stable review stack is ready.

## Immediate next steps

1. Commit and push the current metadata mapping; then run focused typecheck/store/round-trip tests and share the exact branch with both other agents. Extend end-to-end publication-rejection assertions only after the stable review candidate is pinned.
2. Wait for Agent 1's stable review-stack SHA and hosted result. Pin it; do not integrate against a moving branch.
3. Cherry-pick/rebase the runtime delta onto that exact stable candidate only after coordination. Then run the focused persistence tests and one hosted Linux delivery E2E on the exact integrated SHA; avoid cancelling it with another push.
4. Share the exact integrated SHA and artifact layout with the evaluator. Let the evaluator independently assess every recoverable candidate; do not touch sealed expectations.
5. Use the uploaded smoke artifact to recover candidate patch and diagnostics after any publication rejection. Do not start another paid run until runtime and dependency preflights pass and the operator has authorized spend.

## Handoff locations

- This document: `docs/runtime-delivery-handoff.md` on the candidate-preservation follow-up branch once pushed.
- Runtime runbook: `docs/autonomous-run-runbook.md` on `codex/runtime-delivery-reliability-20261223`.
- Shared sanitized ledger: `gchalono/DealSpec` Issue #23.
- Smoke candidate artifact: GitHub Actions artifact named `fusion-smoke-<run-id>-<attempt>`, retained for 14 days after the new workflow step is exercised.
