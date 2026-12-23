# Installation evidence and portability limits

This page records where `@runfusion/fusion` has actually been installed and run, what was checked, and what is not yet known. It covers installing Fusion itself. Preparing the repositories Fusion works on is covered elsewhere. Use [Clean-host install and release gates](./clean-host-install.md) for the procedure and host prerequisites.

Only Linux x86_64 has been tested. **No macOS, Windows, ARM or musl (Alpine) host has been tested.** Do not read the platform binaries in the package (below) as support for those platforms.

## Prerequisites the CLI now diagnoses

| Missing prerequisite | What the operator sees |
|---|---|
| Node.js older than `engines.node` (`>=22.19.0`) | The launcher stops before any bundled code loads: `Fusion requires Node.js >=22.19.0, but this is Node.js <version> (<path>)`, followed by install guidance. Exit 1. npm and pnpm only *warn* about `engines`, so this check is the enforcement. |
| Git absent or not executable | Project setup (`fn init`, registration) fails closed: `Git is required but could not be run (spawn <path> ENOENT\|EACCES). Install Git …`. |
| CLI build output missing in a source checkout | `Fusion CLI build output is missing at <path>. Run pnpm build …` (unchanged). |

These still have no specific diagnostic:

- **Running as root.** `fn init` and `pnpm smoke:boot` fail inside embedded PostgreSQL (`initdb: could not create directory …: Permission denied`). Run Fusion as an ordinary user.
- **Loopback down or blocked.** The embedded database binds `127.0.0.1`. In a network namespace whose `lo` is down, `fn init` fails with `connect ENETUNREACH 127.0.0.1:<port>`.

## Tested environments

Each environment is listed separately. Two runs on the same provider and image are not independent hosts.

| ID | Kind | OS / kernel | Runtime | Fusion source | What was checked |
|---|---|---|---|---|---|
| GH-A | Fresh GitHub-hosted runner VM (job 157972503988, run 51151375504) | Ubuntu (GitHub-hosted image) | Node 22, pnpm 10.33.0 | `8ae15b243` | Built from a clean checkout and packed. Tarball sha256 `af315763a7eee8745b6085b1567909fcadd4bba66029929699608dc2ea734920`, `engineDirty:false`. The installed `fn run --help` ran with 0 outbound connection attempts. |
| GH-B | A second fresh GitHub-hosted runner VM (job 157980749112, same run) | Same provider and image family as GH-A | Same | `8ae15b243` | Byte-identical tarball (same sha256). An independent run, 51144530046, produced the same Host B digest. |
| C-1 | Container (this cloud session; no bubblewrap sandbox available, `detectSandbox → none`) | Ubuntu 24.04.5 LTS, Linux 6.18.44 x86_64, git 2.43.0 | Node v22.24.0, pnpm 10.33.0 (offline store), npm 10.9.9 | `bf00dee92` (this branch) | See the C-1 record below. |

GH-A and GH-B are separate virtual machines from one provider and image family. They are **not** separate physical hosts, operating systems or architectures. C-1 is a container. It is not a VM and it is not a clean OS install.

## C-1 record (2026-12-23 UTC)

Every step ran with networking removed (`unshare -n`; for steps that start embedded PostgreSQL, only `lo` was brought up), a scrubbed environment (`env -i`) and a fresh `HOME`.

1. **Clean checkout install:** `pnpm install --offline --frozen-lockfile --store-dir <store>` passed (lockfile unchanged).
2. **Build and pack from a clean tree:** `pnpm build && pnpm --filter @runfusion/fusion pack` passed. `git status --porcelain` was empty, and the build stamp recorded `engineCommit bf00dee927b88264e5fc2c6c23c7515e828c951d` with `engineDirty:false`.
   - Artifact: `runfusion-fusion-0.78.0-beta.9.tgz`, 27,128,246 bytes, sha256 `c2e55b1d1595680d0e4d4448e3df5be7b248959e6249fef555c81815777d07bf`. It is release-shaped (desktop runtime and plugin SDK declarations present).
3. **Install from the artifact, outside the source tree:** `node scripts/verify-installed-cli.mjs --tarball <tgz> --expect-head bf00dee9… --offline --npm-cache <copy of an authenticated cache>`.
   - The npm global install into a fresh prefix passed, and `npm ls` reported a complete tree.
   - `fn --help`, `fn run --help` and `fn --version` (`0.78.0-beta.9`) all passed.
   - Receipt sha256: `5b1ad324b07958353556e39896c20c80a451525091f1c056ad0e378a58a9de58`.
   - The verifier **failed one check**. `fn run` without a spending ceiling is still refused with exit 2 before any model call, but it now leaves an empty run directory behind. The cause is the run-ownership lease (`b9f66f1e7`), which creates the directory before the policy check. That commit landed after the last passing local verification (`ce0eb628b`). The verifier is unchanged, and the finding is reported to the owner of the autonomous-run pipeline.
4. **Configuration initialization:** run as an unprivileged user in a fresh repository, `fn init --name smoke --skip-onboarding` started embedded PostgreSQL and registered the project, writing `.fusion/project.json`.
5. **Offline deterministic smoke:** `fn task create "…"` then `fn task list` created and listed `KB-001` with no model or network access.
6. **Missing-prerequisite diagnostics on the installed artifact:**
   - With Node reported as `20.11.1`, the launcher printed the preflight message and exited 1.
   - With `/usr/bin/git` made non-executable in a private mount namespace, the build before this branch's Git change failed with the raw `spawn /usr/bin/git EACCES`. The Git diagnostic above is covered by unit tests on this branch, not by a second packaged run.

## Machine-specific values in the artifact

- **Engine build stamp:** records the absolute path of the build machine's `provenance.ts` (on CI, under `/srv/fusion-pack-<sha>/`). An installed CLI only records it. The cross-checkout comparison runs only from a source checkout. It is provenance metadata, not a runtime dependency. The reproducible-build workflow pins this path, so independent hosts still produce identical bytes.
- **Platform-specific dependencies:** the package bundles platform builds of `agent-browser` (darwin, linux, linux-musl and win32 for x64/arm64) and pulls in `@embedded-postgres/<platform>` and the optional `sherpa-onnx-node`. Only the linux-x64 variants have run.
- **Global `agent-browser` link:** on a global npm install, the `agent-browser` dependency's postinstall repoints the global `agent-browser` link at its native `agent-browser-linux-x64` binary instead of Fusion's `agent-browser.mjs` wrapper, which prepares the Fusion-managed browser environment. This happened in C-1 and in the earlier `ce0eb628b` install. It is reported to the browser-runtime owner and is not changed here.

## Not yet established

- A second independently prepared environment for the `bf00dee92` artifact. C-1 is the only environment that ran it. No second-host result is claimed.
- Any macOS, Windows, ARM64, musl, cgroup v2 or IPv6 host. See also [Not verifiable on the verified host](./clean-host-install.md#not-verifiable-on-the-verified-host).
- Installation from a public registry. Nothing has been published, and publishing requires operator authorization.
- `fn run` with the worker sandbox on an installed artifact in C-1, which has no bubblewrap. That was covered on GitHub-hosted runners only.
