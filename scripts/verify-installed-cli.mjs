#!/usr/bin/env node
/*
FNXC:ReleaseInstall 2026-12-22-09:10:
RC3 packaging (DealSpec#23, runbook §5): installed-CLI identity was checked by hand, so each host recorded a slightly different procedure and the result could not be compared.
This script verifies one packed `@runfusion/fusion` tarball the way an operator installs it and writes a machine-readable receipt:
- the archive is release-shaped (full CLI package: desktop runtime and plugin SDK declarations present), with its size and sha256;
- it installs into a fresh prefix and HOME with a scrubbed environment (`--offline` with `--npm-cache` for a host without registry access; the cache is an input the operator must authenticate);
- the installed `fn --help` and `fn run --help` start;
- the bundled engine build stamp names exactly the expected commit with `engineDirty` false (one stamp, no fast-mode or dirty build);
- a paid run without a spending ceiling is refused (exit 2) before a run directory exists;
- optionally (`--credential-check`, needs the run sandbox and a compatible `/usr/bin/python3`), a fully authorized run without OPENAI_API_KEY is refused at the credential check with zero spend.
It never publishes, never makes model calls, and never weakens a gate; network isolation (for example `unshare -n` with `strace -f -e trace=connect`) is applied by the caller so connect attempts are observed outside this process.
*/
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Archive entries a release-shaped (full) CLI package must contain; a fast-mode build lacks the desktop runtime and SDK declarations. */
export const REQUIRED_ENTRIES = ["package/package.json", "package/bin.mjs", "package/dist/bin.js", "package/dist/plugin-sdk/index.d.ts"];
export const FULL_PACKAGE_PREFIX = "package/dist/desktop/";

/** Missing required entries and whether the archive carries the full-package desktop runtime. */
export function checkArchiveEntries(entries) {
  const set = new Set(entries);
  return { missing: REQUIRED_ENTRIES.filter((e) => !set.has(e)), fullPackage: entries.some((e) => e.startsWith(FULL_PACKAGE_PREFIX)) };
}

/*
FNXC:ReleaseInstall 2026-12-22-10:03:
esbuild re-prints the replaced stamp as a single-quoted literal ('{"engineSourceFile":…}'), while other emitters keep the double-quoted JSON.stringify form; both are accepted.
*/
const STAMP_LITERALS = [/'(\{"engineSourceFile"(?:[^'\\]|\\.)*\})'/g, /"(\{\\"engineSourceFile\\"(?:[^"\\]|\\.)*\})"/g];
const JS_ESCAPES = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };
/** Decodes the simple escapes a bundler emits inside a quoted string literal. */
const unescapeLiteral = (body) => body.replace(/\\(.)/g, (_, c) => JS_ESCAPES[c] ?? c);

/** Engine build stamps embedded in bundled JavaScript (the replaced `__FUSION_ENGINE_BUILD_STAMP__` string literal), de-duplicated. */
export function extractBuildStamps(sources) {
  const found = new Map();
  for (const source of sources) {
    for (const pattern of STAMP_LITERALS) {
      for (const match of source.matchAll(pattern)) {
        const stamp = JSON.parse(unescapeLiteral(match[1]));
        found.set(JSON.stringify(stamp), stamp);
      }
    }
  }
  return [...found.values()];
}

/** Problems with the stamps for an expected commit; empty means exactly one clean stamp at that commit. */
export function stampProblems(stamps, expectedHead) {
  if (stamps.length === 0) return ["no engine build stamp in the installed bundle (unbundled or fast-mode build)"];
  if (stamps.length > 1) return [`${stamps.length} different engine build stamps in the installed bundle`];
  const [stamp] = stamps;
  const problems = [];
  if (stamp.engineCommit !== expectedHead) problems.push(`engineCommit ${stamp.engineCommit ?? "missing"} is not the expected ${expectedHead}`);
  if (stamp.engineDirty !== false) problems.push(`engineDirty is ${stamp.engineDirty} (the package must be built from a clean checkout)`);
  return problems;
}

/*
FNXC:ReleaseInstall 2026-12-22-10:26:
R-08 (register decision): the Host B offline install reads an npm cache that Host A built outside the workspace lockfile, so the receipt identifies that cache and the dependency tree npm actually installed.
The digest covers cacache content and index files (sorted relative path and sha256 of each) and excludes npm's own `_logs` and update-notifier stamp, which change on every run.

FNXC:ReleaseInstall 2026-12-22-10:29:
Measured: an offline `npm install` rewrites cacache `index-v5` buckets (473 files) and never `content-v2`, so the full digest differs before and after an install.
`contentSha256` covers only the content-addressed `_cacache/content-v2` tree and is the stable identity of the cache; Host B extracts the authenticated archive fresh for every install.
*/
const NPM_CACHE_VOLATILE = new Set(["_logs", "_update-notifier-last-checked"]);

/** Order-independent digests of an npm cache directory (whole tree, and content-addressed store only): sha256 over sorted "path\0sha256\n" lines. */
export function npmCacheDigest(root) {
  const lines = [];
  const walk = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!rel && NPM_CACHE_VOLATILE.has(entry.name)) continue;
      const path = join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path, relPath);
      else if (entry.isFile()) lines.push(`${relPath}\0${createHash("sha256").update(readFileSync(path)).digest("hex")}\n`);
    }
  };
  if (existsSync(root)) walk(root, "");
  lines.sort();
  const content = lines.filter((line) => line.startsWith("_cacache/content-v2/"));
  const digest = (list) => createHash("sha256").update(list.join("")).digest("hex");
  return { files: lines.length, sha256: digest(lines), contentFiles: content.length, contentSha256: digest(content) };
}

/** Synthetic repository and complete operator scope for the credential check (same shape as the engine's offline calculator scenario). */
const CALC = "def add(a, b):\n    return a + b\n";
const CALC_TEST = "import unittest\nfrom calc import add\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n";
const SUBTRACT_CLI = "import os, sys\nsys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))\nimport calc\nf = getattr(calc, 'subtract', None)\nprint(f(int(sys.argv[1]), int(sys.argv[2])) if f else 'no subtract')\n";
const TASK = "Add a subtract(a, b) function to the calculator with unit tests.";

function parseArgs(argv) {
  const out = { flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (["--offline", "--credential-check"].includes(arg)) out.flags.add(arg);
    else if (["--tarball", "--expect-head", "--out", "--npm-cache"].includes(arg)) out[arg.slice(2)] = argv[++i];
    else throw new Error(`unknown argument ${arg}`);
  }
  for (const name of ["tarball", "expect-head", "out"]) if (!out[name]) throw new Error(`--${name} is required`);
  for (const name of ["tarball", "out", "npm-cache"]) if (out[name] && !isAbsolute(out[name])) throw new Error(`--${name} must be an absolute path`);
  if (!/^[a-f0-9]{40}$/.test(out["expect-head"])) throw new Error("--expect-head must be a full 40-character commit");
  if (out.flags.has("--offline") && !out["npm-cache"]) throw new Error("--offline needs --npm-cache <authenticated npm cache directory>");
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const out = args.out;
  if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} must be empty or absent (a receipt is never reused)`);
  for (const dir of ["logs", "home/tmp", "prefix"]) mkdirSync(join(out, dir), { recursive: true });
  const home = join(out, "home");
  const prefix = join(out, "prefix");
  const nodeDir = dirname(process.execPath);
  const baseEnv = {
    PATH: `${join(prefix, "bin")}:${nodeDir}:/usr/bin:/bin`, HOME: home, TMPDIR: join(home, "tmp"), LANG: "C.UTF-8", PI_OFFLINE: "1", FUSION_QUIET: "1",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
  };
  const receipt = { tool: "verify-installed-cli", utc: new Date().toISOString(), expectedHead: args["expect-head"], node: process.version, steps: [], problems: [] };
  const step = (name, command, commandArgs, env, expect) => {
    const result = spawnSync(command, commandArgs, { env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60_000 });
    const text = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    writeFileSync(join(out, "logs", `${name}.log`), `$ ${command} ${commandArgs.join(" ")}\n${text}`);
    const entry = { name, exit: result.status, signal: result.signal ?? undefined };
    const problem = result.error ? String(result.error) : expect(result, text);
    if (problem) { entry.problem = problem; receipt.problems.push(`${name}: ${problem}`); }
    receipt.steps.push(entry);
    return { result, text };
  };

  // Archive identity and shape.
  const bytes = readFileSync(args.tarball);
  receipt.tarball = { path: args.tarball, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  const listing = step("archive-list", "tar", ["-tzf", args.tarball], baseEnv, (r) => (r.status === 0 ? undefined : "cannot list the archive"));
  const shape = checkArchiveEntries(listing.text.split("\n").filter(Boolean));
  receipt.tarball.releaseShaped = shape.fullPackage && shape.missing.length === 0;
  if (shape.missing.length) receipt.problems.push(`archive is missing ${shape.missing.join(", ")}`);
  if (!shape.fullPackage) receipt.problems.push("archive has no dist/desktop/ (fast-mode build, not the release-shaped package)");

  // Install into a fresh prefix.
  const npmCli = join(nodeDir, "npm");
  // npm refuses one file as both user and global config, so each gets its own empty file inside the receipt directory.
  for (const rc of ["user.npmrc", "global.npmrc"]) writeFileSync(join(out, rc), "");
  const npmEnv = { ...baseEnv, npm_config_userconfig: join(out, "user.npmrc"), npm_config_globalconfig: join(out, "global.npmrc"), npm_config_cache: args["npm-cache"] ?? join(out, "npm-cache"),
    npm_config_audit: "false", npm_config_fund: "false", npm_config_update_notifier: "false", ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
    ...(args.flags.has("--offline") ? { npm_config_offline: "true" } : {}) };
  if (!args.flags.has("--offline")) {
    for (const name of ["HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS", "npm_config_cafile"]) if (process.env[name]) npmEnv[name] = process.env[name];
  }
  receipt.install = { prefix, offline: args.flags.has("--offline"), npmCache: { path: npmEnv.npm_config_cache, before: npmCacheDigest(npmEnv.npm_config_cache) } };
  step("npm-install-global", npmCli, ["install", "-g", "--prefix", prefix, args.tarball], npmEnv, (r) => (r.status === 0 ? undefined : "npm install failed"));
  receipt.install.npmCache.after = npmCacheDigest(npmEnv.npm_config_cache);
  // The installed tree is the provenance of the CLI's runtime dependencies (npm resolved them at Host A time, outside pnpm-lock.yaml).
  const tree = step("npm-ls-installed", npmCli, ["ls", "-g", "--all", "--json", "--prefix", prefix], npmEnv, (r) => (r.status === 0 ? undefined : "npm ls reported a missing or invalid dependency"));
  writeFileSync(join(out, "npm-ls-installed.json"), tree.result.stdout ?? "");
  receipt.install.dependencyTree = { file: "npm-ls-installed.json", sha256: createHash("sha256").update(tree.result.stdout ?? "").digest("hex") };
  const pkgDir = join(prefix, "lib", "node_modules", "@runfusion", "fusion");
  const fn = join(prefix, "bin", "fn");
  if (!existsSync(fn)) {
    receipt.problems.push("installed fn executable missing");
  } else {
    receipt.install.version = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).version;
    const runEnv = { ...baseEnv };
    step("fn-help", fn, ["--help"], runEnv, (r) => (r.status === 0 ? undefined : "fn --help failed"));
    step("fn-run-help", fn, ["run", "--help"], runEnv, (r, t) => (r.status === 0 && t.includes("--source-scope") ? undefined : "fn run --help failed or lacks the run options"));

    // Build stamp of the installed bundle.
    const sources = [];
    const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith(".js") && statSync(p).size < 64 * 1024 * 1024) sources.push(readFileSync(p, "utf8")); } };
    walk(join(pkgDir, "dist"));
    const stamps = extractBuildStamps(sources);
    receipt.buildStamp = stamps.length === 1 ? { buildCommit: stamps[0].engineCommit, buildDirty: stamps[0].engineDirty, builtAt: stamps[0].builtAt, version: stamps[0].engineVersion } : { count: stamps.length };
    receipt.problems.push(...stampProblems(stamps, args["expect-head"]).map((p) => `build stamp: ${p}`));

    // Missing spending authorization: refused before any run directory exists.
    const runs = join(out, "runs-spending");
    step("refuse-without-spending-ceiling", fn, ["run", "--repo", join(out, "no-such-repo"), "--task", "t", "--model", "openai/verify-model", "--runs-dir", runs], runEnv,
      (r, t) => (r.status !== 2 ? `expected exit 2, got ${r.status}` : !t.includes("refusing a paid run without a spending ceiling") ? "spending-guard message absent" : existsSync(runs) && readdirSync(runs).length ? "a run directory was created before the refusal" : undefined));

    if (args.flags.has("--credential-check")) credentialCheck(out, fn, runEnv, step, receipt);
    else receipt.credentialCheck = "not run (pass --credential-check on a host with the run sandbox and a compatible /usr/bin/python3)";
  }
  receipt.result = receipt.problems.length ? "FAIL" : "PASS";
  writeFileSync(join(out, "receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(`${receipt.result} verify-installed-cli ${receipt.tarball.sha256} head=${args["expect-head"]}${receipt.problems.length ? `\n- ${receipt.problems.join("\n- ")}` : ""}`);
  process.exitCode = receipt.problems.length ? 1 : 0;
}

/** A fully authorized run (spending ceiling, prices, valid scope with behavioral contract) with no OPENAI_API_KEY must stop at the credential check with zero spend. */
function credentialCheck(out, fn, runEnv, step, receipt) {
  const repo = join(out, "calc-repo");
  mkdirSync(repo, { recursive: true });
  const git = (...a) => spawnSync("git", a, { cwd: repo, env: { ...runEnv, GIT_AUTHOR_NAME: "v", GIT_AUTHOR_EMAIL: "v@example.invalid", GIT_COMMITTER_NAME: "v", GIT_COMMITTER_EMAIL: "v@example.invalid" }, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "calc.py"), CALC);
  writeFileSync(join(repo, "test_calc.py"), CALC_TEST);
  writeFileSync(join(repo, "subtract_cli.py"), SUBTRACT_CLI);
  git("add", "-A");
  git("commit", "-qm", "base");
  const baseCommit = git("rev-parse", "HEAD").stdout.trim();
  const scope = {
    task: TASK, baseCommit, baseFiles: ["calc.py", "subtract_cli.py", "test_calc.py"], changes: { "calc.py": "M", "test_calc.py": "M" },
    checks: [{ criterion: "subtract(a, b) returns a - b", entry: "subtract_cli.py",
      cases: [{ argv: ["5", "3"], before: "no subtract\n", expected: "2\n" }, { argv: ["-1", "1"], before: "no subtract\n", expected: "-2\n" }],
      property: { reference: "import sys\nprint(int(sys.argv[1]) - int(sys.argv[2]))\n", args: [{ int: [-1000, 1000] }, { int: [-1000, 1000] }], count: 8 } }],
  };
  const scopeFile = join(out, "credential-scope.json");
  writeFileSync(scopeFile, `${JSON.stringify(scope, null, 2)}\n`);
  const runs = join(out, "runs-credential");
  step("refuse-without-credential", fn, ["run", "--repo", repo, "--task", TASK, "--source-scope", scopeFile, "--model", "openai/verify-model",
    "--max-cost-usd", "0.01", "--price-input", "0.1", "--price-output", "0.5", "--verify", "python3 -m unittest discover -v", "--runs-dir", runs, "--json"], runEnv,
  (r, t) => (r.status !== 1 ? `expected exit 1, got ${r.status}` : !t.includes("requires an explicit OpenAI API key") ? "credential refusal message absent (another guard stopped the run first; see the log)" : undefined));
  const dirs = existsSync(runs) ? readdirSync(runs).filter((d) => !d.startsWith(".")) : [];
  if (dirs.length === 1) {
    const state = JSON.parse(readFileSync(join(runs, dirs[0], "state.json"), "utf8"));
    const tokens = Object.values(state.usage ?? {}).reduce((n, u) => n + (u.input ?? 0) + (u.output ?? 0), 0);
    receipt.credentialCheck = { outcome: state.outcome, failureReason: state.failureReason, tokens, spentUsd: state.budget?.spentUsd ?? 0 };
    if (tokens !== 0 || (state.budget?.spentUsd ?? 0) !== 0) receipt.problems.push("credential check: a refused run recorded usage or spend");
  } else {
    receipt.credentialCheck = { runDirectories: dirs.length };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (error) {
    console.error(`verify-installed-cli: ${error.message}`);
    process.exitCode = 2;
  }
}
