/**
 * FNXC:AutonomousRunBudget 2026-12-21-04:33:
 * A spending-guard refusal must reach Pi as a deterministic, non-retryable error on every path that classifies it: coder and reviewer turns (the agent session's auto-retry) and compaction summaries (`retryAssistantCall`) both use `isRetryableAssistantError`, and turns also check `isContextOverflow` first.
 * The refusal text carries dollar amounts, and Pi's retryable pattern matches bare HTTP status digits ("429", "500", "503", ...) anywhere in the message, so an amount such as $0.050000 used to make the refusal look transient and be retried up to the session's retry limit.
 */
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { describe, expect, it } from "vitest";
import { BUDGET_REFUSAL, BudgetGuard } from "../budget.js";

const pricing = { inputPer1M: 0.1, outputPer1M: 0.5 };

/** Refusal messages over a spread of limits and request sizes, including amounts whose digits contain 429, 500, 503 and 504. */
function refusals(): string[] {
  const messages: string[] = [];
  for (const maxCostUsd of [0.05, 0.5, 1, 2, 0.0429, 0.0503, 0.0504, 5.0002]) {
    for (const inputTokens of [1000, 4000, 50_000, 120_000]) {
      const guard = new BudgetGuard({ maxCostUsd, pricing, maxOutputTokensPerCall: 4000 }, "r1");
      try {
        for (;;) guard.reserve(inputTokens, 4000);
      } catch (error) {
        messages.push((error as Error).message);
      }
    }
  }
  return messages;
}

const assistantError = (errorMessage: string) => ({ role: "assistant", stopReason: "error", errorMessage, content: [] }) as unknown as Parameters<typeof isRetryableAssistantError>[0];

describe("spending-guard refusals are never retried by the runtime", () => {
  const messages = refusals();

  it("covers amounts whose digits look like HTTP status codes", () => {
    expect(messages).toHaveLength(32);
    expect(messages.every((m) => m.includes(BUDGET_REFUSAL))).toBe(true);
    expect(messages.some((m) => /429|500|503|504/.test(m))).toBe(true);
  });

  it.each(messages.map((m) => [m]))("%s is neither retryable nor a context overflow", (message) => {
    expect(isRetryableAssistantError(assistantError(message))).toBe(false);
    expect(isContextOverflow(assistantError(message) as never, 64_000)).toBe(false);
  });

  it("keeps the stable refusal marker the pipeline matches on", () => {
    const guard = new BudgetGuard({ maxCostUsd: 0.0001, pricing, maxOutputTokensPerCall: 4000 }, "r1");
    expect(() => guard.reserve(1000, 4000)).toThrow(new RegExp(`^${BUDGET_REFUSAL}`));
  });
});
