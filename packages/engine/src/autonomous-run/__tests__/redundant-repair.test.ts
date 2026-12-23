import { describe, expect, it } from "vitest";
import { detectUnchangedFailingRepair } from "../redundant-repair.js";

const attempt = (patch = "candidate-tree-a", signature = "assertion-1") => ({
  diffSha256: patch, outcome: "tests" as const, signature,
});
const verification = (iteration: number, output = "AssertionError: Expected: 4, Received: 5") => ({
  iteration, command: "python -m pytest -q", exitCode: 1, timedOut: false,
  passed: false, outputTail: output,
});
const check = (
  patches: Parameters<typeof detectUnchangedFailingRepair>[0] = [attempt(), attempt()],
  runs: Parameters<typeof detectUnchangedFailingRepair>[1] = [verification(0), verification(1)],
  conflict = false,
) => detectUnchangedFailingRepair(patches, runs, conflict);

describe("early redundant repair refusal (never approval)", () => {
  it("stops only after the second fresh identical failing verification and identical candidate patch", () => {
    expect(check([attempt()], [verification(0)])).toBeUndefined();
    const stopped = check();
    expect(stopped).toMatchObject({ phase: "repair", kind: "unchanged_patch" });
    expect(stopped?.message).toMatch(/refusing a redundant repair-model call/);
  });

  it("never stops if the candidate or assertion changed", () => {
    expect(check([attempt(), attempt("candidate-tree-b")])).toBeUndefined();
    expect(check([attempt(), attempt("candidate-tree-a", "new failure")])).toBeUndefined();
    expect(check([attempt(), { ...attempt(), outcome: "differential" as const }])).toBeUndefined();
  });

  it("does not mistake infrastructure failure, missing test collection or timeout for no progress", () => {
    const faulty = (changes: object) => [verification(0), { ...verification(1), ...changes }];
    expect(check(undefined, faulty({ outputTail: "AssertionError: Cannot find module checkout" }))).toBeUndefined();
    expect(check(undefined, faulty({ outputTail: "AssertionError: Expected: 4, Received: 5; sandbox unavailable" }))).toBeUndefined();
    expect(check(undefined, faulty({ timedOut: true }))).toBeUndefined();
    expect(check(undefined, faulty({ noTests: true }))).toBeUndefined();
    expect(check(undefined, faulty({ exitCode: null }))).toBeUndefined();
    expect(check(undefined, faulty({ passed: true, exitCode: 0 }))).toBeUndefined();
    expect(check(undefined, [verification(0, "ENOENT"), verification(1, "ENOENT")])).toBeUndefined();
    expect(check(undefined, [verification(0, "error"), verification(1, "error")])).toBeUndefined();
  });

  it("requires the exact same executable command and completed exit condition", () => {
    expect(check(undefined, [verification(0), { ...verification(1), command: "pytest -q -x" }])).toBeUndefined();
    expect(check(undefined, [verification(0), { ...verification(1), exitCode: 2 }])).toBeUndefined();
    expect(check(undefined, [verification(0), verification(3)])).toBeUndefined();
    expect(check(undefined, [verification(0), { ...verification(1), outputTail: "" }])).toBeUndefined();
  });

  it("defers to independent conflict adjudication", () => {
    expect(check(undefined, undefined, true)).toBeUndefined();
  });

  it("handles replayed resume evidence without caching or altering the original verification", () => {
    const a = [attempt("same"), attempt("same")];
    const r = [verification(4), verification(5)];
    const original = JSON.stringify({ a, r });
    expect(check(a, r)?.kind).toBe("unchanged_patch");
    expect(JSON.stringify({ a, r })).toBe(original);
  });
});
