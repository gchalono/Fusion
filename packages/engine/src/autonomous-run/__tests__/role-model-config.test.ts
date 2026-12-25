/**
 * FNXC:AutonomousRunModelConfig 2026-12-25-20:37:
 * Mixed per-role model configuration (Artifex release validation, DealSpec#23): planner, coder and reviewer models are selected independently and recorded exactly,
 * the adjudicator runs on the reviewer's model, and a paid run with mixed models is refused before anything is prepared because the budget guard has one price schedule.
 * Offline only: scripted agents, no provider, no network.
 *
 * FNXC:AutonomousRunModelConfig 2026-12-25-21:49:
 * Successor RC1 (DealSpec#23 8076720595) adds per-identity price schedules. The refusal checks below assert the refusal itself (a spending-policy
 * refusal before anything is prepared), not its wording. Per-role accounting is checked on the guard with three distinct identities and a shared ceiling.
 * L-2 (measured on RC1: a fully priced mixed-model paid run was refused at the run level) is closed in RC2; the end-to-end admission test replaces the measurement.
 */
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { BudgetExceededError, BudgetGuard } from "../budget.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
import { assertSpendingPolicy, SpendingPolicyError } from "../spending-policy.js";
import { valueFixture } from "./value-cli-fixture.js";

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const OPERATOR_CHECK = "value.txt contains 42";
const TASK = "Make value.txt contain 42.\n\n- value.txt holds the number 42.";
const OBLIGATIONS = ["[S-001, S-002] value.txt holds the number 42"];
const MODELS = { planner: { provider: "openai", modelId: "planner-small" }, coder: { provider: "openai", modelId: "coder-medium" }, reviewer: { provider: "openai", modelId: "reviewer-large" } };

describe("per-role model configuration", () => {
  it("passes each role its own model, records every identity exactly, and keeps the review gate", async () => {
    const fx = valueFixture({ criteria: [OPERATOR_CHECK], task: TASK });
    const seen: Array<{ role: string; model?: string }> = [];
    const criteria = [OPERATOR_CHECK, ...OBLIGATIONS, ...STANDARD_CRITERIA];
    let reviews = 0;
    let coderTurns = 0;
    const result = await runAutonomousTask({
      repo: fx.remote, task: TASK, sourceScope: fx.scope, runsRoot: mkdtempSync(join(tmpdir(), "fusion-role-models-")), models: MODELS,
      isolatePython: false, repoMap: false, browserReview: false, differential: false, reviewMode: "static",
      agentFactory: async (options) => {
        seen.push({ role: options.role, model: options.model ? `${options.model.provider}/${options.model.modelId}` : undefined });
        return {
          role: options.role,
          prompt: async () => {
            if (options.role === "planner") return { text: json({ title: "Set value", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: OBLIGATIONS, verifyCommand: null, installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
            if (options.role === "coder") {
              coderTurns++;
              const { writeFileSync } = await import("node:fs");
              writeFileSync(join(options.cwd, "value.txt"), reviews === 0 ? "41\n" : "42\n");
              return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
            }
            reviews++;
            // The stronger reviewer still has to find and route the defect; it cannot approve the first (wrong) candidate.
            const wrong = reviews === 1;
            return { text: json({ verdict: wrong ? "revise" : "approve", summary: wrong ? "wrong value" : "ok", issues: [],
              criteria: criteria.map((_, i) => ({ id: i + 1, met: !(wrong && i + 1 === 2), evidence: "checked", ...(i + 1 === 2 ? { requirements: { "S-001": !wrong, "S-002": !wrong } } : {}) })),
              findings: wrong ? [{ id: "F1", severity: "major", kind: "reproducible", criteria: [2], file: "value.txt", line: 1, summary: "value.txt holds 41", expected: "42", actual: "41", reproduction: "grep -qx 42 value.txt", acceptance: "value.txt holds the number 42" }] : [] }), stopReason: "stop", toolCalls: 0, continuations: 0 };
          },
          usage: () => emptyUsage(),
          dispose: async () => {},
        } as unknown as RoleAgent;
      },
    });
    const state = result.state as RunState;
    const saved = JSON.parse(readFileSync(join(state.runDir, "state.json"), "utf8")) as RunState;
    expect(state.outcome, state.failureReason).toBe("success");
    expect(saved.models).toEqual({ planner: "openai/planner-small", coder: "openai/coder-medium", reviewer: "openai/reviewer-large" });
    for (const role of ["planner", "coder", "reviewer"] as const) {
      const models = new Set(seen.filter((s) => s.role === role).map((s) => s.model));
      expect([...models], role).toEqual([`${MODELS[role].provider}/${MODELS[role].modelId}`]);
    }
    expect(saved.approval).toBeTruthy();
    // The coder agent is created once and prompted again for the repair; the defect the stronger reviewer found was corrected.
    expect(coderTurns).toBeGreaterThanOrEqual(2);
  });

  it("refuses a paid run whose non-planner role models have no price schedule of their own, before preparing anything", async () => {
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-role-models-paid-"));
    await expect(runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot, models: MODELS, budget: { maxCostUsd: 1, pricing: { inputPer1M: 1, outputPer1M: 4 } } as never })).rejects.toBeInstanceOf(SpendingPolicyError);
    expect(readdirSync(runsRoot)).toEqual([]);
  });

  it("admits mixed role models at the spending policy only when every non-planner model has its own reliable schedule", () => {
    const pricing = { inputPer1M: 1, outputPer1M: 2 };
    const coder = { inputPer1M: 3, outputPer1M: 6 };
    const reviewer = { inputPer1M: 10, outputPer1M: 40 };
    expect(() => assertSpendingPolicy({ models: MODELS, budget: { maxCostUsd: 1, pricing, additionalPricing: { "openai/coder-medium": coder, "openai/reviewer-large": reviewer } } })).not.toThrow();
    // One role left unpriced, an unreliable schedule, and a schedule for no role model are each refused.
    expect(() => assertSpendingPolicy({ models: MODELS, budget: { maxCostUsd: 1, pricing, additionalPricing: { "openai/reviewer-large": reviewer } } })).toThrow(SpendingPolicyError);
    expect(() => assertSpendingPolicy({ models: MODELS, budget: { maxCostUsd: 1, pricing, additionalPricing: { "openai/coder-medium": coder, "openai/reviewer-large": { inputPer1M: 0, outputPer1M: 40 } } } })).toThrow(SpendingPolicyError);
    expect(() => assertSpendingPolicy({ models: MODELS, budget: { maxCostUsd: 1, pricing, additionalPricing: { "openai/coder-medium": coder, "openai/reviewer-large": reviewer, "openai/unused": coder } } })).toThrow(SpendingPolicyError);
  });

  it("reserves and settles each role's requests at that role's own prices under one shared ceiling, and refuses any other identity", () => {
    const P = { inputPer1M: 1, outputPer1M: 2 };
    const C = { inputPer1M: 3, outputPer1M: 6 };
    const R = { inputPer1M: 10, outputPer1M: 40 };
    const guard = new BudgetGuard({ maxCostUsd: 0.05, pricing: P, maxOutputTokensPerCall: 1000, authorizedModel: "openai/planner-small", additionalPricing: { "openai/coder-medium": C, "openai/reviewer-large": R } }, "role-accounting");
    const request = (identity: string) => guard.guardRequest({ model: identity.split("/")[1], messages: [] }, identity).reservationId;
    const planner = request("openai/planner-small");
    const coder = request("openai/coder-medium");
    const reviewer = request("openai/reviewer-large");
    expect(() => request("openai/other")).toThrow();
    // A reservation is settled only as the identity it was made for.
    expect(() => guard.settle({ input: 1000, output: 100 }, reviewer, "openai/coder-medium")).toThrow();
    const usage = { input: 1000, output: 100 };
    expect(guard.settle(usage, planner, "openai/planner-small")).toBeCloseTo((1000 * 1 + 100 * 2) / 1e6, 12);
    expect(guard.settle(usage, coder, "openai/coder-medium")).toBeCloseTo((1000 * 3 + 100 * 6) / 1e6, 12);
    expect(guard.settle(usage, reviewer, "openai/reviewer-large")).toBeCloseTo((1000 * 10 + 100 * 40) / 1e6, 12);
    const snap = guard.snapshot();
    expect(snap.committedUsd).toBeCloseTo((1200 + 3600 + 14000) / 1e6, 12);
    expect(snap.pendingUsd).toBeCloseTo(0, 12);
    // The shared ceiling binds per identity: the reviewer's worst case (at least 1000 output tokens at $40/M) no longer fits, the planner's still does.
    expect(() => request("openai/reviewer-large")).toThrow(BudgetExceededError);
    expect(() => request("openai/planner-small")).not.toThrow();
  });

  it("admits a fully priced three-model paid run end to end and still refuses a priced role on another provider (L-2 closed in RC2)", async () => {
    // L-2 was measured on RC1 b11e2a73 (DealSpec#23 8077370546): this configuration was refused at the run level. Past both policy checks the run starts and fails on the missing repository instead.
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-role-models-priced-"));
    const pricing = { inputPer1M: 1, outputPer1M: 2 };
    const coder = { inputPer1M: 3, outputPer1M: 6 };
    const reviewer = { inputPer1M: 10, outputPer1M: 40 };
    const admitted = await runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot, models: MODELS, budget: { maxCostUsd: 1, pricing, additionalPricing: { "openai/coder-medium": coder, "openai/reviewer-large": reviewer } } as never }).then((r) => r, (e: unknown) => e);
    expect(admitted).not.toBeInstanceOf(SpendingPolicyError);
    const otherRoot = mkdtempSync(join(tmpdir(), "fusion-role-models-provider-mix-"));
    const crossProvider = { ...MODELS, reviewer: { provider: "replay", modelId: "reviewer-large" } };
    await expect(runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot: otherRoot, models: crossProvider, budget: { maxCostUsd: 1, pricing, additionalPricing: { "openai/coder-medium": coder, "replay/reviewer-large": reviewer } } as never })).rejects.toBeInstanceOf(SpendingPolicyError);
    expect(readdirSync(otherRoot)).toEqual([]);
  });

  it("refuses a paid run with one model for every role but an unsupported provider", async () => {
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-role-models-provider-"));
    const one = { provider: "anthropic", modelId: "m" };
    await expect(runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot, models: { planner: one, coder: one, reviewer: one }, budget: { maxCostUsd: 1, pricing: { inputPer1M: 1, outputPer1M: 4 } } as never })).rejects.toThrow();
    expect(readdirSync(runsRoot)).toEqual([]);
  });
});
