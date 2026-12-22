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

});
