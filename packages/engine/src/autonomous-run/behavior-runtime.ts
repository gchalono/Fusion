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
/** Mount the smallest complete trusted Node distribution, not the host HOME.
 * The bin directory alone is insufficient: npm resolves into sibling lib/.
 */
export function nodeRuntimeMounts(nodePath: string): string[] {
  if (nodePath === "/usr/bin/node") return [];
  const trusted = /^\/opt\/(?:node[0-9.]*|nvm\/versions\/node\/v[0-9][^/]*)\/bin\/node$/.test(nodePath) ||
    /^\/usr\/local\/bin\/node$/.test(nodePath) ||
    /^\/home\/[^/]+\/\.nvm\/versions\/node\/v[0-9][^/]*\/bin\/node$/.test(nodePath);
  if (!trusted || !nodePath.endsWith("/bin/node") || nodePath.split("/").includes("..")) {
    throw new Error("controller Node executable is outside approved sandbox toolchain directories");
  }
  return [nodePath.slice(0, -"/bin/node".length)];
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
