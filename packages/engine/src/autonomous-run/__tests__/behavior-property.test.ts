/**
 * FNXC:AutonomousRunVerification 2026-12-21-23:41:
 * DIAGNOSIS "behavior weakness": a lookup that matches the operator's listed cases must not be approved.
 * Real sandboxed observations: a correct candidate passes, while unchanged code, wrong arithmetic and the lookup fail; a broken reference or an unrunnable observation abstains and is never counted as a kill.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { behavioralContract, observeBehavior, propertyInputs, settleBounded, type BehaviorProperty } from "../behavior-evidence.js";
import { detectSandbox } from "../sandbox.js";
import type { SourceScope } from "../source-scope.js";
import type { Workspace } from "../workspace.js";

const criterion = "double any integer";
const DOUBLE: BehaviorProperty = { reference: "import sys\nprint(2 * int(sys.argv[1]))\n", args: [{ int: [-1000, 1000] }], count: 8 };
const scopeWith = (property: BehaviorProperty | undefined, baseCommit = "0".repeat(40)): SourceScope => ({
  task: "t", baseCommit, baseFiles: ["app.py"], changes: { "app.py": "M" },
  checks: [{ criterion, entry: "app.py", cases: [{ argv: ["4"], before: "4\n", expected: "8\n" }, { argv: ["-1"], before: "-1\n", expected: "-2\n" }], ...(property ? { property } : {}) }],
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "fusion-behavior-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  const write = (expression: string) => {
    writeFileSync(join(dir, "app.py"), `import sys\nx = int(sys.argv[1])\nprint(${expression})\n`);
    git("add", ".");
    return git("write-tree");
  };
  write("x");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
  return { ws: { dir, baseCommit: git("rev-parse", "HEAD") } as Workspace, write };
}

/*
 * FNXC:AutonomousRunBehavior 2026-12-22-00:36:
 * Concurrent observation must judge results in launch order: a verdict decided by whichever launch finished first would change with timing.
 */
describe("bounded observation pool", () => {
  it("returns results in task order whatever order they finish in, never exceeds the bound, and keeps rejections", async () => {
    let running = 0;
    let peak = 0;
    const task = (i: number) => async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, (6 - i) * 5));
      running--;
      if (i === 2) throw new Error("inconclusive " + i);
      return i;
    };
    const results = await settleBounded([0, 1, 2, 3, 4, 5].map(task), 3);
    expect(peak).toBe(3);
    expect(results.map((r) => (r.status === "fulfilled" ? r.value : (r.reason as Error).message))).toEqual([0, 1, "inconclusive 2", 3, 4, 5]);
  });
});

describe("behavioral contract", () => {
  it("refuses a check without an independent property, with a domain small enough to enumerate, or with a malformed domain", () => {
    expect(() => behavioralContract(scopeWith(undefined))).toThrow(/independent property/);
    expect(() => behavioralContract(scopeWith({ ...DOUBLE, count: 4 }))).toThrow(/independent property/);
    expect(() => behavioralContract(scopeWith({ ...DOUBLE, args: [{ int: [0, 9] }] }))).toThrow(/too small/);
    expect(() => behavioralContract(scopeWith({ ...DOUBLE, args: [{ oneOf: ["a", "a"] }] }))).toThrow(/invalid property argument/);
    expect(behavioralContract(scopeWith(DOUBLE))).toHaveLength(1);
  });

  it("derives inputs from the policy, the candidate tree and the criterion: stable for one tree, different for another", () => {
    const a = propertyInputs(DOUBLE, "policy", "a".repeat(40), criterion);
    expect(a).toHaveLength(8);
    expect(new Set(a.map((v) => v[0])).size).toBe(8);
    expect(a.every(([v]) => Number(v) >= -1000 && Number(v) <= 1000)).toBe(true);
    expect(propertyInputs(DOUBLE, "policy", "a".repeat(40), criterion)).toEqual(a);
    expect(propertyInputs(DOUBLE, "policy", "b".repeat(40), criterion)).not.toEqual(a);
    expect(propertyInputs(DOUBLE, "other", "a".repeat(40), criterion)).not.toEqual(a);
  });
});

const host = await detectSandbox();

describe.skipIf(host.kind === "none")(`behavioral observation in the OS sandbox (host: ${host.kind})`, () => {
  const verdict = async (expression: string, property: BehaviorProperty = DOUBLE) => {
    const { ws, write } = fixture();
    const tree = write(expression);
    try {
      const evidence = await observeBehavior(ws, tree, scopeWith(property, ws.baseCommit), "policy", [criterion], () => 10_000);
      return { accepted: true, evidence };
    } catch (error) {
      return { accepted: false, reason: (error as Error).message };
    }
  };

  it("accepts a correct implementation with evidence for the listed and the generated inputs", async () => {
    const r = await verdict("2*x");
    expect(r.accepted).toBe(true);
    expect(r.evidence!.observations.filter((o) => o.procedure === "app.py")).toHaveLength(2);
    expect(r.evidence!.observations.filter((o) => o.procedure === "property:app.py")).toHaveLength(8);
  });

  it("rejects unchanged code and wrong arithmetic on the listed cases", async () => {
    expect(await verdict("x")).toMatchObject({ accepted: false, reason: `candidate failed operator behavior for ${criterion}` });
    expect(await verdict("3*x")).toMatchObject({ accepted: false, reason: `candidate failed operator behavior for ${criterion}` });
  });

  it("rejects a lookup that reproduces every listed case, on the generated inputs", async () => {
    expect(await verdict("8 if x==4 else -2")).toMatchObject({ accepted: false, reason: `candidate failed operator behavior for ${criterion} (generated input)` });
    // A lookup extended to a few extra values still fails: the inputs depend on the candidate's own tree.
    expect(await verdict("{4: 8, -1: -2, 0: 0, 1: 2, 2: 4, 3: 6}.get(x, -2)")).toMatchObject({ accepted: false, reason: `candidate failed operator behavior for ${criterion} (generated input)` });
  });

  it("abstains instead of killing when the reference disagrees with the operator's own cases", async () => {
    const r = await verdict("2*x", { ...DOUBLE, reference: "import sys\nprint(3 * int(sys.argv[1]))\n" });
    expect(r).toMatchObject({ accepted: false, reason: "operator property disagrees with its own cases" });
  });

  it("an observation that cannot run (the reference crashes on generated inputs) is inconclusive, never a kill", async () => {
    const crashing = { ...DOUBLE, reference: "import sys\nx = int(sys.argv[1])\nif x not in (4, -1): raise SystemExit(3)\nprint(2 * x)\n" };
    const r = await verdict("2*x", crashing);
    expect(r).toMatchObject({ accepted: false, reason: "inconclusive behavioral observation" });
    expect(r.reason).not.toMatch(/candidate failed/);
  });
});
