import { describe, expect, it } from "vitest";
import { assertOperationalSpace, validateRepositorySpec } from "../operational-preflight.js";

describe("pre-provider operational safety checks", () => {
  it.each([
    "owner/repo",
    "https://github.com/owner/repo.git",
    "git@github.com:owner/repo.git",
    "ssh://git@github.com/owner/repo.git",
    "/home/operator/repo",
  ])("accepts credential-free repository selection %s", (repo) => {
    expect(() => validateRepositorySpec(repo)).not.toThrow();
  });

  it.each([
    "https://alice:secret@github.com/owner/repo.git",
    "https://ghp_example@github.com/owner/repo.git",
    "ssh://alice:password@github.com/owner/repo.git",
    "https://github.com/owner/repo.git?access_token=secret",
    "https://github.com/owner/repo.git?x-amz-signature=secret",
    "https://github.com/owner/repo.git#access_token=secret",
    "https://github.com/owner/repo.git\nAuthorization: Bearer xxx",
    "",
  ])("refuses embedded credentials or invalid selection %s before model work", (repo) => {
    expect(() => validateRepositorySpec(repo)).toThrow();
  });

  it("rejects insufficient available storage before starting a paid provider", () => {
    expect(() => assertOperationalSpace("/no-check-needed", 512 * 1024 * 1024, { bsize: 4096, bavail: 10 })).toThrow(/insufficient workspace disk capacity/);
    expect(assertOperationalSpace("/no-check-needed", 512 * 1024 * 1024, { bsize: 4096, bavail: 200000 })).toBe(819200000);
    expect(() => assertOperationalSpace("/no-check-needed", 1, { bsize: 0, bavail: 1 })).toThrow(/cannot verify/);
  });
});
