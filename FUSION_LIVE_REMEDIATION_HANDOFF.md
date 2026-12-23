# Fusion live remediation handoff

Updated: 2026-12-23 (America/Los_Angeles)

## Integration state recovered

- Repository: `gchalono/Fusion`.
- Dedicated branch/worktree: `codex/fusion-live-remediation` at `/Users/gillan/Fusion-live-remediation`.
- Starting point: latest fetched smoke branch `gchalono/claude/spec-only-smoke` at `1a535a707` (includes `claude/fusion-integration-v2` at `862a865e1`, spec-only implementation `23f25b8c6`, candidate review workspace fix `78c235138`, and smoke workflow at `f81ef7098`).
- Earlier branch/commits remain intact. `git fetch gchalono --prune` completed on 2026-12-23.
- `gchalono/claude/spec-only-smoke` is newer than the user-cited integration-v2 branch; it adds the smoke workflow and patch retention. The latest post-smoke commit is `1a535a707`.
- Smoke run and ledger are not accessible through the GitHub API in this shell due sandbox network restrictions. Git remote fetch succeeded; exact evidence should be rechecked with `gh` when API access is available.

## Initial inspection

- F1 has a partial fix in `requirement-inventory.ts`: bare one-line colon labels before list items become introducers; its regression test currently asserts the heading is retained but exempted. This does not yet prove Markdown/plain-text structural heading handling and adversarial substantive colon requirements comprehensively.
- Candidate review runs in a fingerprint-checked copy (`<root>/work`), with base in a separate mounted copy (`<root>/base`). However, reviewer command records currently contain only command, exit code, and timeout. Candidate evidence attribution needs an explicit provenance binding so commands against the base cannot qualify as candidate evidence.
- Reviewer finding validation already runs against fresh candidate copies and treats exit 126/127, timeouts, and recognized probe/setup errors as unverified. Review-protocol handling already has one malformed-answer correction and bounded recheck. These need targeted evaluation against the smoke failure before modifying.
- F1/F2 regression changes are not yet implemented on this branch.

## Latest smoke run recovered

- Run: https://github.com/gchalono/Fusion/actions/runs/51424720342
- Base candidate SHA: `1a535a7077d822ded1e910647322163b26af81d1`; candidate commit: `33a35ded4d1a8bcd144bcbdcd58292833c88e2d8`.
- Outcome: `review_escalated`, three review rounds, 41 model calls, three passing controller test rounds. Prior F1 label and F2 workspace behavior appear resolved in this run.
- The exact candidate, generated patch and provenance notes are preserved in `evals/smoke-51424720342/` as **unapproved diagnostic evidence**.
- Review findings were distinct: (a) criteria 10 and 11 were left unassessed / lacked actionable findings; (b) README requirement REQ-008 was judged from multiline CSV command output, which says nothing about documentation; (c) numeric classification did not accept `1e2` even though scientific notation parses as a number. Header-only text output does omit numeric min/max/mean, but adds text-only distinct/most-frequent `None`; the original probe only checked absence of `min: None`, so its claim was overstated.
- Independent evaluator correction: the candidate's README examples are present, the module layering is readable, and the test suite covers several behavioral cases. The confirmed numeric defect is encoded into the candidate tests as expected behavior, so a passing run there is not valid evidence of specification correctness.
- Independent evaluation was recovered and run on the exact-base reconstruction: Claude 3's existing black-box evaluator scored **16/16**. Its sealed harness stayed under `/private/tmp`; the persisted report in the smoke evidence folder contains no hidden tests or expected solutions. A separate permitted task-spec probe establishes the `1e2` defect the harness does not cover.

## Remediation in progress

- Added exact candidate/base reviewer-probe provenance. Candidate evidence requires the tree fingerprint captured for the reviewed copy. Base-reference probes remain available for comparative review but cannot substantiate candidate approval.
- Added criterion-aware evidence gap detection and two targeted reviewer completion attempts. Existing valid assessments are preserved; omitted criteria and evidence gaps are not automatically sent to the coder as defects. Persistently incomplete review is escalated as `incomplete_assessment` after two attempts.
- Completion requires the reviewer to return a complete final matrix and explicit approve/revise verdict. The controller does not infer approval from filled-in criteria; it ignores attempted changes to prior assessments.
- An otherwise structured approval missing only criterion rows bypasses generic format repair and enters the same targeted completion path; other malformed/contradictory responses retain the existing format-correction flow.
- Claude 1's spec-only requirement-level browser implementation was recovered from `a7a9b4f22` and cherry-picked as `873aba64d`. It requires controller-verified observed browser state for spec-only frontend criteria; browser-only criteria are allowed through the separate worker-probe gate only when browser commands and observations are both present.
- Validation: new spec-only browser evidence/mapping tests **12/12 passed**; focused requirement/review/browser regressions **22/22 passed**; engine typecheck passed. The unfiltered browser file remains host-limited on macOS (path canonicalization and no verified Linux sandbox). Real-Chrome browser scenarios succeeded on Claude 1's base checkpoint in [run 51423130788](https://github.com/gchalono/Fusion/actions/runs/51423130788), but that CI predates the new requirement-level browser commit. A real-Chrome CI run of `873aba64d` is still pending.
- An unmet criterion with no actionable finding now becomes an unsubstantiated review escalation after the existing reviewer re-check, rather than a coder repair request.
- Requirement parsing tests now exercise the actual csvstats smoke specification plus Markdown headings, nested/mixed lists and substantive colon-ending requirements.
- Targeted test result before browser integration: requirement and review-assessment suites **22/22 passed**. Engine typecheck passed. A broader run including host sandbox integration tests produced unrelated macOS failures (`run ownership requires Linux flock`, unavailable OS sandbox behavior); these are environment constraints, not accepted product results.
- Integrated browser + convergence checkpoint is pushed at `262ce5d80` on `codex/fusion-live-remediation`; shared ledger update is comment `8007863854`. Browser evidence mappings preserve `browser` and `observed` fields through targeted assessment recovery, and valid browser-only requirement evidence is no longer incorrectly rejected for lacking worker probe IDs.
- Latest focused combined review/requirements suite passed **27 tests** (43 skipped by test-name filters); engine typecheck and `git diff --check` passed. Attempted to rerun locally in this session, but the checkout has no usable Vitest executable and Corepack cannot start its local service under current network sandboxing. Existing results are from the completed prior focused run, not a new validation claim.
- A fresh live-run request for an $8 cap and `m1-live` approval is pending in the shared ledger. No paid run has been dispatched. The separate practical direct-agent baseline dispatch is waiting for its own approval and does not authorize another Fusion smoke run.

## Next actions

1. Add actual smoke spec and adversarial deterministic inventory tests; correct parser normalization without dropping substantive colon-ending requirements.
2. Bind reviewer evidence records and finding validations to candidate tree/workspace provenance, identify base-reference probes, and classify infrastructure/setup/dependency failures as unverified while retaining comparative review.
3. Add orchestration regressions for malformed review convergence and review finding classifications where uncovered by existing tests.
4. Run targeted deterministic tests and relevant typecheck; checkpoint and push each coherent milestone.
5. Recover Claude 3 evaluation harness / pending dispatch and inspect retained artifacts for failed candidate `e6884e49` without chasing expired runners.
6. Request fresh spending authorization and `m1-live` approval before dispatching a new csvstats spec-only smoke. Do not merge into main.

## Reproduction / validation

- Requirement inventory tests: `pnpm --filter @fusion/engine exec vitest run src/autonomous-run/__tests__/requirement-trace.test.ts src/autonomous-run/__tests__/requirement-inventory-review.test.ts`
- Candidate evidence and findings tests (scope to be narrowed after changes): `pnpm --filter @fusion/engine exec vitest run src/autonomous-run/__tests__/findings.test.ts src/autonomous-run/__tests__/probes.test.ts src/autonomous-run/__tests__/review-findings.test.ts`
- Live smoke workflow: `.github/workflows/spec-only-smoke.yml` (requires fresh authorization; not rerun).

## Current blockers

- F1/F2 still need regression-complete remediation.
- No new spending authorization or `m1-live` approval has been requested/received.
- Independent scorer dispatch pending confirmation and sealed acceptance integrity review.

## Immediate smoke evaluation update — 2026-12-23

- Run `51424720342`, candidate Fusion SHA `1a535a7077d822ded1e910647322163b26af81d1`, was independently recovered from GitHub job logs. The candidate was reconstructed from exact test-app base `a8257eec7f306e452f62bc7308f5143e72ab4f46`; all seven patch blob prefixes match. Its logged generated commit was unpushed, so commit-object equality remains unverified.
- Candidate's own tests pass: `python3 -m unittest discover -v` => 12/12.
- Claude 3's existing black-box evaluator was recovered from DealSpec ref `claude/eval-sealed-practical-v1` (blob `81923ce7cd7f661fd00870685559ddecefba3cb6`) and scored the candidate **16/16**. It does not probe exponent-form numeric values. An additional task-spec probe shows `1e2` parsed as text despite parsing as float, a genuine uncovered defect.
- V2 numeric-boundary evaluator is separately persisted in DealSpec branch `claude/csvstats-evaluator-v2` @ `6444f43fda575e3bcced73ccac4ee09cfada3237` (blob `8341a1c25da7211252513a4a575b10ac3bd48b79`). It scores the unchanged candidate **19/20**, with exponent form the only failing added check. V1's 16/16 historical score is unchanged.
- The review's header-only and README findings are contradicted or misattributed by the evidence. Criteria 10/11 remained unassessed without structured findings; their unmet labels are unsupported. The numeric finding asserted the opposite of the implementation defect found independently. The refusal was defensible on the uncovered defect, while the review's recorded causal account was inaccurate.
- Actionable evidence correction and subsequent exact-score correction were sent to the implementation Codex and posted to shared DealSpec issue #23 as comments `8007441644` and `8007597070`; practical baseline status was posted as `8007671471`.
- Sealed next-candidate review cases are kept in `/private/tmp/fusion-review-acceptance-20261223.md`, outside the implementation workspace.
- No new model dispatch or paid run was initiated here; existing approved run 51424430265 is complete. All seven direct task runs exited zero with recorded usage, but five result-branch pushes (H-BUG, H-PAR, S-FEAT, T-DISC, T-RECOV) were rejected because their commits touch `.github/workflows/` and the workflow token lacks permission to push workflow-file changes. Only F-FULL and F-DEP candidate branches persisted. Existing logs/artifacts do not contain the five missing patches, so they require an authorized replacement run. F-FULL/F-DEP were reconstructed from exact bases and remote changed-file blobs; candidate tests now independently pass **32/32** and **30/30**. PyPI provisioning works on CPython 3.13.3 with certificate verification enabled using `SSL_CERT_FILE=/etc/ssl/cert.pem` and pip `--cert /etc/ssl/cert.pem`. Reference checks passed: Humanize H-BUG base 732/866 with 134 expected skips; H-PAR base 724/836 with 112 skips; Tablib T-DISC 182/182 and T-RECOV 179/179. The shared pinned test-tool lock is `evals/practical-v1/python313-eval-deps.lock`. Reference tests verify dependency availability, while identical provisioning across both runner arms is still to be integrated. Timings: 19/19/118/94/32/25/46 seconds; reported cost estimates sum to $0.3977 (diagnostic only), and no task hit its $2 cap. The implementation Codex was notified; no token permission expansion or retry was attempted. Existing keyless preflight `51423582347` reached the expected placeholder-key 401 but its archived summary says `verdict: error` because it counted one reservation settlement ($0.1660565625) as cost. The corrected verifier in `wip/practical-v1-harness` now treats this exact auth-only, one-call settlement as preflight pass; a local sanitized-state check returned pass and marked the amount as rejected-request settlement. This does not rewrite the published artifact or establish actual spend.
- Review-recovery evaluation at PR #131 head `9c5592ebb2510e2f0ab1bae602023e31dc963d80`: helper tests 5/5 and pure finding assessment 3/3. Broader probes/findings tests were 56/64 on macOS. Hosted Linux run [51434761026](https://github.com/gchalono/Fusion/actions/runs/51434761026) completed with scripted offline E2E **47 failed / 20 passed**, interrupted-run recovery **12 failed / 1 passed**, autonomous-run unit suite **63 failed / 1,004 passed / 1 skipped**, and focused provider-errors + probes **117/117 passed**. Logs identified a genuine candidate bug: `completeReviewAssessments` issued a completion turn even with no missing criteria, exhausting scripted reviewer responses. Fix commit `a09b5e39680885aeb10f8081bf1df5a1e2c809b4` statically removes that unnecessary turn and adds a regression test. Hosted fix run [51439534319](https://github.com/gchalono/Fusion/actions/runs/51439534319) completed failure with full sandbox unit results **62 failed / 1,006 passed / 1 skipped**; review finding/recovery and delivery/resume fixtures still failed. The implementation agent was sent exact failures. Follow-up commit [691731aac0cf450bc792d60e8ce6dba96d914e38](https://github.com/gchalono/Fusion/commit/691731aac0cf450bc792d60e8ce6dba96d914e38) updates deterministic reviewer fixtures and hosted validation is pending. The candidate remains unaccepted; no sealed acceptance outcome is claimed. No engine changes were made by this evaluation. Ledger issue #23 update comment: `8009801462`.

### 2026-12-23 13:50 PT checkpoint — reviewer fixture completeness

- Hosted run [51439534319](https://github.com/gchalono/Fusion/actions/runs/51439534319) completed failure on exact commit `a09b5e39680885aeb10f8081bf1df5a1e2c809b4`: offline E2E **16 failed / 51 passed / 67 total**. Failure logs show the no-gap extra reviewer turn is addressed; remaining review escalations and fake-server exhaustion mostly come from deterministic reviewer scripts omitting the newly-required planner criterion. Other failures are stale assertions: planner requirement mapping excludes operator-owned `S-001`, and capacity correctly counts 400 substantive requirements rather than 401.
- Commit `691731aac0cf450bc792d60e8ce6dba96d914e38` updates reviewer fixture responses to assess all five calculator-plan criteria and aligns requirement mapping/capacity assertions. Engine TypeScript check and `git diff --check` passed. No local E2E pass is claimed because Linux `flock` and OS sandbox integration are unavailable on this Mac.
- Commit pushed to `gchalono/codex/fusion-live-remediation` and `claude/fusion-integration-v2`. Hosted credential-free CI [51443678504](https://github.com/gchalono/Fusion/actions/runs/51443678504) is running on this exact SHA. Independent evaluation and runtime reliability work remain separate and pending; no live model run has been dispatched.
