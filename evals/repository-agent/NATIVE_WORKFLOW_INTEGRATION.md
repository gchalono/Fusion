# Native independent verification — experimental source branch

## Operator workflow fragment

Fusion already has a native deterministic repository graph, configurable model
lanes, Pi/CLI adapters and a workflow engine. Preserve those owners. This
increment integrates the experimental synthetic acceptance oracle via the
existing named-script graph gate. It deliberately does not create a second
review authority, register a project, modify production settings or launch a
provider.

1. Start from an operator-controlled, reviewed checkout of this branch, separate
   from the synthetic target task's worktree.
2. Prepare a private (`0700`) authority directory outside the candidate worktree.
   Write a privately selected integer seed file with mode `0600`. Create a
   separate private evidence directory within the authority directory.
3. Render a fragment from the trusted checkout, using absolute paths:

   ```sh
   python3 -B evals/repository-agent/native_workflow_config.py \
     --task order-rollup \
     --seed-file /operator-private/seed \
     --evidence-dir /operator-private/evidence
   ```

4. The output is a **fragment**, not an importable full workflow. In a dedicated
   evaluation project, register the named script in project Settings → Scripts
   and insert the returned blocking gate in the pre-merge review phase of a
   duplicate workflow. Connect its success edge to subsequent native review
   and its failure edge to remediation or a hold; do not enable auto-merge or
   fast-mode skipping. Run only against the matching synthetic fixture.
5. The script runs from the workflow's leased checkout, loads no source or
   executable from the candidate, and rebuilds the trusted baseline independently.
   It reads the exact candidate files (committed or unstaged), rejects unexpected
   files including ignored files, modifications to tests/read-only files, missing
   paths, symlinks, executable bits and hardlinks. It generates its own patch and
   grades it in the existing read-only Bubblewrap/seccomp worker. Read the
   candidate again after grading to detect changes while checking. Verification
   persists private count/spec/candidate evidence before returning status.
   Exit 0 = acceptance; 1 = independent behavior rejected; 2 = incomplete/refused.
   No seed or case vectors are printed.

This is a **synthetic benchmark gate**, not a verifier for arbitrary repository
languages or task specs. Native script exit-code handling—not the independent
verifier—still owns the graph transition. A subsequent candidate mutation must
trigger fresh verification; this fragment by itself does not extend the native
merge door's content-bound verification policy. The operator must ensure the
external verifier, private seed/evidence directories, and runtime are not
writable/readable by the coding runtime as appropriate. File modes on one UID
are not an isolation boundary. Do not enable this on a live agent before
verifying the separation.

## Model adapter

Native Fusion already resolves `cliAdapterId: "pi"`, and the Pi adapter
supports explicit `cliSettings: {provider: "openai", model: "gpt-6-luna"}`.
The smoke harness exercises launch/resume argument construction without starting
Pi. The earlier Luna benchmark proved the direct Chat Completions request
protocol, not that Pi's installed provider registry contains the model or that
its traffic passes the evaluation budget gateway. No live native Pi or Luna
session is authorized by this fragment. A new signed, bounded benchmark
authorization and verified gateway path are required for real requests.

## Validation commands

```sh
(cd evals/repository-agent && python3 -B -m unittest -v test_native_worktree_gate)
# In a workspace with native runtime dependencies installed:
pnpm exec tsx evals/repository-agent/native_workflow_smoke.mts
```

The smoke goes through native GateNodeRunner, executeScriptWorkflowStep, and
runConfiguredCommand with a fake store, using actual candidate verification.
It is not a daemon/DB or whole-graph production run. Native model configuration
is only checked at the launch/resume argument boundary, not a provider call.

## Verified Codespaces checkpoint

Source commit: `3b12a788f43724dab29e4c2bc9660ae4e3315530`, recovered in /workspaces/Fusion-architecture-adaptive on wip/native-architecture-validation from the fork; remote tip matched. Pre-existing historical artifact manifest/preflight remains unresolved; this is independent source development.

- 33/33 targeted Python regression tests passed (47.247s), including 8/8 native worktree controls with the real isolated probe.
- Native GateNodeRunner, executeScriptWorkflowStep and runConfiguredCommand: three dispatches with a fake store; correct candidate 12/12, wrong candidate and unauthorized entry blocked. Pi launch/resume arguments for openai/gpt-6-luna checked, no Pi process or provider request. Cached dependencies from run6 e8fbecd79; package manifests and pnpm lock unchanged, current engine source used, cached core lacks newer repository-context code. No full native daemon/DB or typecheck.
- Browser suite 3/3 passing, 0 skipped, including real loopback journey on Playwright Core 1.60.0 / Chromium headless 148.0.7778.96; browser installed in temporary external directory only, not a production workflow browser gate or OS network-isolation proof.
- No new paid requests or production settings changes. Main unchanged. Historical manifest failure not repaired. Native live runtime gateway binding, adaptive controller deployment, full graph lifecycle/merge proof and matched live evaluation remain pending.
