/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Role-scoped agent sessions (planner, coder, reviewer) for `fn run`, built on the shared `createResolvedAgentSession` seam so every provider Fusion supports (OpenAI, Anthropic, OpenAI-compatible custom providers, CLI runtimes) works unchanged.
 * Reliability requirements handled here rather than by callers:
 * - Truncated model output (stopReason "length") is continued automatically, bounded.
 * - Every turn has a wall-clock deadline and a tool-call cap; exceeding either aborts the session instead of hanging the run.
 * - Token usage and cost reported by the provider are accumulated per role for the final report.
 * Planner and reviewer use read-only tools; only the coder can write files and run shell commands.
 */
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { createResolvedAgentSession } from "../agents/agent-session-helpers.js";
import { BUDGET_REFUSAL, type BudgetGuard } from "./budget.js";
import { ensureProxyAwareDispatcher } from "./network.js";

export type AgentRole = "planner" | "coder" | "reviewer";

export interface ModelRef {
  provider: string;
  modelId: string;
}

/** Parse `provider/model` (model ids may themselves contain slashes, e.g. openrouter). */
export function parseModelRef(value: string | undefined): ModelRef | undefined {
  if (!value) return undefined;
  const index = value.indexOf("/");
  if (index <= 0 || index === value.length - 1) throw new Error(`Invalid model "${value}": expected provider/model, e.g. openai/gpt-4.1 or anthropic/claude-sonnet-4-5`);
  return { provider: value.slice(0, index), modelId: value.slice(index + 1) };
}

export interface UsageTotals {
  /** All input tokens, cached included. */
  inputTokens: number;
  cachedInputTokens: number;
  /** Input tokens written to the provider prompt cache (billed at the cache-write rate). Optional for state files written before 2026-12-20. */
  cacheWriteTokens?: number;
  outputTokens: number;
  /** Cost: budget-guard pricing when a guard is active, else provider/registry-reported cost. */
  costUsd: number;
  modelCalls: number;
  toolCalls: number;
}

export function emptyUsage(): UsageTotals {
  return { inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0, toolCalls: 0 };
}

export interface AgentTurnResult {
  /** Final assistant text of the turn (concatenated text blocks of the last assistant message). */
  text: string;
  stopReason: string;
  toolCalls: number;
  continuations: number;
  /** Set when the turn ended abnormally (provider error, deadline, tool cap). */
  error?: string;
}

export interface RoleAgent {
  role: AgentRole;
  prompt(text: string): Promise<AgentTurnResult>;
  /** Switch the live session's thinking level (adaptive reasoning); returns the effective level after clamping to the model, or undefined when the runtime cannot switch. */
  setThinkingLevel?(level: string): string | undefined;
  /** Effective thinking level of the session (after clamping), when the runtime reports it. */
  thinkingLevel?(): string | undefined;
  usage(): UsageTotals;
  /** Completed context compactions of this session (the runtime summarized older turns to stay within the model's context window). */
  compactions?(): number;
  dispose(): Promise<void>;
}

export interface AgentEventSink {
  (event: { role: AgentRole; type: "tool" | "text" | "continuation" | "error" | "compaction"; detail: string }): void;
}

export interface CreateRoleAgentOptions {
  role: AgentRole;
  cwd: string;
  systemPrompt: string;
  model?: ModelRef;
  thinkingLevel?: string;
  turnTimeoutMs: number;
  maxToolCallsPerTurn: number;
  maxContinuations?: number;
  onEvent?: AgentEventSink;
  /** Shared spending guard; when set every request, context-compaction summaries included, is reserved before transport. */
  budget?: BudgetGuard;
  /** Tool set; defaults to "coding" for the coder and "readonly" otherwise. The probing reviewer gets "coding" inside a disposable copy. */
  tools?: "coding" | "readonly";
}

/** The subset of Pi session events this wrapper consumes. */
interface PiUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: { total?: number };
}

type PayloadHook = (payload: unknown, model: unknown) => unknown;

interface PiStreamLike {
  result(): Promise<{ usage?: PiUsage } | undefined>;
}

interface PiAgentLike {
  onPayload?: PayloadHook;
  streamFunction?: (model: unknown, context: unknown, options?: Record<string, unknown>) => Promise<PiStreamLike>;
}

interface SessionEventLike {
  type: string;
  toolName?: string;
  args?: unknown;
  message?: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string; usage?: PiUsage };
  /** compaction_end: trigger ("threshold" | "overflow" | "manual"), summary result, abort flag and failure message. */
  reason?: string;
  result?: { tokensBefore?: number; estimatedTokensAfter?: number };
  aborted?: boolean;
  errorMessage?: string;
}

export type RoleAgentFactory = (options: CreateRoleAgentOptions) => Promise<RoleAgent>;

const CONTINUE_PROMPT = "Your previous response was cut off by the output token limit. Continue exactly where you stopped. If you were writing a file, rewrite it with the write tool using smaller pieces (or use edit for incremental changes) instead of one very large output.";

function assistantText(message: { content?: unknown }): string {
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter((part): part is { type: "text"; text: string } => typeof part === "object" && part !== null && (part as { type?: string }).type === "text")
    .map((part) => part.text)
    .join("");
}

/** Wrap a Pi `AgentSession` with deadline, tool cap, truncation continuation and usage accounting. */
export function wrapSession(session: AgentSession, options: CreateRoleAgentOptions): RoleAgent {
  const totals = emptyUsage();
  const maxContinuations = options.maxContinuations ?? 3;
  // Mutated from the session event callback; kept in an object so control-flow narrowing does not assume it is unchanged.
  const budget = options.budget;
  let compactions = 0;
  const addUsage = (usage: PiUsage | undefined, cost: number) => {
    totals.modelCalls += 1;
    if (usage) {
      totals.inputTokens += (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
      totals.cachedInputTokens += usage.cacheRead ?? 0;
      totals.cacheWriteTokens = (totals.cacheWriteTokens ?? 0) + (usage.cacheWrite ?? 0);
      totals.outputTokens += usage.output ?? 0;
    }
    totals.costUsd += cost;
  };
  if (budget) installBudgetHook(session, budget, addUsage);
  /*
  FNXC:AutonomousRunBudget 2026-12-21-05:15:
  When the spending guard refuses a context-compaction summary, Pi reports it only in `compaction_end.errorMessage`; after a refused overflow compaction the turn's last message is still the context-overflow error.
  The turn therefore records the refusal, and a turn that ends in error reports it, so the controller classifies the run as `budget_exhausted` instead of a recoverable model failure.

  FNXC:AutonomousRunBudget 2026-12-21-05:25:
  Only an overflow-recovery refusal counts, and every later assistant message clears it: Pi emits the recovery `compaction_end` after the message it recovers, so a refusal that a later response superseded must not relabel that response's unrelated error.
  */
  const turn: { lastAssistant?: { content?: unknown; stopReason?: string; errorMessage?: string }; toolCalls: number; abortReason?: string; compactionRefusal?: string } = { toolCalls: 0 };

  const unsubscribe = session.subscribe((raw) => {
    const event = raw as unknown as SessionEventLike;
    if (event.type === "tool_execution_start") {
      turn.toolCalls += 1;
      totals.toolCalls += 1;
      options.onEvent?.({ role: options.role, type: "tool", detail: `${event.toolName}${summarizeArgs(event.args)}` });
      if (turn.toolCalls > options.maxToolCallsPerTurn && !turn.abortReason) {
        turn.abortReason = `tool call limit (${options.maxToolCallsPerTurn}) exceeded`;
        void Promise.resolve(session.abort()).catch(() => {});
      }
    } else if (event.type === "message_end" && event.message?.role === "assistant") {
      turn.lastAssistant = event.message;
      turn.compactionRefusal = undefined;
      const usage = event.message.usage;
      addUsage(usage, budget ? budget.settle(usage ? { ...usage, costUsd: usage.cost?.total } : undefined) : usage?.cost?.total ?? 0);
      const text = assistantText(event.message).trim();
      if (text) options.onEvent?.({ role: options.role, type: "text", detail: text });
    } else if (event.type === "compaction_end") {
      // FNXC:AutonomousRunContext 2026-12-21-03:31: every compaction is recorded in events.jsonl (reason, tokens before/after, or why it failed) so a run's context management is auditable.
      const tokens = event.result ? ` (${event.result.tokensBefore} → ~${event.result.estimatedTokensAfter ?? "?"} tokens)` : "";
      if (event.result && !event.aborted) compactions += 1;
      else if (!event.aborted && event.reason === "overflow" && event.errorMessage?.includes(BUDGET_REFUSAL)) turn.compactionRefusal ??= event.errorMessage;
      options.onEvent?.({ role: options.role, type: "compaction", detail: event.result && !event.aborted ? `context compacted (${event.reason ?? "threshold"})${tokens}` : `context compaction ${event.aborted ? "aborted" : "failed"} (${event.reason ?? "threshold"}): ${event.errorMessage ?? "no summary"}` });
    }
  });

  async function promptOnce(text: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        turn.abortReason ??= `turn deadline (${Math.round(options.turnTimeoutMs / 1000)}s) exceeded`;
        void Promise.resolve(session.abort()).catch(() => {});
        resolve();
      }, options.turnTimeoutMs);
    });
    try {
      await Promise.race([session.prompt(text), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    role: options.role,
    usage: () => ({ ...totals }),
    setThinkingLevel(level: string) {
      // Runtimes other than Pi may not implement switching; report "could not switch" instead of failing the run.
      if (typeof session.setThinkingLevel !== "function") return undefined;
      try {
        session.setThinkingLevel(level as Parameters<AgentSession["setThinkingLevel"]>[0]);
      } catch {
        return undefined;
      }
      return session.thinkingLevel;
    },
    thinkingLevel() {
      return typeof session.thinkingLevel === "string" ? session.thinkingLevel : undefined;
    },
    async prompt(text: string): Promise<AgentTurnResult> {
      Object.assign(turn, { toolCalls: 0, abortReason: undefined, lastAssistant: undefined, compactionRefusal: undefined });
      let continuations = 0;
      let combined = "";
      try {
        await promptOnce(text);
        while (!turn.abortReason && turn.lastAssistant?.stopReason === "length" && continuations < maxContinuations) {
          combined += assistantText(turn.lastAssistant);
          continuations += 1;
          options.onEvent?.({ role: options.role, type: "continuation", detail: `output truncated; continuing (${continuations}/${maxContinuations})` });
          await promptOnce(CONTINUE_PROMPT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        options.onEvent?.({ role: options.role, type: "error", detail: message });
        return { text: combined, stopReason: "error", toolCalls: turn.toolCalls, continuations, error: message };
      }
      const stopReason = turn.abortReason ? "aborted" : turn.lastAssistant?.stopReason ?? "unknown";
      let error = turn.abortReason;
      if (!error && stopReason === "error") error = turn.compactionRefusal ?? turn.lastAssistant?.errorMessage ?? "model error";
      if (!error && stopReason === "length") error = `output still truncated after ${maxContinuations} continuations`;
      if (error) options.onEvent?.({ role: options.role, type: "error", detail: error });
      return { text: combined + (turn.lastAssistant ? assistantText(turn.lastAssistant) : ""), stopReason, toolCalls: turn.toolCalls, continuations, ...(error ? { error } : {}) };
    },
    compactions: () => compactions,
    async dispose() {
      unsubscribe?.();
      await Promise.resolve((session as { dispose?: () => unknown }).dispose?.()).catch(() => {});
    },
  };
}

/**
 * FNXC:AutonomousRunBudget 2026-12-20-22:05:
 * Fail closed: a budgeted session without the pre-transport hook could spend unaccounted money, so refuse to run it.
 *
 * FNXC:AutonomousRunContext 2026-12-21-03:31:
 * Requirement: context compression for long runs, integrated into the existing runtime ("rather than introducing redundant orchestration frameworks") and never bypassing the budget.
 * Pi already compacts a session (summarize older turns, keep recent ones, retry once on context overflow), but its summary request is sent through `agent.streamFunction` without `onPayload`, so the budget hook never saw it and compaction used to be disabled for every budgeted (live) run, leaving long coder sessions to overflow the context window.
 * Now every request that reaches the stream function without the turn hook is guarded here: reserved before transport (refused requests are never sent; Pi then records a failed compaction) and settled by its own reservation id with the response's usage.
 * Pi's prompt-cache warmer is turned off for budgeted sessions: warm requests carry the turn hook (so they are reserved) but never produce a message_end to settle them.
 */
function installBudgetHook(session: AgentSession, budget: BudgetGuard, record: (usage: PiUsage | undefined, cost: number) => void): void {
  const agent = (session as unknown as { agent?: PiAgentLike }).agent;
  if (!agent) throw new Error("budget guard requires a Pi agent session with a payload hook");
  (session as unknown as { settingsManager?: { setCacheWarmingMode?: (mode: string) => void } }).settingsManager?.setCacheWarmingMode?.("off");
  const previous = agent.onPayload;
  agent.onPayload = async (payload: unknown, model: unknown) => {
    const value = previous ? ((await previous.call(agent, payload, model)) ?? payload) : payload;
    return budget.guardPayload(value as Record<string, unknown>);
  };
  const stream = agent.streamFunction;
  if (typeof stream !== "function") {
    (session as unknown as { setAutoCompactionEnabled?: (enabled: boolean) => void }).setAutoCompactionEnabled?.(false);
    return;
  }
  agent.streamFunction = async (model: unknown, context: unknown, requestOptions?: Record<string, unknown>) => {
    if (requestOptions?.onPayload) return stream.call(agent, model, context, requestOptions);
    let reservationId: number | undefined;
    const guarded = await stream.call(agent, model, context, {
      ...requestOptions,
      onPayload: (payload: unknown) => {
        const request = budget.guardRequest(payload as Record<string, unknown>);
        reservationId = request.reservationId;
        return request.payload;
      },
    });
    let settled = false;
    const settle = (usage: PiUsage | undefined) => {
      if (settled || reservationId === undefined) return;
      settled = true;
      record(usage, budget.settle(usage ? { ...usage, costUsd: usage.cost?.total } : undefined, reservationId));
    };
    const result = guarded.result.bind(guarded);
    guarded.result = async () => {
      try {
        const message = await result();
        settle(message?.usage);
        return message;
      } catch (error) {
        settle(undefined);
        throw error;
      }
    };
    return guarded;
  };
}

function summarizeArgs(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const value = record.path ?? record.command ?? record.pattern;
  if (typeof value !== "string") return "";
  const oneLine = value.replace(/\s+/g, " ");
  return ` ${oneLine.length > 100 ? `${oneLine.slice(0, 100)}…` : oneLine}`;
}

/** Default factory: a real Fusion agent session (Pi or a configured runtime) with role-appropriate tools. */
export const createRoleAgent: RoleAgentFactory = async (options) => {
  const coding = options.role === "coder";
  // FNXC:AutonomousRun 2026-12-20-23:22: importing the runtime clobbers Node's env-proxy dispatcher (see network.ts); repair it before any provider request.
  ensureProxyAwareDispatcher();
  const created = await createResolvedAgentSession({
    cwd: options.cwd,
    // "merger" skips host fn_* extension tools, which would boot a PostgreSQL task store this one-shot run does not have.
    sessionPurpose: coding ? "merger" : options.role === "reviewer" ? "reviewer" : "triage",
    tools: options.tools ?? (coding ? "coding" : "readonly"),
    systemPrompt: options.systemPrompt,
    customTools: [],
    mcpServers: [],
    builtinToolsAllowlist: [],
    ...(options.model ? { defaultProvider: options.model.provider, defaultModelId: options.model.modelId } : {}),
    defaultThinkingLevel: options.thinkingLevel ?? "off",
    // FNXC:AutonomousRunSessions 2026-12-21-05:07: discover host Pi extensions once per fn run process (~0.9 s per session otherwise) and replay their provider registrations into each session.
    extensionProviders: "process-cached",
    skillSelection: { projectRootDir: options.cwd, requestedSkillNames: [], sessionPurpose: coding ? "merger" : "triage" },
  } as Parameters<typeof createResolvedAgentSession>[0]);
  return wrapSession(created.session, options);
};
