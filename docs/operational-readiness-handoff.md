# Fusion — Post-release operational readiness (draft)

**Status:** source-level remediation candidate; not production-ready and not authorized for merge to release. Integrates small isolated draft PRs #51–#56 on top of draft DX PR #50. The active release successor and Claude 1's independent acceptance controls are untouched. No model calls, paid infrastructure or protected challenges were used.

## Exact lifecycle and failure boundaries

1. **Install / configuration:** `fn run` resolves installed CLI/engine provenance and pinned toolchain. `--config` (PR #48) expands into the existing parser and spending/scope gates; CLI `--resume` must never inherit authorization to spend. Operational preflight rejects secret-bearing Git HTTPS URLs, URL fragments, and insufficient run volume headroom (512 MiB minimum). This is only a floor; it cannot guarantee sufficient disk for an arbitrary build.
2. **Credentials / repository selection:** `normalizeRepoSpec` permits explicit local path, SSH identity and GitHub owner/repo and refuses username/password/token query parameters. GitHub remote checkout runs with restricted Git configuration and disabled interactive prompts; private repositories needing a specific SSH agent/credential helper need an authorized host test. Never widen Git's untrusted config/hook permissions to make a private clone work.
3. **Workspace creation:** controller clones into a per-run disposable workspace; preparation fails on Git filters and provides a read-only base snapshot for differential tests. On failure, do not delete an in-progress candidate. A Linux **directory flock** keeper now prevents concurrent same-run processes from reading/editing/spending against the same state. Independent run IDs retain concurrency under the existing run-group cgroup limits.
4. **Plan / code / verification / review / repair:** the existing controller pipeline is authoritative. It limits wall clock, output, tool calls, review rounds and repair attempts. Provider session internal retries of transient 408/429/5xx already exist and are budget guarded; **do not add an outer generic retry** that can resend an already-billed request. Policy refusals remain terminal. New recovery distinction makes `auth` and **explicit** `insufficient_quota` non-resumable without operator correction; ordinary rate limits and network failures remain recoverable under original bounds.
5. **Checkpoints:** previous direct `writeFile(state.json)` can truncate the sole record if killed or ENOSPC. The new checkpoint store writes mode-0600 temp in the same directory, fsyncs file, renames atomically, then fsyncs directory; on a fault before rename, original checkpoint survives. Corrupt existing state fails closed and gives a generic reconciliation error rather than echoing raw potentially sensitive parse context. The run lock guards load -> save -> completion and is held through the final report. BudgetGuard's separate canonical run/ledger lease remains the *spending authority* and continues to conservatively charge unknown in-flight requests.
6. **Interruption / restart:** never automatically repeat an in-flight model call whose dispatch or billing is unknown. Existing `cursor`, completed-phase checkpoints, `candidate.patch`, independent behavior challenge, and `BudgetGuard` reservations govern resume. Source-level checks show the run lease rejects concurrent resume; the engine must still be exercised in real fake-provider e2e on qualified Linux.
7. **Commit:** existing `interruptedCommit` reuses only a controller-owned delivery commit with the run marker, correct base parent and identical diff fingerprint; cannot treat a detached user's commit as approval. `validateDeliveryTree` replays operator checks and clean-snapshot verification before accepting approval. New lock checks prevent beginning a commit after ownership loss.
8. **Push:** existing `pushed` state is not blindly trusted; `remoteBranchHead` re-reads remote on resume, refuses moved or deleted branch, and never force-pushes. Remote push after a crash but before local `pushed` is recorded requires idempotent commit/hash reconciliation—must be tested with local bare Git before production acceptance.
9. **PR creation and reconciliation:** existing `findOpenPullRequest`, `fetchPullRequest` and `pullRequestMismatch` reject a wrong SHA, branch, base, repository or draft state. The old `gh api -f body=<report>` leaked the report through OS process argv and failed with `E2BIG` at >128 KiB Linux argv cap. New `gh api --method POST --input -` passes JSON via stdin and preserves the existing API response checks. Large reports are still visible in **GitHub PR bodies by explicit operator delivery intent**; they must not contain secrets.
10. **Cleanup:** pre-existing `retireRunGroup`, `egress.close`, agent disposal, cgroup scope and no-unsandboxed guard remain. New lease keeper exits on stdin EOF, and the kernel drops directory flock after SIGKILL. A crash can leave ephemeral temp files or process-independent build caches; do not delete run workspaces as an automatic recovery step.

## Prioritized actionable defects

| Priority | Source confirmed defect | Targeted code / PR | Evidence boundary |
|---|---|---|---|
| **P0/P1** | Direct overwrite of `state.json` can permanently corrupt resume on SIGKILL/ENOSPC | `checkpoint-store.ts`, `pipeline.ts`, draft **#51** | Current exact helper Git blob passed 4 standalone transitions including actual SIGKILL; full engine test unexecuted |
| **P0/P1** | Two processes can run a single run ID simultaneously despite budget lease being only a spending guard | `run-lease.ts`, `pipeline.ts`, draft **#52**, stacked on #51 | Current exact helper passed 3 standalone flock scenarios, including actual parent SIGKILL; full pipeline e2e unexecuted |
| **P1** | `gh api -f body=...` exposes report argv and overflows Linux ARG_MAX per-argument with large reports | `github.ts`, draft **#53** | Old form E2BIG reproduced; new 260 KiB stdin simulated: 2/2 passed; live GitHub API unexecuted |
| **P1** | Checkout can persist token-bearing Git URLs; low disk detected only after substantial work | `operational-preflight.ts`, `workspace.ts`, `pipeline.ts`, draft **#54** | Exact current helper source 15/15 assertions; actual disk full and private Git auth require host tests |
| **P1/P2** | Invalid API credentials or definitively exhausted quota are labeled resumable | `provider-errors.ts`, `pipeline.ts`, draft **#55** | Source-level confirmed; new unit cases committed, not run in full workspace |
| **P2** | Corrupt saved-state resume surfaces uncaught exception/parse text and no safe next steps | `run.ts`, draft **#56** | New synthetic Vitest committed, not yet executed |

Claude 1 notification (private DealSpec coordination issue #23): [checkpoint + concurrency](https://github.com/gchalono/DealSpec/issues/23#issuecomment-7944718968), [GitHub PR argv/E2BIG](https://github.com/gchalono/DealSpec/issues/23#issuecomment-7944835009), [permanent provider failures](https://github.com/gchalono/DealSpec/issues/23#issuecomment-7944909868). **Claude 1 retains release integration authority.**

## Verified standalone tests vs unverified integration

**Executed offline:** exact-module-blob Node v22.16.0 + Python3.13/Linux test harness for checkpoint state replacement and directory flock: **7/7 pass, 0 skip**. Re-verified current exact Git blobs `checkpoint-store.ts @ 54be28f98d69bec94ebb082f793a8fc5bef51cca`, `run-lease.ts @ 76329114f7fe4661a4b2cd3eb82baf66e5a07b6e`; simulated ENOSPC and SIGKILL before rename, full replacement, crash-after-rename, second run ownership refusal, independent run IDs and SIGKILL lock release. Exact current `operational-preflight.ts @ 8a69717a6e6c8fbcdbcb303dd8e5fe26fb29c9d0` passed **15/15** standalone synthetic assertions. Fake `gh` mechanism accepted 260 KiB PR JSON over stdin and refused argv exposure while baseline old form produced E2BIG: **2/2 passed**. These are mechanism tests, **not full Fusion runtime tests**.

Current combined branch includes a self-contained dependency-free `scripts/ops-dependency-free.test.mjs` intended for a checkout: `node --experimental-strip-types --test scripts/ops-dependency-free.test.mjs`. **The exact committed bundled script itself has not yet been executed**, only equivalent local standalone mechanisms; don't confuse them. No paid providers, remote GitHub delivery, production role-model turns or sandboxed repositories executed.

**Not executed:** workspace lint/typecheck/engine and CLI Vitest, the committed mock provider full-run lifecycle tests, private remote Git authentication, real-bare-Git commit and push reconciliation, PR creation with `gh auth`, cgroup cleanup under real kill, live host preflight, installed CLI packaging, long-running memory/disk soak, or the release acceptance harness.

## Qualified-host synthetic fault-injection matrix still required

Use a clean synthetic local Git repo and script-only fake providers; never protected release cases or paid inference. Pin exact post-release head and run as unprivileged worker under mandatory sandbox/cgroup preflight.

| Crash point | Safe expected result / next step |
|---|---|
| **Provider dispatched, before receipt/checkpoint** | Prior state intact; budget reservation remains conservatively charged as unknown/abandoned. Do not blindly resend request automatically. Affected role/turn must be reconciled. |
| **Coder changed files, before verification** | Candidate working tree preserved; resume must not lose edits, exceed repair limits, or treat prior approval as current. |
| **Review approved, before commit** | Exact approved fingerprint and operator evidence replayed; commit once. |
| **After commit, before save** | `interruptedCommit` adopts only the correct controller-owned commit; no duplicate local commit. |
| **After push, before saving `pushed`** | Re-read remote branch and reconcile exact commit; no force push and no duplicate PR. |
| **After PR POST succeeds, before response/state write** | Query existing open PR for exact SHA/branch/base/draft; adopt only if matching, never duplicate. |
| **Concurrent same-ID resume** | One owner admitted; second refused before any model, workspace or Git side effect. |
| **ENOSPC, SIGKILL, malformed checkpoint** | Last fully synced checkpoint preserved; corrupt input refused without leaking raw JSON; never silently roll back spending. |
| **Auth/401 or explicit insufficient_quota** | No automatic retries/resume without operator correction. Ordinary 429/503 are still bounded by existing model session and budget. |
| **Cancelled run / resource exhaustion** | No orphan worker group, no early PR delivery; retained candidate/report/evidence; no unbounded loops or log output. |

## Optimization and DX compatibility

- Canonical accounting remains `BudgetGuard` in `budget.ts`; #42 telemetry is measurement only; #49 progress merely formats the controller's persisted usage and reservations. Do not add another charging ledger.
- #43 context dedupe modifies outgoing model history only; no checkpoint/security changes, integration must rerun token accounting and review evidence.
- #44 redundant repair prevention already defines a conservative early-stop when identical **fresh** controller verifications fail on an unchanged patch; do not add another repair loop or weaken rechecks.
- #50 DX config/status remains a base for these **post-release** patches, not an authority to overwrite active release work. #51–#56 are all narrow drafts; #52 explicitly stacks on #51; combined ops candidate is a review/proof staging branch only.

## Integration disposition and order

1. **No release merge.** Claude 1–4 finish the restricted candidate independently. The three high-risk findings have been sent to Claude 1 for independent triage and possible **their** targeted release fix.
2. In post-release phase, rebase these fixes onto the true accepted and frozen release head. Validate #51 atomic checkpoints before #52 exclusive lock. Review #53 PR stdin, #54 preflight, #55 provider permanence and #56 CLI error separately.
3. Use the combined ops candidate only to resolve shared `pipeline.ts` edits; it is **not a replacement** for independent review and full test evidence.
4. Run full package lint/typecheck, real local-Git synthetic engine e2e on a qualified sandbox, deterministic provider and failure-injection suites, installed CLI/PR tests, and prolonged repeated-run soak. Validate exact commit/tree with zero unexpected failures and no skipped mandatory tests.
5. PRs #42–44, #46–49, #50 and all operational drafts remain unmerged until post-release integration is authorized.

**Current disposition: NOT PRODUCTION READY.** No paid inference, infrastructure provisioning, protected challenge inspection, release merges, or automated acceptance occurred.
