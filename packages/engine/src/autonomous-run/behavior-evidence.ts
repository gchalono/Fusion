/**
 * FNXC:AutonomousRunVerification 2026-12-21-21:58:
 * The operator specifies externally observable Python CLI behavior. Expected results stay in the controller.
 * A test name, reviewer assertion, shell exit status or substring match cannot authorize a candidate.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { objectsDirOf, snapshotBase, treeMatchesBase, type Workspace } from "./workspace.js";
import { commandSandbox, runSandboxed } from "./sandbox.js";
import type { SourceScope } from "./source-scope.js";
import { behaviorCommand, behaviorProbeCommand, probeFilename, validateBehaviorEntry, validateOperatorProbe, type BehaviorRuntime, type OperatorBehaviorProbe } from "./behavior-runtime.js";
import type { SandboxRuntime } from "./runtimes.js";
import { issueChallenge, settleChallenge } from "./behavior-challenge.js";
import type { OperatorEnv, OperatorEnvironments, OperatorEnvRecord } from "./operator-env.js";

/**
 * FNXC:AutonomousRunVerification 2026-12-21-23:41:
 * Master mandate priority 2 and DIAGNOSIS "behavior weakness" (reproduced): the fixed operator cases alone let a lookup such as `8 if x==4 else -2` pass a "double any integer" check, because only the listed inputs were ever observed.
 * Every check therefore carries an operator-owned property: a trusted reference program (part of the policy digest, never shown to models) and an argument domain.
 * At approval the controller derives inputs from sha256(policy digest, candidate tree, criterion), so they cannot be known before the candidate tree exists, and requires the candidate's output to equal the reference's on each.
 * The reference must reproduce every operator case first (a reference that disagrees is a policy error, not a kill), and any non-zero exit, timeout or oversized output from either side is inconclusive, never a kill.
 *
 * FNXC:AutonomousRunVerification 2026-12-22-01:13:
 * Independent acceptance v2 finding 1 (demonstrated): inputs derived only from public data (policy digest, tree) let a partial implementation grind inert edits of its tree until all generated inputs fell inside the part it handles.
 * The derivation now also takes a post-freeze challenge secret that the controller draws at random after the candidate tree is fixed and keeps outside every sandbox (behavior-challenge.ts), so no tree can be chosen to suit its inputs.
 * Inputs that failed an earlier tree of the same operator scope are replayed on every later tree, so resampling with a new tree cannot pass a known failure.
 * Finding 2: a check is classified in a fixed order: base controls, then the reference against the operator cases, and only then the candidate; an invalid control or reference abstains as a policy problem, never as a candidate failure.
 */
export type PropertyArgument = { int: [min: number, max: number] } | { oneOf: string[] };

export interface BehaviorProperty {
  /** Trusted Python source run as `reference.py <argv...>` in an otherwise empty sandbox; its stdout is the expected output. */
  reference: string;
  /** One generator per argument position. */
  args: PropertyArgument[];
  /** Generated inputs per approval (8..32). */
  count: number;
}

export interface BehaviorCheck {
  criterion: string;
  entry: string;
  /** Omitted means legacy Python; runtime only selects a fixed interpreter. */
  runtime?: BehaviorRuntime;
  /** Independently operator-controlled executable observer, not candidate-editable. */
  probe?: OperatorBehaviorProbe;
  cases: { argv: string[]; before: string; expected: string }[];
  property?: BehaviorProperty;
}

/** Post-freeze challenge for one candidate tree (behavior-challenge.ts): the secret and the earlier failing inputs to replay, per criterion. */
export interface BehaviorChallenge {
  secret: string;
  replay: Record<string, string[][]>;
}

/** A candidate output that differs from the operator's; `counterexample` is a generated or replayed input, kept private and replayed on later trees. */
export class BehaviorFailure extends Error {
  constructor(message: string, readonly counterexample?: { criterion: string; argv: string[] }) {
    super(message);
  }
}

export interface BehaviorEvidence {
  tree: string;
  baseCommit: string;
  policyDigest: string;
  /** sha256 of the challenge secret and the replayed-input count: binds the evidence to the challenge without disclosing it. */
  challenge: { secretDigest: string; replayed: number };
  observations: { criterion: string; procedure: string; input: string; base: string; actual: string; expected: string }[];
  /**
   * FNXC:AutonomousRunVerification 2026-12-22-03:36:
   * Present only when the run has an install command: the dependency environment each revision was observed with (operator-env.ts), as non-secret digests.
   * Absent otherwise, so a run without an install command produces exactly the evidence it did before dependency environments existed.
   */
  environments?: { base: OperatorEnvRecord; candidate: OperatorEnvRecord };
  /** FNXC:AutonomousRunSpecOnly 2026-12-23-19:25: "none" when no operator oracle was supplied: no observations, bound to the tree like oracle evidence. Absent means an operator oracle was observed. */
  oracle?: "none";
}

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'";

/**
 * FNXC:AutonomousRunSpecOnly 2026-12-23-19:25:
 * Operator directive (release-blocking usability defect D-EVAL-1): a repository plus a natural-language specification must yield an attempt; operator-authored behavioral checks and trusted reference programs are optional.
 * No checks (absent or empty) is spec-only execution: verification rests on repository and generated tests plus the evidence-validated review, and is reported as not independently established.
 * Supplied checks are validated exactly as before (behavioralContract), so a malformed oracle is still refused rather than silently ignored.
 */
export function operatorChecks(scope: SourceScope): BehaviorCheck[] {
  if (scope.checks === undefined || (Array.isArray(scope.checks) && scope.checks.length === 0)) return [];
  return behavioralContract(scope);
}

export function behavioralContract(scope: SourceScope): BehaviorCheck[] {
  const checks = scope.checks;
  if (!Array.isArray(checks) || !checks.length || checks.length > 32 ||
      new Set(checks.map(c => c.criterion)).size !== checks.length) throw new Error("missing or ambiguous behavioral criteria");
  for (const check of checks) {
    if (typeof check.criterion !== "string" || !check.criterion.trim() || !(scope.baseFiles.includes(check.entry) || (check.probe && scope.changes[check.entry] === "A"))
        || !Array.isArray(check.cases) || check.cases.length < 2 || check.cases.length > 16) {
      throw new Error("unsupported or underspecified behavioral procedure");
    }
    if (check.probe) {
      if (check.runtime !== undefined) throw new Error("cannot specify both legacy entry runtime and operator probe runtime");
      validateOperatorProbe(check.probe, check.entry, scope.baseFiles, scope.changes);
    } else validateBehaviorEntry(check.runtime, check.entry, scope.baseFiles, scope.changes);
    for (const test of check.cases) {
      if (!Array.isArray(test.argv) || !test.argv.every(a => typeof a === "string" && !a.includes("\0")) ||
          ![test.before, test.expected].every(v => typeof v === "string" && v.length <= 4096 && !v.includes("\uFFFD"))) {
        throw new Error("invalid behavioral test");
      }
    }
    if (!check.cases.some(c => c.before !== c.expected) || new Set(check.cases.map(c => c.expected)).size < 2 ||
        new Set(check.cases.map(c => JSON.stringify(c.argv))).size !== check.cases.length) {
      throw new Error("behavioral procedure needs distinguishing inputs, outputs and a failing base control");
    }
    validProperty(check.property);
  }
  return checks;
}

function validProperty(property: BehaviorProperty | undefined): asserts property is BehaviorProperty {
  if (!property || typeof property.reference !== "string" || !property.reference.trim() || property.reference.length > 65536 ||
      property.reference.includes("\0") || !Number.isSafeInteger(property.count) || property.count < 8 || property.count > 32 ||
      !Array.isArray(property.args) || property.args.length < 1 || property.args.length > 8) {
    throw new Error("behavioral check needs an independent property (reference program, argument domain, 8-32 generated inputs)");
  }
  let space = 1;
  for (const arg of property.args) {
    if (arg && "int" in arg && Array.isArray(arg.int) && arg.int.length === 2 && arg.int.every(Number.isSafeInteger) && arg.int[0] < arg.int[1]) {
      space *= arg.int[1] - arg.int[0] + 1;
    } else if (arg && "oneOf" in arg && Array.isArray(arg.oneOf) && arg.oneOf.length >= 2 && arg.oneOf.length <= 256 &&
        arg.oneOf.every(v => typeof v === "string" && v.length <= 256 && !v.includes("\0")) && new Set(arg.oneOf).size === arg.oneOf.length) {
      space *= arg.oneOf.length;
    } else {
      throw new Error("invalid property argument domain");
    }
  }
  // A domain no larger than a few dozen inputs is a lookup table the candidate can enumerate.
  if (space < property.count * 4) throw new Error("property argument domain is too small to be unpredictable");
}

/** Generated inputs bound to the candidate tree and its post-freeze challenge: a deterministic stream from sha256(secret, policy, tree, criterion, index). */
export function propertyInputs(property: BehaviorProperty, policyDigest: string, tree: string, criterion: string, secret: string): string[][] {
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error("missing post-freeze behavioral challenge");
  const inputs: string[][] = [];
  const seen = new Set<string>();
  for (let i = 0; inputs.length < property.count && i < property.count * 64; i++) {
    const bytes = createHash("sha256").update(JSON.stringify([secret, policyDigest, tree, criterion, i])).digest();
    const argv = property.args.map((arg, k) => {
      const n = bytes.readUInt32BE((k * 4) % 28);
      return "int" in arg ? String(arg.int[0] + (n % (arg.int[1] - arg.int[0] + 1))) : arg.oneOf[n % arg.oneOf.length]!;
    });
    const key = JSON.stringify(argv);
    if (!seen.has(key)) { seen.add(key); inputs.push(argv); }
  }
  if (inputs.length < property.count) throw new Error("property argument domain is too small to be unpredictable");
  return inputs;
}

/**
 * FNXC:AutonomousRunBehavior 2026-12-22-00:33:
 * A check's launches (base controls, listed candidate cases, the reference, generated candidate inputs) run up to OBSERVATION_CONCURRENCY at once; each launch keeps its own namespaces, private /tmp and cgroup, and the checkouts are read-only, so inputs still cannot share state.
 * Every launch settles before the checkouts are removed, and results are judged in the sequential order (controls, cases, reference agreement, generated inputs), so the first problem decides the verdict exactly as one launch at a time would.
 * An approving run observes behavior three times (approval, commit, delivery); one launch at a time made that about 7.5 s per run.
 */
export const OBSERVATION_CONCURRENCY = 4;

/** Earlier failing inputs for one check, kept only when they still fit the property's argument domain (at most 32). */
function replayInputs(check: BehaviorCheck, replay: string[][] | undefined): string[][] {
  if (!Array.isArray(replay)) return [];
  const args = check.property!.args;
  const fits = (argv: unknown): argv is string[] => Array.isArray(argv) && argv.length === args.length && argv.every((a, i) => {
    const domain = args[i]!;
    if (typeof a !== "string") return false;
    if ("oneOf" in domain) return domain.oneOf.includes(a);
    return /^-?\d+$/.test(a) && Number(a) >= domain.int[0] && Number(a) <= domain.int[1];
  });
  const unique = [...new Map(replay.filter(fits).map((a) => [JSON.stringify(a), a])).values()];
  return unique.slice(-32);
}

export async function settleBounded<T>(tasks: (() => Promise<T>)[], limit: number): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = new Array(tasks.length);
  let next = 0;
  const lane = async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]!().then((value) => ({ status: "fulfilled", value }) as const, (reason: unknown) => ({ status: "rejected", reason }) as const);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, lane));
  return results;
}

/**
 * FNXC:AutonomousRunVerification 2026-12-22-03:36:
 * With `environments` (the run has an install command), base and candidate launches run `<env>/bin/python -I -B ./<entry>` from that revision's dependency environment, mounted read-only.
 * `-S` is dropped only for these launches so the venv's site-packages load; `-I` stays so PYTHONPATH and the user site are still ignored.
 * The operator reference keeps `/usr/bin/python3 -I -S -B` with no candidate-built environment mounted: it is trusted operator code that candidate-installed packages must not influence.
 * A build failure propagates as OperatorEnvError (abstain), never as BehaviorFailure.
 */
export async function observeBehavior(ws: Workspace, tree: string, scope: SourceScope, policyDigest: string,
  criteria: string[], timeout: () => number, challenge: BehaviorChallenge, environments?: OperatorEnvironments, nodeRuntime?: SandboxRuntime): Promise<BehaviorEvidence> {
  const checks = behavioralContract(scope);
  if (checks.length !== criteria.length || checks.some((c,i) => c.criterion !== criteria[i])) {
    throw new Error("unmapped or changed behavioral criterion");
  }
  if (!challenge || typeof challenge.secret !== "string" || !/^[a-f0-9]{64}$/.test(challenge.secret)) throw new Error("missing post-freeze behavioral challenge");
  const replays = checks.map((check) => replayInputs(check, challenge.replay?.[check.criterion]));
  const sandbox = await commandSandbox();
  const root = await mkdtemp(join(tmpdir(), "fn-observe-"));
  const evidence: BehaviorEvidence = { tree, baseCommit: ws.baseCommit, policyDigest,
    challenge: { secretDigest: digest(challenge.secret), replayed: replays.reduce((n, r) => n + r.length, 0) }, observations: [] };
  try {
    const prepare = async (revision: string, name: string) => {
      const cwd = join(root, name);
      await mkdir(cwd);
      await snapshotBase(objectsDirOf(ws), revision, cwd);
      if (!await treeMatchesBase(objectsDirOf(ws), cwd, revision)) throw new Error("behavioral checkout differs from Git");
      return cwd;
    };
    // Any failure to observe (exit status, timeout, oversized output) is inconclusive: the run abstains, and it never counts as a kill.
    const observeIn = async (cwd: string, command: string, env?: OperatorEnv, runtime: BehaviorRuntime = "python", operatorProbeDir?: string) => {
      // Node may be outside the sandbox system paths (e.g. /opt/node22).
      // Mount only the controller executable directory, read-only. The model
      // cannot choose a runtime binary or a host path.
      if (runtime !== "python" && !nodeRuntime) throw new Error("Node acceptance requires the approved controller sandbox runtime");
      const readonly = [...(env?.mounts ?? []).filter(p => p !== cwd), ...(operatorProbeDir ? [operatorProbeDir] : [])];
      const result = await runSandboxed(sandbox, command, { cwd, writable: [cwd], readOnlyWorkspace: true, readOnly: readonly, ...(env ? { venv: env.venv } : {}), network: runtime === "python" ? "none" : "loopback", ...(runtime !== "python" && nodeRuntime ? { runtime: nodeRuntime } : {}) },
        { maxOutputChars: 8192, timeoutMs: timeout() });
      if (result.exitCode !== 0 || result.timedOut || result.output.length > 4096 || result.output.startsWith("[... ")) {
        throw new Error("inconclusive behavioral observation");
      }
      return result.output;
    };
    /*
    The reference is trusted operator code, so all of its inputs run in one sandbox launch: a fixed wrapper starts one isolated interpreter per input and reports each exit status and output as JSON.
    Candidate executions stay one sandbox launch per input because their output is adversarial.
    */
    const referenceOutputs = async (cwd: string, argvs: string[][]): Promise<string[]> => {
      const wrapper = "import json,subprocess,sys\nout=[]\nfor a in json.loads(sys.argv[1]):\n r=subprocess.run(['/usr/bin/python3','-I','-S','-B','./reference.py',*a],capture_output=True,timeout=10)\n out.append([r.returncode,r.stdout.decode('utf-8','replace')])\nprint(json.dumps(out))";
      const result = await runSandboxed(sandbox, ["exec /usr/bin/python3 -I -S -B -c", quote(wrapper), quote(JSON.stringify(argvs))].join(" "),
        { cwd, writable: [cwd], readOnlyWorkspace: true }, { maxOutputChars: 1024 * 1024, timeoutMs: timeout() * 4 });
      let parsed: unknown;
      try { parsed = result.exitCode === 0 && !result.timedOut ? JSON.parse(result.output) : undefined; } catch { parsed = undefined; }
      if (!Array.isArray(parsed) || parsed.length !== argvs.length || parsed.some((r) => !Array.isArray(r) || r[0] !== 0 || typeof r[1] !== "string" || r[1].length > 4096 || r[1].includes("\uFFFD"))) {
        throw new Error("inconclusive behavioral observation");
      }
      return parsed.map((r) => (r as [number, string])[1]);
    };
    const base = await prepare(ws.baseCommit, "base");
    const candidate = await prepare(tree, "candidate");
    const baseEnv = environments ? await environments.prepare(objectsDirOf(ws), ws.baseCommit) : undefined;
    const candidateEnv = environments ? await environments.prepare(objectsDirOf(ws), tree) : undefined;
    if (baseEnv && candidateEnv) evidence.environments = { base: baseEnv.record, candidate: candidateEnv.record };
    for (const [k, check] of checks.entries()) {
      const property = check.property!;
      const oracle = join(root, `reference-${evidence.observations.length}`);
      await mkdir(oracle);
      await writeFile(join(oracle, "reference.py"), property.reference);
      // Replayed failures first, then fresh inputs; a replayed input that the fresh stream repeats is observed once.
      const fresh = propertyInputs(property, policyDigest, tree, check.criterion, challenge.secret);
      const replayKeys = new Set(replays[k]!.map((a) => JSON.stringify(a)));
      const generated = [...replays[k]!, ...fresh.filter((a) => !replayKeys.has(JSON.stringify(a)))];
      const runtime = check.probe
        ? validateOperatorProbe(check.probe, check.entry, scope.baseFiles, scope.changes)
        : validateBehaviorEntry(check.runtime, check.entry, scope.baseFiles, scope.changes);
      const probeRoot = check.probe ? join(root, `operator-probe-${k}`) : undefined;
      if (probeRoot) {
        await mkdir(probeRoot);
        // Probes are mounted read-only during observation and remain outside
        // both base/candidate checkouts. Their expected outputs remain in the
        // separate reference sandbox and cannot be observed from here.
        await writeFile(join(probeRoot, probeFilename(runtime)), check.probe!.source, { mode: 0o400 });
      }
      // P-07: use the approved canonical Node binary, never probe-selected paths.
      // Use Claude-3's approved Node wrapper: Node can be installed as
      // nodejs or via an operator-provided canonical path, not only /bin/node.
      const nodeExecutable = nodeRuntime ? join(nodeRuntime.bin, "node") : "/usr/bin/node";
      if (runtime !== "python" && (!nodeRuntime || !nodeRuntime.tools.node || !nodeRuntime.dirs.includes(nodeRuntime.bin))) {
        throw new Error("behavioral Node probe requires a verified controller runtime");
      }
      const run = (argv: string[], env?: OperatorEnv) => probeRoot
        ? behaviorProbeCommand(runtime, join(probeRoot, probeFilename(runtime)), argv, runtime === "python" ? env?.venv : undefined, nodeExecutable)
        : behaviorCommand(runtime, check.entry, argv, runtime === "python" ? env?.venv : undefined, nodeExecutable);
      // Node dependency builds are kept outside the coder workspace. To use
      // their node_modules we execute the independently built checkout only
      // after confirming its tracked source is still exactly the pinned tree.
      // A mutable postinstall script may otherwise replace what is tested.
      if (runtime !== "python" && baseEnv && candidateEnv) {
        if (!await treeMatchesBase(objectsDirOf(ws), baseEnv.checkout, ws.baseCommit) ||
            !await treeMatchesBase(objectsDirOf(ws), candidateEnv.checkout, tree)) {
          throw new Error("operator Node dependency install changed the tracked source; behavior not observed");
        }
      }
      const baseObserved = runtime === "python" ? base : baseEnv?.checkout ?? base;
      const candidateObserved = runtime === "python" ? candidate : candidateEnv?.checkout ?? candidate;
      // Every launch of this check runs in one bounded pool; the results are judged below in the order the checks were defined.
      const settled = await settleBounded<string | string[]>([
        ...check.cases.flatMap((test) => [() => observeIn(baseObserved, run(test.argv, baseEnv), baseEnv, runtime, probeRoot), () => observeIn(candidateObserved, run(test.argv, candidateEnv), candidateEnv, runtime, probeRoot)]),
        () => referenceOutputs(oracle, [...check.cases.map(c => c.argv), ...generated]),
        ...generated.map((argv) => () => observeIn(candidateObserved, run(argv, candidateEnv), candidateEnv, runtime, probeRoot)),
      ], OBSERVATION_CONCURRENCY);
      const value = <T>(i: number): T => {
        const result = settled[i]!;
        if (result.status === "rejected") throw result.reason;
        return result.value as T;
      };
      // The operator's own material is validated before any candidate result is classified (finding 2).
      for (const [c, test] of check.cases.entries()) {
        if (value<string>(2 * c) !== test.before) throw new Error("operator control did not reproduce on original base");
      }
      const referenceAt = 2 * check.cases.length;
      const expectedOutputs = value<string[]>(referenceAt);
      if (check.cases.some((c, i) => expectedOutputs[i] !== c.expected)) throw new Error("operator property disagrees with its own cases");
      for (const [c, test] of check.cases.entries()) {
        const before = value<string>(2 * c);
        const observed = value<string>(2 * c + 1);
        if (observed !== test.expected) throw new BehaviorFailure("candidate failed operator behavior for " + check.criterion);
        evidence.observations.push({ criterion: check.criterion, procedure: check.entry, input: digest(JSON.stringify(test.argv)),
          base: digest(before), actual: digest(observed), expected: digest(test.expected) });
      }
      for (const [i, argv] of generated.entries()) {
        const expected = expectedOutputs[check.cases.length + i]!;
        const observed = value<string>(referenceAt + 1 + i);
        if (observed !== expected) {
          throw new BehaviorFailure("candidate failed operator behavior for " + check.criterion + " (generated input)", { criterion: check.criterion, argv });
        }
        evidence.observations.push({ criterion: check.criterion, procedure: "property:" + check.entry, input: digest(JSON.stringify(argv)),
          base: "", actual: digest(observed), expected: digest(expected) });
      }
    }
    return evidence;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * FNXC:AutonomousRunVerification 2026-12-22-03:36:
 * The challenge lifecycle around one observation, shared by approval, commit and delivery: the challenge is drawn only after the tree is frozen, and only a candidate result (BehaviorFailure) settles it as failed.
 * An inconclusive observation, invalid operator material or a dependency environment that could not be built leaves the challenge pending for replay.
 */
export async function judgeBehavior(runsRoot: string, policyDigest: string, tree: string, runId: string,
  observe: (challenge: BehaviorChallenge) => Promise<BehaviorEvidence>): Promise<BehaviorEvidence> {
  const challenge = await issueChallenge(runsRoot, policyDigest, tree, runId);
  try {
    const evidence = await observe(challenge);
    await settleChallenge(runsRoot, policyDigest, tree, "pass");
    return evidence;
  } catch (error) {
    if (error instanceof BehaviorFailure) await settleChallenge(runsRoot, policyDigest, tree, "fail", error.counterexample);
    throw error;
  }
}
