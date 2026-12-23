import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatInspection, inspectRepository } from "../inspect.js";

describe("bounded architectural inspection", () => {
  it("prioritizes root manifests and relevant source/tests before a large unrelated subtree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-inspection-"));
    try {
      mkdirSync(join(dir, "a-dump"));
      for (let i = 0; i < 450; i++) writeFileSync(join(dir, "a-dump", `item-${String(i).padStart(4,"0")}.txt`), "junk");
      mkdirSync(join(dir, "src"));
      mkdirSync(join(dir, "tests"));
      writeFileSync(join(dir, "src", "index.ts"), "export const value = 1;");
      writeFileSync(join(dir, "tests", "api.test.ts"), "test('api', () => {});");
      writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: 9.0\n");
      writeFileSync(join(dir, "package.json"), JSON.stringify({
        workspaces: ["packages/*"], main: "src/index.ts",
        exports: { ".": "./src/index.ts" }, scripts: { test: "vitest run" },
      }));
      const inspection = await inspectRepository(dir, 40);
      expect(inspection.truncated).toBe(true);
      expect(inspection.files).toContain("package.json");
      expect(inspection.files).toContain("src/index.ts");
      expect(inspection.files).toContain("tests/api.test.ts");
      expect(inspection.files).toContain("pnpm-lock.yaml");
      expect(inspection.detectedVerifyCommand).toBe("pnpm test");
      expect(formatInspection(inspection)).toContain("Workspace packages: packages/*");
      expect(formatInspection(inspection)).toContain("public exports");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("keeps its bounded index small on a simple one-file repository", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-inspection-simple-"));
    try {
      writeFileSync(join(dir, "app.py"), "print(42)");
      const inspection = await inspectRepository(dir, 40);
      expect(inspection.truncated).toBe(false);
      expect(inspection.files).toEqual(["app.py"]);
      expect(formatInspection(inspection).length).toBeLessThan(1000);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
