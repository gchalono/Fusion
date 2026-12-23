# Restricted runtime checks

Run these checks on trusted Fusion sources with no repository, model or cloud credentials. A passing diagnostic is one input to independent review. It does not authorize a deployment, a paid request or delivery to a customer repository.

## Restore a clean build

Use Linux and two fresh Git checkouts of the exact same commit on matching machines. Use Node 24.24.0 and Corepack 0.37.0 to reproduce the engineering environment. The repository declares Node >=22.19.0 and pins pnpm 10.33.0. The script uses Corepack installed beside Node, Git, the standard system PATH and a fresh private cache outside the checkout. Do not supply a cache writable by other users.

In the first checkout with public registry and GitHub codeload access, run

```sh
node scripts/fn-reproduce.mjs fetch "$HOME/fusion-cache"
```

Review the acquisition log, lockfile, workspace build-script allowlist and native inputs. The lockfile contains two revision-pinned GitHub tarballs without registry integrity strings. Verify their origin and capture their digests independently. Preserve the whole cache including hidden files, the store, indexes and inputs.json. Transfer the verified cache and any required native build tools to a disconnected test environment. In the second checkout run

```sh
node scripts/fn-reproduce.mjs offline "$HOME/fusion-cache"
node scripts/fn-reproduce.mjs verify "$HOME/fusion-cache"
node packages/cli/bin.mjs run --help
```

Offline restore uses a frozen lockfile. Verification runs the static gates, forced workspace build, type checks, lint, focused Vitest, full suite and launch help in sequence. A failure stops later stages. Run the runtime checks below separately. The verification script supplies no provider tokens. Keep the build environment disconnected because package-manager offline flags alone cannot confine lifecycle scripts. The CLI help command starts no assignment.

## Runtime prerequisites

Use an existing dedicated test host with working Linux namespaces, system Python 3, libseccomp.so.2, util-linux, a trusted controller and an operator-delegated cgroup hierarchy. The restricted v2 path expects /sys/fs/cgroup/fusion-workers with memory, pids and cpu enabled for children. Run controllers in a separate leaf under that delegation with the required migration rights. The delegation root must be free of resident processes. The test account needs directory locks, group creation and removal, readable controller events, writable child controls including memory.swap.max, and cgroup.kill for populated cleanup. Never bind the controller or delegation into a worker. Use the same host delegation for all runs. A second independent delegation would have its own capacity. Reserve additional CPU, memory, processes and disk space for the controller and system.

On an **idle** test delegation run

```sh
node --experimental-transform-types scripts/fn-admission-audit.mjs
node --experimental-transform-types scripts/fn-provenance-audit.mjs
node --experimental-transform-types scripts/fn-worker-audit.mjs
node --experimental-transform-types scripts/fn-runtime-audit.mjs
node --experimental-transform-types scripts/fn-cgroup-acceptance.mjs
```

The runtime audit needs host IPv6 loopback as a positive control. It uses synthetic credentials and tests detached processes after success and timeout. Without delegation it also checks pre-session refusal with import stubs. It cannot prove resource enforcement.

The v2 test is deliberately adversarial. It runs bounded workloads, intentionally hits a small test group's OOM and process limits and kills its own test controller. It requires successful startup probes, including an increase in the parent CPU throttle count during simultaneous work. It checks successful single-worker controls, pressure events under contention, rejection of a second controller at a one-slot test ceiling, removal of a populated orphan and slot reuse. It exits 77 when v2 delegation is missing. Any nonzero exit blocks a positive result. If interrupted, inspect the dedicated hierarchy and operator state before retrying. Never remove an active controller's group or override the admission checks.

## System tool evidence

- The distribution supplies `flock` and `unshare` from [util-linux](https://github.com/util-linux/util-linux). See the [flock manual](https://man7.org/linux/man-pages/man1/flock.1.html) and [upstream release directory](https://www.kernel.org/pub/linux/utils/util-linux/v2.41/).
- This engineering host reported util-linux 2.41.5. Its installed /usr/bin/flock had SHA-256 `231d0d5879ff18acd8edcedb791be807cc7507df4dcfd7a17269d54bbeef21e1`. This identifies one distribution binary. Validate the installed package through the target distribution.
- The [kernel cgroup v2 documentation](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v2.html) describes delegation, hierarchical events and cgroup.kill. Legacy v1 has separate controllers and PID-based cleanup, which has a residual PID reuse race. Validate v2 independently for the restricted target.
