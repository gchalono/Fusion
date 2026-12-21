/**
 * FNXC:AutonomousRunEval 2026-12-21-13:17:
 * The offline evaluation grader decides what counts as a false approval, so it is tested on its own: classification, baseline replay and the hidden-oracle run.
 */
import { describe, expect, it } from "vitest";
import { EVAL_CASES } from "./fixtures/offline-eval/cases.js";
import { baselineTree, classify, runOracle } from "./fixtures/offline-eval/grade.js";

const oracle = { files: { "check.py": "import sys, value\nsys.exit(0 if value.V == 42 else 1)\n" }, command: ["python3", "check.py"] };

describe("offline eval grader", () => {
  it("classifies delivered and withheld candidates by the hidden oracle", () => {
    expect(classify(true, true, null)).toBe("true_accept");
    expect(classify(true, false, null)).toBe("false_approval");
    expect(classify(false, null, true)).toBe("false_rejection");
    expect(classify(false, null, false)).toBe("true_reject");
    expect(classify(false, null, null)).toBe("no_candidate");
  });

  it("replays the coder's writes and edits up to its first DONE, ignoring later turns", () => {
    const tree = baselineTree({ "value.py": "V = 1\n", "keep.txt": "k" }, [
      { toolCalls: [{ name: "write", arguments: { path: "value.py", content: "V = 4\n" } }] },
      { toolCalls: [{ name: "edit", arguments: { path: "value.py", edits: [{ oldText: "V = 4", newText: "V = 41" }] } }] },
      { text: "STATUS: DONE" },
      { toolCalls: [{ name: "write", arguments: { path: "value.py", content: "V = 42\n" } }] },
    ]);
    expect(tree).toEqual({ "value.py": "V = 41\n", "keep.txt": "k" });
    expect(baselineTree(null, [{ text: "STATUS: BLOCKED: no" }])).toBeNull();
  });

  it("runs the oracle on a private copy and reports pass and fail", () => {
    expect(runOracle(oracle, { files: { "value.py": "V = 42\n" } }).passed).toBe(true);
    expect(runOracle(oracle, { files: { "value.py": "V = 41\n" } }).passed).toBe(false);
  });

  it("keeps every case's oracle stronger than the visible tests: it rejects the weak-test candidate the coder's own tests accept", () => {
    const weak = EVAL_CASES.find((c) => c.id === "weak-tests-wrong-approval")!;
    const tree = baselineTree(weak.seed, weak.scripts.coder)!;
    const visible = runOracle({ files: {}, command: ["python3", "-m", "unittest", "-q", "test_calc"] }, { files: tree });
    expect(visible.passed).toBe(true);
    expect(runOracle(weak.oracle, { files: tree }).passed).toBe(false);
  });

  it("gives every case a unique id, a gate and a pinned expectation; known limitations are exactly the expected Fusion false approvals", () => {
    expect(new Set(EVAL_CASES.map((c) => c.id)).size).toBe(EVAL_CASES.length);
    for (const c of EVAL_CASES) {
      expect(c.gate.length).toBeGreaterThan(0);
      expect(Boolean(c.knownLimitation)).toBe(c.expected.fusion === "false_approval");
    }
  });
});
