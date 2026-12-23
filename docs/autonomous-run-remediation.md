# Restricted autonomous runs

This development branch remains under independent review. Use synthetic repositories and mocked HTTP only. Keep provider keys and private material out of test environments. The historical run guide describes a broader feature set.

## Operator contract

The controller requires a trusted, external JSON file supplied through `--source-scope <path>` on every start and resume. Prepare a disposable repository containing only inputs approved for both worker and model access. Review every path and its contents. The initial commit, assignment and complete list of readable base files must match. This mode refuses partial checkouts, nested repositories and symlinks. Do not copy an evaluation tree, secrets or test oracles into the checkout. Keep all controller state in a trusted location separate from the checkout and runtime mounts.

For a single tracked program that prints its integer input, the policy for doubling it would have this shape. Replace the illustrative SHA with the reviewed commit. The executable offline fixture in `scripts/fn-pipeline-audit.mjs` constructs the corresponding repository and policy.

~~~json
{
  "task": "Double the input",
  "baseCommit": "0000000000000000000000000000000000000000",
  "baseFiles": ["app.py"],
  "changes": {"app.py": "M"},
  "checks": [
    {
      "criterion": "Return twice the argument",
      "entry": "app.py",
      "cases": [
        {"argv": ["4"], "before": "4\n", "expected": "8\n"},
        {"argv": ["-1"], "before": "-1\n", "expected": "-2\n"}
      ]
    }
  ]
}
~~~

The changes map permits regular text additions (`A`) and edits (`M`). Every delivered path is compared against the original Git tree. Unsupported modes, names, exact base-blob copies, deletions, generated outputs and CI paths are restricted. The map limits delivery. A worker can edit additional files within its disposable writable checkout, and ignored files can affect local commands. The operator must ensure a sanitized source tree and trusted runtime image. Content screening by filename or Git ignore rules cannot guarantee confidentiality.

List every task-specific behavioral criterion in the policy. Each has one pre-existing Python entry point and 2–16 distinct argument lists, with different expected results and at least one distinguishing base result. Base and candidate must both exit zero and reproduce their exact combined output, including newlines, under system Python with `-I -S -B`. Each observation uses a read-only snapshot. The controller stores the criterion, procedure, input and output digests, policy digest and candidate tree. It repeats the checks on reconstructed delivery. Standard review requirements remain separate. Reject tasks beyond this evidence model. A small set of examples can be overfit.

## Controller and workers

The normal controller accepts one explicitly priced OpenAI Chat Completions model for all roles. It requires exact response identity, explicit spending authorization and a fresh reservation even for summaries. SDK fallback, aliases with different response names, arbitrary provider plugins, browser tasks and differential drivers are unsupported. Injection of a test factory is privileged application code. Preserve the original source scope, run location and shared ledger on resume. Restate the ceiling, pricing and ledger options. Legacy runs without an authority binding require separate reconciliation.

Untrusted shell commands require a self-tested Linux namespace worker with system Python and libseccomp. Provision these prerequisites separately on an isolated evaluation machine. No sockets are available. Installations must use dependencies already authorized and accessible within the worker. The legacy `--host-python` flag selects the worker's system interpreter. No host execution override is available. Runtime mounts must be immutable, free of secrets, and separate from all workspaces. Use CPU, memory, disk and process quotas at the machine level.

## Recovery

Use a private, single-host ledger outside the entire runs root. Quiesce every writer and verify the owner on that same host and PID namespace. Preserve a copy of the ledger and lock evidence. Only then run the following from the trusted Fusion checkout with Node 24.

~~~sh
node --experimental-transform-types scripts/recover-budget-break-lock.mjs /absolute/path/to/ledger --all-budget-writers-stopped
~~~

This operator command handles a provably dead local break-lock owner. It refuses live, unknown, malformed or remote owners. Reconcile unidentifiable locks manually with the controller owner. Never delete by age. Outstanding reservations survive a crash. Check recorded charges independently before deciding whether to resume.

## Offline regression

Run in a clean, disposable Linux account with no credentials and a writable temporary directory.

~~~sh
for test in scripts/fn-*-audit.mjs
do
  node --experimental-transform-types "$test" || exit 1
done
~~~

The scripts use Node's TypeScript transformation. Some substitute unavailable imports and provider HTTP. Run the full build, type checks and updated Vitest fixtures before considering release.
