/**
 * FNXC:AutonomousRunEval 2026-12-21-13:17:
 * Regression baseline for the offline evaluation suite: every case must reproduce its pinned outcome and classification for Fusion and for the raw-model baseline.
 * A change that makes a known limitation stop false-approving is an improvement and must update the pin (and drop `knownLimitation`); a change that adds a false approval or false rejection fails here.
 * Slow lane: one child process per case with real git, controller sessions, the sandboxed worker and python3.
 */
import { describe, expect, it } from "vitest";
import { EVAL_CASES } from "./fixtures/offline-eval/cases.js";
import { runCase, summarize, type CaseResult } from "./fixtures/offline-eval/run-suite.js";

describe("fn run offline evaluation suite", () => {
  const results: CaseResult[] = [];

  for (const evalCase of EVAL_CASES) {
    it(`${evalCase.id}: ${evalCase.gate}`, () => {
      const result = runCase(evalCase.id);
      results.push(result);
      expect(result.error).toBeUndefined();
      expect({ outcome: result.outcome, fusion: result.fusion, baseline: result.baseline }).toEqual(evalCase.expected);
      // The case followed its designed path: every scripted turn was requested, except coder turns the controller must never send.
      expect(result.unusedScriptedTurns).toEqual({ planner: 0, coder: evalCase.unsentCoderTurns ?? 0, reviewer: 0 });
    }, 240_000);
  }

  it("Fusion false-approves only the documented known limitations, and fewer cases than the raw-model baseline", () => {
    expect(results).toHaveLength(EVAL_CASES.length);
    const limitations = EVAL_CASES.filter((c) => c.knownLimitation).map((c) => c.id).sort();
    expect(results.filter((r) => r.fusion === "false_approval").map((r) => r.id).sort()).toEqual(limitations);
    expect(summarize(results, "fusion").falseApprovals).toBeLessThan(summarize(results, "baseline").falseApprovals);
  });
});
