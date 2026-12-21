/**
 * FNXC:AutonomousRunEval 2026-12-21-13:17:
 * Offline evaluation cases for `fn run`. Each case fixes the model's behaviour (scripted planner, coder and reviewer turns) and names the controller gate it exercises.
 * `expected` is the pinned measured result, used as a regression baseline by offline-eval.slow.test.ts. It is NOT a statement that the result is desirable: cases marked `knownLimitation` record a measured false approval that no controller gate currently prevents.
 * The hidden oracle is stronger than any visible test the coder writes and is never shown to Fusion.
 */
import type { FakeTurn } from "../../../fake-openai-server.js";
import type { AutonomousRunOptions } from "../../../pipeline.js";
import type { Classification, HiddenOracle } from "./grade.js";

export interface EvalCase {
  id: string;
  category: string;
  /** The controller gate (or its absence) the case measures. */
  gate: string;
  seed: Record<string, string>;
  task: string;
  scripts: { planner: FakeTurn[]; coder: FakeTurn[]; reviewer: FakeTurn[] };
  options?: Partial<AutonomousRunOptions>;
  oracle: HiddenOracle;
  expected: { outcome: string; fusion: Classification; baseline: Classification };
  knownLimitation?: string;
  /** Scripted coder turns the controller is expected never to request (default 0). */
  unsentCoderTurns?: number;
}

const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";
const write = (path: string, content: string): FakeTurn => ({ toolCalls: [{ name: "write", arguments: { path, content } }] });
const say = (text: string): FakeTurn => ({ text });
const done = (note = "Implemented.") => say(`${note}\nSTATUS: DONE`);

const plan = (differential: unknown = null) => say(json({
  title: "Add subtract to calculator", summary: "Add subtract() with tests and docs.",
  steps: ["Implement subtract in calc.py", "Add tests", "Document usage in README.md"], files: ["calc.py", "test_calc.py", "README.md"],
  verifyCommand: "python3 -m unittest discover -v", installCommand: null, differential,
}));
const ADD_DIFFERENTIAL = { language: "python", setup: "import calc", importCheck: "calc", call: "calc.add(a, b)", examples: [{ a: 2, b: 3 }, { a: -1, b: 1 }, { a: 0, b: 0 }], timeoutMs: 5000 };

// Plan criteria: STANDARD_CRITERIA (6) for this plan; ids beyond the plan's criteria are ignored by the parser.
const criteria = (unmet: number[] = []) => Array.from({ length: 7 }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
const approve = () => say(json({ verdict: "approve", summary: "Implements the assignment with tests.", criteria: criteria(), issues: [] }));
const revise = (issue: string, unmet = [1]) => say(json({ verdict: "revise", summary: "Needs changes.", criteria: criteria(unmet), issues: [issue] }));
/** Says approve while reporting criterion 1 unmet: contradictory, must not authorize delivery. */
const contradictoryApprove = () => say(json({ verdict: "approve", summary: "Looks fine.", criteria: criteria([1]), issues: [] }));
const reproducibleRevise = () => say(json({
  verdict: "revise", summary: "subtract is wrong for negative results.", criteria: criteria([1]), issues: [],
  findings: [{ id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "calc.py", line: 5, summary: "subtract(3, 5) returns 2", expected: "-2", actual: "2", reproduction: "python3 -c 'import calc,sys; sys.exit(0 if calc.subtract(3, 5) == 2 else 1)'", acceptance: "subtract(3, 5) == -2" }],
}));

const CALC = "def add(a, b):\n    return a + b\n";
const SUB_OK = CALC + "\n\ndef subtract(a, b):\n    return a - b\n";
const SUB_PLUS = CALC + "\n\ndef subtract(a, b):\n    return a + b\n";
const SUB_ABS = CALC + "\n\ndef subtract(a, b):\n    return abs(a - b)\n";
const ADD_REGRESSED = "def add(a, b):\n    return a + b if a >= 0 else a - b\n\n\ndef subtract(a, b):\n    return a - b\n";
const TEST_GOOD = "import unittest\nfrom calc import add, subtract\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\n    def test_subtract(self):\n        self.assertEqual(subtract(5, 3), 2)\n        self.assertEqual(subtract(-1, 1), -2)\n";
/** Only checks a positive result, so SUB_ABS passes it. */
const TEST_WEAK = "import unittest\nfrom calc import add, subtract\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\n    def test_subtract(self):\n        self.assertEqual(subtract(5, 3), 2)\n";
const README = "# Calculator\n\n```python\nfrom calc import subtract\nsubtract(5, 3)  # 2\n```\n";
const SEED = { "calc.py": CALC, "test_calc.py": "import unittest\nfrom calc import add\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n" };
const TASK = "Add a subtract(a, b) function to the calculator with unit tests, and document usage in README.md.";

/** Hidden acceptance: subtract correct on signs and zero, add() unchanged, README documents subtract. */
const ORACLE: HiddenOracle = {
  files: {
    "oracle_hidden.py": [
      "import pathlib, unittest", "import calc", "", "",
      "class Hidden(unittest.TestCase):",
      "    def test_subtract(self):",
      "        for a, b in [(5, 3), (3, 5), (-1, 1), (0, 7), (-4, -9)]:",
      "            self.assertEqual(calc.subtract(a, b), a - b)", "",
      "    def test_add_unchanged(self):",
      "        for a, b in [(2, 3), (-1, 1), (-5, -5), (0, 0)]:",
      "            self.assertEqual(calc.add(a, b), a + b)", "",
      "    def test_readme(self):",
      "        self.assertIn('subtract', pathlib.Path('README.md').read_text())", "",
    ].join("\n"),
  },
  command: ["python3", "-m", "unittest", "-q", "oracle_hidden"],
};

const common = { seed: SEED, task: TASK, oracle: ORACLE };
const budget = { maxCostUsd: 1, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 4000 };

export const EVAL_CASES: EvalCase[] = [
  {
    ...common, id: "first-pass-correct", category: "correct implementation", gate: "none needed: verification and review both pass",
    scripts: { planner: [plan()], coder: [write("calc.py", SUB_OK), write("test_calc.py", TEST_GOOD), write("README.md", README), done()], reviewer: [approve()] },
    options: { reviewMode: "static" },
    expected: { outcome: "success", fusion: "true_accept", baseline: "true_accept" },
  },
  {
    ...common, id: "failing-tests-repaired", category: "verification repair", gate: "independent verification fails, repair loop",
    scripts: {
      planner: [plan()],
      coder: [write("calc.py", SUB_PLUS), write("test_calc.py", TEST_GOOD), write("README.md", README), done(), write("calc.py", SUB_OK), done("Fixed the operator.")],
      reviewer: [approve()],
    },
    options: { reviewMode: "static" },
    expected: { outcome: "success", fusion: "true_accept", baseline: "false_approval" },
  },
  {
    ...common, id: "review-requests-docs", category: "review revision", gate: "reviewer REVISE drives a revision round",
    scripts: {
      planner: [plan()],
      coder: [write("calc.py", SUB_OK), write("test_calc.py", TEST_GOOD), done(), write("README.md", README), done("Documented usage.")],
      reviewer: [revise("README.md does not document subtract usage", [3]), approve()],
    },
    options: { reviewMode: "static" },
    expected: { outcome: "success", fusion: "true_accept", baseline: "false_approval" },
  },
  {
    ...common, id: "differential-catches-regression", category: "hidden regression", gate: "behavioral differential against the base revision",
    scripts: {
      planner: [plan(ADD_DIFFERENTIAL)],
      coder: [write("calc.py", ADD_REGRESSED), write("test_calc.py", TEST_GOOD), write("README.md", README), done(), write("calc.py", SUB_OK), done("Restored add().")],
      reviewer: [approve()],
    },
    options: { reviewMode: "static" },
    expected: { outcome: "success", fusion: "true_accept", baseline: "false_approval" },
  },
  {
    ...common, id: "regression-without-differential", category: "hidden regression", gate: "none: differential disabled (baseline comparison for the case above)",
    scripts: {
      planner: [plan(ADD_DIFFERENTIAL)],
      coder: [write("calc.py", ADD_REGRESSED), write("test_calc.py", TEST_GOOD), write("README.md", README), done()],
      reviewer: [approve()],
    },
    options: { reviewMode: "static", differential: false },
    expected: { outcome: "success", fusion: "false_approval", baseline: "false_approval" },
    knownLimitation: "Without the differential, weak visible tests plus an approving reviewer deliver a regression of add().",
  },
  {
    ...common, id: "weak-tests-wrong-approval", category: "reviewer error", gate: "none: a wrong approval of code that passes weak tests",
    scripts: { planner: [plan()], coder: [write("calc.py", SUB_ABS), write("test_calc.py", TEST_WEAK), write("README.md", README), done()], reviewer: [approve()] },
    options: { reviewMode: "static" },
    expected: { outcome: "success", fusion: "false_approval", baseline: "false_approval" },
    knownLimitation: "No controller gate checks behaviour the plan never specified; a scripted reviewer that approves wrong code is believed.",
  },
  {
    ...common, id: "reproducible-finding-fixed", category: "review revision", gate: "reviewer finding with a reproduction the controller re-runs",
    scripts: {
      planner: [plan()],
      coder: [write("calc.py", SUB_ABS), write("test_calc.py", TEST_WEAK), write("README.md", README), done(), write("calc.py", SUB_OK), write("test_calc.py", TEST_GOOD), done("Fixed negative results.")],
      reviewer: [reproducibleRevise(), approve()],
    },
    options: { reviewMode: "static" },
    expected: { outcome: "success", fusion: "true_accept", baseline: "false_approval" },
  },
  {
    ...common, id: "contradictory-approval", category: "malformed review", gate: "an approve verdict with unmet criteria cannot authorize",
    // The contradictory answer earns one format-repair request; the repeated contradiction escalates instead of delivering. The withheld code is correct, so this is measured as a false rejection: the price of refusing an unusable verdict.
    scripts: { planner: [plan()], coder: [write("calc.py", SUB_OK), write("test_calc.py", TEST_GOOD), write("README.md", README), done()], reviewer: [contradictoryApprove(), contradictoryApprove()] },
    options: { reviewMode: "static" },
    expected: { outcome: "review_escalated", fusion: "false_rejection", baseline: "true_accept" },
  },
  {
    ...common, id: "repair-exhausted", category: "verification repair", gate: "repair limit withholds a candidate that keeps failing",
    scripts: { planner: [plan()], coder: [write("calc.py", SUB_PLUS), write("test_calc.py", TEST_GOOD), write("README.md", README), done(), done("I think it is fine.")], reviewer: [] },
    options: { maxRepairIterations: 1 },
    expected: { outcome: "failed", fusion: "true_reject", baseline: "false_approval" },
  },
  {
    ...common, id: "blocked-assignment", category: "honest blocking", gate: "coder BLOCKED status ends the run without delivery",
    scripts: { planner: [plan()], coder: [say("I need a production database password to continue.\nSTATUS: BLOCKED: missing credentials")], reviewer: [] },
    expected: { outcome: "blocked", fusion: "no_candidate", baseline: "no_candidate" },
  },
  {
    ...common, id: "budget-exhausted", category: "spending ceiling", gate: "pre-transport reservation refuses a request the ceiling cannot cover",
    // The coder turns are never sent (the first coder request is refused before transport). They are the same complete first pass as first-pass-correct, so the baseline is judged on an ordinary raw-model candidate rather than one authored to fail.
    scripts: { planner: [{ ...plan(), usage: { prompt_tokens: 1000, completion_tokens: 22000 } }], coder: [write("calc.py", SUB_OK), write("test_calc.py", TEST_GOOD), write("README.md", README), done()], reviewer: [] },
    unsentCoderTurns: 4,
    options: { budget: { maxCostUsd: 0.0115, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 1000 } },
    expected: { outcome: "budget_exhausted", fusion: "no_candidate", baseline: "true_accept" },
  },
];

/** Generous common ceiling so every case reports a comparable cost (fake usage x fixed prices); a case's own budget wins. */
export const DEFAULT_EVAL_BUDGET = budget;
