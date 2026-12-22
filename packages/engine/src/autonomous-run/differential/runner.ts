/*
FNXC:AutonomousRunDifferential 2026-12-21-01:00:
Operator requirement: a reusable verification mechanism that executes equivalent inputs against the base revision and the candidate revision, with deterministic fuzzing, configurable input generators, exception comparisons, reproducible counterexamples and explicitly permitted behavioral changes.
Motivation (Assignment 4b, parse): three candidates passed the full suite and the maintainers' withheld regression test while breaking inputs that used to work; only differential checks separated them.

Design:
- The spec comes from the operator (--differential) or the planner, never from the coder, so the coder cannot permit its own regressions.
- Hypothesis generates and shrinks inputs (deterministic seed, no example database) when the caller supplies an interpreter that has it; nothing is installed (see ensureDriverPython).
- Each revision runs in its own worker process using the project's interpreter; a call over the timeout becomes a "timeout" outcome.
- Explicit examples always run and every difference is reported; fuzzing reports the minimal (shrunk) counterexample.
- Python only for now; the worker protocol (JSON lines) is language-neutral so other workers can be added.
*/
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { commandSandbox, runSandboxed } from "../sandbox.js";
import { DIFFERENTIAL_DRIVER_SOURCE } from "./driver-source.js";

/** Declarative input generator; one key per node (see build_strategy in the driver). */
export type GeneratorSpec = Record<string, unknown>;

export interface PermittedChange {
  id: string;
  /** Why the assignment requires this behavioral change. */
  reason: string;
  /** Python expression over `args`, the input names, `base` and `cand` (kind, value, data, type, message). */
  when: string;
}

export interface DifferentialSpec {
  language: "python";
  /** Python statements run once per worker (imports). */
  setup: string;
  /** Python expression evaluated per input; input names are in scope. */
  call: string;
  /** Optional normalisation of the call's `result` before comparison. */
  project?: string;
  /** Module whose __file__ must lie inside each revision (guards against both workers importing the same installed copy). */
  importCheck?: string;
  /** sys.path entries relative to the revision root (default ["."]; e.g. ["src"]). */
  path?: string[];
  inputs?: Record<string, GeneratorSpec>;
  examples?: Array<Record<string, unknown>>;
  maxExamples?: number;
  seed?: number;
  timeoutMs?: number;
  /** Exception equivalence, after CrossHair: "type" (default), "type_and_message" or "any". */
  exceptions?: "type" | "type_and_message" | "any";
  permitted?: PermittedChange[];
  /**
   * Relational generation mixed with independent exploration: each entry re-derives the named inputs from the other inputs' independent draws.
   * Values are Python expressions returning a Hypothesis strategy, with `st`, `re` and the non-derived input names in scope.
   */
  relations?: Array<{ derive: Record<string, string> }>;
}

export interface DifferentialOutcome {
  kind: "value" | "raise" | "timeout";
  value?: string;
  data?: unknown;
  type?: string;
  message?: string;
  seconds?: number;
}

export interface DifferentialDifference {
  args: Record<string, unknown>;
  base: DifferentialOutcome;
  candidate: DifferentialOutcome;
}

export interface DifferentialReport {
  passed: boolean;
  seed: number;
  error?: string;
  checked?: number;
  seconds?: number;
  examples?: { total: number; differing: DifferentialDifference[] };
  fuzz?: { examples: number; maxExamples?: number; counterexample: DifferentialDifference | null; error?: string };
  permittedHits?: Record<string, number>;
  workerRestarts?: { base: number; candidate: number };
  importCheck?: Record<string, { file: string; insideRevision: boolean } | null>;
  /** Outcome distribution on the base revision (vacuity guard). */
  baseOutcomes?: { value: number; raise: number; timeout: number; distinctValues: number };
}

/*
FNXC:AutonomousRunDifferential 2026-12-21-01:31:
Independent review of the first version: a spec whose call always raised the same error (a typo) or whose projection returned a constant "passed" every comparison, so a broken planner spec silently became a no-op.
A spec must observe varied, mostly non-exceptional behavior on the base revision before it can gate anything.
*/
export function vacuityProblem(report: DifferentialReport): string | undefined {
  const stats = report.baseOutcomes;
  if (!stats) return undefined;
  const total = stats.value + stats.raise + stats.timeout;
  if (total === 0) return "the spec compared no inputs";
  if (stats.value / total < 0.1) return `the base revision returned a value for only ${stats.value} of ${total} inputs (${stats.raise} raised, ${stats.timeout} timed out); the call or setup is probably wrong, so the comparison would be vacuous`;
  if (total >= 3 && stats.distinctValues <= 1) return `the base revision returned the same value for every input (${total} inputs); the projection or generators cannot reveal behavioral differences`;
  return undefined;
}

const RESERVED_INPUT_NAMES = new Set(["args", "base", "cand", "result"]);
const PYTHON_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const GENERATOR_KINDS = new Set(["text", "integers", "floats", "booleans", "none", "just", "sampledFrom", "oneOf", "lists", "tuples", "concat", "repeat", "fromRegex", "python"]);

/** Validate and normalise a spec from JSON. Throws with a precise message so the author (planner/operator) can fix it. */
export function normalizeDifferentialSpec(raw: unknown): DifferentialSpec {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("differential spec must be a JSON object");
  const spec = raw as Record<string, unknown>;
  const language = spec.language ?? "python";
  if (language !== "python") throw new Error(`differential spec language "${String(language)}" is not supported (python only)`);
  if (typeof spec.call !== "string" || !spec.call.trim()) throw new Error("differential spec needs a non-empty \"call\" expression");
  const inputs = (spec.inputs ?? {}) as Record<string, unknown>;
  if (typeof inputs !== "object" || Array.isArray(inputs)) throw new Error("\"inputs\" must map input names to generators");
  for (const [name, node] of Object.entries(inputs)) {
    if (!PYTHON_IDENTIFIER.test(name) || RESERVED_INPUT_NAMES.has(name)) throw new Error(`input name "${name}" must be a Python identifier other than ${[...RESERVED_INPUT_NAMES].join(", ")}`);
    checkGenerator(node, `inputs.${name}`);
  }
  const examples = spec.examples ?? [];
  if (!Array.isArray(examples) || examples.some((e) => !e || typeof e !== "object" || Array.isArray(e))) throw new Error("\"examples\" must be an array of objects mapping input names to values");
  if (Object.keys(inputs).length === 0 && examples.length === 0) throw new Error("differential spec needs \"inputs\" generators, \"examples\", or both");
  const permitted = spec.permitted ?? [];
  if (!Array.isArray(permitted)) throw new Error("\"permitted\" must be an array");
  const ids = new Set<string>();
  for (const [i, rule] of permitted.entries()) {
    const r = rule as Record<string, unknown>;
    if (typeof r?.id !== "string" || typeof r.when !== "string" || typeof r.reason !== "string" || !r.reason.trim()) {
      throw new Error(`permitted[${i}] needs string "id", "reason" and "when"`);
    }
    if (ids.has(r.id)) throw new Error(`permitted id "${r.id}" is duplicated`);
    ids.add(r.id);
  }
  /*
  FNXC:AutonomousRunDifferential 2026-12-22-05:39:
  Assignment 4b's all-fill difference needs a text whose field values are made only of the format's fill character, so text must depend on fmt.
  Independent per-input generators reach that only by coincidence (measured: zero differing inputs in 1500 at seed 0 under Hypothesis 6.122.3), so detection depended on version and seed.
  Relations derive some inputs from the others' draws and are mixed with, never replace, independent exploration; known regressions belong in explicit "examples", not here.
  */
  const relations = spec.relations ?? [];
  if (!Array.isArray(relations)) throw new Error("\"relations\" must be an array");
  for (const [i, relation] of relations.entries()) {
    const derive = (relation as Record<string, unknown>)?.derive as Record<string, unknown> | undefined;
    if (!derive || typeof derive !== "object" || Array.isArray(derive) || Object.keys(derive).length === 0) throw new Error(`relations[${i}] needs a non-empty "derive" object mapping input names to strategy expressions`);
    for (const [name, expr] of Object.entries(derive)) {
      if (!(name in inputs)) throw new Error(`relations[${i}].derive.${name}: not a declared input`);
      if (typeof expr !== "string" || !expr.trim()) throw new Error(`relations[${i}].derive.${name}: expected a Python strategy expression`);
    }
    if (Object.keys(derive).length === Object.keys(inputs).length) throw new Error(`relations[${i}] must leave at least one input independently generated`);
  }
  const setup = typeof spec.setup === "string" ? spec.setup : "";
  // importCheck is mandatory: without it an editable install of the workspace can make BOTH workers import the candidate.
  const importCheck = typeof spec.importCheck === "string" && spec.importCheck.trim() ? spec.importCheck.trim() : setup.match(/^\s*(?:import|from)\s+([A-Za-z_][\w.]*)/m)?.[1];
  if (!importCheck) throw new Error("differential spec needs \"importCheck\": the module (imported in setup) whose file must lie inside each revision");
  const exceptions = spec.exceptions ?? "type";
  if (!["type", "type_and_message", "any"].includes(exceptions as string)) throw new Error("\"exceptions\" must be type, type_and_message or any");
  return {
    language: "python",
    setup,
    call: spec.call,
    project: typeof spec.project === "string" && spec.project.trim() ? spec.project : undefined,
    importCheck,
    path: Array.isArray(spec.path) ? spec.path.map(String) : undefined,
    inputs: inputs as Record<string, GeneratorSpec>,
    examples: examples as Array<Record<string, unknown>>,
    maxExamples: clampInt(spec.maxExamples, 300, 0, 20_000),
    seed: clampInt(spec.seed, 0, 0, 2 ** 31 - 1),
    timeoutMs: clampInt(spec.timeoutMs, 2000, 50, 120_000),
    exceptions: exceptions as DifferentialSpec["exceptions"],
    permitted: permitted as PermittedChange[],
    relations: relations.length ? (relations as DifferentialSpec["relations"]) : undefined,
  };
}

function checkGenerator(node: unknown, where: string): void {
  if (!node || typeof node !== "object" || Array.isArray(node) || Object.keys(node).length !== 1) throw new Error(`${where}: a generator is an object with exactly one key`);
  const [kind, value] = Object.entries(node)[0]!;
  if (!GENERATOR_KINDS.has(kind)) throw new Error(`${where}: unknown generator "${kind}"`);
  if (kind === "oneOf" || kind === "tuples" || kind === "concat") {
    if (!Array.isArray(value) || value.length === 0) throw new Error(`${where}.${kind}: expected a non-empty array of generators`);
    value.forEach((child, i) => checkGenerator(child, `${where}.${kind}[${i}]`));
  }
  if (kind === "lists") checkGenerator((value as Record<string, unknown>)?.elements, `${where}.lists.elements`);
  if (kind === "sampledFrom" && (!Array.isArray(value) || value.length === 0)) throw new Error(`${where}.sampledFrom: expected a non-empty array`);
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

export const HYPOTHESIS_REQUIREMENT = "hypothesis>=6.100,<7";

export interface DifferentialRunOptions {
  spec: DifferentialSpec;
  /** Working directory for driver, spec and reports (e.g. <runDir>/differential). */
  workDir: string;
  baseDir: string;
  candidateDir: string;
  /** Interpreter that runs the project's code in both workers (the project venv). */
  projectPython: string;
  /** Interpreter with Hypothesis for the driver; resolved by ensureDriverPython when omitted. */
  driverPython?: string;
  /** Report file name inside workDir. */
  reportName?: string;
  timeoutMs?: number;
}

export async function writeDriver(workDir: string): Promise<string> {
  await mkdir(workDir, { recursive: true });
  const path = join(workDir, "driver.py");
  await writeFile(path, DIFFERENTIAL_DRIVER_SOURCE);
  return path;
}

/*
FNXC:AutonomousRunDifferential 2026-12-22-02:30:
Release requirement: the differential driver executes candidate code, so it runs only inside the verified OS sandbox with its per-command cgroup (sandbox.ts), never on the host.
Example-only specs need nothing beyond the worker system interpreter.
Generated inputs need Hypothesis, and the sandbox has no network to install it: such a spec is refused unless the caller names an interpreter that already has Hypothesis, which is then mounted read-only.
*/
export async function ensureDriverPython(spec: DifferentialSpec, _workDir: string, projectPython: string, driverPython?: string): Promise<{ python: string }> {
  if (Object.keys(spec.inputs ?? {}).length === 0) return { python: projectPython };
  if (driverPython) return { python: driverPython };
  throw new Error(`generated differential inputs need ${HYPOTHESIS_REQUIREMENT}, which the isolated driver cannot install (no network); use explicit examples only`);
}

/**
 * FNXC:AutonomousRunDifferential 2026-12-22-03:04:
 * A system interpreter needs no mount; any other interpreter must live in a virtual environment (`<venv>/bin/python`, with `<venv>/pyvenv.cfg`), and only that venv is mounted read-only.
 * Mounting an arbitrary parent directory would expose unrelated host files (an interpreter placed directly under /tmp would otherwise mount all of /tmp).
 */
function interpreterMount(python: string): string | undefined {
  if (!isAbsolute(python) && !python.includes("/")) return undefined;
  if (/^\/(usr|bin)\//.test(python)) return undefined;
  const venv = resolve(dirname(dirname(python)));
  if (!isAbsolute(python) || !existsSync(join(venv, "pyvenv.cfg"))) throw new Error(`differential interpreter ${python} is neither a system interpreter nor inside a virtual environment`);
  return realpathSync(venv);
}

/** Run base vs candidate inside the OS sandbox. Never throws for behavioral failures; infrastructure errors come back as report.error. */
export async function runDifferential(options: DifferentialRunOptions): Promise<DifferentialReport> {
  const sandbox = await commandSandbox();
  if (sandbox.kind === "none") return { passed: false, seed: options.spec.seed ?? 0, error: `differential driver refused: no verified OS sandbox (${sandbox.reason ?? "unavailable"})` };
  const workDir = realpathSync(resolve(await mkdir(options.workDir, { recursive: true }).then(() => options.workDir)));
  const driverPython = (await ensureDriverPython(options.spec, workDir, options.projectPython, options.driverPython)).python;
  const driver = await writeDriver(workDir);
  const specPath = join(workDir, "spec.json");
  await writeFile(specPath, `${JSON.stringify(options.spec, null, 2)}\n`);
  const reportPath = join(workDir, options.reportName ?? "report.json");
  const baseDir = realpathSync(options.baseDir);
  const candidateDir = realpathSync(options.candidateDir);
  const interpreters = [options.projectPython, driverPython].map(interpreterMount).filter((p): p is string => Boolean(p));
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const command = ["exec", driverPython, driver, "run", "--spec", specPath, "--base", baseDir, "--candidate", candidateDir, "--out", reportPath, "--python", options.projectPython].map((a, i) => (i ? quote(a) : a)).join(" ");
  const result = await runSandboxed(sandbox, command, { cwd: workDir, writable: [workDir], readOnly: [...new Set([baseDir, candidateDir, ...interpreters])] }, {
    timeoutMs: options.timeoutMs ?? 15 * 60_000, maxOutputChars: 8000,
  });
  if (!existsSync(reportPath)) {
    return { passed: false, seed: options.spec.seed ?? 0, error: `differential driver produced no report (exit ${result.exitCode}${result.timedOut ? ", timed out" : ""}): ${result.output.slice(-2000)}` };
  }
  return JSON.parse(await readFile(reportPath, "utf8")) as DifferentialReport;
}

/** Shell command that replays one input against both revisions (reproducible counterexample). */
export function reproCommand(options: Pick<DifferentialRunOptions, "workDir" | "baseDir" | "candidateDir" | "projectPython">, args: Record<string, unknown>): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [options.projectPython, join(options.workDir, "driver.py"), "repro", "--spec", join(options.workDir, "spec.json"), "--base", options.baseDir, "--candidate", options.candidateDir, "--python", options.projectPython, "--args", JSON.stringify(args)].map(q).join(" ");
}

/*
FNXC:AutonomousRunDifferential 2026-12-21-01:52:
Coder-facing counterexamples replay the input against the coder's own checkout only; the base checkout's path stays controller-private (independent review finding: the full repro command leaked it into repair prompts).
*/
export function candidateSnippet(spec: DifferentialSpec, args: Record<string, unknown>): string {
  const assignments = Object.entries(args).map(([name, value]) => `${name} = ${JSON.stringify(value)}`);
  const body = [spec.setup, ...assignments, `result = ${spec.call}`, spec.project ? `result = ${spec.project}` : "", "print(repr(result))"].filter(Boolean).join("; ");
  return `python3 -c ${JSON.stringify(body)}`;
}

function describeOutcome(outcome: DifferentialOutcome): string {
  if (outcome.kind === "timeout") return `TIMEOUT after ${outcome.seconds ?? "?"}s`;
  if (outcome.kind === "raise") return `raises ${outcome.type}: ${outcome.message ?? ""}`;
  return `returns ${outcome.value}`;
}

function describeDifference(d: DifferentialDifference): string {
  return `  input ${JSON.stringify(d.args)}\n    base:      ${describeOutcome(d.base)}\n    candidate: ${describeOutcome(d.candidate)}`;
}

/** Compact, model-facing summary (repair prompts, reviewer prompt, report). */
export function formatDifferentialReport(report: DifferentialReport, spec: DifferentialSpec, repro?: (args: Record<string, unknown>) => string): string {
  const lines: string[] = [];
  if (report.error) lines.push(`Differential check could not run: ${report.error}`);
  else lines.push(`Differential check ${report.passed ? "PASSED" : "FAILED"}: ${report.checked ?? 0} inputs compared (seed ${report.seed}, ${report.examples?.total ?? 0} explicit examples, ${report.fuzz?.examples ?? 0} generated).`);
  const differing = report.examples?.differing ?? [];
  if (differing.length) {
    lines.push(`Explicit examples whose behavior changed (${differing.length}):`);
    for (const [i, d] of differing.slice(0, 10).entries()) {
      lines.push(describeDifference(d));
      if (repro && i < 3) lines.push(`    reproduce: ${repro(d.args)}`);
    }
  }
  const ce = report.fuzz?.counterexample;
  if (ce) {
    lines.push("Minimal generated counterexample (shrunk):", describeDifference(ce));
    if (repro) lines.push(`  reproduce: ${repro(ce.args)}`);
  }
  if (report.fuzz?.error) lines.push(`Fuzzing error: ${report.fuzz.error}`);
  const permitted = spec.permitted ?? [];
  if (permitted.length) {
    lines.push("Permitted behavioral changes (from the specification, not editable by the coder):");
    for (const rule of permitted) {
      const hits = report.permittedHits?.[rule.id] ?? 0;
      // A rule that excuses a large share of all inputs is more likely a blanket waiver than a targeted change.
      const broad = report.checked && hits > 0.25 * report.checked ? " — WARNING: excuses more than a quarter of all compared inputs" : "";
      lines.push(`  - ${rule.id} (${hits} hits${broad}): ${rule.reason} [when: ${rule.when}]`);
    }
  }
  if (report.baseOutcomes) lines.push(`Base outcomes: ${report.baseOutcomes.value} values (${report.baseOutcomes.distinctValues} distinct), ${report.baseOutcomes.raise} exceptions, ${report.baseOutcomes.timeout} timeouts.`);
  return lines.join("\n");
}

/** Full spec for audit (reviewer prompt, report): call, projection, generators and permitted expressions. */
export function formatDifferentialSpec(spec: DifferentialSpec): string {
  return JSON.stringify({ setup: spec.setup, importCheck: spec.importCheck, path: spec.path, call: spec.call, project: spec.project, inputs: spec.inputs, examples: spec.examples, exceptions: spec.exceptions, permitted: spec.permitted, seed: spec.seed, maxExamples: spec.maxExamples, timeoutMs: spec.timeoutMs }, null, 2);
}
