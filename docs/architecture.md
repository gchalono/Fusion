# Architecture

This page describes the implemented `fn run` path at the commit in [SOURCE_MANIFEST.json](../SOURCE_MANIFEST.json). Fusion's long-lived dashboard and task orchestrator are inherited upstream infrastructure. Artifex does not use them, and this page does not describe them. Module paths are relative to `packages/engine/src/autonomous-run/`.

## Components

```mermaid
flowchart LR
    subgraph Controller["Deterministic controller (pipeline.ts)"]
      direction TB
      SC[source-scope / scope-policy<br/>exact base, permitted edits]
      PL[plan gate + requirement inventory]
      VE[verification + differential]
      FV[finding validation<br/>findings.ts]
      DS[disputes + spec-check<br/>disputes.ts, spec-fidelity.ts]
      VD[verdict assembly + approval fingerprint]
      ST[run-status.ts<br/>verified / unverified / failure]
      DL[delivery clone, credential scan, push, PR<br/>publication-credentials.ts, github.ts]
    end
    subgraph Models["Model roles (agents.ts, prompts.ts)"]
      P[Planner]
      C[Coder]
      R[Reviewer<br/>fresh session per round]
      A[Adjudicator<br/>no tools]
    end
    subgraph Bounds
      B[budget.ts + spending-policy.ts<br/>reserve-then-settle]
      X[sandbox.ts, worker-limits.ts<br/>bwrap/unshare + cgroups]
      N[child-network.ts<br/>credential-free children]
    end
    W[wire-provider.ts<br/>OpenAI transport] --- P & C & R & A
    B -.guards.- W
    C -->|single sandboxed shell tool| X
    VE --> X
    FV --> X
    CP[(checkpoint-store, candidate-store,<br/>run-lease: state.json, events.jsonl)] --- Controller
```

## The controller's decisions

| Decision | Made by | Where |
| --- | --- | --- |
| Which files may change, which base | Operator scope, enforced by the controller | `source-scope.ts`, `scope-policy.ts` |
| Whether a plan is acceptable | Controller gate, up to 2 planner corrections | `pipeline.ts`, `plan-quality.ts` |
| Whether the code passes | Controller runs the verify command in the sandbox | `pipeline.ts` (`verifyOnce`) |
| Whether a reviewer finding is real | Controller re-runs it in a fresh sandboxed copy: exit ≠ 0 confirmed, exit 0 not reproduced, timeout counts as unverified (fail closed) | `findings.ts` |
| Whether a finding is backed by the spec | The finding must quote the task verbatim. If it does not, the controller opens a dispute and the adjudicator rules. A ruling without a verbatim basis is "unresolved" | `disputes.ts`, `pipeline.ts` |
| Whether the review approves | Controller assembles the verdict. "Approve" counts only if every criterion was assessed and met, with no blocking finding and no open dispute | `prompts.ts` (`parseReview`), `pipeline.ts` (`recordApproval`) |
| When to stop | Repair limit (default 6), review rounds (default 2, plus up to 2 grace rounds while progress is measurable), stagnation detection, time and spending limits | `pipeline.ts`, `stagnation.ts` |
| What may be published | Run status and the delivery-eligibility whitelist | `run-status.ts` |

Models produce plans, code, assessments and rulings. They never decide approval or publication on their own.

## Run outcomes

| Outcome | When | Delivery | CLI exit |
| --- | --- | --- | --- |
| `verified_delivery` | The controller recorded approval, and the last verification (if any) passed | Normal PR | 0 |
| `unverified_delivery` | Candidate-quality result without approval: review incomplete, disputed or rejecting, repair stalled, limits reached, or tests still failing after the repair budget | Draft PR listing outstanding items, never merged | 4 |
| `not_delivered` | Delivery not requested, withheld or `--verified-only` | None | 1 |
| `execution_failure` | Infrastructure, containment, credential-scan or integrity failure, or an interrupted run kept for `--resume` | None | 1 |

A pending operator trade-off decision exits with code 3, and `--resume --decision` continues the run. The `status` block in `state.json` records `execution`, `verification`, `review` and `delivery` separately. **`verified_delivery` means the run's own review and verification passed. It is not independent correctness.** If no verify command was found (verification `not_run`) or `--no-review` was used (review `skipped`), the run can still be labelled verified. Those records should be read as unverified.

## Persistence and recovery

- **Checkpoints.** `state.json` is replaced atomically and events are appended to `events.jsonl`. The candidate patch is persisted after every step and every 2 s.
- **Locking.** An exclusive lease prevents two processes driving one run.
- **Interruptions.** Ctrl-C or SIGTERM writes a final checkpoint.
- **What `--resume` continues:** crashes, time-outs, budget exhaustion (a raised cap must be re-authorized) and recoverable failures.
- **What `--resume` refuses:** succeeded, blocked, policy-refused and terminally failed runs.
- **Binding.** A resume stays bound to its base commit and scope digest.

## Optional features

| Feature | Default |
| --- | --- |
| Repository map (Aider-derived ranking) | On (`--no-repo-map`) |
| Planner-authored Python differential check | On when the planner supplies one (`--no-differential`) |
| Browser review for planner-declared frontends | On when applicable (`--no-browser-review`). **Experimental** |
| Task graph, staged tasks, replans | Off |
| Parallel coder waves | Off. **Experimental** |
| Reasoning escalation for the coder (`--thinking auto`) | Off |

## Providers

The controller transport speaks to the OpenAI chat-completions endpoint only, plus an offline replay transport used for recorded runs. Every model ID is authorized exactly, and a response from a different model ID is refused. Planner and coder share one model. The reviewer (and adjudicator) may use a second model only if it has its own explicit price schedule.
