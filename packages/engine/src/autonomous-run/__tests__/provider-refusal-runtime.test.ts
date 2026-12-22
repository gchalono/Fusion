/**
 * FNXC:AutonomousRunProviderFailures 2026-12-21-07:54:
 * Provider refusals at the actual runtime boundary: a real Pi AgentSession, wrapped as `fn run` wraps it, talks to a local provider that counts HTTP requests.
 * Pi's three retry layers (transport, session auto-retry, compaction `retryAssistantCall`) are all enabled; a terminal policy refusal must cost exactly one provider request, while transient failures and rate limits keep being retried.
 */
import { retryAssistantCall, isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { wrapSession, type RoleAgent } from "../agents.js";
import { REFUSAL_LATCH } from "../provider-errors.js";
import { realPiSession, startCountingProvider, type ProviderReply } from "./fixtures/counting-provider.js";

const options = { role: "coder" as const, cwd: "/tmp", systemPrompt: "", turnTimeoutMs: 20_000, maxToolCallsPerTurn: 3 };
const openaiError = (status: number, error: Record<string, unknown>): ProviderReply => ({ status, body: JSON.stringify({ error }) });
const ok: ProviderReply = { finishReason: "stop", text: "done" };

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!().catch(() => {});
});

/** Session with Pi auto-retry (3 attempts, as `fn run` configures it in pi.ts) plus transport retries (2 per request, unset in `fn run` today) so every retry layer is exercised. */
async function guarded(script: ProviderReply[]): Promise<{ agent: RoleAgent; session: AgentSession; requests: () => number }> {
  const provider = await startCountingProvider(script);
  cleanup.push(provider.close);
  const { session, removeDir } = await realPiSession(provider.baseUrl, { maxRetries: 3, providerRetries: 2 });
  cleanup.push(async () => removeDir());
  const agent = wrapSession(session, options);
  cleanup.push(() => agent.dispose());
  return { agent, session, requests: provider.requests };
}

describe("terminal policy refusals cost exactly one provider request", () => {
  it.each([
    ["a refusal delivered with a 503 status (transport and session retry both match it)", openaiError(503, { message: "Invalid prompt: your prompt was flagged as potentially violating our usage policy", code: "invalid_prompt" })],
    ["a refusal whose wording invites a retry", openaiError(400, { message: "Invalid prompt: flagged as potentially violating our usage policy. Please retry your request with a different prompt", code: "invalid_prompt" })],
    ["a policy error code inside a 500 with retry wording", openaiError(500, { message: "internal error, you can retry your request", code: "content_policy_violation" })],
    // Pi would not retry this wording anyway; the case checks classification and latching, not the retry veto.
    ["a content_filter finish reason", { finishReason: "content_filter" } as ProviderReply],
  ])("%s", async (_label, reply) => {
    const { agent, requests } = await guarded([reply, ok]);
    const result = await agent.prompt("task");
    expect(requests()).toBe(1);
    expect(result.stopReason).toBe("error");
    expect(result.failure?.failureClass).toBe("policy_refusal");
    expect(agent.refusalGuard?.().refusal?.failureClass).toBe("policy_refusal");
  });

  it("records structured evidence and the Pi retries it vetoed", async () => {
    const filtered = await guarded([{ finishReason: "content_filter" }]);
    expect((await filtered.agent.prompt("task")).failure).toEqual({ failureClass: "policy_refusal", basis: "stop_reason", detail: "content_filter" });
    const coded = await guarded([openaiError(503, { message: "upstream said no", code: "content_policy_violation" })]);
    expect((await coded.agent.prompt("task")).failure).toEqual({ failureClass: "policy_refusal", basis: "error_code", detail: "content_policy_violation" });
    // Pi would have auto-retried the 503 once per failed response; the guard vetoed that single retry.
    expect(coded.agent.refusalGuard?.()).toMatchObject({ retriesSuppressed: 1, requestsBlocked: 0 });
  });

  it("refuses every later request of the session before transport, including the compaction path", async () => {
    const { agent, session, requests } = await guarded([openaiError(400, { message: "flagged as potentially violating our usage policy", code: "invalid_prompt" }), ok]);
    await agent.prompt("task");
    expect(requests()).toBe(1);
    const second = await agent.prompt("try again");
    expect(second.error).toBe(REFUSAL_LATCH);
    expect(second.failure).toMatchObject({ failureClass: "policy_refusal", basis: "runtime_guard" });
    // Compaction and branch summaries call the agent's stream function directly (no turn hook).
    const piAgent = (session as unknown as { agent: { streamFunction: (...args: unknown[]) => Promise<unknown> } }).agent;
    await expect(piAgent.streamFunction(session.model, { messages: [] }, {})).rejects.toThrow(REFUSAL_LATCH);
    expect(requests()).toBe(1);
    expect(agent.refusalGuard?.().requestsBlocked).toBe(2);
  });

  it("stops Pi's compaction retry loop (retryAssistantCall) after a refusal", async () => {
    const { session, requests } = await guarded([openaiError(503, { message: "flagged as potentially violating our usage policy", code: "invalid_prompt" }), ok]);
    const piAgent = (session as unknown as { agent: { streamFunction: (...args: unknown[]) => Promise<{ result(): Promise<any> }> } }).agent;
    const produce = async () => (await piAgent.streamFunction(session.model, { messages: [{ role: "user", content: "summarize", timestamp: 0 }] }, {})).result();
    await expect(retryAssistantCall(produce, { enabled: true, maxRetries: 3, baseDelayMs: 1 } as never, undefined)).rejects.toThrow(REFUSAL_LATCH);
    expect(requests()).toBe(1);
  });

  it("keeps the latch text non-retryable for Pi", () => {
    expect(isRetryableAssistantError({ role: "assistant", stopReason: "error", errorMessage: REFUSAL_LATCH, content: [] } as never)).toBe(false);
  });
});

describe("non-refusal failures keep their retry behavior", () => {
  it("retries a transient server error at the session layer (transport retries are disabled) and recovers", async () => {
    const { agent, requests } = await guarded([openaiError(500, { message: "internal error" }), ok]);
    const result = await agent.prompt("task");
    expect(result).toMatchObject({ stopReason: "stop", text: "done" });
    expect(requests()).toBe(2);
  });

  it("retries a rate limit and recovers", async () => {
    const { agent, requests } = await guarded([openaiError(429, { message: "Rate limit reached", code: "rate_limit_exceeded" }), ok]);
    expect((await agent.prompt("task")).text).toBe("done");
    expect(requests()).toBe(2);
  });

  it("retries a rate limit whose message mentions a usage policy, without latching a refusal", async () => {
    const { agent, requests } = await guarded([openaiError(429, { message: "Rate limit reached on tokens per min. Please see our usage policy for limits", code: "rate_limit_exceeded" }), ok]);
    expect((await agent.prompt("task")).text).toBe("done");
    expect(requests()).toBe(2);
    expect(agent.refusalGuard?.().refusal).toBeUndefined();
  });

  it("retries a server error whose text mentions a safety system outage, without latching a refusal", async () => {
    const { agent, requests } = await guarded([openaiError(502, { message: "upstream safety system timed out" }), ok]);
    expect((await agent.prompt("task")).text).toBe("done");
    expect(requests()).toBe(2);
    expect(agent.refusalGuard?.().refusal).toBeUndefined();
  });

  it("classifies an exhausted transient failure and rate limit from structured evidence, with one request per session attempt", async () => {
    const transient = await guarded([openaiError(503, { message: "Service Unavailable" })]);
    expect((await transient.agent.prompt("task")).failure).toEqual({ failureClass: "network", basis: "http_status", detail: "503" });
    // 1 + Pi's 3 auto-retries; without the guard the 2 transport retries per attempt made this 12.
    expect(transient.requests()).toBe(4);
    const limited = await guarded([openaiError(429, { message: "slow down", code: "rate_limit_exceeded" })]);
    expect((await limited.agent.prompt("task")).failure).toEqual({ failureClass: "rate_limit", basis: "error_code", detail: "rate_limit_exceeded" });
    expect(limited.requests()).toBe(4);
    expect(limited.agent.refusalGuard?.()).toEqual({ retriesSuppressed: 0, requestsBlocked: 0 });
  });

  it("classifies a malformed provider stream", async () => {
    const { agent, requests } = await guarded([{ rawStream: "data: {not json\n\n" }]);
    expect((await agent.prompt("task")).failure?.failureClass).toBe("malformed_response");
    expect(requests()).toBe(1);
  });

  it("leaves unrecognized refusal-like wording and unknown errors recoverable instead of guessing", async () => {
    const vague = await guarded([openaiError(400, { message: "I'm sorry, but I can't help with that." }), ok]);
    expect((await vague.agent.prompt("task")).failure).toEqual({ failureClass: "unknown", basis: "none" });
    expect(vague.agent.refusalGuard?.().refusal).toBeUndefined();
    // Not latched: the session can still make requests.
    expect((await vague.agent.prompt("next")).text).toBe("done");
    expect(vague.requests()).toBe(2);
  });
});

/** Session double whose `prompt` runs a script against its agent stream function and event listener, for paths a single real provider reply cannot stage. */
function scriptedSession(script: (ctx: { stream: () => Promise<unknown>; emit: (event: unknown) => void }) => Promise<void>) {
  let listener: (event: unknown) => void = () => {};
  let sent = 0;
  let warming = "streaming";
  const piAgent = { streamFunction: async () => { sent += 1; return { result: async () => ({ role: "assistant", stopReason: "error", rawStopReason: "content_filter", errorMessage: "Provider finish_reason: content_filter", content: [] }) }; } };
  const session = {
    agent: piAgent,
    settingsManager: { setCacheWarmingMode: (mode: string) => { warming = mode; } },
    subscribe: (l: (event: unknown) => void) => { listener = l; return () => {}; },
    prompt: () => script({ stream: async () => ((await piAgent.streamFunction()) as { result(): Promise<unknown> }).result(), emit: (event) => listener(event) }),
    abort() {},
  };
  return { session: session as never, sent: () => sent, warming: () => warming, piAgent };
}

describe("a refusal latched mid-turn decides the turn's outcome", () => {
  it("wins over the context-overflow error that follows a refused compaction summary", async () => {
    const fake = scriptedSession(async ({ stream, emit }) => {
      await stream(); // overflow-recovery compaction summary, refused
      emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "400 This model's maximum context length is 64000 tokens", content: [] } });
    });
    const agent = wrapSession(fake.session, options);
    const result = await agent.prompt("task");
    expect(result.stopReason).toBe("error");
    expect(result.failure).toEqual({ failureClass: "policy_refusal", basis: "stop_reason", detail: "content_filter" });
    expect(result.error).toContain("maximum context length");
    expect(fake.sent()).toBe(1);
  });

  it("wins over a turn deadline", async () => {
    const fake = scriptedSession(async ({ stream }) => {
      await stream();
      await new Promise(() => {}); // the turn never settles; the deadline aborts it
    });
    const agent = wrapSession(fake.session, { ...options, turnTimeoutMs: 20 });
    const result = await agent.prompt("task");
    expect(result.failure?.failureClass).toBe("policy_refusal");
    expect(result.stopReason).toBe("error");
  });

  it("wins over a successful response when a threshold compaction was refused", async () => {
    const fake = scriptedSession(async ({ emit, stream }) => {
      emit({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] } });
      await stream();
    });
    const result = await wrapSession(fake.session, options).prompt("task");
    expect(result.failure?.failureClass).toBe("policy_refusal");
  });

  it("turns Pi's prompt-cache warmer off when it latches, and does not count blocked requests as model calls", async () => {
    const fake = scriptedSession(async ({ stream, emit }) => {
      await stream();
      await expect(stream()).rejects.toThrow(REFUSAL_LATCH);
      emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: REFUSAL_LATCH, content: [] } });
    });
    const agent = wrapSession(fake.session, options);
    expect(fake.warming()).toBe("streaming");
    await agent.prompt("task");
    expect(fake.warming()).toBe("off");
    expect(agent.usage().modelCalls).toBe(0);
    expect(agent.refusalGuard?.()).toMatchObject({ requestsBlocked: 1 });
  });
});

describe("fail closed", () => {
  it("refuses a Pi-like session that retries but exposes no retry predicate to veto", () => {
    const session = { settingsManager: { getRetrySettings: () => ({ enabled: true }) }, subscribe: () => () => {}, prompt: async () => {}, abort() {} };
    expect(() => wrapSession(session as never, options)).toThrow(/refusal guard/);
  });

  it("latches on a refusal seen in the event stream of a runtime without Pi's retry predicate", async () => {
    let listener: (event: unknown) => void = () => {};
    let sent = 0;
    const piAgent = { streamFunction: async () => { sent += 1; return { result: async () => ({ role: "assistant", stopReason: "stop", content: [] }) }; } };
    const session = {
      agent: piAgent,
      subscribe: (l: (event: unknown) => void) => { listener = l; return () => {}; },
      prompt: async () => listener({ type: "message_end", message: { role: "assistant", stopReason: "error", rawStopReason: "refusal", errorMessage: "No.", content: [] } }),
      abort() {},
    };
    const agent = wrapSession(session as never, options);
    expect((await agent.prompt("task")).failure).toEqual({ failureClass: "policy_refusal", basis: "stop_reason", detail: "refusal" });
    await expect(piAgent.streamFunction()).rejects.toThrow(REFUSAL_LATCH);
    expect(sent).toBe(0);
  });

  it("wraps a runtime without Pi retry machinery unchanged", () => {
    const session = { subscribe: () => () => {}, prompt: async () => {}, abort() {} };
    expect(wrapSession(session as never, options).refusalGuard?.()).toEqual({ retriesSuppressed: 0, requestsBlocked: 0 });
  });
});
