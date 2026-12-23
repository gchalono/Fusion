# Independent evaluation checkpoint — 2026-12-23

## Smoke candidate

- Fusion workflow: [run 51424720342](https://github.com/gchalono/Fusion/actions/runs/51424720342), engine SHA `1a535a7077d822ded1e910647322163b26af81d1`.
- Reconstructed from exact `gchalono/test-app` base `a8257eec7f306e452f62bc7308f5143e72ab4f46`; all seven patch blob prefixes matched. Original generated commit `33a35ded4d1a8bcd144bcbdcd58292833c88e2d8` was unpushed; commit-object match remains unverified.
- Original Claude-3 checker (DealSpec blob `81923ce7cd7f661fd00870685559ddecefba3cb6`) scored **16/16**; candidate's own tests passed **12/12**.
- V2 checker is separately persisted in [DealSpec branch](https://github.com/gchalono/DealSpec/tree/claude/csvstats-evaluator-v2), commit `6444f43fda575e3bcced73ccac4ee09cfada3237`. Same app scores **19/20**. Its only failure is exponent-form numeric classification (`1e2` parsed as text despite parsing as float). V1 history is unchanged.
- Review causality: criteria 10/11 lacked supported findings; README rejection used unrelated multiline output; header-only claim contradicted its probe. The final numeric review finding asserted the opposite of the uncovered defect. Refusal is functionally defensible on the defect, but the review evidence was materially inaccurate.

## Engine review recovery

- Candidate branch head evaluated: `9c5592ebb2510e2f0ab1bae602023e31dc963d80` (PR #131, implementation through `262ce5d80`).
- Helper checks: review assessment **5/5**; pure finding assessment **3/3**.
- Broader local findings/probes run: **56 passed, 8 unverified/environment-limited**. This macOS host has no OS sandbox and the pipeline lease tests require Linux `flock`; this is not evidence of a Linux behavior regression.
- Static control-flow supports separating incomplete assessments and irrelevant evidence from candidate-bound defects. End-to-end recovery and correction without operator intervention remain **unverified**: no PR workflow runs were associated with the candidate at last check.

## Direct practical baseline

- Existing authorized workflow `51424430265`; gate passed and its live job is in progress after `m1-live` approval. No new dispatch was made.
- Keep its seven direct tasks matched to the manifest's exact task specs, starting commits, GPT-5.4-mini snapshot, reasoning setting, token limits, and evaluator. Score only after per-task records publish.
- Compare functional acceptance, delivery, recovery, repair cycles, wall time, and operator intervention; report cost as a secondary diagnostic.

The detailed local report is in the Fusion evaluation workspace. Sealed next-candidate acceptance expectations remain private and are not included here.


## Hosted update — 2026-12-23

- Fusion review candidate hosted run [51434761026](https://github.com/gchalono/Fusion/actions/runs/51434761026): typecheck/build, unit fault injection, and OS sandbox provisioning passed; offline sandbox E2E is running, with interrupted-run recovery, provider failure classification, and full-suite checks pending. End-to-end acceptance remains unverified. The local eight macOS-limited failures cannot yet be classified as stale fixtures or Linux blockers.
- Direct-agent practical baseline [51424430265](https://github.com/gchalono/Fusion/actions/runs/51424430265): gate, checkout, build, and sandbox provisioning passed; its approved `Run arms` step is in progress. No independent task score is ready and no additional dispatch was started.
- Shared DealSpec ledger issue #23 was updated in comment `8008572018`.


## Linux E2E failure update — 2026-12-23

Hosted run [51434761026](https://github.com/gchalono/Fusion/actions/runs/51434761026) passed build/typecheck, unit fault injection, and OS sandbox provisioning. Its offline sandbox E2E step then failed; interrupted-run recovery is in progress. The job-log endpoint currently returns 404 `BlobNotFound`, so the cause is unclassified. Treat this as a concrete Linux E2E blocker, not yet a causal finding or acceptance result. Implementation Codex was notified. Shared ledger issue #23 comment `8008639088` records this status.


## Direct baseline delivery checkpoint — 2026-12-23

Approved workflow [51424430265](https://github.com/gchalono/Fusion/actions/runs/51424430265) completed all seven direct task runs with exit 0 and recorded model use. Five candidate branch pushes were rejected because commits touched `.github/workflows/` and the token lacked workflow-file write permission: H-BUG, H-PAR, S-FEAT, T-DISC, T-RECOV. Their records preserve elapsed time, usage summaries, sanitized event types, and final self-reports, but not candidate patches; independent functional scoring is blocked for those five. F-FULL and F-DEP branches persisted, but local pytest/Flask dependencies are absent. Per-task seconds: 19, 19, 118, 94, 32, 25, 46 (353 summed); telemetry estimates total $0.3977, diagnostic only; no task hit its $2 ceiling. No retry or permission expansion was attempted. Ledger comment #23 `8008854827` records the issue.


### Retained direct candidates and test environment

F-FULL and F-DEP were reconstructed from the exact Flask tutorial subtree base and the remote branch changed-file blobs. Their hidden acceptance scores are still unavailable. An isolated Python venv install was attempted for test execution, but pytest/Flask were absent and pip failed TLS certificate verification against PyPI while resolving `flit_core`; no test pass/fail is claimed. The other five patches remain unpersisted and cannot be reconstructed from sanitized run records. Direct-arm self-reports are not independent scores.


## Review recovery cause — hosted run 51434761026

Full Linux logs are available. Candidate `9c5592ebb2510e2f0ab1bae602023e31dc963d80` produced offline scripted E2E 47 failed / 20 passed, recovery E2E 12 failed / 1 passed, and autonomous-run unit 63 failed / 1,004 passed / 1 skipped; focused provider-errors + probes passed 117/117. A concrete defect explains extra reviewer calls and many queue-exhaustion failures: completion ran even when the initial assessment had no missing criteria. The implementation Codex reports a targeted fix, pending exact-commit and focused/hosted verification. Acceptance remains open. Ledger comment #23 `8009037853`.


### Candidate fix checkpoint

Exact pushed fix: `a09b5e39680885aeb10f8081bf1df5a1e2c809b4`. Static diff review confirms it skips targeted completion when the initial reviewer assessment has no missing criteria and adds a focused one-turn regression test. No workflow run was attached when checked; independent focused validation is pending. The prior candidate remains a confirmed failure pending this fix's validation. Ledger comment #23 `8009091417`.


### Fix validation in progress

Run [51439534319](https://github.com/gchalono/Fusion/actions/runs/51439534319) is validating exact commit `a09b5e39680885aeb10f8081bf1df5a1e2c809b4`. Typecheck/build, unit fault injection, and sandbox setup passed; offline E2E is running. No acceptance verdict yet. Ledger comment #23 `8009144404`.
