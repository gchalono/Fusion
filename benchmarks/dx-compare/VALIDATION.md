# Post-release DX — executed validation evidence

**Scope:** the isolated `codex/dx-integration-candidate` only. All runs were offline. No inference, hosted runner, sandbox, paid service, protected challenge or candidate delivery was invoked. This is an **ordinary/dependency-free evidence ledger**, not a release or full CLI acceptance receipt.

## A. Tests actually executed

Execution host: Linux x86_64, Node **v22.16.0**, CPython **3.13.5**, Git **2.47.3**. Repository checkout unavailable in this container; exact committed files were retrieved through the GitHub connector, transferred into the local execution container and checked with `git hash-object` against GitHub blob SHA before testing.

| Command or suite | Exit | Pass | Fail | Skip | Attribution |
|---|---:|---:|---:|---:|---|
| `node --test compare.test.mjs` (initial PR #47 version) | 1 | 4 | 1 | 0 | A wrong assertion demanded that unknown cost negate measured correctness. **Test expectation**, not comparator implementation, was wrong. |
| `node --test compare.test.mjs` (corrected committed version) | 0 | 5 | 0 | 0 | `compare.mjs @ c22f522e431b2294f76d155124b881cc200a7da8`, `compare.test.mjs @ d219b622c7b6798718f7fdd7dbc206a715c192a0` |
| `node --test compare.test.mjs fixtures/fixtures.test.mjs` | **0** | **7** | **0** | **0** | Includes comparator and three independent evaluator control pairs, fixture SHA determinism, no fabricated benchmark receipts |
| Independent Python evaluator on *known-bad* base, CSV | 1 (expected) | 1 | 2 | 0 | The 2 failures were assertion failures, not import/environment errors |
| Independent Python evaluator on *known-good* solution, CSV | 0 | 3 | 0 | 0 | Positive control |
| Independent Python evaluator on *known-bad* base, CLI | 1 (expected) | 1 | 2 | 0 | Negative control |
| Independent Python evaluator on *known-good* solution, CLI | 0 | 3 | 0 | 0 | Positive control |
| Independent Python evaluator on *known-bad* base, multi-file Unicode | 1 (expected) | 1 | 2 | 0 | Negative control |
| Independent Python evaluator on *known-good* solution, multi-file Unicode | 0 | 3 | 0 | 0 | Positive control |
| Three exact committed TypeScript *pure-helper* source files transpiled by globally installed TypeScript `transpileModule` | 0 | 3 syntax transpiles | 0 | — | This is **not** semantic typechecking |
| Standalone Node smoke using transpiled config, discovery and progress helpers | **0** | **5** | **0** | **0** | Local test harness; not the workspace's committed Vitest test file |

An initial standalone smoke assertion compared floating-point `0.7999999999999999` to exact `0.8` and failed 1/5. It was corrected to a tolerance-based **test-only** assertion; the unchanged helper then passed 5/5. This was not a budgeting-engine defect.

**Raw local logs (not GitHub CI artifacts):** `/mnt/data/fusion-dx-validation/dependency-free-tests.tap`, `/mnt/data/fusion-dx-validation/ts-pure-tests.tap`, and `/mnt/data/fusion-dx-validation/fixture-controls.txt`. Python control logs are under `/mnt/data/fusion-dx-validation/fixtures-run/<task>/` in the same ephemeral execution container. They can be attached manually; they are not immutable or signed.

## B. Source integrity of executable inputs

Verified with `git hash-object` before the final corresponding run:

| File | Git blob SHA |
|---|---|
| `benchmarks/dx-compare/compare.mjs` | `c22f522e431b2294f76d155124b881cc200a7da8` |
| `benchmarks/dx-compare/compare.test.mjs` | `d219b622c7b6798718f7fdd7dbc206a715c192a0` |
| `benchmarks/dx-compare/fixtures/tasks.json` | `b17bdf5e3258c10dc62898e5d455d82b83e2595d` |
| `benchmarks/dx-compare/fixtures/prepare.mjs` | `baf7766f1b30d066564df794b4db22d05454b488` |
| `benchmarks/dx-compare/fixtures/fixtures.test.mjs` | `6ad417305a2d0e91c4ea87de29089aab4a8f2056` |
| `packages/cli/src/commands/run-config.ts` | `4f266e47dacf765935521d0dc27972837dd617c7` |
| `packages/cli/src/commands/run-discovery.ts` | `77733c11cb275a7c58b69eb2297f93da3dc15399` |
| `packages/engine/src/autonomous-run/progress.ts` | `cbef770b23ea973d8a603398f1417175ee5c1a96` |

The three deterministic synthetic **base commit** identities produced and rechecked:

- CSV: `bd8efab9ab0f8aa1be1b06215a430f5997e04bee`
- CLI subtract: `d4b49fd292e4f08f6c6843b2732981c7e596573b`
- Multi-file Unicode: `f535dfc658ec1e3111805665d4b5a85f47ad5a58`

Each generator run uses a fresh temporary repository, fixed author/commit dates and no remote. The evaluator is written in a distinct directory and is not committed into the candidate base. The synthetic positive controls are separate, deliberately solved copies, not authorized paid-model answers. The comparator correctly returns **nine missing receipts** for three tasks and three tools when no actual agent executions exist.

## C. Code/source inspection and **unexecuted** gates

These are not green tests:

- The combined `run.ts` / `run.test.ts` merge of PRs #46 and #48 was reviewed at source level; full TypeScript semantic typecheck **not run**.
- The full package `pnpm lint`, workspace `pnpm typecheck`, CLI Vitest, engine Vitest and build/package verification **not run** (no Fusion checkout/install in this container).
- The **mocked-engine** CLI journey test in `packages/cli/src/commands/__tests__/run.test.ts` is written but **not executed**. It constructs configuration, injects phase/verification/repair/reviewer events, saves checkpoint, inspects discovery, resumes with renewed price flags and simulates a delivery report. It does not run an actual provider, sandbox, verifier, Git push or PR. Do **not** claim this proves the engine's delivery gate.
- PR #49's newly emitted usage event has not been exercised through an actual engine turn or combined with PR #42 telemetry.
- No real Claude Code/Codex/Fusion comparative model run occurred. The evidence comparator merely checks user-supplied receipts and cannot verify an evaluator's provenance or paid billing.
- No qualified-host namespace/cgroup or browser sandbox tests ran. These remain outside this post-release DX workstream.

### Reproduce the dependency-free gates, without installing dependencies

```sh
node --test benchmarks/dx-compare/compare.test.mjs benchmarks/dx-compare/fixtures/fixtures.test.mjs
node benchmarks/dx-compare/fixtures/prepare.mjs /tmp/fusion-dx-fresh-fixtures
```

The standalone transpile + smoke used a local diagnostic harness and is deliberately not represented as a committed package test. **All mandatory repository CI gates remain pending on the final rebased post-release integration head.**
