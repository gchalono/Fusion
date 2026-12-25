# Quickstart

This repository is a source snapshot and does not build on its own. Run Artifex from the [Fusion workspace](https://github.com/gchalono/Fusion) at the commit in [SOURCE_MANIFEST.json](../SOURCE_MANIFEST.json). The steps below are the ones the project's CI and live-run workflow use.

## Requirements

- **Linux** with unprivileged user namespaces, so `bwrap` (bubblewrap) can create a sandbox. On Ubuntu 24.04 this needs the `bwrap-userns-restrict` AppArmor profile.
- **cgroup v2** with a delegated `fusion-workers` group that has the `cpu`, `memory` and `pids` controllers. The run refuses to start without it.
- Node.js ≥ 22.19 with pnpm 10 (`corepack enable`), Git and Python 3.
- For a paid run: an OpenAI API key. For PR delivery: the `gh` CLI or a `GH_TOKEN` scoped to the target repository only.

Use a disposable machine or VM. See [SECURITY.md](../SECURITY.md).

## 1. Install and run the offline tests (no model calls, no cost)

```bash
git clone https://github.com/gchalono/Fusion.git && cd Fusion
git checkout <source_commit from SOURCE_MANIFEST.json>
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile
pnpm build                       # the live workflow builds the whole workspace before running fn
pnpm --filter @fusion/engine typecheck
cd packages/engine && npx vitest run --project engine-default src/autonomous-run
```

These tests use scripted models. They check the controller: routing, refusals, delivery classification, spending and credential checks. They say nothing about model quality. Some suites need the sandbox and cgroup setup from step 2.

## 2. Prepare the sandbox (once per host)

```bash
sudo apt-get install -y bubblewrap apparmor-profiles apparmor-utils
sudo install -m 0644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/
sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
sudo mkdir -p /sys/fs/cgroup/fusion-workers/controller
printf '+cpu +memory +pids\n' | sudo tee /sys/fs/cgroup/fusion-workers/cgroup.subtree_control
sudo chown -R "$(id -u):$(id -g)" /sys/fs/cgroup/fusion-workers
# move the shell that will run `fn` into the controller group
echo $$ | sudo tee /sys/fs/cgroup/fusion-workers/controller/cgroup.procs
```

## 3. Write a source scope

Every run needs an operator-written `scope.json`. It sets out exactly what the run may read and change.

```json
{
  "task": "<the exact task text, identical to --task / --task-file>",
  "baseCommit": "<full 40-character base commit>",
  "baseFiles": ["<every file in the base tree>"],
  "changes": { "src/app.py": "A", "README.md": "M" }
}
```

`changes` lists every path the run may add (`A`) or modify (`M`). The run refuses a base tree that contains files not listed in `baseFiles`. Optional `checks` add operator-owned behavioral evidence. Without them, a run is *spec-only*: it rests on repository tests and review, and is reported as not independently established.

## 4. A minimal paid run

```bash
export OPENAI_API_KEY=...        # stays with the controller; never passed to sandboxed commands
node packages/cli/bin.mjs run \
  --repo <owner/repo> --base-commit <sha> \
  --task-file task.md --source-scope scope.json \
  --model openai/<exact-model-id> \
  --max-cost-usd 2 --price-input <usd per 1M> --price-output <usd per 1M> \
  --max-duration-minutes 30 --json
```

- **Without `--push`/`--pr`**, the result stays in the run directory and the local commit.
- **Add `--pr`** to deliver:
  - an approved, verified run opens a normal PR;
  - anything else that is eligible opens an **unverified draft** PR listing what is outstanding;
  - `--verified-only` publishes only verified work.
- **Exit codes:** `0` verified, `4` unverified draft delivered, `3` operator decision needed, `1` failure, `2` usage or policy refusal.
- **Optional stronger reviewer.** Add `--reviewer-model openai/<id>` together with its own `--reviewer-price-input` and `--reviewer-price-output`. Without that price schedule, a mixed-model run is refused.

Check `status` in `state.json` in the run directory. `verification: not_run` or `review: skipped` means the run was not genuinely verified, whatever its delivery label says.
