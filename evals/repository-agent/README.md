# Fusion repository workflow — offline development prototype

A bounded repository-level coding workflow for small Python projects. It is
not a live model-backed agent yet. It neither uses the historical coding
experiment ledger nor requests, creates, consumes, or revokes live authority.
It never applies a patch to a user's checkout.

## What it does

1. Snapshot explicitly selected regular UTF-8 **tracked files at committed HEAD**.
   Local edits, untracked files, Git metadata, symbolic links, hidden files,
   binaries, and common sensitive filenames are excluded. A selection is not
   a proof of absence of embedded secrets; review files before future inference.
2. Let a bounded local driver call `list_files`, `read_file`, `replace_file`,
   `run_tests`, and `submit`. Tools accept exact argument shapes, only existing
   allowlisted paths, and full Python file replacements. Existing tests under
   `tests/` are read-only to the driver.
3. Run existing Python unittest tests using a disposable read-only full candidate copy,
   the existing Bubblewrap/seccomp boundary, a fixed test command, no inference
   socket, and no network. Raw logs are not returned; output and time are capped. Resource limits are process-local; this is not a cgroup-wide quota.
4. Refuse submission without a changed, scoped candidate and a nonempty,
   passing test report on that exact content. Export `candidate.patch` and
   `audit.json` to a new private directory for human review. No source changes
   or commits are made and no automatic application is offered.

The review includes the Git base commit, source and candidate content hashes,
task hash, scoped action log and aggregate local test results. The patch is
not proof of correctness. Candidate code can falsify local test evidence;
independently controlled grading and adversarial evaluation are later work.

Boundaries: 64 selected files, 32 KiB/file, 256 KiB aggregate content (262144
bytes), 128 KiB cumulative read content, 24 actions, 8 replacements, 4 local
test runs, 90-second controller deadline checked between actions and each
12-second test cap. A future live adapter must enforce timeouts and signed
spending/request bounds across inference; current injected drivers are trusted
local code only. This is limited to small Python repositories with existing
`tests/test*.py` unittest tests, selected source dependencies, and Linux
namespace support. It does not install dependencies, execute arbitrary shell
commands, operate on uncommitted files, add files, or access GitHub credentials.

## Run the original multi-file demonstration

From the repository root in a Codespace with working Bubblewrap and seccomp:

```sh
python -B -W ignore::ResourceWarning -m unittest discover \
  -s evals/repository-agent -p test_repository_agent.py

python -B -W ignore::ResourceWarning -m unittest discover \
  -s evals/repository-agent -p test_repository_sandbox.py

umask 077
DEMO_ROOT=$(mktemp -d "$HOME/fusion-repository-demo.XXXXXX")
python -B evals/repository-agent/demo.py --output "$DEMO_ROOT/review"
```

Demo: a deliberately defective support-ticket routing package. Existing
tests initially report two failures. A handwritten adaptive test driver reads
files and checks tests; it repairs case/whitespace normalization in one
module, reruns tests, then fixes blocked-ticket selection in another module.
All four handwritten checks should then pass, and Git verifies that the
produced two-file patch applies to the untouched fixture commit. The original
temporary Git repository is discarded; the review and patch remain. Tests
exercise multiple files and feedback, not genuine model performance. The
unit tests execute only exact known handwritten fixture sources on the host
when using their test-only checker; the CLI and integration tests require
real isolation and will never fall back to host execution.

## Use on a local Python repository (scripted actions)

Prepare a scope JSON file with e.g.
`{"include":["pkg/__init__.py","pkg/logic.py","tests/test_logic.py"],"edit":["pkg/logic.py"]}`.
Include all required tracked dependencies and tests. Prepare an action JSON
list, using exact tools (for `replace_file`, provide the complete replacement
Python text). End the list with `submit`. This is an operator-supplied local
script; the CLI does not generate AI actions.

```sh
python -B evals/repository-agent/cli.py \
  --repo /path/to/git/repository \
  --objective "Fix the selected test regression" \
  --scope /path/to/scope.json \
  --actions /path/to/actions.json \
  --output /path/to/new/private/review
```

For a future model-driven product, wire the structured `run_controller`
observations to a new signed repository-specific gateway, never reuse the
frozen algorithm-run approvals. Demonstrate the full isolated workflow on
an external repository issue after introducing independently frozen
acceptance checks, then package a user-facing review UI. No claim of new
paid inference, external benchmark performance, or provider hard spending
caps is made by this prototype.
