// FNXC:AutonomousRunSandbox 2026-12-22-01:44: repeatable restricted-release dependencies.
// Run only on a trusted Fusion checkout. No target repository or model credentials.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const [mode, folder] = process.argv.slice(2);
assert(["fetch", "offline", "verify"].includes(mode) && folder && isAbsolute(folder),
  "usage: node scripts/fn-reproduce.mjs fetch|offline|verify /absolute/cache");
const repo = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
process.chdir(repo);
assert.equal(process.platform, "linux");
const manager = JSON.parse(readFileSync("package.json")).packageManager;
assert.equal(manager, "pnpm@10.33.0", "review the acquisition procedure before changing pnpm");
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const lock = digest("pnpm-lock.yaml");
// FNXC:ReleaseInstall 2026-12-22-03:49: lockfile pin updated after the WhatsApp Chat plugin left the workspace (DealSpec#23); every remaining resolution carries an integrity hash and none is a codeload.github.com tarball.
assert.equal(lock, "b935023ee408d059c9304ab2ded54f1ab19720255498fdd73fe28cefe7c1d431", "unexpected lockfile");
mkdirSync(folder, { recursive: true, mode: 0o700 });
const cache = realpathSync(folder);
assert(cache !== repo && !cache.startsWith(repo + sep), "cache must be outside checkout");
const bin = join(cache, "bin");
const store = join(cache, "store");
const env = {
  PATH: bin + ":" + dirname(process.execPath) + ":/usr/bin:/bin", HOME: join(cache, "home"), TMPDIR: join(cache, "tmp"),
  COREPACK_HOME: join(cache, "corepack"), COREPACK_ENABLE_NETWORK: mode === "fetch" ? "1" : "0",
  COREPACK_DEFAULT_TO_LATEST: "0", CI: "true", LANG: "C.UTF-8", GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", npm_config_userconfig: "/dev/null",
  npm_config_offline: mode === "fetch" ? "false" : "true",
  /*
  FNXC:ReleaseInstall 2026-12-22-06:57:
  RC3 validation (DealSpec#23): with the scrubbed environment Node's default old-space limit is about 2 GiB on a 15 GiB host, and `verify`'s typecheck and build exit 134 in engine tsc.
  A fixed limit keeps the gate reproducible across hosts; it is a build-tool setting, not an acquisition input, so it is not part of the cache receipt.
  */
  NODE_OPTIONS: "--max-old-space-size=8192",
};
/*
FNXC:ReleaseInstall 2026-12-22-03:52:
Clean-host D-H: run inside a network namespace with no interfaces, `offline` failed because electron's allowed postinstall downloads its runtime binary from github.com (getaddrinfo EAI_AGAIN github.com).
On a networked host the same step silently reached the network, so "offline" was not offline. The binary is not a pnpm store artifact and no release gate launches Electron.
Every install mode skips that download so the reproducible install is exactly the lockfile closure; desktop packaging fetches its runtime separately.
*/
env.ELECTRON_SKIP_BINARY_DOWNLOAD = "1";
/*
FNXC:AutonomousRunSandbox 2026-12-22-03:41:
Clean-host D-H: `fetch` failed on a host whose only egress is a TLS-re-terminating proxy, because the scrubbed environment dropped the operator's CA bundle (corepack: "Error when performing the request to https://registry.npmjs.org/pnpm/-/pnpm-10.33.0.tgz").
Only `fetch` may reach the network, so only `fetch` inherits this fixed allowlist of proxy and CA trust variables; `offline` and `verify` keep the fully scrubbed environment.
None of these values enters the cache receipt, so cache identity is unchanged.
*/
const NETWORK_TRUST_VARS = ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy",
  "npm_config_https_proxy", "npm_config_noproxy", "npm_config_cafile"];
if (mode === "fetch") {
  for (const name of NETWORK_TRUST_VARS) if (process.env[name]) env[name] = process.env[name];
}
for (const p of [bin, env.HOME, env.TMPDIR]) mkdirSync(p, { recursive: true, mode: 0o700 });
function run(command, args, capture = false) {
  console.log("+", command, ...args);
  const result = spawnSync(command, args, { env, encoding: "utf8", stdio: ["ignore", capture ? "pipe" : "inherit", "inherit"] });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, command + " failed " + (result.signal ?? result.status));
  return result.stdout?.trim();
}
const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], true);
const head = git("rev-parse", "--verify", "HEAD^{commit}");
assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "", "use a clean checkout");
if (mode !== "verify") {
  assert(!existsSync("node_modules") && !existsSync("packages/cli/dist"), "use separate fresh checkouts for fetch and offline");
}
const info = { head, lock, manager, arch: process.arch, node: process.version,
  corepack: run("corepack", ["--version"], true), workspace: digest("pnpm-workspace.yaml") };
console.log(info);
run("corepack", ["enable", "--install-directory", bin, "pnpm"]);
if (mode === "fetch") run("corepack", ["prepare", manager, "--activate"]);
assert.equal(run("pnpm", ["--version"], true), manager.slice(5));
const receipt = join(cache, "inputs.json");
if (mode === "fetch") {
  run("pnpm", ["fetch", "--ignore-scripts", "--store-dir", store]);
  assert.equal(digest("pnpm-lock.yaml"), lock);
  writeFileSync(receipt, JSON.stringify(info) + "\n");
} else {
  assert.deepEqual(JSON.parse(readFileSync(receipt)), info, "cache identity mismatch");
  if (mode === "offline") {
    run("pnpm", ["install", "--offline", "--frozen-lockfile", "--store-dir", store]);
  } else {
    // The static runner always waits for all four validators. Never skip a failed stage.
    run(process.execPath, ["scripts/run-static-gate-checks.mjs"]);
    run("pnpm", ["run", "build", "--force"]);
    run("pnpm", ["typecheck"]);
    run("pnpm", ["lint"]);
    run("pnpm", ["--filter", "@fusion/engine", "exec", "vitest", "run",
      ...["provenance", "worker-limits", "run-admission", "worker-limits-required", "sandbox"]
        .map(name => "src/autonomous-run/__tests__/" + name + ".test.ts")]);
    run("pnpm", ["test:full"]);
    run(process.execPath, ["packages/cli/bin.mjs", "run", "--help"]);
  }
}
assert.equal(digest("pnpm-lock.yaml"), lock);
assert.equal(git("diff", "--name-only", "HEAD"), "", "tracked files changed");
console.log("PASS", mode, head);
