# Clean-host install and release gates

<!--
FNXC:ReleaseInstall 2026-12-22-04:36:
D-H (DealSpec#23) requires reproducible operator installation instructions verified on a clean host.
Every command below was run on the host described in "Verified host"; evidence lives in dealspec-pilot fusion/rc/clean-host/.

FNXC:ReleaseInstall 2026-12-22-06:21:
RC3 remediation (DealSpec#23) requires the Node heap requirement, reproducible build commands, a corrected interpreter preflight, and an offline full-package build.
Evidence lives in dealspec-pilot fusion/rc3/remediation/claude-4/.
-->

These are the exact steps that took a fresh Linux host to a verified Fusion build and an installed `fn` CLI. Every gate below was run that way. Raw logs, exit codes and durations are in dealspec-pilot `fusion/rc/clean-host/`.

## Verified host

- Linux 6.18 x86_64, 4 vCPU, 15 GiB RAM.
- Node v22.24.0. The `engines` floor is `>=22.19.0`.
- pnpm 10.33.0, activated through corepack 0.37.0.
- Unprivileged user `fnprobe` for the boot smoke, the gate suites, the engine suite and the packaged-CLI checks.
- Outbound HTTPS goes through a TLS-terminating proxy. Its CA is supplied with `NODE_EXTRA_CA_CERTS`.

## Host prerequisites

1. **A non-root user.** Run the boot smoke and the test suites as an ordinary user. Run as root, the embedded-postgres `initdb` cannot enter the 0700 temporary directories the boot smoke creates, and `pnpm smoke:boot` fails with `Permission denied`. Nothing is wrong with the product.
2. **`/usr/bin/python3` must resolve to a real CPython 3.12 binary along a path the sandbox can see.** The autonomous-run worker sandbox (both the bwrap and the unshare backends) mounts only `/bin`, `/lib`, `/lib64`, `/usr/bin`, `/usr/lib`, `/usr/lib64` and two `/usr/share` directories. A Debian `update-alternatives` link (`/usr/bin/python3 -> /etc/alternatives/python3 -> ...`) dangles inside the sandbox. The sandbox self-test then fails with `setpriv: failed to execute /usr/bin/python3: No such file or directory`, and every sandboxed run fails closed. Fix the host. Do not widen the sandbox mounts.

   Preflight. It follows every symlink hop and exits 1 if any hop leaves the sandbox-visible directories, or if the interpreter is not 3.12. A `readlink -f` check is not enough: on the RC3 host it reported `/usr/bin/python3.13`, inside `/usr/bin`, while the intermediate `/etc/alternatives/python3` hop is invisible to the sandbox. From a checkout, run the repository check, whose mount list is drift-tested against `packages/engine/src/autonomous-run/sandbox.ts`:

   ```bash
   node scripts/check-sandbox-interpreter.mjs
   ```

   On a host without a checkout, the equivalent shell one-liner:

   ```bash
   sh -c 'p=/usr/bin/python3; while [ -L "$p" ]; do t=$(readlink "$p"); case "$t" in /*) p=$t ;; *) p=$(dirname "$p")/$t ;; esac; case "$p" in /bin/*|/lib/*|/lib64/*|/usr/bin/*|/usr/lib/*|/usr/lib64/*) ;; *) echo "INCOMPATIBLE: /usr/bin/python3 resolves through $p, outside the Fusion sandbox mounts"; exit 1 ;; esac; done; [ -x "$p" ] || { echo "INCOMPATIBLE: $p is not executable"; exit 1; }; v=$("$p" -c "import sys; print(\"%d.%d\" % sys.version_info[:2])"); [ "$v" = 3.12 ] || { echo "INCOMPATIBLE: $p is Python $v, expected 3.12"; exit 1; }; echo "OK: /usr/bin/python3 -> $p (Python $v)"'
   ```

   On a host that fails the preflight but has `/usr/bin/python3.12` installed, make the link point there directly:

   ```bash
   sudo ln -sfn python3.12 /usr/bin/python3
   ```

3. **cgroup delegation for the unprivileged user** (enforced per-command limits). On a cgroup v1 host, chown `memory`, `pids` and `cpu` `fusion-workers` groups to that user. Delegation does not survive a reboot or container restart.
4. **A Node heap of at least 8 GiB for typecheck and build.** Node's default old-space limit on the verified host is about 2 GiB (`node -e "console.log(require('v8').getHeapStatistics().heap_size_limit/2**20)"` printed 2096 under `env -i`). `pnpm typecheck` and `pnpm build` then abort in the engine `tsc` step with exit 134 (`FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory`). Export the limit in the same scrubbed environment that runs the gates:

   ```bash
   export NODE_OPTIONS=--max-old-space-size=8192
   ```

   The host needs about 8 GiB of free memory for this. It is a build-tool requirement, not a runtime one; the installed CLI runs with the default heap.
5. **PostgreSQL for the pg merge-gate suites.** CI runs a `postgres:15` service on `localhost:5432`. Without a server, `test:pg-gate` skips all 10 of its tests and still exits 0, so read it as a skip, not a pass. Set `FUSION_PG_TEST_URL_BASE=postgresql://postgres:postgres@localhost:5432` and `PGPASSWORD=postgres`.

## Install (reproducible, integrity-pinned)

`scripts/fn-reproduce.mjs` checks the lockfile digest, the package manager, the architecture, Node and the workspace digest before it touches anything.

```bash
node scripts/fn-reproduce.mjs fetch /absolute/cache
```

Fetch is the only mode that reads the network. It inherits the proxy and CA variables (`HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, ...), and its receipt is bound to the current commit, so fetch again after every new commit. Then install with networking disabled:

```bash
node scripts/fn-reproduce.mjs offline /absolute/cache
```

Offline mode sets `ELECTRON_SKIP_BINARY_DOWNLOAD=1`. Before that, electron's allowed postinstall downloaded its binary from github.com. To prove an install never touches the network, run it under `unshare -n` with `strace -f -e trace=connect` and confirm zero inet `connect()` calls.

Never pass `--no-frozen-lockfile` and never skip integrity checks. The lockfile has no `codeload.github.com` tarballs and no resolutions without integrity.

## Gates

Run these from the repository root after the offline install, with the heap limit from prerequisite 4:

```bash
export NODE_OPTIONS=--max-old-space-size=8192
pnpm lint
pnpm typecheck
pnpm build
pnpm smoke:boot
pnpm test:gate
```

`pnpm build` builds the full CLI package when `CI=true` (or `CI=1`), when `FUSION_CLI_FULL_PACKAGE=1`, or under `npm_lifecycle_event=prepack`; `FUSION_CLI_FULL_PACKAGE=0` forces the fast local build. Choose the mode explicitly so two runs build the same thing:

```bash
FUSION_CLI_FULL_PACKAGE=1 pnpm build   # release-shaped: desktop runtime, staged plugins, full DTS
FUSION_CLI_FULL_PACKAGE=0 pnpm build   # fast local: bin.js, extension.js and migrations only
```

The full build stages the desktop production closure with `pnpm deploy --frozen-lockfile` from the store that the frozen install used, so it runs with networking disabled. Before the RC3 remediation it used `pnpm deploy --legacy`, which re-resolved every dependency from registry metadata: offline it failed with `ERR_PNPM_NO_OFFLINE_META`, and online it could stage versions the lockfile never pinned.

Run `smoke:boot` and `test:gate` as the non-root user, with PostgreSQL reachable as described above. Run the autonomous-run engine regression on its own, with nothing else running, from `packages/engine`:

```bash
node_modules/.bin/vitest run src/autonomous-run/__tests__/ --maxWorkers=3
```

## CLI package

```bash
pnpm --filter @runfusion/fusion build:package
pnpm --filter @runfusion/fusion pack
npm install -g --prefix "$(mktemp -d)" ./runfusion-fusion-<version>.tgz
```

Never run `pnpm release`, `npm publish`, `changeset publish` or create git tags as part of this procedure. Releasing is a human-operator action.

The global install reads dependencies from registry.npmjs.org, so give npm the proxy CA (`npm_config_cafile`) at a path the installing user can read. During install, `ssh2`'s optional `cpu-features` addon runs node-gyp, which tries to download Node headers from nodejs.org. Where that host is blocked, the download fails and npm skips the optional addon. The install still succeeds.

Checks on the installed CLI:

- `fn --help` and `fn run --help` list the run flags.
- `fn run` with no credentials and no `--max-cost-usd` exits 2 with the spending-guard message before cloning anything. Under `unshare -n` with `strace`, no `connect()` reaches a model provider.
- The packaged engine build stamp names the built commit and has no `-dirty` suffix.

## Removed from the restricted distribution: WhatsApp Chat

The bundled WhatsApp Chat plugin is excluded from this distribution's pnpm workspace, the CLI bundle and every bundled-plugin registry. This was the lead's decision in DealSpec#23.

- **Why.** Its dependency `@whiskeysockets/baileys@6.17.16` pulled two git-hosted tarballs from `codeload.github.com` with no integrity hash. That made a pinned clean install impossible on a host with a restricted GitHub policy. That Baileys version is also npm-deprecated for a message-spoofing vulnerability (GHSA-qvv5-jq5g-4cgg).
- **What stays.** The plugin source remains under `plugins/fusion-plugin-whatsapp-chat/`. `scripts/check-workspace-package-graph.mjs` carries one explicit exclusion for that directory; every other unglobbed package still fails the gate. `Dockerfile` still copies the plugin's `package.json`, which has no effect on the install.
- **Known residual behavior.** The PostgreSQL schema hook `whatsappPluginSchemaInit` still runs on every schema apply. Its DDL is idempotent, and it protects existing operator data and the sqlite→pg migration, so it is kept on purpose.
- **How it could return.** A patched Baileys release that resolves from the npm registry with integrity, followed by re-adding the workspace entry, the CLI bundle entry and the registry entries, and a full clean-host revalidation.

## Recorded environments

Each tested environment, its artifact hashes and the remaining portability limits are recorded in [Installation evidence and portability limits](./install-portability.md).

## Not verifiable on the verified host

cgroup v2 enforcement and IPv6. The host has a hybrid cgroup layout with v1 controllers, and its unified hierarchy carries only `hugetlb`. It has no IPv6 stack (`/proc/net/if_inet6` is absent). Both remain open for a host that has them.
