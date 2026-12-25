/**
 * FNXC:AutonomousRunBudget 2026-12-21-11:09:
 * Operator decision 4: a run that could reach a paid provider is refused without a spending ceiling; offline (mock or loopback) runs need none.
 */
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runAutonomousTask } from "../pipeline.js";
import { assertSpendingPolicy, paidModelReason, SpendingPolicyError } from "../spending-policy.js";

function home(providers: unknown[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "fusion-spend-home-"));
  mkdirSync(join(dir, ".fusion"), { recursive: true });
  writeFileSync(join(dir, ".fusion", "settings.json"), JSON.stringify({ customProviders: providers }));
  return dir;
}
const all = (provider: string, modelId = "m") => ({ planner: { provider, modelId }, coder: { provider, modelId }, reviewer: { provider, modelId } });
const loopback = { id: "local", name: "local", apiType: "openai-compatible", baseUrl: "http://127.0.0.1:9999/v1", apiKey: "x", models: [] };
const remote = { id: "proxy", name: "proxy", apiType: "openai-compatible", baseUrl: "https://api.openai.com/v1", apiKey: "x", models: [] };
const localhostNamed = { ...loopback, id: "sneaky", baseUrl: "https://localhost.example.com/v1" };

describe("spending policy", () => {
  it.each([
    ["no models at all (configured default provider)", undefined, [], /planner has no explicit model/],
    ["a hosted provider", all("openai", "gpt-6-luna"), [], /openai\/gpt-6-luna is not an offline/],
    ["a custom provider with a remote base URL", all("proxy"), [remote], /proxy\/m is not an offline/],
    ["a custom provider whose host only looks local", all("sneaky"), [localhostNamed], /sneaky\/m/],
    ["one paid role among offline ones", { ...all("mock"), reviewer: { provider: "openai", modelId: "x" } }, [], /reviewer model openai\/x/],
  ])("refuses an unbudgeted run with %s", (_name, models, providers, reason) => {
    expect(() => assertSpendingPolicy({ models }, home(providers))).toThrow(SpendingPolicyError);
    expect(paidModelReason(models, home(providers))).toMatch(reason);
  });

  it.each([
    ["mock models", all("mock"), []],
    ["a loopback custom provider", all("local"), [loopback]],
  ])("lets an offline run proceed without a budget: %s", (_name, models, providers) => {
    expect(() => assertSpendingPolicy({ models }, home(providers))).not.toThrow();
  });

  const pricing = { inputPer1M: 0.1, outputPer1M: 0.4 };
  it("lets a budgeted run with positive prices use any provider", () => {
    expect(() => assertSpendingPolicy({ budget: { maxCostUsd: 0.1, pricing }, models: all("openai") }, home())).not.toThrow();
    expect(() => assertSpendingPolicy({ budget: { maxCostUsd: 0.1, pricing: { ...pricing, cachedInputPer1M: 0, longContextThreshold: 200_000, longInputPer1M: 0.2, longOutputPer1M: 0.8 } }, models: all("openai") }, home())).not.toThrow();
  });

  it("refuses paid role models whose costs cannot share one authorized price schedule", () => {
    const models = all("openai");
    models.reviewer.modelId = "gpt-5";
    expect(() => assertSpendingPolicy({ budget: { maxCostUsd: 0.1, pricing }, models }, home())).toThrow(/reviewer model openai\/gpt-5 has no explicit price schedule/);
  });

  // FNXC:AutonomousRunBudget 2026-12-25-21:05: a stronger reviewer is admitted only with its own explicit, reliable schedule; unpriced or stray schedules are still refused.
  it("admits a reviewer on another model only with its own reliable price schedule", () => {
    const models = all("openai");
    models.reviewer.modelId = "gpt-5";
    expect(() => assertSpendingPolicy({ budget: { maxCostUsd: 0.1, pricing, additionalPricing: { "openai/gpt-5": { inputPer1M: 1.25, outputPer1M: 10 } } }, models }, home())).not.toThrow();
    expect(() => assertSpendingPolicy({ budget: { maxCostUsd: 0.1, pricing, additionalPricing: { "openai/gpt-5": { inputPer1M: 0, outputPer1M: 10 } } }, models }, home())).toThrow(/openai\/gpt-5: input and output prices/);
    expect(() => assertSpendingPolicy({ budget: { maxCostUsd: 0.1, pricing, additionalPricing: { "openai/other": { inputPer1M: 1, outputPer1M: 1 } } }, models }, home())).toThrow(/reviewer model openai\/gpt-5 has no explicit price schedule/);
    expect(() => assertSpendingPolicy({ budget: { maxCostUsd: 0.1, pricing, additionalPricing: { "openai/gpt-5": { inputPer1M: 1, outputPer1M: 1 }, "openai/stray": { inputPer1M: 1, outputPer1M: 1 } } }, models }, home())).toThrow(/must name a non-planner role model/);
  });

  it.each([
    ["a zero input price", { maxCostUsd: 0.1, pricing: { ...pricing, inputPer1M: 0 } }, /input and output prices must both be positive/],
    ["a zero output price", { maxCostUsd: 0.1, pricing: { ...pricing, outputPer1M: 0 } }, /input and output prices/],
    ["no prices", { maxCostUsd: 0.1 }, /input and output prices/],
    ["a non-finite price", { maxCostUsd: 0.1, pricing: { ...pricing, inputPer1M: Number.NaN } }, /input and output prices/],
    ["a zero ceiling", { maxCostUsd: 0, pricing }, /ceiling must be a positive amount/],
    ["an infinite ceiling", { maxCostUsd: Number.POSITIVE_INFINITY, pricing }, /ceiling must be a positive amount/],
    ["a negative cache price", { maxCostUsd: 0.1, pricing: { ...pricing, cacheWritePer1M: -1 } }, /cache prices/],
    ["a zero long-context price", { maxCostUsd: 0.1, pricing: { ...pricing, longContextThreshold: 1000, longOutputPer1M: 0 } }, /long-context prices/],
    ["a zero long-context threshold", { maxCostUsd: 0.1, pricing: { ...pricing, longContextThreshold: 0 } }, /long-context threshold/],
  ])("refuses a paid run whose budget has %s", (_name, budget, reason) => {
    expect(() => assertSpendingPolicy({ budget, models: all("openai") }, home())).toThrow(reason);
  });

  it("does not require prices for an offline run that also has a budget", () => {
    expect(() => assertSpendingPolicy({ budget: { maxCostUsd: 0.1, pricing: { inputPer1M: 0, outputPer1M: 0 } }, models: all("mock") }, home())).not.toThrow();
  });

  it("refuses before preparing anything: no clone, no run directory content", async () => {
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-spend-runs-"));
    await expect(runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot, models: all("openai") })).rejects.toThrow(/refusing a paid run without a spending ceiling/);
    expect(readdirSync(runsRoot)).toEqual([]);
  });

  // FNXC:AutonomousRunBudget 2026-12-25-21:51: the run-level provider guard admits a separately priced reviewer model end to end (it fails later, at the nonexistent repository), and still refuses an unpriced one before preparing anything.
  it("admits a separately priced reviewer model through runAutonomousTask and refuses an unpriced one", async () => {
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-spend-runs-"));
    const models = { ...all("openai", "small"), reviewer: { provider: "openai", modelId: "strong" } };
    const budget = { maxCostUsd: 0.1, pricing, maxOutputTokensPerCall: 100 };
    await expect(runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot, models, budget })).rejects.toThrow(/reviewer model openai\/strong has no explicit price schedule/);
    expect(readdirSync(runsRoot)).toEqual([]);
    // Past both policy checks the run starts and fails on the missing repository instead (no policy refusal).
    const priced = await runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot, models, budget: { ...budget, additionalPricing: { "openai/strong": { inputPer1M: 1, outputPer1M: 4 } } } }).then((r) => r.state.failureReason ?? r.state.outcome, (error: unknown) => String(error));
    expect(priced).not.toMatch(/price schedule|explicitly priced|refusing a paid run/);
    const replay = { planner: { provider: "replay", modelId: "a" }, coder: { provider: "replay", modelId: "a" }, reviewer: { provider: "replay", modelId: "b" } };
    await expect(runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot, models: replay, budget: { ...budget, additionalPricing: { "replay/b": { inputPer1M: 1, outputPer1M: 4 } } } })).rejects.toThrow(/one explicitly priced model for every role/);
  });

  it("keeps a run directory it did not create when a refusal happens there", async () => {
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-spend-runs-"));
    mkdirSync(join(runsRoot, "existing-run"));
    await expect(runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot, runId: "existing-run", models: all("openai") })).rejects.toThrow(/refusing a paid run without a spending ceiling/);
    expect(readdirSync(runsRoot)).toEqual(["existing-run"]);
  });
});
