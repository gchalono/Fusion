/**
 * FNXC:AutonomousRunSandbox 2026-12-22-10:47:
 * P-07 (FA-1, demonstrated by the Claude-3 frontend audit): sandboxed install, verify and app commands saw only /usr/bin-style system directories, so a Node installed elsewhere (nvm, volta, official tarballs, /usr/local, /opt) was invisible and every JavaScript repository failed with exit 127.
 * Operator requirement (frontend runtime authorization, 2026-12-22): make approved Node, npm, npx and package-manager runtimes available inside the relevant sandboxes without exposing unnecessary host resources.
 * Approved runtime:
 * - Node is the controller's own executable (`process.execPath`, already trusted to run Fusion), or `FUSION_SANDBOX_NODE` when the operator names another one;
 * - npm/npx are the npm package bundled with that Node (`<prefix>/lib/node_modules/npm`), else the `npm` on the controller PATH;
 * - pnpm and yarn are included only when present on the controller PATH (they are host tools the operator installed); corepack is never exposed because it downloads package managers from the network.
 * Exposure is minimal: the Node binary is bound as a single read-only file and each package manager as its own package directory, never the Node prefix, its bin/ (which on real hosts holds unrelated tools) or a shared node_modules root.
 * Commands reach the tools through a controller-written bin directory of small wrapper scripts that exec the absolute paths; that directory is bound read-only and put first on PATH.
 */
import { constants as fsConstants, existsSync, realpathSync, statSync } from "node:fs";
import { access, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { runProcess } from "./process.js";

/** An approved runtime a sandbox exposes read-only (see sandbox.ts SandboxSpec.runtime). */
export interface SandboxRuntime {
  /** Controller-written wrapper directory, first on PATH inside the sandbox. */
  bin: string;
  /** Files bound read-only at the same path (the Node executable). */
  files: string[];
  /** Directories bound read-only at the same path (the wrapper directory and each package manager's package directory). */
  dirs: string[];
  /**
   * Existing directories inside `dirs` that a tool insists on writing (pnpm registers every project under `<store>/v10/projects`).
   * Each is covered by a private, size-limited tmpfs mounted after the read-only bindings, so writes stay in the sandbox and vanish with it.
   */
  scratch?: string[];
  /** Environment for commands using the runtime; keys are limited by the sandbox to a fixed allowlist. */
  env: Record<string, string>;
  /** Tool name -> version, for events, provenance and diagnostics. */
  tools: Record<string, string>;
}

/**
 * Non-interactive, offline-safe defaults for the package managers: no update checks, telemetry, funding or audit requests.
 * FNXC:AutonomousRunDependencies 2026-12-22-18:45: sandboxes have no outside network, so a registry fetch can only fail; without `fetch-retries=0` npm and pnpm back off for over a minute before reporting it, which delays the actionable error and holds a worker slot.
 */
export const RUNTIME_ENV: Readonly<Record<string, string>> = {
  npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false", npm_config_fetch_retries: "0",
  npm_config_manage_package_manager_versions: "false", COREPACK_ENABLE_STRICT: "0", NEXT_TELEMETRY_DISABLED: "1",
  YARN_ENABLE_TELEMETRY: "0", DISABLE_OPENCOLLECTIVE: "1", ADBLOCK: "1",
};

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

async function onPath(name: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  for (const dir of (env.PATH ?? "").split(delimiter).filter((d) => isAbsolute(d))) {
    const candidate = join(dir, name);
    if (await executable(candidate)) return candidate;
  }
  return undefined;
}

/** The package directory (nearest ancestor with a package.json named `name`) of a resolved CLI entry. */
async function packageRoot(entry: string, name: string): Promise<string | undefined> {
  for (let dir = dirname(entry); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (!existsSync(manifest)) continue;
    try {
      const pkg = JSON.parse(await readFile(manifest, "utf8")) as { name?: string };
      if (pkg.name === name) return dir;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

async function version(node: string, args: string[]): Promise<string | undefined> {
  const result = await runProcess(node, args, { timeoutMs: 20_000, maxOutputChars: 400, env: { PATH: "/usr/bin:/bin", ...RUNTIME_ENV }, inheritEnv: false, cwd: "/" }, `${node} ${args.join(" ")}`).catch(() => undefined);
  if (!result || result.exitCode !== 0 || result.timedOut) return undefined;
  return result.output.trim().split("\n").at(-1)?.trim() || undefined;
}

/**
 * Resolve the approved Node runtime and write its wrapper directory under `dir`.
 * Returns `problems` (never a partial runtime) when Node itself is unusable; a missing optional package manager is recorded in `problems` but does not drop the runtime.
 */
export async function prepareNodeRuntime(options: { dir: string; node?: string; env?: NodeJS.ProcessEnv }): Promise<{ runtime?: SandboxRuntime; problems: string[] }> {
  const env = options.env ?? process.env;
  const problems: string[] = [];
  const requested = options.node ?? env.FUSION_SANDBOX_NODE ?? process.execPath;
  let node: string;
  try {
    node = realpathSync.native(requested);
  } catch {
    return { problems: [`approved Node ${requested} does not exist`] };
  }
  const nodeVersion = (await executable(node)) ? await version(node, ["--version"]) : undefined;
  if (!nodeVersion || !/^v\d+\./.test(nodeVersion)) return { problems: [`approved Node ${requested} is not a working node executable`] };

  const tools: Record<string, string> = { node: nodeVersion };
  const dirs: string[] = [];
  const wrappers: Record<string, string> = { node: `exec ${quote(node)} "$@"` };
  const addJsTool = async (name: string, entry: string, pkgName: string, extra: Record<string, string> = {}) => {
    const real = realpathSync.native(entry);
    const root = await packageRoot(real, pkgName);
    if (!root) return problems.push(`${name}: ${entry} is not inside a ${pkgName} package`);
    const v = await version(node, [real, "--version"]);
    if (!v) return problems.push(`${name}: ${real} --version failed under the approved Node`);
    if (!dirs.includes(root)) dirs.push(root);
    tools[name] = v;
    wrappers[name] = `exec ${quote(node)} ${quote(real)} "$@"`;
    for (const [alias, aliasEntry] of Object.entries(extra)) {
      if (!existsSync(aliasEntry)) continue;
      wrappers[alias] = `exec ${quote(node)} ${quote(realpathSync.native(aliasEntry))} "$@"`;
      tools[alias] = v;
    }
    return undefined;
  };

  const bundledNpm = join(dirname(dirname(node)), "lib", "node_modules", "npm", "bin");
  const npmCli = existsSync(join(bundledNpm, "npm-cli.js")) ? join(bundledNpm, "npm-cli.js") : await onPath("npm", env);
  if (npmCli) await addJsTool("npm", npmCli, "npm", { npx: join(dirname(realpathSync.native(npmCli)), "npx-cli.js") });
  else problems.push("npm: not bundled with the approved Node and not on PATH");
  for (const name of ["pnpm", "yarn"] as const) {
    const found = await onPath(name, env);
    if (!found) continue;
    let entry = realpathSync.native(found);
    // Package-manager setup actions sometimes install a /node_modules/.bin
    // shell shim rather than a symlink to a Node entry. Never run the shim:
    // resolve only an adjacent, named package with a matching package.json
    // and a known CLI entry. The package manifest is still verified by
    // addJsTool before exposing any read-only mounts.
    if (!await packageRoot(entry, name) &&
        dirname(entry).endsWith("/node_modules/.bin")) {
      const packageDir = join(dirname(dirname(entry)), name);
      const candidates = name === "pnpm"
        ? [join(packageDir, "bin", "pnpm.cjs"), join(packageDir, "bin", "pnpm.js")]
        : [join(packageDir, "bin", "yarn.js"), join(packageDir, "bin", "yarn.cjs")];
      const resolved = candidates.find((candidate) => existsSync(candidate));
      if (resolved && await packageRoot(realpathSync.native(resolved), name)) entry = resolved;
    }
    await addJsTool(name, entry, name);
  }

  const nodeHeaders = await nodeHeadersFor(node, nodeVersion);
  if (nodeHeaders.dir) dirs.push(nodeHeaders.dir);
  if (nodeHeaders.problem) problems.push(nodeHeaders.problem);

  await mkdir(join(options.dir, "bin"), { recursive: true });
  // Mount points must be canonical (sandboxOperations refuses redirected paths).
  const bin = realpathSync.native(join(options.dir, "bin"));
  for (const [name, body] of Object.entries(wrappers)) {
    const path = join(bin, name);
    await writeFile(path, `#!/bin/sh\n${body}\n`);
    await chmod(path, 0o755);
  }
  // Owner-writable on the host so the run can delete it; it is bound read-only inside every sandbox.
  await chmod(bin, 0o755);
  const runtimeEnv: Record<string, string> = { ...RUNTIME_ENV, ...(nodeHeaders.dir ? { npm_config_nodedir: dirname(dirname(nodeHeaders.dir)) } : {}) };
  return { runtime: { bin, files: [node], dirs: [bin, ...dirs], env: runtimeEnv, tools }, problems };
}

/**
 * FNXC:AutonomousRunDependencies 2026-12-22-23:52:
 * A sandboxed offline install of a dependency with a binding.gyp runs node-gyp, which downloads Node headers from nodejs.org unless `nodedir` names a local copy; with no network that install always fails.
 * Use the approved runtime's own installed headers (`<prefix>/include/node`, the layout of official Node tarballs), bound read-only, and point `npm_config_nodedir` at the prefix.
 * Headers whose `node_version.h` does not match the approved Node would build addons for the wrong ABI, so they are refused and reported instead of used.
 * Without installed headers nothing is set or reported (not every Node install ships them, and most repositories have no native dependency): node-gyp then fails offline with its own header-download error.
 */
export async function nodeHeadersFor(node: string, nodeVersion: string): Promise<{ dir?: string; problem?: string }> {
  const dir = join(dirname(dirname(node)), "include", "node");
  if (!existsSync(join(dir, "common.gypi")) || !existsSync(join(dir, "node_version.h"))) return {};
  const header = await readFile(join(dir, "node_version.h"), "utf8").catch(() => "");
  const part = (name: string) => header.match(new RegExp(`#define NODE_${name}_VERSION (\\d+)`))?.[1];
  const headerVersion = `v${part("MAJOR")}.${part("MINOR")}.${part("PATCH")}`;
  if (headerVersion !== nodeVersion) return { problem: `node headers: ${dir} is for ${headerVersion}, not the approved Node ${nodeVersion}; not used` };
  return { dir: realpathSync.native(dir) };
}
