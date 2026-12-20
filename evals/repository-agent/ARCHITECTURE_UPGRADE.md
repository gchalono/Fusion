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
