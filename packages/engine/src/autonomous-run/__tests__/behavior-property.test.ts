/**
 * FNXC:AutonomousRunVerification 2026-12-21-23:41:
 * DIAGNOSIS "behavior weakness": a lookup that matches the operator's listed cases must not be approved.
 * Real sandboxed observations: a correct candidate passes, while unchanged code, wrong arithmetic and the lookup fail; a broken reference or an unrunnable observation abstains and is never counted as a kill.
 *
 * FNXC:AutonomousRunVerification 2026-12-22-01:13:
 * Independent acceptance v2 findings 1 and 2: inputs depend on a post-freeze secret as well as the policy and tree, recorded failures are replayed on later trees, and invalid operator material is reported before any candidate result.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BehaviorFailure, behavioralContract, observeBehavior, propertyInputs, settleBounded, type BehaviorChallenge, type BehaviorProperty } from "../behavior-evidence.js";
import { detectSandbox } from "../sandbox.js";
import type { SourceScope } from "../source-scope.js";
import type { Workspace } from "../workspace.js";

const criterion = "double any integer";
const SECRET = "5".repeat(64);
const challenge = (replay: string[][] = [], secret = SECRET): BehaviorChallenge => ({ secret, replay: { [criterion]: replay } });
const DOUBLE: BehaviorProperty = { reference: "import sys\nprint(2 * int(sys.argv[1]))\n", args: [{ int: [-1000, 1000] }], count: 8 };
const scopeWith = (property: BehaviorProperty | undefined, baseCommit = "0".repeat(40)): SourceScope => ({
  task: "t", baseCommit, baseFiles: ["app.py"], changes: { "app.py": "M" },
  // The candidate changes app.py. Its evaluator must never be edited by the
  // candidate: run a controller-private probe instead of a mutable entry.
  checks: [{ criterion, entry: "app.py", probe: { runtime: "python", source: "import runpy\nrunpy.run_path(\"./app.py\", run_name=\"__main__\")\n" }, cases: [{ argv: ["4"], before: "4\n", expected: "8\n" }, { argv: ["-1"], before: "-1\n", expected: "-2\n" }], ...(property ? { property } : {}) }],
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

  it("derives inputs from the challenge secret, the policy, the candidate tree and the criterion: stable for one binding, different for any other", () => {
    const a = propertyInputs(DOUBLE, "policy", "a".repeat(40), criterion, SECRET);
    expect(a).toHaveLength(8);
    expect(new Set(a.map((v) => v[0])).size).toBe(8);
    expect(a.every(([v]) => Number(v) >= -1000 && Number(v) <= 1000)).toBe(true);
    expect(propertyInputs(DOUBLE, "policy", "a".repeat(40), criterion, SECRET)).toEqual(a);
    expect(propertyInputs(DOUBLE, "policy", "b".repeat(40), criterion, SECRET)).not.toEqual(a);
    expect(propertyInputs(DOUBLE, "other", "a".repeat(40), criterion, SECRET)).not.toEqual(a);
    // Knowing the policy and the tree is not enough: the post-freeze secret alone changes every draw.
    expect(propertyInputs(DOUBLE, "policy", "a".repeat(40), criterion, "6".repeat(64))).not.toEqual(a);
  });

  it("refuses to derive inputs without a well-formed post-freeze secret", () => {
    expect(() => propertyInputs(DOUBLE, "policy", "a".repeat(40), criterion, "")).toThrow(/post-freeze/);
    expect(() => propertyInputs(DOUBLE, "policy", "a".repeat(40), criterion, "policy")).toThrow(/post-freeze/);
  });
});

const host = await detectSandbox();

describe.skipIf(host.kind === "none")(`behavioral observation in the OS sandbox (host: ${host.kind})`, () => {
  const verdict = async (expression: string, property: BehaviorProperty = DOUBLE, given: BehaviorChallenge | null = challenge(), scope?: (baseCommit: string) => SourceScope) => {
    const { ws, write } = fixture();
    const tree = write(expression);
    try {
      const evidence = await observeBehavior(ws, tree, (scope ?? ((b) => scopeWith(property, b)))(ws.baseCommit), "policy", [criterion], () => 10_000, given as unknown as BehaviorChallenge);
      return { accepted: true, evidence };
    } catch (error) {
      return { accepted: false, reason: (error as Error).message, counterexample: error instanceof BehaviorFailure ? error.counterexample : undefined };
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

  it("validates the reference before classifying an incorrect candidate (finding 2)", async () => {
    const r = await verdict("3*x", { ...DOUBLE, reference: "import sys\nprint(3 * int(sys.argv[1]))\n" });
    expect(r).toMatchObject({ accepted: false, reason: "operator property disagrees with its own cases", counterexample: undefined });
  });

  it("validates the base controls before classifying an incorrect candidate (finding 2)", async () => {
    const wrongControl = (baseCommit: string): SourceScope => {
      const scope = scopeWith(DOUBLE, baseCommit);
      scope.checks![0]!.cases[0]!.before = "5\n";
      return scope;
    };
    const r = await verdict("3*x", DOUBLE, challenge(), wrongControl);
    expect(r).toMatchObject({ accepted: false, reason: "operator control did not reproduce on original base", counterexample: undefined });
  });

  it("refuses to observe without a post-freeze challenge", async () => {
    expect(await verdict("2*x", DOUBLE, null)).toMatchObject({ accepted: false, reason: "missing post-freeze behavioral challenge" });
    expect(await verdict("2*x", DOUBLE, { secret: "policy", replay: {} })).toMatchObject({ accepted: false, reason: "missing post-freeze behavioral challenge" });
  });

  /*
  FNXC:AutonomousRunVerification 2026-12-22-09:25:
  PR #45 resume audit: an approving reviewer must never stand in for missing mandatory operator evidence.
  A correct candidate is refused when the operator checks were removed after planning, or when they no longer map to the criteria the review approved; the identical candidate with intact checks is accepted (positive control).
  */
  it("refuses a correct candidate when operator checks are missing or no longer map to the approved criteria, and accepts it with intact checks", async () => {
    const removed = (baseCommit: string): SourceScope => ({ ...scopeWith(DOUBLE, baseCommit), checks: [] });
    const renamed = (baseCommit: string): SourceScope => {
      const scope = scopeWith(DOUBLE, baseCommit);
      scope.checks![0]!.criterion = "double any integer, revised";
      return scope;
    };
    expect(await verdict("2*x", DOUBLE, challenge(), removed)).toMatchObject({ accepted: false, reason: "missing or ambiguous behavioral criteria", counterexample: undefined });
    expect(await verdict("2*x", DOUBLE, challenge(), renamed)).toMatchObject({ accepted: false, reason: "unmapped or changed behavioral criterion", counterexample: undefined });
    expect(await verdict("2*x", DOUBLE, challenge())).toMatchObject({ accepted: true });
  });

  it("binds the evidence to the challenge without disclosing the secret", async () => {
    const r = await verdict("2*x", DOUBLE, challenge([["7"]]));
    expect(r.accepted).toBe(true);
    expect(r.evidence!.challenge).toEqual({ secretDigest: expect.stringMatching(/^[a-f0-9]{64}$/), replayed: 1 });
    expect(JSON.stringify(r.evidence)).not.toContain(SECRET);
    expect(r.evidence!.observations.filter((o) => o.procedure === "property:app.py")).toHaveLength(9);
  });

  /*
   * The demonstrated grinding attack: a partial implementation correct on most of the domain, resubmitted as trees that differ only in an inert term.
   * Once one draw exposes an input it handles wrongly, that input is replayed on every later tree, so no amount of resampling passes it.
   */
  it("replays a recorded counterexample on a later tree that differs only inertly, whatever the fresh draw", async () => {
    // Correct on both listed cases (4 and -1) and on x >= -1; wrong below.
    const partial = "2*x if x >= -1 else 0";
    const first = await verdict(partial, DOUBLE, challenge([], "1".repeat(64)));
    let counterexample = first.counterexample;
    // Fresh draws on 8 inputs from [-1000, 1000] almost surely include a negative; find one deterministically if not.
    for (let s = 2; !counterexample && s < 10; s++) counterexample = (await verdict(partial, DOUBLE, challenge([], String(s).repeat(64)))).counterexample;
    expect(counterexample).toMatchObject({ criterion, argv: [expect.stringMatching(/^-\d+$/)] });
    for (const secret of ["a".repeat(64), "b".repeat(64), "c".repeat(64)]) {
      const later = await verdict(`(${partial}) + 0 * ${secret.charCodeAt(0)}`, DOUBLE, challenge([counterexample!.argv], secret));
      expect(later).toMatchObject({ accepted: false, reason: `candidate failed operator behavior for ${criterion} (generated input)`, counterexample: { argv: counterexample!.argv } });
    }
    // A replayed input outside the property's domain is dropped, never observed.
    const correct = await verdict("2*x", DOUBLE, challenge([["5000"], ["x"]]));
    expect(correct).toMatchObject({ accepted: true, evidence: { challenge: { replayed: 0 } } });
  });

  it("an observation that cannot run (the reference crashes on generated inputs) is inconclusive, never a kill", async () => {
    const crashing = { ...DOUBLE, reference: "import sys\nx = int(sys.argv[1])\nif x not in (4, -1): raise SystemExit(3)\nprint(2 * x)\n" };
    const r = await verdict("2*x", crashing);
    expect(r).toMatchObject({ accepted: false, reason: "inconclusive behavioral observation" });
    expect(r.reason).not.toMatch(/candidate failed/);
  });
});
