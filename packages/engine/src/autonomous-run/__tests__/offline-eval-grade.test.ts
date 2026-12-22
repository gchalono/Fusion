/**
 * FNXC:AutonomousRunEval 2026-12-21-13:17:
 * The offline evaluation grader decides what counts as a false approval, so it is tested on its own: classification, baseline replay and the hidden-oracle run.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EVAL_CASES } from "./fixtures/offline-eval/cases.js";
import { baselineTree, classify, runOracle, workspaceChanged } from "./fixtures/offline-eval/grade.js";
import { worker, writeFile } from "./fixtures/scenario-kit.js";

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
    // Controller sessions write through the worker: the scenario kit's heredoc is replayed exactly; other commands change nothing.
    expect(baselineTree({ "value.py": "V = 1\n" }, [writeFile("value.py", "V = 7\n"), worker("echo V = 9 > value.py"), { text: "STATUS: DONE" }])).toEqual({ "value.py": "V = 7\n" });
  });

  it("runs the oracle on a private copy and reports pass and fail", () => {
    expect(runOracle(oracle, { files: { "value.py": "V = 42\n" } }).passed).toBe(true);
    expect(runOracle(oracle, { files: { "value.py": "V = 41\n" } }).passed).toBe(false);
  });

  it("counts a withheld workspace as a candidate only when it differs from the base", () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-eval-ws-"));
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
    git("init", "-q");
    writeFileSync(join(dir, "calc.py"), "x = 1\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    const base = git("rev-parse", "HEAD");
    expect(workspaceChanged(dir, base)).toBe(false);
    mkdirSync(join(dir, "__pycache__"));
    writeFileSync(join(dir, "__pycache__", "calc.cpython-312.pyc"), "");
    expect(workspaceChanged(dir, base)).toBe(false);
    writeFileSync(join(dir, "new.py"), "y = 2\n");
    expect(workspaceChanged(dir, base)).toBe(true);
    rmSync(join(dir, "new.py"));
    writeFileSync(join(dir, "calc.py"), "x = 2\n");
    expect(workspaceChanged(dir, base)).toBe(true);
    expect(workspaceChanged(join(dir, "missing"), base)).toBe(false);
  });

  it("gives every case an oracle the untouched seed fails, so passing it requires the task's change", () => {
    for (const c of EVAL_CASES) expect(runOracle(c.oracle, { files: c.seed }).passed, c.id).toBe(false);
  });

  it("replays edits like the edit tool: a unique match is replaced literally, a missing or ambiguous one changes nothing", () => {
    const edit = (oldText: string, newText: string) => ({ toolCalls: [{ name: "edit", arguments: { path: "a.py", edits: [{ oldText, newText }] } }] });
    const done = { text: "STATUS: DONE" };
    expect(baselineTree({ "a.py": "x = 1\n" }, [edit("1", "$&$&"), done])).toEqual({ "a.py": "x = $&$&\n" });
    expect(baselineTree({ "a.py": "x = 1; y = 1\n" }, [edit("1", "2"), done])).toEqual({ "a.py": "x = 1; y = 1\n" });
    expect(baselineTree({ "a.py": "x = 1\n" }, [edit("9", "2"), done])).toEqual({ "a.py": "x = 1\n" });
  });

  it("keeps the oracle stronger than the visible tests: it rejects the weak-test candidate the coder's own tests accept", () => {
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
