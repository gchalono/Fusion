import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { behaviorCommand, behaviorRuntimePreflight, requiresBehaviorNodeRuntime, validateBehaviorEntry } from "../behavior-runtime.js";
import { behavioralContract, type BehaviorProperty } from "../behavior-evidence.js";
import type { SourceScope } from "../source-scope.js";

const approved = ["control.py", "check.mjs", "api.cjs", "frontend.js", "typecheck.ts"];
const changes: SourceScope["changes"] = { "src/implementation.js": "M" };
const property: BehaviorProperty = {
  reference: "import sys\nprint(2 * int(sys.argv[1]))\n",
  args: [{ int: [-1000, 1000] }], count: 8,
};
const cases = [
  { argv: ["2"], before: "missing\n", expected: "4\n" },
  { argv: ["-3"], before: "missing\n", expected: "-6\n" },
];

describe("operator-owned executable behavioral checks", () => {
  it.each([
    ["control.py", undefined, "python"],
    ["check.mjs", "node", "node"],
    ["api.cjs", "node", "node"],
    ["frontend.js", "node", "node"],
    ["typecheck.ts", "node-typescript", "node-typescript"],
  ] as const)("accepts an immutable base entry %s", (entry, runtime, expected) => {
    expect(validateBehaviorEntry(runtime, entry, approved, changes)).toBe(expected);
    const scope = {
      task: "test", baseCommit: "a".repeat(40), baseFiles: approved,
      changes, checks: [{ criterion: "double an integer", entry, ...(runtime ? { runtime } : {}), cases, property }],
    } as SourceScope;
    expect(behavioralContract(scope)).toHaveLength(1);
  });

  it.each([
    ["node", "control.py"], ["python", "check.mjs"],
    ["node-typescript", "check.mjs"], ["ruby", "check.mjs"],
    ["node", "../check.mjs"], ["node", "/tmp/check.mjs"],
    ["node", "src/implementation.js"], ["node", "not-in-base.js"],
    ["node", "check.mjs;touch /tmp/pwn"],
  ])("refuses unsupported or candidate-controlled entry %s %s", (runtime, entry) => {
    expect(() => validateBehaviorEntry(runtime as any, entry, approved, changes)).toThrow();
  });

  it("preflights mandatory Node or TS checks before provider spending, including private probes", () => {
    expect(requiresBehaviorNodeRuntime(undefined)).toBe(false);
    expect(requiresBehaviorNodeRuntime([{ runtime: "python" }])).toBe(false);
    expect(requiresBehaviorNodeRuntime([{ probe: { runtime: "python" } }])).toBe(false);
    expect(requiresBehaviorNodeRuntime([{ runtime: "node" }])).toBe(true);
    expect(requiresBehaviorNodeRuntime([{ runtime: "node-typescript" }])).toBe(true);
    expect(requiresBehaviorNodeRuntime([
      { runtime: "python" }, { probe: { runtime: "node-typescript" } },
    ])).toBe(true);
    // A private evaluator probe's runtime is authoritative over a legacy
    // entry default, never chosen by candidate-controlled source.
    expect(requiresBehaviorNodeRuntime([{ runtime: "python", probe: { runtime: "node" } }])).toBe(true);
  });

  it("fail-closes a missing, forged or unsupported Node runtime before mandatory behavior execution", () => {
    const node = [{ runtime: "node" as const }];
    const ts = [{ runtime: "node-typescript" as const }];
    const runtime = (version: string) => ({
      bin: "/controller/runtime/bin",
      dirs: ["/controller/runtime/bin"],
      tools: { node: version },
    });
    expect(behaviorRuntimePreflight(undefined, undefined)).toBeUndefined();
    expect(behaviorRuntimePreflight([{ runtime: "python" }], undefined)).toBeUndefined();
    expect(behaviorRuntimePreflight(node, undefined)).toMatch(/no approved/);
    expect(behaviorRuntimePreflight(node, { ...runtime("v22.24.0"), dirs: [] })).toMatch(/no approved/);
    expect(behaviorRuntimePreflight(node, { ...runtime("v22.24.0"), tools: {} })).toMatch(/no approved/);
    expect(behaviorRuntimePreflight(node, runtime("v20.19.0"))).toBeUndefined();
    expect(behaviorRuntimePreflight(ts, runtime("v20.19.0"))).toMatch(/v22.6.0/);
    expect(behaviorRuntimePreflight(ts, runtime("v22.5.9"))).toMatch(/v22.6.0/);
    expect(behaviorRuntimePreflight(ts, runtime("unparseable"))).toMatch(/cannot be verified/);
    expect(behaviorRuntimePreflight(ts, runtime("v22.6.0"))).toBeUndefined();
    expect(behaviorRuntimePreflight(ts, runtime("v24.1.0"))).toBeUndefined();
    expect(behaviorRuntimePreflight([{ runtime: "python", probe: { runtime: "node-typescript" } }], runtime("v20.19.0"))).toMatch(/v22.6.0/);
  });

  it("refuses even an approved check when the candidate is permitted to edit it", () => {
    expect(() => validateBehaviorEntry("node", "check.mjs", approved, { "check.mjs": "M" })).toThrow();
  });

  it("quotes all arguments and never interprets shell metacharacters", () => {
    const root = mkdtempSync(join(tmpdir(), "fusion-node-acceptance-"));
    writeFileSync(join(root, "check.mjs"), "console.log(process.argv.slice(2).join('|'));\n");
    const hostile = "a'; touch /tmp/fusion-node-acceptance-injected; echo '";
    const cmd = behaviorCommand("node", "check.mjs", [hostile, "$(exit 4)"], undefined, process.execPath);
    const output = execFileSync("/bin/sh", ["-c", cmd], { cwd: root, encoding: "utf8" });
    expect(output).toBe(hostile + "|$(exit 4)\n");
  });

  it("executes a TypeScript entry with the fixed interpreter without exposing a reference", () => {
    const root = mkdtempSync(join(tmpdir(), "fusion-ts-acceptance-"));
    writeFileSync(join(root, "typecheck.ts"), "const n: number = Number(process.argv[2]); console.log(n * 2);\n");
    const cmd = behaviorCommand("node-typescript", "typecheck.ts", ["-3"], undefined, process.execPath);
    expect(execFileSync("/bin/sh", ["-c", cmd], { cwd: root, encoding: "utf8" })).toBe("-6\n");
  });

  it("refuses property-free, oracle-less, or nondistinguishing controls", () => {
    const scope = {
      task: "test", baseCommit: "a".repeat(40), baseFiles: approved, changes,
      checks: [{ criterion: "unverified", entry: "check.mjs", runtime: "node", cases, property: undefined }],
    } as unknown as SourceScope;
    expect(() => behavioralContract(scope)).toThrow();
    scope.checks![0]!.property = property;
    scope.checks![0]!.cases[1]!.expected = "4\n";
    expect(() => behavioralContract(scope)).toThrow();
  });
});
