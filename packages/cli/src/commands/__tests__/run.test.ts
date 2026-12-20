/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Argument contract for `fn run`: required repo+task (or --resume), per-role model overrides, --pr implies --push.
 */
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
});
