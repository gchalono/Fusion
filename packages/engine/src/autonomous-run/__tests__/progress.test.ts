import { describe, expect, it } from "vitest";
import type { RunState } from "../pipeline.js";
import { usageProgress } from "../progress.js";

function fixture(): Pick<RunState, "usage" | "budget" | "verifications" | "reviews"> {
  return {
    usage: {
      planner: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 25, costUsd: 0.01, modelCalls: 1, toolCalls: 0 },
      coder: { inputTokens: 400, cachedInputTokens: 100, outputTokens: 80, costUsd: 0.1, modelCalls: 2, toolCalls: 3 },
      reviewer: { inputTokens: 90, cachedInputTokens: 0, outputTokens: 10, costUsd: 0.02, modelCalls: 1, toolCalls: 0 },
    },
    budget: { limitUsd: 1, committedUsd: 0.13, pendingUsd: 0.27, reservations: 4, settled: 3, refused: 0, priorLedgerUsd: 0, maxOutputTokensPerCall: 8000, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 } },
    verifications: [{ passed: false }, { passed: true }] as RunState["verifications"],
    reviews: [{ verdict: "revise" }] as RunState["reviews"],
  };
}

describe("offline execution progress formatting", () => {
  it("shows controller totals and subtracts outstanding reservations from remaining headroom", () => {
    const progress = usageProgress(fixture(), "coder");
    expect(progress).toContain("coder turn complete");
    expect(progress).toContain("590 in / 115 out");
    expect(progress).toContain("calls: 4");
    expect(progress).toContain("settled $0.1300, pending $0.2700, remaining run cap $0.6000");
    expect(progress).toContain("checks: 1 pass / 1 fail | reviews: 1");
  });

  it("never invents an authorized ceiling if no guard was configured", () => {
    const data = fixture();
    data.budget = undefined;
    const text = usageProgress(data, "planner");
    expect(text).toContain("reported cost $0.1300 (no authorized guard budget)");
    expect(text).not.toContain("remaining $");
  });

  it("floors exhausted budget at zero instead of negative estimated headroom", () => {
    const data = fixture();
    data.budget!.pendingUsd = 0.95;
    expect(usageProgress(data, "reviewer")).toContain("remaining run cap $0.0000");
  });
});
