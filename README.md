# Artifex

**An experimental, controller-driven autonomous coding pipeline that prefers an honest "not verified" to an unsupported approval.**

Artifex takes a repository, a written task and an explicit spending limit. It plans, implements, tests and reviews a change, then delivers it to GitHub with an accurate verification label: a **verified** pull request when its own review approved and verification passed, an explicitly **unverified draft** when it did not, and **nothing** when execution, containment or a credential check failed.

[Architecture](docs/architecture.md) · [Evaluation report](docs/evaluation.md) · [Quickstart](docs/quickstart.md) · [Source & provenance](PROVENANCE.md) · [Security model](SECURITY.md)

> **Research preview.** This repository is a curated source snapshot of one exact engine commit (see [SOURCE_MANIFEST.json](SOURCE_MANIFEST.json)), not an independently installable package. The full runnable workspace is the [Fusion development repository](https://github.com/gchalono/Fusion) at that commit. No production-readiness, correctness or reliability guarantee is made.

## Why not a single coding agent?

A single agent writes the code, decides whether it works and reports success. Artifex separates those jobs and puts deterministic code between the models:

- **Separate roles.** A planner, a coder and a fresh reviewer session each round. An adjudicator with no tools rules on disputed findings.
- **A deterministic controller decides.** The controller, not a model, runs the tests, reproduces the reviewer's findings, checks them against the task text, assembles the verdict, enforces limits and decides what may be published.
- **Abstention is a first-class outcome.** When review is incomplete or disputed, the run still delivers its work, but only as a draft PR that lists everything left open.

## How a run works

```mermaid
flowchart TD
    T[Task + repository + source scope + spend limit] --> I[Controller: clone exact base, check scope, rank context]
    I --> P[Planner: steps, acceptance criteria, verify command]
    P --> C[Coder: implement in sandbox]
    C --> V{Controller: run tests<br/>+ optional differential}
    V -->|fail, repair budget left| C
    V -->|pass| R[Fresh reviewer: assess each criterion, report findings]
    R --> F{Controller: reproduce findings<br/>check against task text}
    F -->|confirmed + quotes the task text| C
    F -->|reproducible but no spec basis| A[Adjudicator: uphold / dismiss / unresolved]
    A -->|uphold| C
    F -->|all criteria met, no blocking findings| D[Verified PR]
    R -->|incomplete, disputed, stalled, limits| U[Unverified draft PR + outstanding items]
    I -.->|infra, containment, credential or integrity failure| N[Nothing published]
    B[[Spending guard: reserve before every model call]] -.-> P
    B -.-> C
    B -.-> R
```

1. **Plan.** The controller builds a requirement inventory from the task. The planner turns it into steps, numbered acceptance criteria and a verify command. A plan gate allows up to 2 corrections.
2. **Implement and verify.** The coder works through a single sandboxed shell tool. After each turn the controller checks the change against the authorized source scope, runs the verify command in the OS sandbox and, if one is configured, a Python differential check. Failures feed a bounded repair loop.
3. **Review.** A new reviewer session each round assesses every acceptance criterion and reports findings.
   - The controller re-runs each finding marked reproducible in a fresh sandboxed copy.
   - A confirmed finding whose expectation quotes no task text is not sent straight to the coder. The adjudicator first checks it against the verbatim specification.
   - The coder may dispute a finding, but only by quoting the task.
4. **Decide.** The controller treats a reviewer's "approve" as approval only when every criterion was assessed and met, no blocking finding remains, no dispute is open and the reviewed fingerprint matches the candidate. The controller can turn an approval into a rejection. It never turns a rejection into an approval.
5. **Deliver.** The controller builds the commit in its own clone from the approved patch, re-checks scope, scans everything about to be published for credentials, pushes (never force) and opens the PR. An unverified PR is always a draft and is never merged.

## Bounds

- **Spending.** A paid run requires an explicit ceiling and explicit per-million-token prices for every model it uses. Before every model call, the controller reserves its worst-case cost. A call that returns no usage data is charged at its full reservation. Hitting the ceiling stops the run. These are engine-side reservations at prices the operator supplies, not a provider billing cap.
- **Credentials.** Model and GitHub credentials stay with the controller. Child processes run with credential-named variables blanked, a scratch home directory and a provider-blocking egress proxy. Before every push and every PR, the outgoing commits, messages, identities and PR text are scanned for configured secret values and common token formats. A hit stops publication.
- **Execution.**
  - Commands run in a Linux OS sandbox (bubblewrap or unshare) with only loopback networking, under cgroup memory, PID and CPU limits.
  - Turns, tool calls, commands and the whole run have time limits.
  - The run refuses to start if the sandbox or the cgroup delegation fails its self-test.

## What has been independently evaluated

See the [evaluation report](docs/evaluation.md). In summary:

- **Hosted CI.** Every frozen engine commit is qualified with deterministic, credential-free tests. They use scripted models and say nothing about model intelligence.
- **Independent acceptance.** An evaluator who did not build the engine runs held-out behavioural checks that the engine cannot see.
- **Latest scored live run: autonomous unverified delivery.** A greenfield CLI built from a written spec, on the previous engine version:
  - 19 of 20 held-out checks passed;
  - $0.29 inference cost, about 3.6 minutes of engine time, no human coding intervention;
  - approval correctly withheld and delivered as a draft;
  - but the review missed the real defect, and the only corrective change was misdirected.
- **Final demonstrations** on the current engine are listed in the report as they are scored.

## Known limitations

- **Approval is only as reliable as the reviewer model.** In a regression control, a reviewer that quoted a requirement verbatim but misread it had its finding applied and then approved the result. The run was delivered as verified although an independent check failed it. The controller checks that findings are reproducible and grounded in quoted text; it cannot check that the quoted text was read correctly.
- **Review is fallible.** It has missed genuine defects and has raised findings that contradicted the spec. Autonomous repair has not yet been reliably demonstrated.
- **A "verified" label means the run's own checks passed, not independent correctness.** It also depends on configuration:
  - if no verify command exists or can be detected, an approved run can be delivered as verified without the controller running any tests;
  - `--no-review` skips the reviewer.
  - In both cases the run record shows verification `not_run` or review `skipped`. Treat such runs as unverified.
- **Narrow support.**
  - **Providers and models:** OpenAI only, one model for planner and coder, optionally a separately priced reviewer model.
  - **Host:** Linux with a working bubblewrap or unshare sandbox and delegated cgroup limits.
  - **Proven targets:** small Python repositories.
  - **Browser review:** experimental.
- **Small evidence base.** A handful of live assignments on one model family does not establish general autonomous coding competence.

## Origin and license

Project direction: Gillan Chalono. Implementation and evaluation were assisted by AI coding agents (Codex and Claude Code), with a separate agent serving as an independent evaluator.

Artifex is the `fn run` autonomous-run layer of a fork of [Runfusion/Fusion](https://github.com/Runfusion/Fusion) (MIT, © 2026 Runfusion). It reuses Fusion's workspace, CLI and packaging. Fusion's agent integration is built on the Pi coding-agent packages (`@earendil-works/pi-coding-agent`, `pi-ai`). The `fn run` path runs its own controller-owned agent loop and OpenAI transport, and uses Pi only for shared type definitions. The repository map is adapted from [Aider](https://github.com/Aider-AI/aider) (Apache-2.0), and the operator-decision pause follows LangGraph's interrupt/resume pattern.

See [PROVENANCE.md](PROVENANCE.md), [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Artifex is not affiliated with or endorsed by these projects.
