/**
 * FNXC:AutonomousRunDependencies 2026-12-22-19:04:
 * P-08 operator requirement: actionable preflight diagnostics for unsupported dependency configurations, before planning spend.
 * A lockfile-based JavaScript repository with no dependency cache can only fail its sandboxed install, so the run is refused with the fix named and without a single provider request.
 */
import { describe, expect, it } from "vitest";
import { scenarioRunner } from "./fixtures/run-scenario.js";

const { runScenario } = scenarioRunner();

describe("fn run offline end-to-end: dependency preflight", () => {
  it("refuses a JavaScript repository that cannot install offline before any provider request, naming the cache preparation", () => {
    const r = runScenario("js-deps-no-cache");
    expect(r.state.outcome).toBe("failed");
    expect(r.state.failureReason).toMatch(/no dependency cache was given/);
    expect(r.state.failureReason).toMatch(/--dependency-cache/);
    expect(r.state.failureReason).toMatch(/Nothing was sent to a model provider/);
    expect(r.roleSequence).toEqual([]);
    expect(r.state.plan).toBeUndefined();
  });
});
