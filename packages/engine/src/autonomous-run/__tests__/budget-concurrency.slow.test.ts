/**
 * FNXC:AutonomousRunBudget 2026-12-21-11:07:
 * Audit finding "concurrent budget over-authorization", reproduced across real processes: runs sharing one ledger and ceiling, started at the same instant, must together never be granted more than the ceiling, and no settlement may be lost.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const tsx = join(here, "../../../../../node_modules/.bin/tsx");

function worker(ledger: string, runId: string, startAt: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(tsx, [join(here, "fixtures/budget-worker.ts"), ledger, runId, String(startAt)], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve((JSON.parse(out) as { granted: number }).granted) : reject(new Error(`worker exited ${code}`))));
  });
}

describe("shared ledger across processes", () => {
  it("never grants more than the ceiling in total and loses no settlement", async () => {
    const ledger = join(mkdtempSync(join(tmpdir(), "fusion-budget-conc-")), "ledger.json");
    const startAt = Date.now() + 2500;
    const granted = await Promise.all(["a", "b", "c", "d"].map((id) => worker(ledger, id, startAt)));
    const total = granted.reduce((a, b) => a + b, 0);
    const recorded = Object.values((JSON.parse(readFileSync(ledger, "utf8")) as { runs: Record<string, { committedUsd: number; pendingUsd: number }> }).runs);
    expect(total).toBeLessThanOrEqual(1 + 1e-9);
    // The ceiling is fully usable: every $0.01 step fits exactly.
    expect(total).toBeCloseTo(1, 9);
    // Every grant is in the ledger (no lost update), and nothing is left pending.
    expect(recorded.reduce((a, r) => a + r.committedUsd, 0)).toBeCloseTo(total, 9);
    expect(recorded.every((r) => r.pendingUsd === 0)).toBe(true);
    expect(granted.filter((g) => g > 0).length).toBeGreaterThan(1);
  }, 30_000);
});
