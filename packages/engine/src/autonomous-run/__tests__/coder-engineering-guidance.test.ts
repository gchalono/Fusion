import { describe, expect, it } from "vitest";
import { CODER_ENGINEERING_RULES, codingPrompt, repairPrompt, type Plan } from "../prompts.js";

const plan: Plan = {
  title: "Implement statistics",
  summary: "Add the requested command line behavior.",
  steps: ["Implement classification and cover boundary cases."],
  files: ["src/stats.py", "tests/test_stats.py"],
  acceptanceCriteria: ["Every value parseable as an integer or float is treated as numeric."],
  raw: "",
};

describe("coder engineering guidance", () => {
  it("makes explicit requirements authoritative over contradictory implementation tests", () => {
    const assignment = "Numeric values are those that parse as an integer or float.";
    const prompt = codingPrompt(assignment, plan, "python -m unittest", false);

    expect(prompt).toContain(assignment);
    expect(prompt).toContain("Existing code, existing tests, and tests you add are evidence, not the specification");
    expect(prompt).toContain("negative and boundary inputs");
  });

  it("repairs the root cause while preserving unrelated passing behavior", () => {
    const prompt = repairPrompt("python -m unittest", "one boundary case failed", 1, false);

    expect(prompt).toContain(CODER_ENGINEERING_RULES);
    expect(prompt).toContain("make the narrowest implementation change");
    expect(prompt).toContain("preserve unrelated behavior that already works");
    expect(prompt).toContain("Do not weaken acceptance criteria");
  });
});
