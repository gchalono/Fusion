# External repository agent (opt-in review workflow)

This is a native Fusion Pi coding session inside the existing network-isolated
execution adapter. It is separate from benchmark entry points and does not
change their fixtures, routing policy, test suites, or production configuration.
The operator supplies the objective, repository URL, budget and verification
command. Fusion plans, discovers source, writes/edits new or existing files,
runs shell commands, and iterates on failures in the disposable workspace.
Adaptive context selection supplies initial context; native Pi owns the tool
loop. This does not install the full native workflow scheduler or a new
multi-model router; it uses the previously authorized GPT-6 Luna model.

## Run on an installed Fusion Codespace

Linux, working bubblewrap user/network namespaces, seccomp, Python, Git,
OpenSSL, Node and an installed, trusted Fusion engine checkout are required.
The existing operator Ed25519 authority, protected provider credential, and
reconciled historical run ledgers must be present in the operator home. It
does not create new credentials or silently reset cumulative reservations.
Use a clean source checkout and a trusted installed engine checkout.

```sh
git fetch origin wip/external-repository-agent
git worktree add -b local/external-agent ../Fusion-external-agent origin/wip/external-repository-agent
cd ../Fusion-external-agent
CLI=evals/repository-agent/external_agent.py
python3 -B "$CLI" prepare \
  --repo https://github.com/gchalono/test-app \
  --prompt 'Create a dependency-free Python CLI supporting add and subtract of two integers, with tests and usage documentation.' \
  --budget 0.10 --cumulative-ceiling 3.20 \
  --runtime /workspaces/Fusion \
  --verify '["/usr/bin/python3","-m","unittest","discover","-v"]' \
  --model-reference 'Operator-verified access to gpt-6-luna' \
  --price-reference 'https://developers.openai.com/api/docs/pricing'
# Use the exact root returned by prepare:
RUN="$HOME/fusion-external-agent-v1/run-REPLACE_ME"
python3 -B "$CLI" sign "$RUN"
python3 -B "$CLI" preflight "$RUN"
python3 -B "$CLI" run "$RUN"
```

Sign only after reviewing the unsigned payload and confirming the reservation
and cumulative ceiling. This example budget is not standing approval for
another run. Signing prompts privately for the operator key passphrase.
An optional operator-owned `--acceptance-file` Python test is mounted only into
the separate verifier, not exposed to the agent. The controller saves a
private outcome, candidate.patch, reviewed source and local fusion-review
commit if successful. REVIEW_REQUIRED is not a production deployment or
guarantee of correctness; review the diff before publishing. No automatic
push, branch mutation of the source repo, or provider retry. An incomplete
run cannot reuse its one-use claim or refund reservations.

## Scope and limitations

- Public HTTPS GitHub repositories only, default HEAD or genuinely empty
  remote; bounded regular non-executable source paths. Symlinks, submodules,
  credential-shaped paths/contents, unsupported filenames and oversized
  snapshots are refused rather than partially copied.
- The existing runner denies network and strips inherited environment, mounts
  only the trusted runtime and source in an isolated namespace, and passes
  provider traffic through the budget gateway. Only the trusted transport
  worker reads the real provider key. The runtime and operator-provided
  verifier are trusted; this is not a general reusable hostile-code isolation
  service. Do not run against private or sensitive code without review.
- Optional `--install` takes a JSON argv command, executed before coding and
  independently before verification. It must work completely offline with
  dependencies already available in the sandbox. External package downloads,
  credentialed private clones, executable files, interactive browser tasks,
  resumable checkpoints, production daemon integration, model selection
  across providers and concurrent jobs are not supported yet.
- 5-minute native session, 60 tool calls, at most 20 reserved model calls,
  32,000 request wire bytes, 2,048 completion tokens per call. At the
  conservative input/output reservation rates (USD 0.20/1.00 per million)
  each call reserves 8,551 micro-USD. The controller checks provider reported
  usage but has no provider-side spending cap or billing measurement.
- This is an additive development branch. Historical Phase 2M recovery and
  old artifact mismatches remain unresolved; do not overwrite manifests.
