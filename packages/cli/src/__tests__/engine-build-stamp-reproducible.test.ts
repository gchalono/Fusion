import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildStampTime, engineBuildDirtyStatus } from "../../build/engine-build-stamp.js";

describe("engine bundle reproducible timestamp", () => {
  const wallTime = new Date("2026-12-22T13:25:46.985Z");

  it("preserves actual build time outside a reproducible build", () => {
    expect(buildStampTime(wallTime, undefined)).toBe(wallTime.toISOString());
  });

  it("pins a rebuild to an exact source commit's epoch seconds", () => {
    expect(buildStampTime(wallTime, "1700000000")).toBe("2023-11-14T22:13:20.000Z");
    expect(buildStampTime(new Date("2025-01-01"), "1700000000"))
      .toBe("2023-11-14T22:13:20.000Z");
  });

  it("fails closed on malformed or overflowing provenance epochs", () => {
    for (const epoch of ["", "-1", "1.0", "NaN", "1e9", "00001", "9999999999999", "1234567890123456"]) {
      expect(() => buildStampTime(wallTime, epoch), epoch).toThrow(/SOURCE_DATE_EPOCH/);
    }
  });
  it("never labels tracked changes or untracked authored code as clean while excluding generated files", () => {
    const root = mkdtempSync(join(tmpdir(), "fusion-stamp-clean-"));
    try {
      const entry = join(root, "packages/engine/src/autonomous-run/provenance.ts");
      mkdirSync(dirname(entry), { recursive: true });
      writeFileSync(entry, "export const source = 1;\\n");
      writeFileSync(join(root, ".gitignore"), "dist/\\nnode_modules/\\n");
      const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
      git("init", "-q", "-b", "main");
      git("add", "-A");
      git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "pin");
      expect(engineBuildDirtyStatus(entry, false)).toBe("");
      expect(engineBuildDirtyStatus(entry, true)).toBe("");

      // Untracked output under an arbitrary non-authoring directory must not
      // contaminate the embedded clean SOURCE provenance in release mode.
      mkdirSync(join(root, "generated"), { recursive: true });
      writeFileSync(join(root, "generated", "build.tmp"), "artifact");
      expect(engineBuildDirtyStatus(entry, false)).not.toBe("");
      expect(engineBuildDirtyStatus(entry, true)).toBe("");

      // An untracked source file, and then a tracked source edit, must both
      // still be visible to the reproducible build provenance.
      writeFileSync(join(root, "packages/engine/src/autonomous-run/new.ts"), "export const newCode = 1;\\n");
      expect(engineBuildDirtyStatus(entry, true)).not.toBe("");
      rmSync(join(root, "packages/engine/src/autonomous-run/new.ts"));
      writeFileSync(entry, "export const source = 2;\\n");
      expect(engineBuildDirtyStatus(entry, true)).not.toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
