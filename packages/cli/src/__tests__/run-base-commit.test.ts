/** FNXC:AutonomousRunDelivery 2026-12-23-21:00: The run entrypoint must accept an exact starting commit and reject abbreviations before dispatch. */
import { describe, expect, it } from "vitest";
import { parseRunArgs } from "../commands/run.js";

describe("fn run exact base commit", () => {
  it("passes a full base commit ID into the run options", () => {
    const baseCommit = "a8257eec7f306e452f62bc7308f5143e72ab4f46";
    const parsed = parseRunArgs(["--repo", "owner/repo", "--task", "assignment", "--model", "openai/test-model", "--base-commit", baseCommit]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.options?.baseCommit).toBe(baseCommit);
  });

  it("rejects an abbreviated base commit before any run can start", () => {
    const parsed = parseRunArgs(["--repo", "owner/repo", "--task", "assignment", "--base-commit", "abc123"]);
    expect(parsed.error).toContain("full 40- or 64-character");
    expect(parsed.options).toBeUndefined();
  });
});
