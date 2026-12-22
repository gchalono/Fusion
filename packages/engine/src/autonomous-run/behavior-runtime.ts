/**
 * Operator-owned executable behavior entry points. No arbitrary shell command,
 * candidate-defined expected output, host execution or credential inheritance.
 * The entry is an immutable regular file from the approved base tree.
 *
 * Node entries may exercise a JS/TS CLI, an HTTP server on loopback, or a UI
 * through locally installed browser tooling. Browser acceptance additionally
 * requires Claude-3's independent frontend evidence gate: this adapter does
 * not replace setupFrontend, start browsers, or relax sandbox restrictions.
 */
export type BehaviorRuntime = "python" | "node" | "node-typescript";

/** Detect approved Node/TS acceptance BEFORE any model requests or install.
 * An unavailable runtime must abstain immediately, not consume the operator's
 * spending limit on a task whose mandatory checks cannot execute.
 */
export function requiresBehaviorNodeRuntime(checks: readonly {
  runtime?: BehaviorRuntime;
  probe?: { runtime: BehaviorRuntime };
}[] | undefined): boolean {
  return checks?.some(check => ["node", "node-typescript"].includes(check.probe?.runtime ?? check.runtime ?? "python")) ?? false;
}

/**
 * Check the approved read-only Node toolchain before any paid request.
 * A Node executable can exist yet be too old to run a mandatory TS probe.
 * Never replace or fetch a missing runtime from within the candidate sandbox.
 */
export function behaviorRuntimePreflight(
  checks: readonly { runtime?: BehaviorRuntime; probe?: { runtime: BehaviorRuntime } }[] | undefined,
  runtime: { bin: string; dirs: readonly string[]; tools: Readonly<Record<string, string>> } | undefined,
): string | undefined {
  if (!requiresBehaviorNodeRuntime(checks)) return undefined;
  if (!runtime?.tools.node || !runtime.dirs.includes(runtime.bin)) {
    return "mandatory Node/TypeScript behavior checks have no approved read-only Node runtime";
  }
  const needsTs = checks!.some(check => (check.probe?.runtime ?? check.runtime) === "node-typescript");
  if (!needsTs) return undefined;
  // --experimental-strip-types was introduced in Node v22.6. Older
  // installations can run JS but cannot execute the frozen TypeScript probe.
  const match = /^v(\d+)\.(\d+)\.(\d+)(?:$|[-+])/.exec(runtime.tools.node);
  if (!match) return "approved Node version cannot be verified for TypeScript acceptance";
  const major = Number(match[1]), minor = Number(match[2]);
  if (major < 22 || (major === 22 && minor < 6)) {
    return "mandatory TypeScript behavior checks require approved Node v22.6.0 or newer";
  }
  return undefined;
}

const SUFFIX: Record<BehaviorRuntime, RegExp> = {
  python: /\.py$/,
  node: /\.(?:js|mjs|cjs)$/,
  "node-typescript": /\.(?:ts|mts|cts)$/,
};
const SAFE_ENTRY = /^[A-Za-z0-9._@+/-]+$/;
export function validateBehaviorEntry(
  runtime: BehaviorRuntime | undefined,
  entry: string,
  baseFiles: readonly string[],
  changes: Readonly<Record<string, "A" | "M">>,
): BehaviorRuntime {
  const selected = runtime ?? "python"; // Legacy policies keep their digest.
  if (!Object.hasOwn(SUFFIX, selected) || typeof entry !== "string" ||
      !SAFE_ENTRY.test(entry) || entry.startsWith("/") ||
      entry.split("/").some(p => !p || p === "." || p === ".." || p.toLowerCase() === ".git") ||
      !SUFFIX[selected]?.test(entry) || !baseFiles.includes(entry) ||
      Object.hasOwn(changes, entry)) {
    throw new Error("behavioral entry must be an immutable approved-base file with a supported runtime");
  }
  return selected;
}
/** A controller-private evaluator program, never copied into a model workspace. */
export interface OperatorBehaviorProbe {
  runtime: BehaviorRuntime;
  source: string;
}
export function validateOperatorProbe(probe: OperatorBehaviorProbe, target: string,
  baseFiles: readonly string[], changes: Readonly<Record<string, "A" | "M">>): BehaviorRuntime {
  const runtime = probe?.runtime;
  if (!runtime || !Object.hasOwn(SUFFIX, runtime) ||
      typeof probe.source !== "string" || !probe.source.trim() || probe.source.length > 65536 ||
      probe.source.includes("\0") ||
      typeof target !== "string" || !SAFE_ENTRY.test(target) || target.startsWith("/") ||
      target.split("/").some(p => !p || p === "." || p === ".." || p.toLowerCase() === ".git") ||
      !(baseFiles.includes(target) || changes[target] === "A")) {
    throw new Error("operator probe requires a supported fixed runtime, bounded private program, and an authorized source target");
  }
  return runtime;
}
export function probeFilename(runtime: BehaviorRuntime): string {
  return runtime === "python" ? "probe.py" : runtime === "node" ? "probe.mjs" : "probe.mts";
}
function quote(arg: string): string {
  return "'" + arg.replaceAll("'", "'\\''") + "'";
}
/** External programs are selected only from controller-created directories. */
export function behaviorProbeCommand(runtime: BehaviorRuntime, absoluteProbePath: string, argv: readonly string[],
  pythonVenv?: string, nodePath = "/usr/bin/node"): string {
  if (!absoluteProbePath.startsWith("/") || absoluteProbePath.includes("\0")) {
    throw new Error("invalid controller-private probe path");
  }
  const launcher = runtime === "python"
    ? pythonVenv ? `exec ${quote(pythonVenv + "/bin/python")} -I -B` : "exec /usr/bin/python3 -I -S -B"
    : runtime === "node" ? `exec ${quote(nodePath)} --no-warnings`
    : `exec ${quote(nodePath)} --no-warnings --experimental-strip-types`;
  return [launcher, quote(absoluteProbePath), ...argv.map(quote)].join(" ");
}
/** Render a fixed interpreter argv; the operator can supply inputs, never a shell. */
export function behaviorCommand(runtime: BehaviorRuntime, entry: string, argv: readonly string[], pythonVenv?: string, nodePath = "/usr/bin/node"): string {
  const launcher = runtime === "python"
    ? pythonVenv
      ? `exec ${quote(pythonVenv + "/bin/python")} -I -B`
      : "exec /usr/bin/python3 -I -S -B"
    : runtime === "node"
      ? `exec ${quote(nodePath)} --no-warnings`
      : `exec ${quote(nodePath)} --no-warnings --experimental-strip-types`;
  return [launcher, quote("./" + entry), ...argv.map(quote)].join(" ");
}
