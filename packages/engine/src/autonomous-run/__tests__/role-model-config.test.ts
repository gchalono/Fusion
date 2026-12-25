/**
 * FNXC:AutonomousRunModelConfig 2026-12-25-20:37:
 * Mixed per-role model configuration (Artifex release validation, DealSpec#23): planner, coder and reviewer models are selected independently and recorded exactly,
 * the adjudicator runs on the reviewer's model, and a paid run with mixed models is refused before anything is prepared because the budget guard has one price schedule.
 * Offline only: scripted agents, no provider, no network.
 */
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";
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

  it("refuses a paid run with mixed role models before preparing anything, even with a priced ceiling", async () => {
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-role-models-paid-"));
    await expect(runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot, models: MODELS, budget: { maxCostUsd: 1, pricing: { inputPer1M: 1, outputPer1M: 4 } } as never })).rejects.toThrow(/same provider\/model/);
    expect(readdirSync(runsRoot)).toEqual([]);
  });

  it("refuses a paid run with one model for every role but an unsupported provider", async () => {
    const runsRoot = mkdtempSync(join(tmpdir(), "fusion-role-models-provider-"));
    const one = { provider: "anthropic", modelId: "m" };
    await expect(runAutonomousTask({ repo: "/nonexistent/repo", task: "t", runsRoot, models: { planner: one, coder: one, reviewer: one }, budget: { maxCostUsd: 1, pricing: { inputPer1M: 1, outputPer1M: 4 } } as never })).rejects.toThrow();
    expect(readdirSync(runsRoot)).toEqual([]);
  });
});
