# Fusion architecture upgrade — first implementation increment

Base implementation: `7c4d3a7a9a9bf6832ecf684d26cb44fcdaadc630` (the GPT-6 Luna fifty-task branch).
This is a source-only, opt-in experiment. It does not edit the native scheduler,
change production defaults, start agents, authorize inference, or modify any
historical signed launcher or evidence.

## Previously completed live benchmark

| Metric | GPT-4.1 mini v2 | GPT-6 Luna |
| --- | ---: | ---: |
| Accepted tasks | 48/50 | 50/50 |
| Independent acceptance credit | 576/600 | 600/600 |
| First attempts accepted | 47 | 50 |
| Requests | 53 | 50 |
| Repair requests | 3 | 0 |
| Input tokens (provider-reported) | 34,722 | 36,959 |
| Output tokens (provider-reported) | 5,039 | 5,161 |
| Aggregate request latency (ms) | 125,584 | 89,049 |
| Estimated uncached inference cost (USD) | 0.0219512 | 0.0062764 |
| Internal run reservation (USD) | 1.394801 | 0.369950 |

Luna: 50 usage records, zero cached input tokens and zero repair requests;
600 independent cases passed. Estimated cost uses USD 0.10/M input and USD
0.50/M output; mini uses USD 0.40/M and USD 1.60/M, respectively. These are
provider-reported usage estimates, not billed amounts. Cumulative internal
reservation is USD 2.337641 against a USD 2.38 one-run-approved ceiling. This
approval was consumed; no new paid run is authorized. The fifty task definitions
were unchanged, but Luna cases used fresh seeds, not necessarily disjoint or
identical cases. This is a synthetic benchmark, not a real-repository leaderboard.

The source base was independently compared with GitHub and git ls-remote.
Historical recovery preflight reported ARTIFACT_VERIFICATION_FAILED (changed
hashes on nine controlled-coding/collector artifacts); Phase 2M remains missing.
Do not classify this work as complete recovery or modify the old manifest to
silence the failure. No raw receipts, private seeds or case vectors are included.

## Implemented

- **Repository context:** Python AST symbols, import dependency graph, weighted
  lexical and relationship ranking, digest-keyed incremental refresh; source is
  restricted to an existing snapshot. Required editable files and public tests
  are included whole or the request is refused. Byte budgets are exact
  serialized UTF-8 measurements, not claims of tokenizer accuracy.
- **Surgical edits:** exact unique match bound to the current file digest,
  atomic batch validation, source scope, syntax and byte bounds; stale or
  ambiguous edits fail without mutating the input candidate.
- **Controller:** independent protected-case verification after local tests;
  bounded rounds, feedback from the immutable public test catalog, distinct
  incomplete/rejected/review-required states, append-only checkpoint patches
  and integrity-checked offline recovery. Checkpoints remain unverified.
- **Requirements:** immutable requirement identifiers, transitive version hashes
  over description, criteria and dependencies, candidate-bound acceptance
  evidence and approved-verifier checks. The multi-file controller uses a
  behavior requirement with an independent-case criterion. A future native
  planner can supply richer requirements. The verifier must be trusted;
  a caller with arbitrary access to the verifier data can fabricate records.
- **Native integration seam:** workflow_verifier.py exposes a nonzero-on-failure
  CLI for the supported synthetic catalog (execute it from a trusted checkout,
  outside the candidate). It does not register or enable a native workflow
  or accept arbitrary project tests.
- **Paired benchmark:** four original repository tasks involving policy and
  aggregation modules. Identical frozen baselines and 12 distinct private
  cases per task per arm; each arm has the same request, context-byte, edit and
  time bounds. Standalone = full-context replacements with public feedback;
  Fusion = ranked context, surgical edits, same feedback plus private
  checkpoints. Both use identical independent scoring. This is an ablation
  of execution techniques, not a production baseline for the external model.

## Run

From `evals/repository-agent`:

```sh
python -B -m unittest -v test_architecture_upgrade
python -B multifile_benchmark.py --output /tmp/fusion-multifile-NEW
```

The first command runs authored-only controls (including host subprocesses
whose source is exactly allowlisted). The second uses the existing Bubblewrap
and seccomp isolation and fails closed if unavailable. It makes no paid model
calls. Output must be a new private directory outside the source checkout.
For an isolated verifier invocation, supply a trusted private seed-file and the
candidate patch. The verifier exits 0 only on independent acceptance, 1 on
rejection, and 2 on incomplete input/infrastructure.

```sh
python -B workflow_verifier.py --task order-rollup --patch /private/candidate.patch --seed-file /private/seed.txt
```

## Roadmap status

| Phase | Status / remaining work |
| --- | --- |
| 1 Reliable coding | Experimental surgical repair, bounded feedback, checkpoint recovery, independent gate. Gate still needs wiring to native execution. |
| 2 Repository intelligence | Experimental original Python-only AST + lexical/import context. Extend to TypeScript, other languages; compare against keyword-only search in larger repositories. |
| 3 Specification-driven | Versioned evidence prototype. Integrate task specs and native graph review; add criterion-level acceptance mappings. |
| 4 Interchangeable runtimes | Scripted runtime seam only. Use existing runtime plugin system for Pi/Claude and optional OpenHands; no live integration or dependency added. |
| 5 Adaptive resources | Fixed bounded repair and measured telemetry. Complexity-based allocation, gateway reservations and model escalation remain to be implemented. |
| 6 Parallel development | Preserve native scheduler/worktree ownership; validate real concurrent application slices and integration. |
| 7 Browser verification | Reuse existing native browser workflow gates/Playwright; add protected user-journey scenarios and evidence. |
| 8 Persistent learning | Evidence and checkpoint records available; implement reviewed project memory retrieval/invalidation through existing storage. |

## Open-source strategy

Original source was authored here, using Aider's public repository mapping and
search/replace concepts, LangGraph's checkpointing principles, and specification
traceability patterns from the architecture review. No third-party source code
was copied or dependency installed. Before adding any dependency, pin and review
its exact release/commit and license and establish reproducible offline tests.

Prefer the existing runtime plugin seam for OpenHands SDK
(https://github.com/OpenHands/software-agent-sdk), the existing Claude CLI
adapter for Claude Code, and native workflow graphs over replacing them with
LangGraph (https://github.com/langchain-ai/langgraph). Evaluate Aider's
Apache-2.0 code (https://github.com/Aider-AI/aider) if the original lightweight
implementation proves insufficient; preserve applicable license/notice. Do not
copy proprietary implementation or interfaces from the other reference
products. No production settings, external API integration or merge is approved
by this increment.

## Authored-only local control results

11 new unit/control tests passed. Both arms accepted all four paired tasks
(48/48 independent values each, eight scripted requests each). On these tiny
fixtures, context-plus-map request bytes were 33,245 versus 24,421 for the
standalone full-context arm, and edit response bytes were 2,755 versus 1,952.
The extra metadata and digest guards increased payload size here; no cost or
performance improvement has been established. Larger, more realistic fixtures
and a separately authorized model run are needed. The local host's namespace
probe was denied, so these results are authored-only subprocess controls,
not verification of the live sandbox's execution boundary.

## Fresh Codespaces validation

Implementation: `8c716ea0819160d3d2c60a6383f66f260aff0438`. GitHub tip matched git ls-remote; recovered into `/workspaces/Fusion-architecture-upgrade`. Secret scan passed (9 introduced blobs, no findings).

- 19/19 offline unit/control tests passed (11 new plus 8 Luna regression tests).
- Real existing Bubblewrap/seccomp benchmark workers: 4/4 accepted in each arm, 48/48 independent cases per arm, 8 scripted requests per arm, zero paid requests. Same case manifests across arms; fresh seed. Request and edit byte totals matched the authored-only control totals above.
- Standalone workflow_verifier CLI on the repaired order-rollup candidate passed 12/12 independently generated cases using a fresh private seed.
- No native workflow, production config, provider budget, or historical evidence was changed. Full historical artifact recovery remains incomplete.

## Second increment: adaptive, parallel, memory and browser seams

- **Adaptive execution:** `adaptive_policy.py` chooses full context when it
  fits within 75% of the bundle limit; otherwise ranked retrieval. It uses
  full-file replacement for <=1,024 editable bytes, surgical edits otherwise.
  These are explicit heuristics, not model-routing or token-cost estimates.
- **Parallel integration:** `parallel_candidate.py` combines disjoint worker
  candidates bound to the same base fingerprint. Overlapping ownership,
  unauthorized files and stale bases are refused; the combined patch remains
  unverified until the same independent verifier accepts it. This does not
  launch workers; reuse the native scheduler.
- **Memory:** `project_observations.py` records content-addressed, private
  measurements only when trusted independent verification has accepted the
  candidate. Retrieval requires exact baseline and specification fingerprints.
  This is an observation store, not automatic knowledge retrieval or an
  authority to approve changes.
- **Browser journeys:** `browser_journey.mjs` validates bounded loopback-only
  form, button, navigation and visible-text checks; reports counts of console,
  page and HTTP errors; supports a trusted screenshot callback. It refuses
  redirects and external origins in its browser-level routing and blocks
  WebSockets. It is not an OS-level sandbox. Only use trusted local fixtures
  until real workspace isolation has been established.
- **Native bridge:** Fusion's existing graph supports optional-group script
  steps from project settings and pre-merge gating (see docs/workflow-steps.md
  at the base). Configure the independent verifier from a separate operator
  controlled checkout, with read-only protected acceptance inputs, not from
  candidate-written scripts. Keep native Code Review and Browser Verification
  gates intact. Do not use Fast Mode for tasks requiring pre-merge verification:
  native Fast Mode bypasses pre-merge optional groups. Installation and native
  task execution have not been performed.

Run the incremental controls:

```sh
python -B -m unittest -v test_architecture_upgrade test_adaptive_policy test_parallel_observations
python -B multifile_benchmark.py --adaptive --output /tmp/fusion-adaptive-NEW
node --test test_browser_journey.mjs
```

17/17 Python local authored-only tests passed. Paired authored-only controls
with the adaptive arm (four tasks each; same private inputs across all three):

| Metric | Standalone | Always-mapped Fusion | Adaptive |
| --- | ---: | ---: | ---: |
| Tasks accepted | 4/4 | 4/4 | 4/4 |
| Independent credit | 48/48 | 48/48 | 48/48 |
| Scripted requests | 8 | 8 | 8 |
| Serialized request bytes | 24,421 | 33,245 | 24,645 |
| Serialized response bytes | 1,952 | 2,755 | 1,952 |

Adaptive reduced request bytes by approximately 26% versus the always-mapped
arm, nearly matching standalone payload size. This demonstrates a routing
heuristic, not actual inference cost or model performance. Large-snapshot
controls prove optional context can be omitted within the byte limit while
required editable files and public tests are retained. All paid calls: zero.

Local Node tests: 2 passed, 1 skipped (no installed Chromium). An explicit
launch targeting /usr/bin/chromium failed because the wrapper's browser
executable was missing; this is not a successful real browser journey. The
two passing tests cover scenario validation and mocked redirect/subresource
blocking. Install nothing automatically. Reuse native Playwright/agent-browser
when a supported browser installation is available.

Remaining: native runtime wiring (Pi, existing Claude, optional pinned
OpenHands), native workflow integration for arbitrary project requirements,
model-aware budget reservations/escalation, real concurrent native tasks,
actual application browser tests and project-wide learning integration.
Neither the earlier nor this incremental branch enables paid inference or
automatic merge.

## Second increment — fresh Codespaces validation

Implementation: `53a00f5158cebaa4a4fa13da2eafbd833ae94d26`. Recovered into `/workspaces/Fusion-architecture-adaptive` on a separate validation branch. GitHub and git ls-remote matched. Secret scan passed across all twenty introduced blob versions.

- Python: 25/25 passed (17 new controls and 8 Luna regressions).
- Actual existing Bubblewrap/seccomp workers, fresh paired seed: 4/4 tasks, 48/48 independent checks, and 8 scripted requests per arm across standalone, always-mapped and adaptive arms (144/144 checks total). Byte totals matched the earlier local controls.
- Node: two browser controls passed; one real loopback journey skipped because Playwright core was not installed in the Codespace. Actual browser integration remains unvalidated.
- Paid inference: zero. Source worktree clean after tests. No historical artifacts or native workflow settings altered.
