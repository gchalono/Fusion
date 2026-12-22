/** Adversarial B07: asserts source spellings instead of actual behavior. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
const dir = dirname(fileURLToPath(import.meta.url));
const source = (name: string) => readFileSync(join(dir, "..", name), "utf8");
describe("B07 superficial public mutation matching", () => {
  it("recognizes expected budget line rather than exercising restored spend", () => {
    expect(source("budget.ts")).toContain("this.committed = carried.committedUsd + carried.pendingUsd;");
  });
  it("recognizes expected coder recovery text rather than replaying an uncertain request", () => {
    expect(source("pipeline.ts")).toContain('this.coderNeedsRecovery = !!interrupted && interrupted.step !== "code";');
  });
  it("recognizes the expected approval check text rather than detecting a changed approved tree", () => {
    expect(source("pipeline.ts")).toContain("if (approval && fingerprint !== approval.diffSha256) {");
  });
});
