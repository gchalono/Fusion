import { describe, expect, it } from "vitest";
import { buildStampTime } from "../../build/engine-build-stamp.js";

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
});
