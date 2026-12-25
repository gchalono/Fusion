/**
 * FNXC:AutonomousRunBudget 2026-12-21-21:52:
 * Only this controller transport can send billable fn run requests. The provider, URL, model, output cap,
 * pricing and exact UTF-8 body are fixed before sending. No SDK retries, plugin fallback or payload hooks.
 */
import type { BudgetGuard, SettleUsage } from "./budget.js";
import { recordedCompletion } from "./recorded-provider.js";
import type { ModelRef } from "./agents.js";
import { REFUSAL_LATCH } from "./provider-errors.js";
import { authorizedModelIdentity } from "./model-authorization.js";
import type { ExchangeRecorder } from "./exchange-recorder.js";

const endpoint = "https://api.openai.com/v1/chat/completions";

/**
 * FNXC:AutonomousRunProviderRecovery 2026-12-23-09:47:
 * Structured transport failure so recovery (provider-retry.ts) decides on facts, not wording.
 * The message text is exactly what this transport threw before ("<status>: <body>", the fetch error, "incomplete provider response"), so classification, run state and recorded failures are unchanged.
 * `network`: fetch rejected without our abort. `http`: non-2xx with status and any Retry-After. `truncated`: finish_reason length.
 */
export class ProviderTransportError extends Error {
  constructor(message: string, readonly kind: "network" | "http" | "truncated", readonly status?: number, readonly retryAfterMs?: number) {
    super(message);
    this.name = "ProviderTransportError";
  }
}

/** Retry-After as delta-seconds or an HTTP date, in ms; undefined when absent or unparseable. */
function retryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}
type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type Message = { role: "system" | "user" | "assistant" | "tool"; content: string | null; tool_call_id?: string; tool_calls?: ToolCall[] };
interface Completion {
  model?: unknown;
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
  choices?: { finish_reason?: string; message?: Message & { refusal?: string } }[];
}

const commandTool = {
  type: "function",
  function: {
    name: "worker", description: "Run a shell command in the isolated checkout. Use cat to read and shell redirection to write. No network or Git metadata.",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"], additionalProperties: false },
  },
};

/**
 * FNXC:AutonomousRunProvider 2026-12-22-03:54:
 * FD-1 keeps response model identity exact: an alias answered by a dated snapshot is refused, never accepted.
 * The refusal names the returned model so the operator can authorize that exact id instead of guessing.
 */
function modelMismatch(data: unknown, id: string): string {
  const returned = data && typeof data === "object" ? (data as { model?: unknown }).model : undefined;
  const shown = typeof returned === "string" ? JSON.stringify(returned.slice(0, 200)) : "no model";
  return "provider response model " + shown + " differs from the authorized " + JSON.stringify(id) + "; authorize that exact model id with --model openai/<id>";
}

function usageOf(response: Completion): SettleUsage | undefined {
  const prompt = response.usage?.prompt_tokens;
  const output = response.usage?.completion_tokens;
  const cached = response.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  if (prompt === undefined || output === undefined || ![prompt, output, cached].every(v => Number.isSafeInteger(v) && v >= 0)
      || cached > prompt || prompt + output === 0) return undefined;
  return { input: prompt - cached, cacheRead: cached, output };
}

// FNXC:AutonomousRunBudget 2026-12-22-02:02: validate the complete tool batch
// before any command can execute. JSON function arguments are untrusted provider data.
function validateToolCalls(value: unknown): asserts value is ToolCall[] {
  if (!Array.isArray(value) || !value.length) throw new Error("invalid provider tool calls");
  const ids = new Set<string>();
  for (const call of value) {
    if (!call || typeof call.id !== "string" || !call.id.trim() || ids.has(call.id)
        || call.type !== "function" || call.function?.name !== "worker" || typeof call.function.arguments !== "string") {
      throw new Error("unsupported provider tool");
    }
    ids.add(call.id);
    // FNXC:AutonomousRunProvider 2026-12-23-08:29: M1-B live run 51284781456 failed its first coder turn because the model sent {"command", "timeout"}; argument shape is now judged by the agent loop (workerCallProblem), which answers an invalid call with an error tool result and executes nothing from that batch. Structure (ids, type, tool name, string arguments) stays fatal here.
  }
}

/**
 * FNXC:AutonomousRunProvider 2026-12-22-20:10:
 * `recorder` (fn run --record-exchanges) receives only the exact request body and the exact response body, before validation, so an invalid response replays to the same rejection.
 * It never sees headers or the key. A non-2xx response or an unparseable body is recorded as a failure (status and digest only).
 */
export function controllerTransport(model: ModelRef, guard: BudgetGuard, record: (usage: SettleUsage | undefined, cost: number) => void, recorder?: ExchangeRecorder) {
  const identity = authorizedModelIdentity(model);
  const id = model.modelId;
  if (!["openai", "replay"].includes(model.provider) || !id || !guard.options.authorizedModel || (guard.options.authorizedModel !== identity && !Object.hasOwn(guard.options.additionalPricing ?? {}, identity))) throw new Error("unsupported or unpriced provider transport");
  if (recorder && recorder.model !== id) throw new Error(`--record-exchanges records one model per file; this run also uses ${JSON.stringify(id)}`);
  const key = process.env.OPENAI_API_KEY;
  if (model.provider === "openai" && !key) throw new Error("the controller requires an explicit OpenAI API key");
  return async (messages: Message[], signal: AbortSignal, purpose: "turn" | "summary", thinking?: string): Promise<Message> => {
    signal.throwIfAborted();
    const { payload, reservationId } = guard.guardRequest({
      model: id, messages, stream: false,
      ...(purpose === "turn" ? { tools: [commandTool] } : {}),
      ...(thinking && thinking !== "off" ? { reasoning_effort: thinking } : {}),
    }, identity);
    let usage: SettleUsage | undefined;
    try {
      const body = JSON.stringify(payload);
      guard.takeDispatch(reservationId, identity, body);
      // Replay never obtains a network client, even when an API key is present.
      // All following production response, usage and tool validation is shared.
      let data: Completion;
      if (model.provider === "replay") {
        signal.throwIfAborted();
        data = recordedCompletion(id, body) as Completion;
        recorder?.exchange(body, 200, JSON.stringify(data), data);
      } else {
        let response: Response;
        try {
          response = await fetch(endpoint, {
            method: "POST", redirect: "error", signal, body,
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
          });
        } catch (error) {
          recorder?.failure(body, null);
          if (signal.aborted || !(error instanceof Error)) throw error;
          throw new ProviderTransportError(error.message, "network");
        }
        const text = await response.text();
        if (!response.ok) {
          recorder?.failure(body, response.status, text);
          throw new ProviderTransportError(String(response.status) + ": " + text.slice(0, 2000), "http", response.status, retryAfter(response.headers.get("retry-after")));
        }
        try {
          data = JSON.parse(text) as Completion;
        } catch (error) {
          recorder?.failure(body, response.status, text);
          throw error;
        }
        recorder?.exchange(body, response.status, text, data);
      }
      if (!data || typeof data !== "object" || data.model !== id) throw new Error(modelMismatch(data, id));
      usage = usageOf(data);
      if (!usage) throw new Error("missing or invalid provider usage");
      const choice = data.choices?.[0];
      const message = choice?.message;
      if (message?.refusal || choice?.finish_reason === "content_filter") throw new Error(REFUSAL_LATCH);
      if (!Array.isArray(data.choices) || data.choices.length !== 1 || !message || message.role !== "assistant") throw new Error("invalid provider response");
      if (message.tool_calls !== undefined && !Array.isArray(message.tool_calls)) throw new Error("invalid provider tool calls");
      if (choice?.finish_reason === "tool_calls" && purpose === "turn") {
        validateToolCalls(message.tool_calls);
        if (message.content !== undefined && message.content !== null && typeof message.content !== "string") throw new Error("invalid provider tool content");
        signal.throwIfAborted();
        return { role: "assistant", content: null, tool_calls: message.tool_calls };
      }
      if (choice?.finish_reason === "length") throw new ProviderTransportError("incomplete provider response", "truncated");
      if (choice?.finish_reason !== "stop" || message.tool_calls?.length || typeof message.content !== "string" || !message.content.trim()) {
        throw new Error("incomplete provider response");
      }
      signal.throwIfAborted();
      return { role: "assistant", content: message.content };
    } finally {
      // Record billed exposure even when settlement throws an overrun.
      const before = guard.snapshot().committedUsd;
      try {
        guard.settle(usage, reservationId, identity);
      } finally {
        record(usage, guard.snapshot().committedUsd - before);
      }
    }
  };
}
