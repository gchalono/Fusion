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

## Structured model-action protocol (offline TLS validation)

The new adapter uses a two-message observation with a compact cache of inspected
files, edit results and test counts. It never replays raw model tool transcripts.
It accepts exactly one complete allowed function call (`stop` or `tool_calls`),
requires bounded reported usage, and refuses malformed JSON, extra arguments,
truncation, wrong models and subsequent requests after a failure. Its controller
limit is twelve model-shaped requests, 16,000 input bytes and 2,048 output tokens
per request, within the existing 90-second session; individual TLS worker calls
are limited to at most 15 seconds. The original research ledger and four-call
cap are unchanged.

The demo uses only an invented model identifier and an ephemeral HTTPS server
on loopback. All ten responses are handwritten adaptive test doubles. The
existing gateway writes a worst-case reservation before each contact, which the
stub itself checks. Private raw synthetic material is discarded at exit; only
the review patch, audit and synthetic summary remain. No original authorization,
credential, real API, or historical ledger is used. The demo's illustrative
reservation accounting is not billed spend. The unit integration test uses only
known fixture code on the host, while the CLI uses the actual isolated sandbox.

```sh
python -B -W ignore::ResourceWarning -m unittest discover \
  -s evals/repository-agent -p test_model_adapter.py
umask 077
ROOT=$(mktemp -d "$HOME/fusion-repository-model.XXXXXX")
python -B evals/repository-agent/model_demo.py --output "$ROOT/review"
```

Expected output: `SYNTHETIC_TLS_REPOSITORY_WORKFLOW_NOT_MODEL_PERFORMANCE`,
`REVIEW_REQUIRED`, ten synthetic requests and reservations, three local test
runs, four passing tests, two changed files, zero paid requests. The review
patch is not applied. Local test counts are not independent acceptance.

### Next experiment proposal (not executable authorization)

One separately approved repository task, maximum 12 provider attempts and
$0.25 internal reserved exposure, no retries after a terminal failure, no
automatic application or publication. This is a proposed upper bound, not a
provider hard cap or a new live authorization. Before any live run, implement
and test a repository-specific signed, one-use authorization and durable
reservation lifecycle; bind the exact committed public repository snapshot,
file scope, objective, controller hash, model snapshot, current verified price,
deadline and acceptance suite. Review the selected source for data disclosure,
keep private independent tests outside the model context and candidate sandbox,
and establish the outcome against the frozen acceptance tests. Show the
operator the exact scope and ask for explicit launch confirmation. Do not alter
or reuse the original algorithm experiment's ledger or authorizations.

## Separate one-run live repository fixture

This is a new experiment, not a renewal or retry of the historical algorithm
evaluation. The original ledger, signatures and caps are not changed. The
fixture is the original synthetic support-queue package, not a public issue
benchmark. The independent host oracle evaluates 24 privately generated
behavioral cases; only case inputs (never oracle/expected values) enter the
fresh no-network candidate probe. The candidate can still execute Python
within its sandbox: acceptance is behavioral evidence, not certification
against a compromised runtime or kernel.

The designed live path uses the exact previously tested API snapshot
`gpt-4.1-mini-2025-04-14`, which is deprecated with announced shutdown
January 14, 2027. **Do not substitute a model or sign if current access or
prices cannot be verified.** Documentation: model
https://developers.openai.com/api/docs/models/gpt-4.1-mini; prices
https://developers.openai.com/api/docs/pricing; shutdown
https://developers.openai.com/api/docs/deprecations. On December 16, 2026,
the published standard token prices were $0.40/M input and $1.60/M output.
The internal reservation doubles those rates and adds 512 input tokens of
framing allowance: 19,764 micro-USD/request, 237,168 micro-USD for 12
requests, below the independently scoped $0.25 cap. These are conservative
internal estimates, **not** a provider-enforced hard bill limit. The account
operator must confirm current exact-snapshot access and prices. One initial
300-second run (including independent grading), 30-second whole-request cap,
12 attempts, no retries or resume. Once claimed, the authority is permanently
consumed even after an incomplete run. Raw private artifacts and any real
provider credential must never be published.

Validation, with no paid contacts:

```sh
python -B -W ignore::ResourceWarning -m unittest discover \
  -s evals/repository-agent -p test_repository_live.py
python -B -W ignore::ResourceWarning -m unittest discover \
  -s evals/repository-agent -p test_repository_acceptance_sandbox.py
```

The second command requires working actual Bubblewrap and seccomp; no fallback
to host execution is available. The first suite uses test-only keys and a
trusted exact-fixture checker. No real key is read during either test.

The human-operated prepare command signs a separate manifest valid for 24
hours; it binds the private committed fixture, case manifest, exact controller
commit and source hashes, scope, pricing/account attestations, and budget. The
operator key and provider credential may be **read** from the existing private
authority directory, without changing anything there. A fixed new authority
directory is created exactly once; it cannot be overwritten or automatically
renewed. A separate preflight rechecks the signature, exact binding, baseline
sandbox and negative acceptance control, before any launch. Running prepare
or preflight makes no paid requests.

```sh
umask 077
/usr/bin/python3 -B evals/repository-agent/repository_live.py prepare
/usr/bin/python3 -B evals/repository-agent/repository_live.py preflight
```

Do not launch until the precise preflight outcome has been reviewed and the
operator separately approves the live run. The consumer must type the explicit
launch phrase in a real terminal. The worker verifies a matching claim,
durable reservation and forwarding receipt and writes a one-use contact
receipt before the fixed HTTPS destination is reached. Repository gateway
artifacts are exclusively created with explicit owner-only 0600 permissions,
including reservation records; this does not rely on filesystem umask or default
ACL behavior. The worker still rejects externally supplied nonprivate records.
Valid responses have
provider-reported usage records; failed/ambiguous attempts retain their
reservations. No automatic patch application, inference retry or publication.
Measured billed spend is unknown until reconciled with the provider account.

## Failure-guided repository controller (source-only successor)

The offline guided mode gives the model an actionable failure identity matched
against the committed, read-only public test catalog, alongside static assertion
locations with string literals redacted. These are **not** independently
verified runtime assertions; untrusted reported IDs only select original
catalog entries. Unknown IDs never become model text. Private acceptance
cases, tracebacks and exception messages remain outside the model context.

After two consecutive unchanged failure signatures on edits to one file, the
controller advises examining the original public test and other editable
dependencies; the third stops the run. Testing identical candidate bytes twice
is refused before invoking the checker again. The model protocol no longer
advertises submission in guided mode; the controller reserves one local action
to export a review-only patch upon passing current local tests. The original
live run contract is unchanged and cannot be reused for this successor.

Run the offline synthetic controls (local TLS test double, no paid inference):

```sh
python3 -B -W ignore::ResourceWarning -m unittest discover \
  -s evals/repository-agent -p 'test_feedback_controller.py' -v
```

In a Linux environment with functional Bubblewrap/seccomp and loopback TLS,
run the actual isolated local test and independent acceptance demonstration:

```sh
python3 -B -W ignore::ResourceWarning -m unittest discover \
  -s evals/repository-agent -p 'test_repository_sandbox.py' -v
```

The real sandbox and independent acceptance must pass before designing
a separately signed live successor; no host fallback, no automatic retry,
no reused authority, and no applying the candidate to the source repository.
