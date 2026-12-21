/**
 * FNXC:AutonomousRunBudget 2026-12-21-21:52:
 * Only this controller transport can send billable fn run requests. The provider, URL, model, output cap,
 * pricing and exact UTF-8 body are fixed before sending. No SDK retries, plugin fallback or payload hooks.
 */
import type { BudgetGuard, SettleUsage } from "./budget.js";
import type { ModelRef } from "./agents.js";
import { REFUSAL_LATCH } from "./provider-errors.js";
import { authorizedModelIdentity } from "./model-authorization.js";

const endpoint = "https://api.openai.com/v1/chat/completions";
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

function usageOf(response: Completion): SettleUsage | undefined {
  const prompt = response.usage?.prompt_tokens;
  const output = response.usage?.completion_tokens;
  const cached = response.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  if (prompt === undefined || output === undefined || ![prompt, output, cached].every(v => Number.isSafeInteger(v) && v >= 0)
      || cached > prompt || prompt + output === 0) return undefined;
  return { input: prompt - cached, cacheRead: cached, output };
}

export function controllerTransport(model: ModelRef, guard: BudgetGuard, record: (usage: SettleUsage | undefined, cost: number) => void) {
  const identity = authorizedModelIdentity(model);
  const id = model.modelId;
  if (model.provider !== "openai" || !id || guard.options.authorizedModel !== identity) throw new Error("unsupported or unpriced provider transport");
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("the controller requires an explicit OpenAI API key");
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
      const response = await fetch(endpoint, {
        method: "POST", redirect: "error", signal, body,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      });
      if (!response.ok) throw new Error(String(response.status) + ": " + (await response.text()).slice(0, 2000));
      const data = await response.json() as Completion;
      if (data.model !== id) throw new Error("provider response model differs from the authorized request");
      usage = usageOf(data);
      if (!usage) throw new Error("missing or invalid provider usage");
      const choice = data.choices?.[0];
      const message = choice?.message;
      if (message?.refusal || choice?.finish_reason === "content_filter") throw new Error(REFUSAL_LATCH);
      if (data.choices?.length !== 1 || !message || message.role !== "assistant") throw new Error("invalid provider response");
      if (choice?.finish_reason === "tool_calls" && purpose === "turn" && Array.isArray(message.tool_calls) && message.tool_calls.length) {
        for (const call of message.tool_calls) {
          if (typeof call?.id !== "string" || !call.id || call.type !== "function" || call.function?.name !== "worker"
              || typeof call.function.arguments !== "string") throw new Error("unsupported provider tool");
        }
        return { role: "assistant", content: null, tool_calls: message.tool_calls };
      }
      if (choice?.finish_reason !== "stop" || message.tool_calls?.length || typeof message.content !== "string" || !message.content.trim()) {
        throw new Error("incomplete provider response");
      }
      return { role: "assistant", content: message.content };
    } finally {
      record(usage, guard.settle(usage, reservationId, identity));
    }
  };
}
