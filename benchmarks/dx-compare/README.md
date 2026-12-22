# Post-release autonomous coding benchmark

**Offline specification and evaluator-receipt comparator.** This framework does not invoke Fusion, Claude Code, Codex, providers, or protected acceptance challenges. It requires an evaluator independent of the implementation to perform the same objective checks on all three tools.

## Study protocol

1. Choose **public/synthetic** tasks, with immutable Git starting commits (40-character SHA) and independently authored criteria. Include at least: a parser edge-case fix, a multi-file refactor with tests, and a small CLI feature. Avoid the private Fusion acceptance oracle, DealSpec real contracts, or unpublished challenge data.
2. Store a `suite.json` of tasks. Every participant gets a fresh, isolated clone at **the identical baseCommit**, same task text, repo, test environment, verification command, allowed file scope, timeout, human-intervention policy and spending ceiling. Pre-specify those limits; do not tune based on early failures.
3. Run Fusion (`fn run` with the operator's source scope), direct Claude Code and direct Codex separately, each as an **explicitly authorized** operator launch. Do not start them from this framework. Record exact tool versions, models, prices, timestamps, worktree hashes, prompt texts, token usage/provider invoice receipts, human touches and logs. For Fusion, report guard prices and provider-billed totals separately; unknown costs remain `null`.
4. The independent evaluator, not the coding agent, executes each frozen criterion in a clean checkout of the candidate commit and records exit codes, regressions, and evidence log paths. An unverified agent claim or an infrastructure skip is **not** a pass. Evaluator authoring is independent of candidate outputs.
5. Populate one `receipts.json` array: **one declared first attempt per (task, tool)**. No cherry-picking, best-of-N or post hoc altered criteria. Use `verified: false` when a criterion was not executable or the evaluation host was unqualified; do not pretend it passed.
6. Compare using Node 22+ with no npm packages:

   ```sh
   node --test benchmarks/dx-compare/compare.test.mjs
   node benchmarks/dx-compare/compare.mjs suite.json receipts.json > comparison.md
   ```

   Missing receipts cause exit **2**, are reported explicitly and disable meaningful rankings. Complete results exit **0**. Invalid or mismatched provenance also exits **2**.

## Schema (illustrative only; NOT benchmark evidence)

`suite.json`:
```json
{
  "version": 1,
  "tasks": [
    {
      "id": "parser",
      "repo": "https://github.com/EXAMPLE/PUBLIC-REPO.git",
      "baseCommit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "task": "Handle empty input without changing valid records.",
      "verifyCommand": "python3 -m unittest discover -v",
      "criteria": [
        { "id": "empty-input", "description": "Clean return on empty data" },
        { "id": "valid-records", "description": "Existing records unchanged" }
      ]
    }
  ]
}
```

`receipts.json`:
```json
[
  {
    "taskId": "parser",
    "tool": "fusion",
    "attempt": 1,
    "repo": "https://github.com/EXAMPLE/PUBLIC-REPO.git",
    "baseCommit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "task": "Handle empty input without changing valid records.",
    "verifyCommand": "python3 -m unittest discover -v",
    "evaluator": "independent",
    "evidenceLog": "logs/parser-fusion-independent.txt",
    "verified": false,
    "criteria": [
      { "id": "empty-input", "passed": false, "exitCode": 1 },
      { "id": "valid-records", "passed": false, "exitCode": 1 }
    ],
    "costUsd": null,
    "elapsedSeconds": 0,
    "regressions": 0,
    "humanInterventions": 0
  }
]
```

Both snippets are structural samples; the placeholder SHA and repository are **not real experimental inputs**. `costUsd: null` means unmeasured, never free.

## Interpretation limits

The comparator validates a receipt's shape and cross-tool fairness of base/command/criteria; it **does not execute tests, confirm logs exist, verify provider bills, audit human touch counts, or attest sandboxes**. The evaluator must sign/review the underlying logs separately. Report correctness (all criteria + zero regressions), elapsed wall time, documented costs, repair interventions, and unqualified/missing trials. Do not compare when evidence is incomplete.

**No paid inference, no new infrastructure, no protected challenge access.** This branch is post-release staging only.
