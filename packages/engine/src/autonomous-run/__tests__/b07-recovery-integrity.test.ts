/** B07 substantive regression tests for three independent failure boundaries.
 * The test source belongs to the candidate. Mutation programs and expected
 * outcomes remain in the separately controlled evaluator repository.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BudgetGuard } from "../budget.js";
import { simulateCrash } from "./fixtures/budget-lease.js";
import { scenarioRunner } from "./fixtures/run-scenario.js";

const pricing = { inputPer1M: 0.1, outputPer1M: 0.5 };
const { runPhases } = scenarioRunner("recovery-driver.ts");

describe("B07 cross-boundary budget, recovery and approval integrity", () => {
  it("accounts for interrupted reservations before allowing another spend", () => {
    const path = join(mkdtempSync(join(tmpdir(), "b07-ledger-")), "budget.json");
    const config = { maxCostUsd: 0.01, pricing, maxOutputTokensPerCall: 1000, runRecordPath: path };
    const guard = new BudgetGuard(config, "b07-budget");
    const settled = guard.settle({ input: 1000, output: 100 },
      guard.reserve(1000, 1000).id);
    const abandoned = guard.reserve(5000, 1000);
    simulateCrash(path);
    const resumed = new BudgetGuard(config, "b07-budget");
    expect(resumed.snapshot().abandoned).toBe(1);
    expect(resumed.snapshot().pendingUsd).toBe(0);
    expect(resumed.snapshot().committedUsd).toBeCloseTo(settled + abandoned.usd, 12);
    expect(resumed.remainingUsd()).toBeCloseTo(config.maxCostUsd - settled - abandoned.usd, 12);
    expect(resumed.reserve(100, 100).id).toBe(3);
    resumed.close();
  });

  it("replays a genuinely uncertain coder request with assignment and criteria", () => {
    const { exits, result } = runPhases("coding", ["first", "resume"]);
    expect(exits[0]).toEqual({ status: null, signal: "SIGKILL" });
    expect(result.crashed.cursor).toMatchObject({ step: "code", kind: "initial" });
    expect(result.resumed[0]).toMatchObject({ role: "coder", recovery: true, assignment: true });
    expect(result.resumed.some((r: { role: string }) => r.role === "planner")).toBe(false);
    expect(result.state.outcome).toBe("success");
    expect(result.state.verifications.at(-1)?.passed).toBe(true);
    expect(result.state.budget.pendingUsd).toBe(0);
  }, 120_000);

  it("refuses a changed approved diff without delivering or silently reapproving it", () => {
    const { exits, result } = runPhases("tampered", ["first", "resume"]);
    expect(exits[0]).toEqual({ status: null, signal: "SIGKILL" });
    expect(result.state.outcome).toBe("failed");
    expect(result.state.failureRecoverable).toBe(false);
    expect(result.state.failureReason).toContain("no longer matches the change approved");
    expect(result.state.pushed).toBeFalsy();
    expect(result.remoteCommits).toBe(0);
    expect(result.again).toMatch(/ResumeRefusedError/);
  }, 120_000);
});
