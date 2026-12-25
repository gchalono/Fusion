/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * `fn run --repo <url|owner/repo|path> --task "<assignment>"` — the simple entry point to Fusion as an autonomous coding agent.
 * Requirements (operator): provide a repository and a natural-language assignment; Fusion clones it, plans, implements, runs tests, repairs failures, gets an independent review, commits to a dedicated branch, optionally pushes and opens a PR, and prints a report — without human intervention.
 * Models are selectable per role (planner / coder / reviewer) so planning, coding and review can use different providers or models.
 * Exit codes: 0 success, 1 failed/blocked/unapproved/review_escalated/stalled, 2 usage error (including an invalid --decision), 3 paused for an operator decision (tradeoff_required).
 *
 * FNXC:AutonomousRunTradeoff 2026-12-21-01:26:
 * A run paused on a confirmed requirement conflict is resumed with `--resume <run> --decision '<json>'` (or --decision-file); the decision is validated before anything is saved, so an invalid one can simply be corrected and given again.
 */
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { formatRunSummary, listStoredRuns, readStoredRun } from "./run-discovery.js";
import { fileURLToPath } from "node:url";
import { expandRunConfig } from "./run-config.js";
import { engineBuildStamp, fusionPreflight, findPackageDir, type EngineBuildStamp, type InvokerIdentity, DEFAULT_THINKING_LADDER, DecisionError, ResumeRefusedError, SpendingPolicyError, defaultRunsRoot, paidModelReason, type ModelRef, type RunState, normalizeLadder, resumeDisposition, normalizeThinkingFlag, parseModelRef, resolveRunDir, runAutonomousTask, loadRunState, type AutonomousRunOptions, type RunEvent } from "@fusion/engine";

export const RUN_USAGE = `Usage: fn run --repo <url|owner/repo|path> --task "<assignment>" [options]
       fn run --resume <run-id|run-dir> [options]
       fn run list [--runs-dir <dir>] [--json]
       fn run status <run-id> [--runs-dir <dir>] [--json]

Options:
  --repo <spec>             Git URL, GitHub owner/repo, or local path to clone
  --config <file.json>      Optional versioned run settings; explicit CLI flags override config
  --source-scope <json>     Required file with task, original base, readable files and permitted edits; behavioral checks (cases plus a trusted reference property) are optional: without them the run is spec-only, verified by repository tests and review, and reported as not independently established
  --task <text>             Natural-language assignment (or --task-file <path>)
  --model <provider/model>  Explicit OpenAI chat model for all roles (one price schedule)
  --planner-model <p/m>     Override the planning model
  --coder-model <p/m>       Override the coding model
  --reviewer-model <p/m>    Override the independent review model
  --thinking <level|auto>   Thinking level for all roles (off|minimal|low|medium|high|xhigh|max), or auto: start low, escalate to medium/high on review stalls, persistent regressions and conflict claims
  --thinking-ladder <l1,l2,..> Adaptive reasoning with an explicit increasing ladder (implies auto; not with a fixed --thinking level). Only the coder escalates; a resumed run keeps its original policy
  --verify <command>        Shell command that must pass (default: planner choice / detected tests)
  --install <command>       Dependency install command run before verification
  --branch <name>           Branch to create (default: fusion/<task-slug>-<id>)
  --base <branch>           Base branch to clone and target (default: remote default branch)
  --base-commit <sha>       Exact full 40/64-character commit ID to start from (resumes stay bound)
  --max-repairs <n>         Verify/repair iterations (default 6; stagnation detection stops earlier)
  --max-review-rounds <n>   Independent review rounds (default 2)
  --no-review               Skip the independent review
  --static-review           Read-only reviewer (default: reviewer probes behavior in a disposable copy)
  --host-python             Use the worker system Python without a virtual environment
  --differential <spec.json> Operator differential spec run against the base and candidate in the worker sandbox
  --no-differential         Ignore planner-authored differential specs (baseline comparison)
  --no-browser-review       Do not give the reviewer a browser for planner-declared frontends (baseline comparison)
  --no-repo-map             Do not give planner and coder the ranked repository map (baseline comparison)
  --repo-map-tokens <n>     Token budget for the repository map (default 1024)
  --strategy <name>         direct (default: one plan, one coder turn), staged (task graph, one verified task per turn, one evidence-driven replan) or parallel (experimental: staged plus concurrent coder turns for independent tasks, 2 at a time); explicit flags below override the preset
  --task-graph <mode>       off (default), advisory or required: plan as dependency-ordered tasks with deliverables and behavioral acceptance
  --staged-tasks            With a task graph, implement and verify one task per coder turn in dependency order; verified tasks survive failures and resumes
  --parallel-tasks <n>      With --staged-tasks, run the coder turns of independent tasks (one wave, disjoint files) concurrently, at most n at a time (1-4, 1 = sequential); one verification per wave
  --max-replans <n>         With --staged-tasks, let a task failure with evidence send the unverified tasks back to the planner up to n times (0-3, default 0)
  --decision <json>         With --resume: answer a pending requirement-conflict decision, e.g. '{"choice":"A","note":"..."}'
                            --resume continues an interrupted run (crash, kill, time or spending limit, provider error) at the step that stopped;
                            succeeded, unapproved, blocked, provider-refused (policy) and terminally failed runs are refused
  --decision-file <path>    Same, read from a file
  --push                    Push the branch when verified and approved
  --pr                      Push and open a GitHub pull request (implies --push)
  --draft                   Open the pull request as a draft
  --verified-only           With --push/--pr: publish only verified, approved work (by default a candidate the review did not approve,
                            or whose verification still fails after the corrective loop, is delivered as an UNVERIFIED DRAFT pull request
                            that lists everything outstanding; execution failures never publish; nothing is ever merged)
  --deliver-unverified      Accepted for compatibility: unverified draft delivery is now the default with --push/--pr
  --max-cost-usd <usd>      Required spending cap with explicit input and output prices
  --price-input <usd>       USD per 1M input tokens (guard pricing)
  --reviewer-price-input/--reviewer-price-output/--reviewer-price-cached <usd>
                            Price schedule for a --reviewer-model that differs from the planner's
  --price-output <usd>      USD per 1M output tokens (guard pricing)
  --price-cached <usd>      USD per 1M cached input tokens (default: input price)
  --price-cache-write <usd> USD per 1M cache-write input tokens (default: 1.25x input price)
  --long-context-threshold <tokens>  Input size above which long-context prices apply
  --price-long-input <usd>  USD per 1M input tokens above the threshold
  --price-long-output <usd> USD per 1M output tokens above the threshold
  --max-output-tokens <n>   Output-token cap written into every request (default 16000 with a guard)
  --budget-ledger <file>    Cumulative spend ledger shared by runs under one authorization
  --budget-ceiling <usd>    Total USD authorized across the ledger (default: --max-cost-usd)
  --record-exchanges <file> Record every provider request and response body (never headers or keys) to <file>, mode 0600,
                            as a fusion-recorded-chat-v1 recording the replay transport can consume. Written by the controller
                            outside every sandbox; a new file per run, and --resume continues the same file
  --max-duration-minutes <n> Wall-clock limit for the whole run
  --runs-dir <dir>          Where run state is kept (default ~/.fusion/runs, or $FUSION_RUNS_DIR)
  list / status              Read checkpoint progress, spend, test/review results without starting models
  --parent-run-id <id>      Record the run this one follows up (provenance.json and commit trailers)
  --inherit-from-parent     With --parent-run-id, reuse the parent's plan when the task, scope and base are unchanged and its execution did not refute it; otherwise plan with the parent's plan and evidence as context
  --json                    Print the final run state as JSON
  --quiet                   Only print the final summary`;

export interface ParsedRunArgs {
  options?: AutonomousRunOptions;
  resume?: string;
  json: boolean;
  quiet: boolean;
  error?: string;
  help?: boolean;
}

const VALUE_FLAGS = new Set(["--source-scope", "--repo", "--task", "--task-file", "--model", "--planner-model", "--coder-model", "--reviewer-model", "--thinking", "--verify", "--install", "--branch", "--base", "--base-commit", "--max-repairs", "--max-review-rounds", "--runs-dir", "--resume", "--max-cost-usd", "--price-input", "--price-output", "--price-cached", "--price-cache-write", "--long-context-threshold", "--price-long-input", "--price-long-output", "--reviewer-price-input", "--reviewer-price-output", "--reviewer-price-cached", "--max-output-tokens", "--budget-ledger", "--budget-ceiling", "--max-duration-minutes", "--differential", "--decision", "--decision-file", "--thinking-ladder", "--repo-map-tokens", "--strategy", "--task-graph", "--max-replans", "--parallel-tasks", "--parent-run-id", "--record-exchanges"]);
const BOOL_FLAGS = new Set(["--no-browser-review", "--no-repo-map", "--no-differential", "--no-review", "--static-review", "--staged-tasks", "--inherit-from-parent", "--host-python", "--push", "--pr", "--draft", "--deliver-unverified", "--verified-only", "--json", "--quiet", "--help", "-h"]);

/**
 * FNXC:AutonomousRunPlanning 2026-12-23-18:05: `--strategy` is a preset over the existing flags so an operator picks one word instead of four.
 * The strategy scales with the task: direct is the default because most tasks need no graph, staged adds dependency-ordered verified tasks with one replan, and parallel stays experimental (shared workspace, sequential fallback when a wave strays outside its files).
 * Explicit flags win over the preset; contradictions (direct with staged flags, a staged strategy with --task-graph off) are refused rather than guessed.
 */
export function applyStrategy(values: Map<string, string>, flags: Set<string>): void {
  const strategy = values.get("--strategy");
  if (strategy === undefined) return;
  if (strategy === "direct") {
    if (flags.has("--staged-tasks") || values.has("--parallel-tasks") || values.has("--max-replans")) throw new Error("--strategy direct cannot be combined with --staged-tasks, --parallel-tasks or --max-replans");
    return;
  }
  if (strategy !== "staged" && strategy !== "parallel") throw new Error(`--strategy must be direct, staged or parallel (got ${JSON.stringify(strategy)})`);
  if (values.get("--task-graph") === "off") throw new Error(`--strategy ${strategy} needs a task graph (omit --task-graph off)`);
  if (!values.has("--task-graph")) values.set("--task-graph", "advisory");
  flags.add("--staged-tasks");
  if (!values.has("--max-replans")) values.set("--max-replans", "1");
  if (strategy === "parallel" && !values.has("--parallel-tasks")) values.set("--parallel-tasks", "2");
}

/** FNXC:AutonomousRunPlanning 2026-12-23-10:33: `--inherit-from-parent` names no parent by itself; it is refused without `--parent-run-id` instead of being ignored. */
function inheritFromParent(requested: boolean, parent: string | undefined): true | undefined {
  if (!requested) return undefined;
  if (!parent) throw new Error("--inherit-from-parent needs --parent-run-id");
  return true;
}

/** FNXC:AutonomousRunPlanning 2026-12-23-10:36: `--parallel-tasks` is 1-4 and needs `--staged-tasks`; 1 is the sequential path. Anything else is refused rather than clamped. */
function parallelTasks(value: number | undefined, staged: boolean): number | undefined {
  if (value === undefined) return undefined;
  if (value < 1 || value > 4) throw new Error("--parallel-tasks must be between 1 and 4");
  if (value > 1 && !staged) throw new Error("--parallel-tasks needs --staged-tasks");
  return value;
}

/** FNXC:AutonomousRunPlanning 2026-12-23-10:14: `--max-replans` is bounded (0-3) and only meaningful with `--staged-tasks`; anything else is refused rather than silently ignored. */
function maxReplans(value: number | undefined, staged: boolean): number | undefined {
  if (value === undefined) return undefined;
  if (value > 3) throw new Error("--max-replans must be between 0 and 3");
  if (value > 0 && !staged) throw new Error("--max-replans needs --staged-tasks");
  return value;
}

/** FNXC:AutonomousRunPlanning 2026-12-23-09:57: `--task-graph` accepts exactly off, advisory or required; anything else is refused rather than guessed. */
function taskGraphMode(value: string | undefined): "off" | "advisory" | "required" | undefined {
  if (value === undefined) return undefined;
  if (value === "off" || value === "advisory" || value === "required") return value;
  throw new Error(`--task-graph must be off, advisory or required (got ${JSON.stringify(value)})`);
}

export function parseRunArgs(argv: string[]): ParsedRunArgs {
  // A config never changes the runtime: expand strictly to the existing flags
  // and apply their regular spending/scope/model/argument validation.
  try {
    const expanded = expandRunConfig(argv);
    if (expanded !== argv) return parseRunArgs(expanded);
  } catch (error) {
    return { json: false, quiet: false, error: `invalid --config: ${error instanceof Error ? error.message : String(error)}` };
  }
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const [name, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (VALUE_FLAGS.has(name)) {
      const value = inline ?? argv[++i];
      if (value === undefined) return { json: false, quiet: false, error: `${name} requires a value` };
      values.set(name, value);
    } else if (BOOL_FLAGS.has(name)) {
      flags.add(name);
    } else {
      return { json: false, quiet: false, error: `Unknown option for fn run: ${arg}` };
    }
  }
  const json = flags.has("--json");
  const quiet = flags.has("--quiet");
  if (flags.has("--help") || flags.has("-h")) return { json, quiet, help: true };

  const int = (name: string): number | undefined => {
    const raw = values.get(name);
    if (raw === undefined) return undefined;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
    return n;
  };
  try {
    applyStrategy(values, flags);
    const num = (name: string): number | undefined => {
      const raw = values.get(name);
      if (raw === undefined) return undefined;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
      return n;
    };
    /*
    FNXC:AutonomousRunBudget 2026-12-20-22:05:
    Paid live runs must be bounded by an operator-authorized dollar limit. Prices are required with --max-cost-usd so the guard never runs with unknown (zero) pricing.
    */
    const maxCost = num("--max-cost-usd");
    let budget: AutonomousRunOptions["budget"];
    if (maxCost !== undefined) {
      const inputPer1M = num("--price-input");
      const outputPer1M = num("--price-output");
      if (inputPer1M === undefined || outputPer1M === undefined) throw new Error("--max-cost-usd requires --price-input and --price-output (USD per 1M tokens)");
      /*
      FNXC:AutonomousRunBudget 2026-12-25-21:04:
      A reviewer on a different model (--reviewer-model) is priced by its own --reviewer-price-* schedule; without one, the spending policy refuses the mixed-model run.
      */
      const reviewerPricing = (): { additionalPricing?: Record<string, NonNullable<AutonomousRunOptions["budget"]>["pricing"]> } => {
        const input = num("--reviewer-price-input"), output = num("--reviewer-price-output");
        const ref = parseModelRef(values.get("--reviewer-model"));
        if (input === undefined && output === undefined && !values.has("--reviewer-price-cached")) return {};
        if (!ref || input === undefined || output === undefined) throw new Error("--reviewer-price-input/--reviewer-price-output require --reviewer-model and must be given together");
        return { additionalPricing: { [`${ref.provider}/${ref.modelId}`]: { inputPer1M: input, outputPer1M: output, cachedInputPer1M: num("--reviewer-price-cached") } } };
      };
      budget = {
        maxCostUsd: maxCost,
        pricing: {
          inputPer1M,
          outputPer1M,
          cachedInputPer1M: num("--price-cached"),
          cacheWritePer1M: num("--price-cache-write"),
          longContextThreshold: num("--long-context-threshold"),
          longInputPer1M: num("--price-long-input"),
          longOutputPer1M: num("--price-long-output"),
        },
        ...reviewerPricing(),
        maxOutputTokensPerCall: int("--max-output-tokens") ?? 16_000,
        ledgerPath: values.get("--budget-ledger"),
        ledgerCeilingUsd: num("--budget-ceiling"),
      };
    } else if (values.has("--budget-ledger") || values.has("--budget-ceiling")) {
      throw new Error("--budget-ledger/--budget-ceiling require --max-cost-usd");
    }
    const maxMinutes = num("--max-duration-minutes");
    let task = values.get("--task");
    if (!task && values.has("--task-file")) task = readFileSync(values.get("--task-file")!, "utf8");
    const resume = values.get("--resume");
    const repo = values.get("--repo");
    if (!resume && (!repo || !task?.trim())) return { json, quiet, error: "fn run requires --repo and --task (or --resume)" };
    const baseCommit = values.get("--base-commit");
    if (baseCommit !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(baseCommit)) return { json, quiet, error: "--base-commit must be a full 40- or 64-character hexadecimal commit ID" };
    if (values.has("--decision") && values.has("--decision-file")) return { json, quiet, error: "use either --decision or --decision-file, not both" };
    let decisionText = values.get("--decision");
    if (values.has("--decision-file")) {
      try {
        decisionText = readFileSync(values.get("--decision-file")!, "utf8");
      } catch (error) {
        return { json, quiet, error: `cannot read --decision-file: ${error instanceof Error ? error.message : String(error)}` };
      }
    }
    if (decisionText !== undefined && !resume) return { json, quiet, error: "--decision/--decision-file require --resume" };
    let decision: unknown;
    if (decisionText !== undefined) {
      try {
        decision = JSON.parse(decisionText);
      } catch {
        return { json, quiet, error: "--decision must be valid JSON, e.g. '{\"choice\":\"A\"}'" };
      }
    }
    let thinking: string | undefined;
    try {
      thinking = values.has("--thinking") ? normalizeThinkingFlag(values.get("--thinking")!) : undefined;
    } catch (error) {
      return { json, quiet, error: `--thinking: ${(error as Error).message}` };
    }
    let ladder: string[] | undefined;
    try {
      ladder = values.has("--thinking-ladder") ? normalizeLadder(values.get("--thinking-ladder")!.split(",")) : undefined;
    } catch (error) {
      return { json, quiet, error: `--thinking-ladder: ${(error as Error).message}` };
    }
    if (thinking && thinking !== "auto" && values.has("--thinking-ladder")) return { json, quiet, error: `--thinking ${thinking} is a fixed level and cannot be combined with --thinking-ladder (use --thinking auto or omit --thinking)` };
    const all = parseModelRef(values.get("--model"));
    const models = {
      planner: parseModelRef(values.get("--planner-model")) ?? all,
      coder: parseModelRef(values.get("--coder-model")) ?? all,
      reviewer: parseModelRef(values.get("--reviewer-model")) ?? all,
    };
    const options: AutonomousRunOptions = {
      repo: repo ?? "",
      task: task?.trim() ?? "",
      models: Object.fromEntries(Object.entries(models).filter(([, ref]) => ref)) as AutonomousRunOptions["models"],
      thinkingLevel: thinking === "auto" ? undefined : thinking,
      thinkingLadder: ladder ?? (thinking === "auto" ? [...DEFAULT_THINKING_LADDER] : undefined),
      sourceScope: values.has("--source-scope") ? JSON.parse(readFileSync(values.get("--source-scope")!, "utf8")) : undefined,
      verifyCommand: values.get("--verify"),
      installCommand: values.get("--install"),
      branch: values.get("--branch"),
      baseBranch: values.get("--base"),
      baseCommit,
      maxRepairIterations: int("--max-repairs"),
      maxReviewRounds: int("--max-review-rounds"),
      skipReview: flags.has("--no-review"),
      reviewMode: flags.has("--static-review") ? "static" : undefined,
      isolatePython: flags.has("--host-python") ? false : undefined,
      differentialSpec: values.has("--differential") ? JSON.parse(readFileSync(values.get("--differential")!, "utf8")) : undefined,
      differential: flags.has("--no-differential") ? false : undefined,
      browserReview: flags.has("--no-browser-review") ? false : undefined,
      repoMap: flags.has("--no-repo-map") ? false : undefined,
      repoMapTokens: int("--repo-map-tokens"),
      taskGraph: taskGraphMode(values.get("--task-graph")),
      taskExecution: flags.has("--staged-tasks") ? "staged" : undefined,
      maxReplans: maxReplans(int("--max-replans"), flags.has("--staged-tasks")),
      parallelTasks: parallelTasks(int("--parallel-tasks"), flags.has("--staged-tasks")),
      decision,
      push: flags.has("--push") || flags.has("--pr"),
      pr: flags.has("--pr"),
      draftPr: flags.has("--draft"),
      // FNXC:AutonomousRunDeliveryContract 2026-12-25-03:48: review failure alone no longer withholds delivery; with --push/--pr a candidate-quality failure is delivered as an unverified draft unless --verified-only.
      deliverUnverified: flags.has("--verified-only") ? false : flags.has("--push") || flags.has("--pr") ? true : undefined,
      runsRoot: values.get("--runs-dir"),
      parentRunId: values.get("--parent-run-id"),
      inheritFromParent: inheritFromParent(flags.has("--inherit-from-parent"), values.get("--parent-run-id")),
      budget,
      // FNXC:AutonomousRunProvider 2026-12-22-20:10: M1 authentic recordings; resolved here, vetted and stored by the engine.
      recordExchanges: values.has("--record-exchanges") ? resolve(values.get("--record-exchanges")!) : undefined,
      maxDurationMs: maxMinutes !== undefined ? Math.round(maxMinutes * 60_000) : undefined,
    };
    return { options, resume, json, quiet };
  } catch (error) {
    return { json, quiet, error: error instanceof Error ? error.message : String(error) };
  }
}

function printEvent(event: RunEvent): void {
  const time = event.at.slice(11, 19);
  const who = event.role ? `${event.role}` : event.phase;
  if (event.type === "agent-text") {
    const text = event.message.length > 400 ? `${event.message.slice(0, 400)}…` : event.message;
    console.log(`${time} [${who}] ${text.replace(/\n+/g, "\n           ")}`);
  } else if (event.type === "agent-tool") {
    console.log(`${time} [${who}] → ${event.message}`);
  } else if (event.type === "phase") {
    console.log(`${time} ── ${event.message} ──`);
  } else {
    console.log(`${time} [${who}] ${event.type}: ${event.message}`);
  }
}

/**
 * FNXC:AutonomousRunProvenance 2026-12-21-06:22:
 * The CLI that started a run, for provenance.json: package name and version, the executable entry actually running, and the package directory whose node_modules the preflight inspects.
 */
export function cliInvoker(moduleUrl: string = import.meta.url): InvokerIdentity {
  let entry = process.argv[1] ?? fileURLToPath(moduleUrl);
  try {
    entry = realpathSync(entry);
  } catch {
    // keep the unresolved path
  }
  const packageDir = findPackageDir(fileURLToPath(moduleUrl), "@runfusion/fusion");
  let version: string | undefined;
  try {
    version = packageDir ? (JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as { version?: string }).version : undefined;
  } catch {
    version = undefined;
  }
  return { name: "@runfusion/fusion", ...(version ? { version } : {}), entry, ...(packageDir ? { packageDir } : {}) };
}

/**
 * FNXC:AutonomousRunProvenance 2026-12-21-06:22:
 * Preflight before any run starts: when the CLI runs from a source checkout, the engine it executes (the build stamp in a bundle) and its @fusion/* package links must belong to that same checkout or worktree.
 * Observed 2026-12-21: a worktree's packages/cli/node_modules/@fusion/engine pointed into a different checkout, so commands silently exercised the wrong engine. Refuse explicitly instead.
 * A bundle built from other sources than the checkout's HEAD (stale build) is refused here too, before a run directory exists; an installed CLI is not checked.
 */
export async function fusionResolutionPreflight(invoker: InvokerIdentity, stamp: EngineBuildStamp | undefined = engineBuildStamp()): Promise<string[]> {
  if (!invoker.packageDir) return [];
  return fusionPreflight({ cliPackageDir: invoker.packageDir, stamp });
}

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * FNXC:AutonomousRunRecovery 2026-12-21-18:14:
 * Independent review of the resume hint found the printed command was refused for paid runs (a resume inherits models and delivery, never the spending ceiling, prices, ledger or time limit) and dropped a non-default `--runs-dir`.
 * The hint therefore names the runs directory when it is not the default, and for a run with any paid (or unrecorded) role model it shows the ceiling and price flags as placeholders the operator must fill in: spending authorization is restated on every resume, never carried over.
 * A timed-out run notes that its time limit is not carried over.
 * No hint for success, for tradeoff_required (which needs --decision and has its own line), or for a run the engine would refuse to resume.
 */
export function resumeHint(state: RunState, runsRoot = defaultRunsRoot()): string[] | undefined {
  if (state.outcome === "success" || state.outcome === "tradeoff_required") return undefined;
  const disposition = resumeDisposition(state);
  if (!disposition.resumable) return undefined;
  // FNXC:AutonomousRunRecovery 2026-12-21-22:05: The same external scope is mandatory on resume.
  const command = ["fn run --resume", shellQuote(state.runId), "--source-scope <path>"];
  const parent = dirname(state.runDir);
  if (resolve(parent) !== resolve(runsRoot)) command.push("--runs-dir", shellQuote(parent));
  const models: Partial<Record<string, ModelRef>> = {};
  for (const [role, ref] of Object.entries(state.models ?? {})) {
    try { models[role] = ref && ref !== "default" ? parseModelRef(ref) : undefined; } catch { models[role] = undefined; }
  }
  const paid = paidModelReason(models as Parameters<typeof paidModelReason>[0]);
  if (paid) command.push("--max-cost-usd <usd> --price-input <usd-per-1M> --price-output <usd-per-1M>");
  const lines = [`Resumable (${disposition.reason}): ${command.join(" ")}`];
  if (paid) lines.push("  A resume never inherits spending authorization: give the ceiling and prices again (and --budget-ledger/--budget-ceiling if the run used them). The ceiling covers the whole run, including earlier spend.");
  if (state.outcome === "timed_out") lines.push("  The time limit is not carried over: add --max-duration-minutes <n> to bound the resumed run.");
  return lines;
}

/** Read-only run inventory; never invokes preflight, a provider or the runtime. */
export function runDiscoveryCommand(argv: string[], root = defaultRunsRoot()): number {
  const kind = argv[0];
  if (kind !== "list" && kind !== "status") return 2;
  let runId: string | undefined;
  let json = false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") json = true;
    else if (arg === "--quiet") continue; // Top-level CLI forwards this flag; inspection remains read-only.
    else if (arg === "--runs-dir" && argv[i + 1]) root = argv[++i]!;
    else if (kind === "status" && !runId && !arg.startsWith("-")) runId = arg;
    else {
      console.error(`Unknown ${kind} argument: ${arg}. Usage: fn run ${kind} ${kind === "status" ? "<run-id> " : ""}[--runs-dir <dir>] [--json]`);
      return 2;
    }
  }
  if (kind === "status" && !runId) {
    console.error("fn run status requires a run id; use fn run list to find one");
    return 2;
  }
  try {
    if (kind === "status") {
      const record = readStoredRun(root, runId!);
      console.log(json ? JSON.stringify(record, null, 2) : formatRunSummary(record));
    } else {
      const { runs, warnings } = listStoredRuns(root);
      if (json) console.log(JSON.stringify({ runs, warnings }, null, 2));
      else {
        if (!runs.length) console.log(`No run checkpoints in ${root}`);
        for (const record of runs) console.log(formatRunSummary(record));
        for (const warning of warnings) console.error(`Skipped checkpoint: ${warning}`);
      }
    }
    return 0;
  } catch (error) {
    console.error(`Cannot inspect run: ${error instanceof Error ? error.message : String(error)}. Check --runs-dir and try fn run list.`);
    return 2;
  }
}

/** Grace period for the final candidate/state checkpoint after SIGINT/SIGTERM before the process exits anyway. */
export const RUN_CANCEL_CHECKPOINT_TIMEOUT_MS = 15_000;

type SignalSource = Pick<NodeJS.Process, "on" | "off">;

/**
 * FNXC:AutonomousRunPersistence 2026-12-23-22:55:
 * Ctrl-C or a cancelled GitHub Actions job (SIGINT, then SIGTERM, then SIGKILL after a grace period) previously killed `fn run` without any final checkpoint, losing up to one snapshot interval of candidate edits and leaving the manifest "in_progress".
 * The first SIGINT/SIGTERM aborts the run's cancellation signal; the pipeline writes the candidate snapshot and state, then the process exits with 128+signal. A second signal, or a checkpoint exceeding the grace period, exits immediately. The run directory remains resumable.
 */
export function installRunCancellation(source: SignalSource, exit: (code: number) => void, log: (message: string) => void, timeoutMs = RUN_CANCEL_CHECKPOINT_TIMEOUT_MS): { options: NonNullable<AutonomousRunOptions["cancellation"]>; dispose(): void } {
  const controller = new AbortController();
  const codes: Record<string, number> = { SIGINT: 130, SIGTERM: 143 };
  let received: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let exited = false;
  const exitOnce = (code: number) => { if (exited) return; exited = true; if (timer) clearTimeout(timer); exit(code); };
  const handler = (signal: NodeJS.Signals) => {
    if (received) { exitOnce(codes[signal] ?? 130); return; }
    received = signal;
    log(`received ${signal}: preserving the candidate and run state before exiting (send again to exit now)`);
    timer = setTimeout(() => { log(`candidate checkpoint did not finish within ${timeoutMs} ms; exiting`); exitOnce(codes[signal] ?? 130); }, timeoutMs);
    timer.unref?.();
    controller.abort(signal);
  };
  source.on("SIGINT", handler);
  source.on("SIGTERM", handler);
  return {
    options: {
      signal: controller.signal,
      onCheckpoint: (result) => {
        if (!received || exited) return;
        log(result.persisted ? "candidate and run state preserved; resume with fn run --resume" : `candidate checkpoint failed: ${result.error ?? "unknown error"}`);
        exitOnce(codes[received] ?? 130);
      },
    },
    dispose() {
      if (timer) clearTimeout(timer);
      source.off("SIGINT", handler);
      source.off("SIGTERM", handler);
    },
  };
}

export async function runRunCommand(argv: string[]): Promise<number> {
  if (argv[0] === "list" || argv[0] === "status") return runDiscoveryCommand(argv);
  const parsed = parseRunArgs(argv);
  if (parsed.help) {
    console.log(RUN_USAGE);
    return 0;
  }
  if (parsed.error || !parsed.options) {
    console.error(parsed.error ?? "invalid arguments");
    console.error(RUN_USAGE);
    return 2;
  }
  const invoker = cliInvoker();
  const problems = await fusionResolutionPreflight(invoker);
  if (problems.length) {
    console.error(`refusing to run: Fusion packages resolve from an unintended checkout or build.\n${problems.map((p) => `- ${p}`).join("\n")}\nRelink this checkout's node_modules to its own packages (pnpm install) and rebuild the CLI (pnpm build).`);
    return 2;
  }
  let options: AutonomousRunOptions = { ...parsed.options, invoker };
  if (parsed.resume) {
    try {
      const runDir = resolveRunDir(parsed.resume, options.runsRoot);
      const previous = await loadRunState(runDir);
      const parent = runDir.slice(0, runDir.length - previous.runId.length - 1);
      options = { ...options, repo: previous.repo, task: previous.task, runId: previous.runId, runsRoot: parent };
    } catch {
      // The original checkpoint and all its candidate files must remain intact.
      // Avoid printing untrusted JSON parse snippets that can contain secrets.
      console.error("Cannot resume: the requested run directory or state.json is missing, corrupt or unreadable. Inspect it with fn run list and reconcile the workspace, budget ledger and remote branch before attempting recovery.");
      return 2;
    }
  }
  let result: Awaited<ReturnType<typeof runAutonomousTask>>;
  const cancellation = installRunCancellation(process, (code) => process.exit(code), (message) => console.error(message));
  try {
    result = await runAutonomousTask({
      ...options,
      cancellation: cancellation.options,
      onEvent: parsed.quiet || parsed.json ? undefined : printEvent,
    });
  } catch (error) {
    // FNXC:AutonomousRunRecovery 2026-12-21-18:14: a paid run without a ceiling (including a resume, which never inherits one) is refused with exit 2 and the policy's message, not an uncaught exception.
    if (error instanceof DecisionError || error instanceof ResumeRefusedError || error instanceof SpendingPolicyError) {
      console.error(error.message);
      return 2;
    }
    throw error;
  } finally {
    cancellation.dispose();
  }
  const { state } = result;
  if (parsed.json) {
    console.log(JSON.stringify(state, null, 2));
  } else {
    console.log("");
    console.log(`Outcome: ${state.outcome}${state.failureReason ? ` — ${state.failureReason}` : ""}`);
    if (state.workspace) console.log(`Workspace: ${state.workspace.dir} (branch ${state.workspace.branch})`);
    if (state.commit) console.log(`Commit: ${state.commit}`);
    if (state.prUrl) console.log(state.deliveredAs === "unverified" ? `Draft pull request (UNVERIFIED, not approved): ${state.prUrl}` : `Pull request: ${state.prUrl}`);
    if (state.status) {
      console.log(`Delivery: ${state.status.outcome} (execution ${state.status.execution}; verification ${state.status.verification}; review ${state.status.review}; delivery ${state.status.delivery})`);
      if (state.status.outcome !== "verified_delivery" && state.status.outstanding.length) {
        console.log("Outstanding:");
        for (const item of state.status.outstanding.slice(0, 20)) console.log(`  - ${item.replace(/\s+/g, " ").slice(0, 300)}`);
        if (state.status.outstanding.length > 20) console.log(`  - … ${state.status.outstanding.length - 20} more in the report`);
      }
    }
    if (state.outcome === "tradeoff_required") console.log(`Decision required: ${join(state.runDir, "tradeoff.md")}`);
    // FNXC:AutonomousRunRecovery 2026-12-21-13:54: the CLI walkthrough found that a failed but resumable run gave no hint how to continue; print the resume command (budget_exhausted also needs a raised cap, which the reason names).
    for (const line of resumeHint(state) ?? []) console.log(line);
    console.log(`Report: ${result.reportPath}`);
  }
  return runExitCode(state);
}

/**
 * FNXC:AutonomousRunDeliveryContract 2026-12-25-03:48:
 * Exit status follows the delivery contract: 0 verified success (delivered or local), 4 unverified draft delivered (a valid product outcome, but not a verified implementation), 3 operator decision required, 1 not delivered or execution failure; 2 stays the refusal-before-running code.
 */
export function runExitCode(state: Pick<RunState, "outcome" | "deliveredAs" | "pushed" | "prUrl" | "status">): number {
  if (state.outcome === "tradeoff_required") return 3;
  if (state.outcome === "success") return 0;
  const unverified = state.status ? state.status.outcome === "unverified_delivery" : state.deliveredAs === "unverified" && Boolean(state.pushed || state.prUrl);
  return unverified ? 4 : 1;
}
