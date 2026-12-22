/**
 * FNXC:AutonomousRunProvenance 2026-12-21-06:19:
 * The CLI bundle inlines @fusion/engine (noExternal), so at runtime the engine cannot tell which checkout it was built from: import.meta.url is always dist/bin.js.
 * This esbuild plugin stamps the engine provenance module with the real source path esbuild resolved (symlinks followed), the engine version, and the build-time commit and dirty state of the checkout that file lives in.
 * `fn run` records the stamp in provenance.json and its preflight refuses to run when the stamped engine is outside the CLI's own checkout (the cross-worktree resolution failure observed 2026-12-21).
 * Build-time git calls are synchronous plumbing in a build script, never in engine runtime code.
 *
 * FNXC:AutonomousRunProvenance 2026-12-21-07:24:
 * The stamp carries the git tree hash of `packages/` at the build commit, so the runtime stale-build check ignores commits outside the bundled sources (independent review, 2026-12-21).
 * The plugin also refuses to finish a bundle that includes non-node_modules source files from outside the building checkout: a foreign @fusion/core reached through the engine's own node_modules is caught here, which the engine stamp alone cannot see.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Plugin } from "esbuild";

export const ENGINE_BUILD_STAMP_PLACEHOLDER = '"__FUSION_ENGINE_BUILD_STAMP__"';
const PROVENANCE_MODULE = /[\\/]autonomous-run[\\/]provenance\.ts$/;

function gitOutput(cwd: string, args: string[]): string | undefined {
  try {
    // FNXC:AutonomousRunProvenance 2026-12-22-01:36: Git hooks export their own worktree, index and object paths.
    // Probe this source directory with the same config isolation as the runtime checkout reader.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
    env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null";
    env.GIT_CONFIG_NOSYSTEM = "1";
    env.GIT_OPTIONAL_LOCKS = "0";
    return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + env.GIT_CONFIG_GLOBAL, ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 }).trim();
  } catch {
    return undefined;
  }
}

function packageVersion(file: string): string | undefined {
  let dir = dirname(file);
  for (;;) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      const parsed = JSON.parse(readFileSync(manifest, "utf8")) as { name?: string; version?: string };
      if (parsed.name === "@fusion/engine") return parsed.version;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The standard reproducible-build epoch is pinned by the caller to the
 * exact source commit. Ordinary development builds retain wall-clock time.
 * Do not accept a malformed epoch and silently claim deterministic output.
 */
export function buildStampTime(now: Date, sourceDateEpoch = process.env.SOURCE_DATE_EPOCH): string {
  if (sourceDateEpoch === undefined) return now.toISOString();
  if (!/^(?:0|[1-9][0-9]{0,11})$/.test(sourceDateEpoch)) {
    throw new Error("invalid SOURCE_DATE_EPOCH for reproducible build stamp");
  }
  const millis = Number(sourceDateEpoch) * 1000;
  if (!Number.isSafeInteger(millis) || !Number.isFinite(new Date(millis).getTime())) {
    throw new Error("out-of-range SOURCE_DATE_EPOCH for reproducible build stamp");
  }
  return new Date(millis).toISOString();
}

/**
 * The reproducible builder attests a clean checkout before dependency install,
 * then creates build outputs which may be untracked but not inputs. During a
 * pinned SOURCE_DATE_EPOCH build, keep tracking ALL tracked modifications and
 * untracked authored source, but not unrelated generated output directories.
 * Ordinary developer builds retain the historical full untracked status.
 * If Git cannot classify the paths, fail closed as dirty.
 */
export function engineBuildDirtyStatus(sourceFile: string, reproducible = process.env.SOURCE_DATE_EPOCH !== undefined): string | undefined {
  const dir = dirname(sourceFile);
  if (!reproducible) return gitOutput(dir, ["status", "--porcelain", "--untracked-files=normal"]);
  const tracked = gitOutput(dir, ["status", "--porcelain", "--untracked-files=no"]);
  const top = gitOutput(dir, ["rev-parse", "--show-toplevel"]);
  if (tracked === undefined || !top) return undefined;
  const untrackedSource = gitOutput(top, [
    "ls-files", "--others", "--exclude-standard", "--",
    ":(glob)packages/*/src/**",
    ":(glob)packages/*/build/**",
    ":(glob)packages/*/scripts/**",
    ":(glob)packages/**/package.json",
    ":(glob)plugins/**",
    ":(glob)scripts/**",
  ]);
  if (untrackedSource === undefined) return undefined;
  return [tracked, untrackedSource].filter(Boolean).join("\\n");
}

export function engineBuildStampText(sourceFile: string, now = new Date()): string {
  const dir = dirname(sourceFile);
  const head = gitOutput(dir, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const commit = head && /^[0-9a-f]{40}$/.test(head) ? head : undefined;
  const status = engineBuildDirtyStatus(sourceFile);
  const top = gitOutput(dir, ["rev-parse", "--show-toplevel"]);
  const packagesTree = top && commit ? gitOutput(top, ["rev-parse", "--verify", commit + ":packages"]) : undefined;
  return JSON.stringify({
    engineSourceFile: sourceFile,
    engineVersion: packageVersion(sourceFile),
    ...(commit ? { engineCommit: commit } : {}),
    ...(packagesTree ? { sourceTrees: { packages: packagesTree } } : {}),
    // Unknown classification is dirty, never a clean provenance assertion.
    { engineDirty: status === undefined || status.length > 0 },
    builtAt: buildStampTime(now),
  });
}

function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Bundled source files (outside node_modules) whose real path lies outside `checkoutRoot`. */
export function foreignSourceInputs(inputs: readonly string[], workingDir: string, checkoutRoot: string): string[] {
  const root = realpathSync(checkoutRoot);
  const foreign: string[] = [];
  for (const input of inputs) {
    if (input.includes(":") && !isAbsolute(input)) continue; // virtual namespaces such as "(disabled):x"
    const file = resolve(workingDir, input);
    if (file.split(sep).includes("node_modules") || !existsSync(file)) continue;
    const realFile = realpathSync(file);
    if (!inside(realFile, root)) foreign.push(realFile);
  }
  return foreign;
}

export interface EngineBuildStampOptions {
  /** Checkout whose sources may be bundled; default: the git toplevel of the build's working directory. Undefined toplevel (not a checkout) disables the guard. */
  checkoutRoot?: string;
  /** false disables the foreign-source guard (tests of the runtime preflight). */
  guardSources?: boolean;
}

export function engineBuildStampPlugin(options: EngineBuildStampOptions = {}): Plugin {
  return {
    name: "fusion-engine-build-stamp",
    setup(build) {
      const workingDir = build.initialOptions.absWorkingDir ?? process.cwd();
      const checkoutRoot = options.checkoutRoot ?? gitOutput(workingDir, ["rev-parse", "--show-toplevel"]);
      if (options.guardSources !== false && checkoutRoot) {
        build.initialOptions.metafile = true;
        build.onEnd((result) => {
          if (!result.metafile) return;
          const inputs = result.metafile.inputs;
          const foreign = foreignSourceInputs(Object.keys(inputs), workingDir, checkoutRoot);
          if (!foreign.length) return;
          // Name where the foreign tree is entered: a non-foreign input importing a foreign one.
          const foreignSet = new Set(foreign);
          const entries: string[] = [];
          for (const [input, meta] of Object.entries(inputs)) {
            if (foreignSourceInputs([input], workingDir, checkoutRoot).length) continue;
            for (const imp of meta.imports) {
              const hit = foreignSourceInputs([imp.path], workingDir, checkoutRoot)[0];
              if (hit && foreignSet.has(hit)) entries.push(`${resolve(workingDir, input)} imports ${hit}`);
            }
          }
          return { errors: [{ text: `refusing to bundle sources from outside this checkout (${checkoutRoot}); relink node_modules to this checkout's packages. Entered via: ${entries.slice(0, 3).join("; ") || "(unknown)"}. Foreign files: ${foreign.slice(0, 5).join(", ")}${foreign.length > 5 ? ` and ${foreign.length - 5} more` : ""}` }] };
        });
      }
      build.onLoad({ filter: PROVENANCE_MODULE }, (args) => {
        const source = readFileSync(args.path, "utf8");
        if (!source.includes(ENGINE_BUILD_STAMP_PLACEHOLDER)) {
          throw new Error(`engine build stamp placeholder missing from ${args.path}`);
        }
        return { contents: source.replace(ENGINE_BUILD_STAMP_PLACEHOLDER, JSON.stringify(engineBuildStampText(args.path))), loader: "ts" };
      });
    },
  };
}
