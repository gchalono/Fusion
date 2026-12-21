/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Argument contract for `fn run`: required repo+task (or --resume), per-role model overrides, --pr implies --push.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseRunArgs } from "../run.js";

describe("parseRunArgs", () => {
  it("requires --repo and --task unless resuming", () => {
    expect(parseRunArgs([]).error).toMatch(/--repo and --task/);
    expect(parseRunArgs(["--repo", "o/r"]).error).toMatch(/--repo and --task/);
    expect(parseRunArgs(["--resume", "abc"]).error).toBeUndefined();
  });

  it("maps flags to pipeline options", () => {
    const parsed = parseRunArgs(["--repo", "gchalono/test-app", "--task=Add a CLI", "--model", "openai/gpt-4.1", "--reviewer-model", "anthropic/claude-sonnet-4-5", "--verify", "pytest -q", "--max-repairs", "5", "--pr", "--draft", "--no-review"]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.options).toMatchObject({
      repo: "gchalono/test-app",
      task: "Add a CLI",
      verifyCommand: "pytest -q",
      maxRepairIterations: 5,
      push: true,
      pr: true,
      draftPr: true,
      skipReview: true,
      models: {
        planner: { provider: "openai", modelId: "gpt-4.1" },
        coder: { provider: "openai", modelId: "gpt-4.1" },
        reviewer: { provider: "anthropic", modelId: "claude-sonnet-4-5" },
      },
    });
  });

  it("rejects unknown flags, bad numbers and bad model refs", () => {
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--bogus"]).error).toMatch(/Unknown option/);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--max-repairs", "-1"]).error).toMatch(/non-negative/);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--model", "gpt-4.1"]).error).toMatch(/provider\/model/);
    expect(parseRunArgs(["--help"]).help).toBe(true);
  });

  it("builds the spending guard and duration limit, requiring prices", () => {
    const parsed = parseRunArgs(["--repo", "x", "--task", "y", "--max-cost-usd", "1.5", "--price-input", "0.1", "--price-output", "0.5", "--price-cached", "0.01", "--price-cache-write", "0.125", "--long-context-threshold", "272000", "--price-long-input", "0.2", "--price-long-output", "0.75", "--max-output-tokens", "8000", "--budget-ledger", "/tmp/l.json", "--budget-ceiling", "2", "--max-duration-minutes", "30"]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.options?.budget).toEqual({ maxCostUsd: 1.5, pricing: { inputPer1M: 0.1, outputPer1M: 0.5, cachedInputPer1M: 0.01, cacheWritePer1M: 0.125, longContextThreshold: 272000, longInputPer1M: 0.2, longOutputPer1M: 0.75 }, maxOutputTokensPerCall: 8000, ledgerPath: "/tmp/l.json", ledgerCeilingUsd: 2 });
    expect(parsed.options?.maxDurationMs).toBe(30 * 60_000);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--max-cost-usd", "1"]).error).toMatch(/--price-input/);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--budget-ledger", "/tmp/l.json"]).error).toMatch(/require --max-cost-usd/);
  });

  // Regression: --differential was handled but missing from the value-flag set, so every use was rejected as an unknown option (found by the first operator-spec benchmark run).
  it("reads an operator differential spec file and disables planner specs with --no-differential", () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-run-args-"));
    try {
      const specPath = join(dir, "spec.json");
      writeFileSync(specPath, JSON.stringify({ setup: "import m", call: "m.f(x)", examples: [{ x: 1 }] }));
      const parsed = parseRunArgs(["--repo", "x", "--task", "y", "--differential", specPath]);
      expect(parsed.error).toBeUndefined();
      expect(parsed.options?.differentialSpec).toEqual({ setup: "import m", call: "m.f(x)", examples: [{ x: 1 }] });
      expect(parseRunArgs(["--repo", "x", "--task", "y", `--differential=${specPath}`]).options?.differentialSpec).toMatchObject({ call: "m.f(x)" });
      expect(parseRunArgs(["--repo", "x", "--task", "y", "--no-differential"]).options?.differential).toBe(false);
      expect(parseRunArgs(["--repo", "x", "--task", "y", "--differential", join(dir, "missing.json")]).error).toMatch(/ENOENT/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
