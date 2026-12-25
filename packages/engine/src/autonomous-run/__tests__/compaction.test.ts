/**
 * FNXC:AutonomousRunContext 2026-12-21-03:33:
 * Budgeted context compaction: Pi's summary request (sent without the turn's onPayload hook) is reserved before transport and settled by its own reservation id; a refused summary is never sent; turn requests keep the existing hook; compactions are reported and counted; the coder is re-anchored with the verbatim assignment and criteria.
 */
import { describe, expect, it } from "vitest";
import { emptyUsage, wrapSession } from "../agents.js";
import { BUDGET_REFUSAL, BudgetGuard } from "../budget.js";
import type { RunState } from "../pipeline.js";
import { compactionAnchor } from "../prompts.js";
import { renderReport } from "../report.js";

const pricing = { inputPer1M: 1, cachedInputPer1M: 0.1, outputPer1M: 4 };
type Listener = (event: any) => void;

/** AgentSession double whose agent has a provider-like stream function: it applies onPayload before "sending" and counts sent requests. */
function fakeSession(summaryUsage = { input: 1200, output: 300 }) {
  const listeners: Listener[] = [];
  const sent: Array<Record<string, unknown>> = [];
  const settings: { cacheWarming?: string } = {};
  let autoCompaction = true;
  const agent: any = {
    onPayload: undefined,
    async streamFunction(_model: unknown, _context: unknown, options: any = {}) {
      let payload: Record<string, unknown> = { model: "m", messages: [{ role: "user", content: "x".repeat(300) }], max_tokens: 13000 };
      let error: string | undefined;
      try {
        if (options.onPayload) payload = (await options.onPayload(payload, _model)) ?? payload;
        sent.push(payload);
      } catch (e) {
        error = (e as Error).message;
      }
      return { result: async () => (error ? { role: "assistant", stopReason: "error", errorMessage: error, content: [] } : { role: "assistant", stopReason: "stop", usage: summaryUsage, content: [{ type: "text", text: "summary" }] }) };
    },
  };
  const session = {
    agent,
    settingsManager: { setCacheWarmingMode: (mode: string) => { settings.cacheWarming = mode; } },
    setAutoCompactionEnabled: (enabled: boolean) => { autoCompaction = enabled; },
    subscribe(listener: Listener) {
      listeners.push(listener);
      return () => {};
    },
    async prompt() {},
    abort() {},
    dispose() {},
  };
  return { session: session as any, agent, sent, settings, emit: (event: any) => listeners.forEach((l) => l(event)), autoCompaction: () => autoCompaction };
}

const base = { role: "coder" as const, cwd: "/tmp", systemPrompt: "", turnTimeoutMs: 1000, maxToolCallsPerTurn: 3 };

describe("budgeted context compaction", () => {
  it("blocks an unpriced model before the mock provider transport is invoked", async () => {
    const budget = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 4000, authorizedModel: "openai/gpt-4.1" }, "r-model-mismatch");
    const fake = fakeSession();
    wrapSession(fake.session, { ...base, model: { provider: "openai", modelId: "gpt-4.1" }, budget });
    await expect(fake.agent.streamFunction({ provider: "anthropic", id: "claude-sonnet" }, {}, {})).rejects.toThrow(/unpriced model/);
    expect(fake.sent).toHaveLength(0);
    expect(budget.snapshot().reservations).toBe(0);
    budget.close();
  });

  it("reserves a summary request before transport and settles it by its own reservation with the response usage", async () => {
    const budget = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 16_000 }, "r1");
    const fake = fakeSession();
    const agent = wrapSession(fake.session, { ...base, budget });
    const stream = await fake.agent.streamFunction({}, {}, { maxTokens: 13000 });
    expect(budget.snapshot()).toMatchObject({ reservations: 1, settled: 0 });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.max_tokens).toBe(13000);
    await stream.result();
    const expected = (1200 * 1 + 300 * 4) / 1e6;
    expect(budget.snapshot()).toMatchObject({ reservations: 1, settled: 1, pendingUsd: 0 });
    expect(budget.snapshot().committedUsd).toBeCloseTo(expected, 12);
    expect(agent.usage()).toMatchObject({ modelCalls: 1, inputTokens: 1200, outputTokens: 300 });
    expect(agent.usage().costUsd).toBeCloseTo(expected, 12);
    await stream.result();
    expect(budget.snapshot().settled).toBe(1);
    expect(agent.usage().modelCalls).toBe(1);
  });

  it("caps the summary's output tokens at the per-call limit like every other request", async () => {
    const budget = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 4000 }, "r1");
    const fake = fakeSession();
    wrapSession(fake.session, { ...base, budget });
    await (await fake.agent.streamFunction({}, {}, {})).result();
    expect(fake.sent[0]!.max_tokens).toBe(4000);
  });

  it("never sends a summary the budget refuses; the runtime gets a failed response instead", async () => {
    const budget = new BudgetGuard({ maxCostUsd: 0.000001, pricing, maxOutputTokensPerCall: 16_000 }, "r1");
    const fake = fakeSession();
    const agent = wrapSession(fake.session, { ...base, budget });
    const message = await (await fake.agent.streamFunction({}, {}, {})).result();
    expect(fake.sent).toHaveLength(0);
    expect(message).toMatchObject({ stopReason: "error" });
    expect(message.errorMessage).toContain(BUDGET_REFUSAL);
    expect(budget.snapshot()).toMatchObject({ reservations: 0, refused: 1, committedUsd: 0, pendingUsd: 0 });
    expect(agent.usage().modelCalls).toBe(0);
  });

  it("leaves turn requests on the existing hook (one reservation, settled at message_end)", async () => {
    const budget = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 16_000 }, "r1");
    const fake = fakeSession();
    wrapSession(fake.session, { ...base, budget });
    await fake.agent.streamFunction({}, {}, { onPayload: fake.agent.onPayload });
    expect(budget.snapshot()).toMatchObject({ reservations: 1, settled: 0 });
    fake.emit({ type: "message_end", message: { role: "assistant", content: [], stopReason: "stop", usage: { input: 10, output: 5 } } });
    expect(budget.snapshot()).toMatchObject({ reservations: 1, settled: 1, pendingUsd: 0 });
  });

  it("keeps the full reservation when a summary stream rejects, settling it once and rethrowing", async () => {
    const budget = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 4000 }, "r1");
    const fake = fakeSession();
    const original = fake.agent.streamFunction;
    fake.agent.streamFunction = async (...args: unknown[]) => {
      const stream = await original(...args);
      return { result: async () => { throw new Error("socket hang up"); } } as typeof stream;
    };
    const agent = wrapSession(fake.session, { ...base, budget });
    const stream = await fake.agent.streamFunction({}, {}, {});
    const reserved = budget.snapshot().pendingUsd;
    expect(reserved).toBeGreaterThan(0);
    await expect(stream.result()).rejects.toThrow("socket hang up");
    await expect(stream.result()).rejects.toThrow("socket hang up");
    expect(budget.snapshot()).toMatchObject({ reservations: 1, settled: 1, pendingUsd: 0 });
    expect(budget.snapshot().committedUsd).toBeCloseTo(reserved, 12);
    expect(agent.usage().modelCalls).toBe(1);
  });

  it("settles an in-flight turn and a summary against their own reservations whatever the order", async () => {
    const budget = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 16_000 }, "r1");
    const fake = fakeSession({ input: 1200, output: 300 });
    const agent = wrapSession(fake.session, { ...base, budget });
    await fake.agent.streamFunction({}, {}, { onPayload: fake.agent.onPayload });
    await (await fake.agent.streamFunction({}, {}, {})).result();
    expect(budget.snapshot()).toMatchObject({ reservations: 2, settled: 1 });
    expect(budget.snapshot().pendingUsd).toBeGreaterThan(0);
    fake.emit({ type: "message_end", message: { role: "assistant", content: [], stopReason: "stop", usage: { input: 10, output: 5 } } });
    expect(budget.snapshot()).toMatchObject({ reservations: 2, settled: 2, pendingUsd: 0 });
    expect(budget.snapshot().committedUsd).toBeCloseTo((1200 + 300 * 4 + 10 + 5 * 4) / 1e6, 12);
    expect(agent.usage()).toMatchObject({ modelCalls: 2, inputTokens: 1210, outputTokens: 305 });
  });

  it("keeps auto-compaction on for budgeted sessions and turns the prompt-cache warmer off", () => {
    const budget = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 16_000 }, "r1");
    const fake = fakeSession();
    wrapSession(fake.session, { ...base, budget });
    expect(fake.autoCompaction()).toBe(true);
    expect(fake.settings.cacheWarming).toBe("off");
  });

  it("disables auto-compaction when the runtime has no stream function to guard", () => {
    const budget = new BudgetGuard({ maxCostUsd: 1, pricing, maxOutputTokensPerCall: 16_000 }, "r1");
    const fake = fakeSession();
    delete fake.agent.streamFunction;
    wrapSession(fake.session, { ...base, budget });
    expect(fake.autoCompaction()).toBe(false);
  });

  it("reports compactions and counts only the ones that produced a summary", () => {
    const fake = fakeSession();
    const events: Array<{ type: string; detail: string }> = [];
    const agent = wrapSession(fake.session, { ...base, onEvent: (event) => events.push(event) });
    fake.emit({ type: "compaction_end", reason: "threshold", result: { tokensBefore: 60000, estimatedTokensAfter: 9000 }, aborted: false });
    fake.emit({ type: "compaction_end", reason: "overflow", aborted: false, errorMessage: "summary truncated" });
    fake.emit({ type: "compaction_end", reason: "threshold", result: { tokensBefore: 1 }, aborted: true });
    expect(agent.compactions?.()).toBe(1);
    expect(events.filter((e) => e.type === "compaction").map((e) => e.detail)).toEqual([
      "context compacted (threshold) (60000 → ~9000 tokens)",
      "context compaction failed (overflow): summary truncated",
      "context compaction aborted (threshold): no summary",
    ]);
  });

  describe("a compaction the spending guard refuses", () => {
    const refusal = `Context overflow recovery failed: Turn prefix summarization failed: ${BUDGET_REFUSAL}: out of budget: request reservation $0.000802 exceeds remaining budget $0.000406 (limit $0.0500)`;
    const overflow = { role: "assistant", content: [], stopReason: "error", errorMessage: "400: Your input exceeds the context window of this model" };
    const turn = (fake: ReturnType<typeof fakeSession>, events: any[]) => {
      fake.session.prompt = async () => events.forEach((event) => fake.emit(event));
    };

    it("reports the refusal as the turn error when the turn ends in error (overflow recovery refused)", async () => {
      const fake = fakeSession();
      const agent = wrapSession(fake.session, base);
      turn(fake, [{ type: "message_end", message: overflow }, { type: "compaction_end", reason: "overflow", aborted: false, errorMessage: refusal }]);
      const result = await agent.prompt("go");
      expect(result.stopReason).toBe("error");
      expect(result.error).toBe(refusal);
    });

    it("keeps the model's own error when the compaction failed for another reason", async () => {
      const fake = fakeSession();
      const agent = wrapSession(fake.session, base);
      turn(fake, [{ type: "message_end", message: overflow }, { type: "compaction_end", reason: "overflow", aborted: false, errorMessage: "Context overflow recovery failed: summary truncated" }]);
      expect((await agent.prompt("go")).error).toBe(overflow.errorMessage);
    });

    it("does not fail a turn that succeeded although a threshold compaction after it was refused", async () => {
      const fake = fakeSession();
      const agent = wrapSession(fake.session, base);
      turn(fake, [{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" } }, { type: "compaction_end", reason: "threshold", aborted: false, errorMessage: `Auto-compaction failed: ${BUDGET_REFUSAL}: out of budget` }]);
      const result = await agent.prompt("go");
      expect(result.error).toBeUndefined();
      expect(result.stopReason).toBe("stop");
    });

    it("drops a refusal that a later response in the same turn superseded", async () => {
      const fake = fakeSession();
      const agent = wrapSession(fake.session, base);
      const later = { role: "assistant", content: [], stopReason: "error", errorMessage: "503 upstream unavailable" };
      turn(fake, [{ type: "message_end", message: overflow }, { type: "compaction_end", reason: "overflow", aborted: false, errorMessage: refusal }, { type: "message_end", message: later }]);
      expect((await agent.prompt("go")).error).toBe(later.errorMessage);
    });

    it("keeps the model's error when a threshold compaction after an error turn was refused", async () => {
      const fake = fakeSession();
      const agent = wrapSession(fake.session, base);
      const failed = { role: "assistant", content: [], stopReason: "error", errorMessage: "500 internal error" };
      turn(fake, [{ type: "message_end", message: failed }, { type: "compaction_end", reason: "threshold", aborted: false, errorMessage: `Auto-compaction failed: ${BUDGET_REFUSAL}: out of budget` }]);
      expect((await agent.prompt("go")).error).toBe(failed.errorMessage);
    });

    it("forgets a refusal from an earlier turn", async () => {
      const fake = fakeSession();
      const agent = wrapSession(fake.session, base);
      turn(fake, [{ type: "message_end", message: { role: "assistant", content: [], stopReason: "stop" } }, { type: "compaction_end", reason: "threshold", aborted: false, errorMessage: `Auto-compaction failed: ${BUDGET_REFUSAL}: out of budget` }]);
      await agent.prompt("first");
      turn(fake, [{ type: "message_end", message: overflow }]);
      expect((await agent.prompt("second")).error).toBe(overflow.errorMessage);
    });
  });

  it("reports per-role compactions and failures in report.md and omits the line when there were none", () => {
    const usage = { planner: emptyUsage(), coder: emptyUsage(), reviewer: emptyUsage() };
    const state = { version: 1, runId: "r", runDir: "/tmp/r", task: "t", repo: "o/r", createdAt: "", updatedAt: "", phase: "done", completedPhases: [], verifications: [], reviews: [], filesChanged: [], usage, models: {} } as unknown as RunState;
    expect(renderReport(state)).not.toContain("Context compactions");
    expect(renderReport({ ...state, compactions: { coder: 2 }, compactionFailures: { coder: 1, reviewer: 1 } })).toContain("Context compactions: coder 2 (1 failed), reviewer 0 (1 failed)");
  });

  it("re-anchors with the assignment and every acceptance criterion verbatim", () => {
    const anchor = compactionAnchor("Add a budget command", ["budget stores cents", "README documents budgets"]);
    expect(anchor).toContain("<assignment>\nAdd a budget command\n</assignment>");
    expect(anchor).toContain("1. budget stores cents\n2. README documents budgets");
  });
});
