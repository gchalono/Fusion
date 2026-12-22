import { test } from "node:test";
import assert from "node:assert/strict";
import { compareSuite, renderComparison } from "./compare.mjs";

const base = "a".repeat(40);
const suite = {
  version: 1, tasks: [
    { id: "parser", repo: "https://github.com/example/public-parser.git", baseCommit: base,
      verifyCommand: "python3 -m unittest discover -v", task: "Fix parser empty input and preserve valid records",
      criteria: [{ id: "c1", description: "Handles empty input" }, { id: "c2", description: "Preserves valid records" }] },
  ],
};
const make = (tool, overrides = {}) => ({
  taskId: "parser", tool, attempt: 1, repo: suite.tasks[0].repo, baseCommit: base, task: suite.tasks[0].task,
  verifyCommand: suite.tasks[0].verifyCommand,
  evaluator: "independent", evidenceLog: `logs/parser-${tool}.txt`, verified: true,
  criteria: [{ id: "c1", passed: true, exitCode: 0 }, { id: "c2", passed: true, exitCode: 0 }],
  costUsd: 0.25, elapsedSeconds: 35, regressions: 0, humanInterventions: 0, ...overrides,
});

test("identical starting commit and independent criteria yield complete comparison", () => {
  const comparison = compareSuite(suite, ["fusion", "claude-code", "codex"].map((t) => make(t)));
  assert.equal(comparison.complete, true);
  assert.equal(comparison.missing.length, 0);
  assert.deepEqual(comparison.stats.map((s) => s.correct), [1, 1, 1]);
  assert.match(renderComparison(comparison), /Correct \/ expected/);
});
test("incomplete comparison is not silently ranked", () => {
  const r = compareSuite(suite, [make("fusion")]);
  assert.equal(r.complete, false);
  assert.deepEqual(r.missing, ["parser/claude-code", "parser/codex"]);
  assert.equal(r.stats[0].measuredCostUsd, 0.25);
  assert.equal(r.stats[1].measuredCostUsd, null);
  assert.match(renderComparison(r), /do not rank incomplete/);
});
test("rejects changed starting base, verification command, duplicates and missing independent checks", () => {
  assert.throws(() => compareSuite(suite, [make("fusion", { baseCommit: "b".repeat(40) })]), /starting repository/);
  assert.throws(() => compareSuite(suite, [make("fusion", { verifyCommand: "true" })]), /verification command/);
  assert.throws(() => compareSuite(suite, [make("fusion", { task: "different task" })]), /assignment text/);
  assert.throws(() => compareSuite(suite, [make("fusion"), make("fusion")]), /duplicate receipt/);
  assert.throws(() => compareSuite(suite, [make("fusion", { criteria: [{ id: "c1", passed: true, exitCode: 0 }] })]), /missing\/duplicate criteria/);
  assert.throws(() => compareSuite(suite, [make("fusion", { evaluator: "self" })]), /independent evaluator/);
});
test("unknown cost is not free, failed criteria and regressions cannot count as correct", () => {
  const r = compareSuite(suite, [
    make("fusion", { costUsd: null }),
    make("claude-code", { criteria: [{ id: "c1", passed: false, exitCode: 1 }, { id: "c2", passed: true, exitCode: 0 }] }),
    make("codex", { regressions: 1 }),
  ]);
  assert.equal(r.complete, true);
  assert.equal(r.stats[0].measuredCostUsd, null);
  // Correctness and price documentation are independent measurements.
  assert.deepEqual(r.stats.map((x) => x.correct), [1, 0, 0]);
});
test("rejects invalid costs, zero-exit contradictory claims and invalid human touch counts", () => {
  assert.throws(() => compareSuite(suite, [make("fusion", { costUsd: -0.1 })]), /nonnegative/);
  assert.throws(() => compareSuite(suite, [make("fusion", { humanInterventions: 1.2 })]), /integer/);
  assert.throws(() => compareSuite(suite, [make("fusion", { criteria: [{ id: "c1", passed: true, exitCode: 1 }, { id: "c2", passed: true, exitCode: 0 }] })]), /exit=0/);
});
