/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Offline end-to-end scenario driver for `fn run`, executed in a child process with an isolated HOME (the Fusion provider registry reads ~/.fusion/settings.json, and worker threads cannot redirect homedir()).
 * Everything is real except the model: real Pi agent sessions and tool loop, real file writes, real `python3 -m unittest` verification, real git clone/commit/push to a local bare "remote".
 * The model is a scripted OpenAI-compatible server routed per role by system prompt.
 * Usage: tsx e2e-driver.ts <scenario> <scratchDir>; prints one line `E2E_RESULT <json>`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeOpenAIServer, type FakeRequest, type FakeTurn } from "../../fake-openai-server.js";
import { runAutonomousTask, type AutonomousRunOptions } from "../../pipeline.js";

type Role = "planner" | "coder" | "reviewer";
const [scenario, scratch] = process.argv.slice(2) as [string, string];

function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "seed", GIT_AUTHOR_EMAIL: "seed@example.com", GIT_COMMITTER_NAME: "seed", GIT_COMMITTER_EMAIL: "seed@example.com" } }).trim();
}

function makeRemote(seed: Record<string, string> | null): string {
  const remote = join(scratch, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  if (seed) {
    const work = join(scratch, "seed");
    mkdirSync(work, { recursive: true });
    sh(work, "init", "-q", "-b", "main");
    for (const [file, content] of Object.entries(seed)) writeFileSync(join(work, file), content);
    sh(work, "add", "-A");
    sh(work, "commit", "-q", "-m", "seed");
    sh(work, "push", "-q", remote, "main");
  }
  return remote;
}

function roleOf(request: FakeRequest): Role {
  const system = JSON.stringify(request.messages.find((m) => m.role === "system" || m.role === "developer") ?? "");
  if (system.includes("planning agent")) return "planner";
  if (system.includes("review agent")) return "reviewer";
  return "coder";
}

const plan = (verifyCommand: string | null, differential: unknown = null) => ({
  text: "```json\n" + JSON.stringify({ title: "Add subtract to calculator", summary: "Add subtract() with tests and docs.", steps: ["Implement subtract in calc.py", "Add tests", "Document usage in README.md"], files: ["calc.py", "test_calc.py", "README.md"], verifyCommand, installCommand: null, differential }) + "\n```",
});
// Planner-authored behavioral differential: add() must keep its original results.
const ADD_DIFFERENTIAL = { language: "python", setup: "import calc", importCheck: "calc", call: "calc.add(a, b)", examples: [{ a: 2, b: 3 }, { a: -1, b: 1 }, { a: 0, b: 0 }], timeoutMs: 5000 };
// Installs a dependency module into the active (run) venv's site-packages, standing in for pip install -r requirements.txt.
const INSTALL_CALCDEP = "python3 -c \"import os, sysconfig; open(os.path.join(sysconfig.get_paths()['purelib'], 'calcdep.py'), 'w').write('OFFSET = 0\\n')\"";
// Passes the unit tests (add(2, 3) == 5) but changes add() for negative inputs.
const CALC_REGRESSED = "def add(a, b):\n    return a + b if a >= 0 else a - b\n\n\ndef subtract(a, b):\n    return a - b\n";
const write = (path: string, content: string): FakeTurn => ({ toolCalls: [{ name: "write", arguments: { path, content } }] });
const bash = (command: string): FakeTurn => ({ toolCalls: [{ name: "bash", arguments: { command } }] });
const say = (text: string): FakeTurn => ({ text });
// Approvals report every acceptance criterion as met (ids beyond the plan's criteria are ignored by the parser).
const verdict = (v: "approve" | "revise", issues: string[] = []): FakeTurn => ({ text: "```json\n" + JSON.stringify({ verdict: v, summary: v === "approve" ? "Implements the assignment with tests." : "Missing documentation.", criteria: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, met: v === "approve", evidence: "checked" })), issues }) + "\n```" });

const CALC = "def add(a, b):\n    return a + b\n";
const CALC_BUGGY = CALC + "\n\ndef subtract(a, b):\n    return a + b\n";
const CALC_FIXED = CALC + "\n\ndef subtract(a, b):\n    return a - b\n";
const TEST = "import unittest\nfrom calc import add, subtract\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\n    def test_subtract(self):\n        self.assertEqual(subtract(5, 3), 2)\n        self.assertEqual(subtract(-1, 1), -2)\n\n\nif __name__ == '__main__':\n    unittest.main()\n";
const SEED = { "calc.py": CALC, "test_calc.py": "import unittest\nfrom calc import add\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n" };
const TASK = "Add a subtract(a, b) function to the calculator with unit tests, and document usage in README.md.";

interface Scenario {
  seed: Record<string, string> | null;
  task: string;
  scripts: Record<Role, FakeTurn[]>;
  options?: Partial<AutonomousRunOptions>;
}

const scenarios: Record<string, Scenario> = {
  // Truncation continuation, failing verification -> repair, reviewer REVISE -> fix -> APPROVE, push.
  happy: {
    seed: SEED,
    task: TASK,
    scripts: {
      // The verify command prints the interpreter prefix so the test can prove verification ran inside the per-run venv.
      planner: [bash("ls && cat calc.py"), plan("python3 -c \"import sys; print('PREFIX=' + sys.prefix)\" && python3 -m unittest discover -v")],
      coder: [
        write("calc.py", CALC_BUGGY),
        write("test_calc.py", TEST),
        { text: "I implemented subtract and added te", truncated: true },
        say("sts. STATUS: DONE"),
        // repair turn after independent verification fails
        bash("python3 -m unittest discover 2>&1 | tail -5"),
        { toolCalls: [{ name: "edit", arguments: { path: "calc.py", edits: [{ oldText: "def subtract(a, b):\n    return a + b", newText: "def subtract(a, b):\n    return a - b" }] } }] },
        say("Fixed the operator.\nSTATUS: DONE"),
        // revision turn after reviewer feedback
        write("README.md", "# Calculator\n\n```python\nfrom calc import add, subtract\nsubtract(5, 3)  # 2\n```\n"),
        say("Documented usage.\nSTATUS: DONE"),
      ],
      // The probing reviewer runs the code and writes a marker in its disposable copy; neither may reach the workspace or the pushed branch.
      reviewer: [bash("echo probe > PROBE_MARKER && python3 -c 'import calc; print(calc.subtract(5, 3))'"), verdict("revise", ["README.md does not document subtract usage"]), verdict("approve")],
    },
    // Generous guard: proves every request passes through the pre-transport hook and is settled.
    options: { push: true, budget: { maxCostUsd: 1, pricing: { inputPer1M: 0.1, outputPer1M: 0.5, cachedInputPer1M: 0.01 }, maxOutputTokensPerCall: 4000 } },
  },
  // Empty remote (fresh GitHub repo); coder forgets the status line once (premature-stop nudge).
  "empty-remote": {
    seed: null,
    task: "Create a tiny Python module greet.py with greet(name) returning 'Hello, <name>!' and unit tests.",
    scripts: {
      planner: [plan(null)],
      coder: [
        write("greet.py", "def greet(name):\n    return f'Hello, {name}!'\n"),
        write("test_greet.py", "import unittest\nfrom greet import greet\n\n\nclass T(unittest.TestCase):\n    def test_greet(self):\n        self.assertEqual(greet('Ada'), 'Hello, Ada!')\n"),
        say("Created the module and tests."),
        bash("python3 -m unittest -q"),
        say("All tests pass.\nSTATUS: DONE"),
      ],
      reviewer: [verdict("approve")],
    },
    options: { push: true },
  },
  blocked: {
    seed: SEED,
    task: TASK,
    scripts: { planner: [plan("python3 -m unittest discover -v")], coder: [say("I need a production database password to continue.\nSTATUS: BLOCKED: missing credentials")], reviewer: [] },
  },
  // Spending guard: the planner's (scripted) usage leaves less than one worst-case coder reservation, so the coder request must be refused before transport.
  budget: {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [{ ...plan("python3 -m unittest discover -v"), usage: { prompt_tokens: 1000, completion_tokens: 22000 } }],
      coder: [write("calc.py", CALC_FIXED), say("STATUS: DONE")],
      reviewer: [],
    },
    options: { budget: { maxCostUsd: 0.0115, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 1000 }, push: true },
  },
  // Stalled review (1 -> 1 finding at the round limit) earns one redesign round; coder and probing reviewer both read the unmodified base checkout.
  stall: {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        write("calc.py", CALC_FIXED),
        write("test_calc.py", TEST),
        say("STATUS: DONE"),
        // round-1 revision: a non-fix, so round 2 repeats the finding (stall)
        say("Checked it.\nSTATUS: DONE"),
        // redesign revision: differential check against the base checkout, then the real fix
        bash("diff ../base/calc.py calc.py || true"),
        write("README.md", "# Calculator\n\n```python\nfrom calc import subtract\nsubtract(5, 3)  # 2\n```\n"),
        say("Redesigned.\nSTATUS: DONE"),
      ],
      reviewer: [
        bash("grep -c subtract ../base/calc.py || echo BASE_HAS_NO_$((1))SUBTRACT"),
        verdict("revise", ["README.md does not document subtract usage"]),
        verdict("revise", ["README.md still lacks subtract usage"]),
        verdict("approve"),
      ],
    },
    options: { maxReviewRounds: 2, push: true },
  },
  // Tests pass but add() regressed: the controller's differential check catches it and the counterexample drives a repair.
  differential: {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [
        write("calc.py", CALC_REGRESSED),
        write("test_calc.py", TEST),
        write("README.md", "# Calculator\n\nsubtract(5, 3) == 2\n"),
        say("STATUS: DONE"),
        // repair turn driven by the differential counterexample
        write("calc.py", CALC_FIXED),
        say("Restored add().\nSTATUS: DONE"),
      ],
      reviewer: [verdict("approve")],
    },
    options: { push: true, reviewMode: "static" },
  },
  // Planner spec with a typo always raises (vacuous): one correction turn, the planner withdraws it, checking is disabled visibly.
  "differential-vacuous": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", { ...ADD_DIFFERENTIAL, call: "calc.addd(a, b)" }), say("```json\nnull\n```")],
      coder: [write("calc.py", CALC_FIXED), write("test_calc.py", TEST), write("README.md", "subtract(5, 3) == 2\n"), say("STATUS: DONE")],
      reviewer: [verdict("approve")],
    },
    options: { reviewMode: "static" },
  },
  // An operator spec that cannot run is a run failure, never silently dropped.
  "differential-operator-invalid": {
    seed: SEED,
    task: TASK,
    scripts: { planner: [plan("python3 -m unittest discover -v")], coder: [], reviewer: [] },
    options: { differentialSpec: { ...ADD_DIFFERENTIAL, setup: "import calc_missing", importCheck: "calc_missing" }, push: true },
  },
  // --no-differential: the planner's spec is ignored, so the regression the tests miss gets through (baseline behavior).
  "differential-off": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [write("calc.py", CALC_REGRESSED), write("test_calc.py", TEST), say("STATUS: DONE")],
      reviewer: [verdict("approve")],
    },
    options: { differential: false, reviewMode: "static" },
  },
  // The coder edits the controller's private base checkout: the comparison refuses to run.
  "differential-tamper": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [write("calc.py", CALC_REGRESSED), write("test_calc.py", TEST), bash("mkdir -p ../differential/base/__pycache__ && echo planted > ../differential/base/__pycache__/calc.cpython-313.pyc"), say("STATUS: DONE")],
      reviewer: [],
    },
    options: { reviewMode: "static" },
  },
  // The coder never fixes the regression: the run fails once repairs are exhausted, without pushing.
  "differential-exhausted": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [write("calc.py", CALC_REGRESSED), write("test_calc.py", TEST), say("STATUS: DONE"), say("It is fine.\nSTATUS: DONE")],
      reviewer: [],
    },
    options: { maxRepairIterations: 1, push: true, reviewMode: "static" },
  },
  // The project imports a dependency that only the install command provides (into the run venv): the self-check must run after installing.
  "differential-deps": {
    seed: { "calc.py": "import calcdep\n\n\ndef add(a, b):\n    return a + b + calcdep.OFFSET\n", "test_calc.py": SEED["test_calc.py"] },
    task: TASK,
    scripts: {
      planner: [{ text: "```json\n" + JSON.stringify({ title: "Add subtract", summary: "s", steps: ["x"], files: ["calc.py"], verifyCommand: "python3 -m unittest discover -v", installCommand: INSTALL_CALCDEP, differential: ADD_DIFFERENTIAL }) + "\n```" }],
      coder: [write("calc.py", "import calcdep\n\n\ndef add(a, b):\n    return a + b + calcdep.OFFSET\n\n\ndef subtract(a, b):\n    return a - b\n"), say("STATUS: DONE")],
      reviewer: [verdict("approve")],
    },
    options: { reviewMode: "static" },
  },
  "repair-exhausted": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [write("calc.py", CALC_BUGGY), write("test_calc.py", TEST), say("STATUS: DONE"), say("I think it is fine.\nSTATUS: DONE")],
      reviewer: [],
    },
    options: { maxRepairIterations: 1, push: true },
  },
};

const selected = scenarios[scenario];
if (!selected) throw new Error(`unknown scenario ${scenario}`);
const remote = makeRemote(selected.seed);
const queues: Record<Role, FakeTurn[]> = { planner: [...selected.scripts.planner], coder: [...selected.scripts.coder], reviewer: [...selected.scripts.reviewer] };
const seen: Role[] = [];
const server = await startFakeOpenAIServer((request) => {
  const role = roleOf(request);
  seen.push(role);
  return queues[role].shift();
});
mkdirSync(join(process.env.HOME!, ".fusion"), { recursive: true });
writeFileSync(join(process.env.HOME!, ".fusion", "settings.json"), JSON.stringify({
  customProviders: [{ id: "fake", name: "fake", apiType: "openai-compatible", baseUrl: server.baseUrl, apiKey: "offline", models: [{ id: "scripted", name: "scripted", contextWindow: 64000, maxTokens: 4096 }] }],
}));

const events: string[] = [];
const { state, reportPath } = await runAutonomousTask({
  repo: remote,
  task: selected.task,
  runsRoot: join(scratch, "runs"),
  models: { planner: { provider: "fake", modelId: "scripted" }, coder: { provider: "fake", modelId: "scripted" }, reviewer: { provider: "fake", modelId: "scripted" } },
  plannerTurnTimeoutMs: 60_000,
  coderTurnTimeoutMs: 60_000,
  onEvent: (event) => events.push(`${event.type}:${event.message}`),
  ...selected.options,
});
await server.close();

const remoteBranches = sh(remote, "branch", "--format=%(refname:short)").split("\n").filter(Boolean);
const ws = state.workspace?.dir;
const read = (file: string) => (ws && existsSync(join(ws, file)) ? readFileSync(join(ws, file), "utf8") : null);
const result = {
  state,
  events,
  report: readFileSync(reportPath, "utf8"),
  remoteBranches,
  remoteBranchFiles: state.pushed && state.workspace ? sh(remote, "ls-tree", "--name-only", state.workspace.branch).split("\n") : [],
  workspaceStatus: ws ? sh(ws, "status", "--porcelain") : null,
  files: { "calc.py": read("calc.py"), "README.md": read("README.md"), "greet.py": read("greet.py") },
  candidatePatchExists: existsSync(join(state.runDir, "candidate.patch")),
  leftover: { planner: queues.planner.length, coder: queues.coder.length, reviewer: queues.reviewer.length },
  roleSequence: seen,
  requestCount: server.requests.length,
  // Per reviewer request: did it carry the earlier round's finding (review-convergence contract)?
  pythonEnv: state.pythonEnv ?? null,
  verifyLog: existsSync(join(state.runDir, "verify-1.log")) ? readFileSync(join(state.runDir, "verify-1.log"), "utf8") : "",
  virtualEnvAfterRun: process.env.VIRTUAL_ENV ?? null,
  reviewerProbeOutput: events.filter((e: string) => e.startsWith("agent-tool:") && e.includes("PROBE_MARKER")).length,
  reviewerSawCriteria: server.requests.filter((r) => roleOf(r) === "reviewer").map((r) => JSON.stringify(r.messages).includes("Acceptance criteria:")),
  reviewerSawPriorFinding: server.requests.filter((r) => roleOf(r) === "reviewer").map((r) => JSON.stringify(r.messages).includes("README.md does not document subtract usage")),
  coderSawRedesign: server.requests.filter((r) => roleOf(r) === "coder").map((r) => JSON.stringify(r.messages).includes("NOT converging")),
  coderSawBaseDiff: server.requests.filter((r) => roleOf(r) === "coder").some((r) => JSON.stringify(r.messages).includes("> def subtract")),
  reviewerSawBase: server.requests.filter((r) => roleOf(r) === "reviewer").some((r) => JSON.stringify(r.messages).includes("BASE_HAS_NO_1SUBTRACT")),
  reviewerToldOfBase: server.requests.filter((r) => roleOf(r) === "reviewer").map((r) => JSON.stringify(r.messages).includes("UNMODIFIED checkout of the base revision")),
  coderSawCounterexample: server.requests.filter((r) => roleOf(r) === "coder").some((r) => JSON.stringify(r.messages).includes("candidate: returns -2")),
  coderSawPrivateBase: server.requests.filter((r) => roleOf(r) === "coder").some((r) => JSON.stringify(r.messages).includes("differential/base")),
  coderSawReplaySnippet: server.requests.filter((r) => roleOf(r) === "coder").some((r) => JSON.stringify(r.messages).includes("result = calc.add(a, b)")),
  reviewerSawDifferential: server.requests.filter((r) => roleOf(r) === "reviewer").some((r) => JSON.stringify(r.messages).includes("Differential check PASSED")),
  outputCaps: server.requests.map((r) => r.max_completion_tokens ?? r.max_tokens ?? r.max_output_tokens ?? null),
};
console.log(`E2E_RESULT ${JSON.stringify(result)}`);
process.exit(0);
