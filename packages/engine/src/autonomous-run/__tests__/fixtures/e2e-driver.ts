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
import { fileURLToPath } from "node:url";
import { startFakeOpenAIServer, type FakeRequest, type FakeTurn } from "../../fake-openai-server.js";
import { runAutonomousTask, type AutonomousRunOptions } from "../../pipeline.js";
import { STANDARD_CRITERIA } from "../../prompts.js";

type Role = "planner" | "coder" | "reviewer" | "summarizer";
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
  // Pi's context-compaction summary request (SUMMARIZATION_SYSTEM_PROMPT).
  if (system.includes("context summarization assistant")) return "summarizer";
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

// Requirement-conflict fixtures (tradeoff.ts): a well-formed claim whose recommended alternative A is the regressed add() already written.
// With a differential the plan's criteria are STANDARD_CRITERIA plus the behavior-preservation criterion, which comes last.
const DIFF_CRITERION = STANDARD_CRITERIA.length + 1;
const conflict = (a: number, b: number) => ({ conflictingCriteria: [a, b], description: "Negative inputs cannot keep add() unchanged and also follow the new sign rule.", evidence: ["python3 -c 'import calc; print(calc.add(-1, 1))' -> -2"], alternatives: [{ id: "A", description: "Apply the sign rule to add()", satisfies: [a], violates: [b], consequences: "add() changes for negative a" }, { id: "B", description: "Leave add() unchanged", satisfies: [b], violates: [a], consequences: "sign rule not applied" }], recommendation: { alternative: "A", rationale: "the sign rule is the point of the task" }, implemented: "A" });
const claimConflict = (): FakeTurn => say("```json\n" + JSON.stringify({ conflict: conflict(1, DIFF_CRITERION) }) + "\n```\nSTATUS: CONFLICT: add() cannot both change and stay unchanged");
const criteriaExcept = (...unmet: number[]) => Array.from({ length: 6 }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
const assess = (genuine: boolean, v: "revise" | "approve" = "revise", alsoUnmet: number[] = []): FakeTurn => ({ text: "```json\n" + JSON.stringify({ verdict: v, summary: genuine ? "The conflict is real." : "The conflict is not real.", criteria: v === "approve" ? criteriaExcept() : criteriaExcept(DIFF_CRITERION, ...alsoUnmet), issues: v === "approve" ? [] : ["behavior preservation unmet"], conflictGenuine: genuine, conflictAssessment: genuine ? "CONFIRMED_BY_REVIEWER: probes show every design changes add()" : "REFUTED_BY_REVIEWER: keep add() and put the rule in subtract()" }) + "\n```" });
const reviewerTradeoff = (): FakeTurn => ({ text: "```json\n" + JSON.stringify({ verdict: "tradeoff", summary: "Genuine conflict.", criteria: criteriaExcept(2), issues: [], tradeoff: conflict(1, 2) }) + "\n```" });

const CALC = "def add(a, b):\n    return a + b\n";
const CALC_BUGGY = CALC + "\n\ndef subtract(a, b):\n    return a + b\n";
const CALC_FIXED = CALC + "\n\ndef subtract(a, b):\n    return a - b\n";
const TEST = "import unittest\nfrom calc import add, subtract\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\n    def test_subtract(self):\n        self.assertEqual(subtract(5, 3), 2)\n        self.assertEqual(subtract(-1, 1), -2)\n\n\nif __name__ == '__main__':\n    unittest.main()\n";
const SEED = { "calc.py": CALC, "test_calc.py": "import unittest\nfrom calc import add\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n" };
const TASK = "Add a subtract(a, b) function to the calculator with unit tests, and document usage in README.md.";

interface Scenario {
  seed: Record<string, string> | null;
  task: string;
  scripts: Record<Exclude<Role, "summarizer">, FakeTurn[]> & { summarizer?: FakeTurn[] };
  options?: Partial<AutonomousRunOptions>;
  /**
   * FNXC:AutonomousRunBudget 2026-12-21-19:58:
   * Spend this run id's earlier attempts already recorded in a shared ledger (`<scratch>/ledger.json`, ceiling = the run's cap), so a budget scenario can start near its limit.
   * It replaces scripted usage far above the per-call output cap, which the guard now treats as an overrun rather than ordinary spend. The run's limit text is unchanged (the run's own spend counts against its own cap).
   */
  priorSpendUsd?: number;
  /** Second invocation: `fn run --resume <run> --decision <json>` with fresh scripted turns. */
  resume?: { decision: unknown; scripts: Record<Exclude<Role, "summarizer">, FakeTurn[]>; options?: Partial<AutonomousRunOptions> };
}

// Browser review fixtures: a static page served by python3 -m http.server. The plan has 1 own criterion + STANDARD_CRITERIA + the frontend criterion (last).
const WEB_TASK = "Add index.html: a page with a form that subtracts two numbers and shows the result, and an error message for non-numeric input.";
const WEB_FRONTEND_CRITERION = 1 + STANDARD_CRITERIA.length + 1;
const webPlan = (): FakeTurn => ({
  text: "```json\n" + JSON.stringify({
    title: "Add subtraction page", summary: "Static page with a subtraction form.", steps: ["Write index.html"], files: ["index.html"],
    acceptanceCriteria: ["Entering 5 and 3 and pressing Subtract shows 2; non-numeric input shows an error message"],
    verifyCommand: "test -f index.html", installCommand: null, differential: null,
    frontend: { start: "python3 -m http.server {port} --bind 127.0.0.1", url: "http://127.0.0.1:{port}/index.html", criteria: [1] },
  }) + "\n```",
});
const PAGE = (extra: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Subtract</title></head><body>
<form id="f"><input id="a" aria-label="a"><input id="b" aria-label="b"><button>Subtract</button></form><p id="out"></p>${extra}
<script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); const a = Number(document.getElementById("a").value), b = Number(document.getElementById("b").value); document.getElementById("out").textContent = Number.isNaN(a) || Number.isNaN(b) ? "Please enter numbers" : String(a - b); });</script></body></html>`;
// Broken: throws at load and is 900px wide, so it scrolls sideways on phones.
const PAGE_BROKEN = PAGE(`<div style="width:900px">banner</div><script>setTimeout(() => { throw new Error("PAGE_BOOM"); }, 0);</script>`);
const PAGE_FIXED = PAGE("");
const AB = "../bin/agent-browser";
const browse = (): FakeTurn => bash([
  `${AB} open "$(cat ../app-url)"`, `${AB} snapshot -i`, `${AB} fill "#a" 5`, `${AB} fill "#b" 3`, `${AB} click "button"`, `${AB} get text "#out"`,
  `${AB} set viewport 375 812`, `${AB} screenshot ../screenshots/phone.png`, `${AB} errors`,
].join(" && "));
const BROWSER_CITED = ["snapshot -i", "fill #a 5", "fill #b 3", "click button", "get text #out", "set viewport 375 812", "screenshot ../screenshots/phone.png", "errors"];
const webVerdict = (cite: boolean): FakeTurn => ({
  text: "```json\n" + JSON.stringify({
    verdict: "approve", summary: "Works.",
    criteria: Array.from({ length: WEB_FRONTEND_CRITERION }, (_, i) => ({ id: i + 1, met: true, evidence: "checked", ...(cite && (i === 0 || i + 1 === WEB_FRONTEND_CRITERION) ? { browser: BROWSER_CITED } : {}) })),
    issues: [],
  }) + "\n```",
});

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
  // Context compaction under the spending guard: large tool outputs (3 x 1400 lines, under Pi's 2000-line/50KB tool-output cap) plus a reported 120k-token prompt cross Pi's threshold (the session reports a 128k window; 16k reserve); the summary request must pass the guard, and the coder's next prompt re-states the assignment and criteria.
  compaction: {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        write("calc.py", CALC_FIXED),
        write("test_calc.py", TEST),
        bash("python3 -c \"print(chr(10).join(['a' * 30] * 1400))\""),
        bash("python3 -c \"print(chr(10).join(['b' * 30] * 1400))\""),
        bash("python3 -c \"print(chr(10).join(['c' * 30] * 1400))\""),
        bash("python3 -c \"print(chr(10).join(['d' * 30] * 1400))\""),
        bash("python3 -c \"print(chr(10).join(['e' * 30] * 1400))\""),
        bash("python3 -c \"print(chr(10).join(['f' * 30] * 1400))\""),
        // FNXC:AutonomousRunBudget 2026-12-21-19:58: 110k of the reported 120k prompt tokens are cache hits, so the billed cost stays within the request's reservation (an actual cost above it is a spending-guard overrun that stops the run).
        { text: "Implemented subtract with tests.\nSTATUS: DONE", usage: { prompt_tokens: 120000, completion_tokens: 20, cached_tokens: 110000 } },
        write("README.md", "# Calculator\n\n```python\nfrom calc import add, subtract\nsubtract(5, 3)  # 2\n```\n"),
        say("Documented usage.\nSTATUS: DONE"),
      ],
      summarizer: [say("## Goal\nAdd subtract with tests and docs.\n## Progress\n### Done\n- calc.py, test_calc.py\n## Next Steps\n- README")],
      reviewer: [verdict("revise", ["README.md does not document subtract usage"]), verdict("approve")],
    },
    options: { budget: { maxCostUsd: 1, pricing: { inputPer1M: 0.1, outputPer1M: 0.5, cachedInputPer1M: 0.01 }, maxOutputTokensPerCall: 4000 } },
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
  // Repository-map baseline: the same short run without the map.
  "blocked-no-repo-map": {
    seed: SEED,
    task: TASK,
    scripts: { planner: [plan("python3 -m unittest discover -v")], coder: [say("I need a production database password to continue.\nSTATUS: BLOCKED: missing credentials")], reviewer: [] },
    options: { repoMap: false },
  },
  // Spending guard: the run's earlier recorded spend leaves room for the planner's request but, after it, less than one worst-case coder reservation, so the coder request must be refused before transport.
  budget: {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [write("calc.py", CALC_FIXED), say("STATUS: DONE")],
      reviewer: [],
    },
    priorSpendUsd: 0.01065,
    options: { budget: { maxCostUsd: 0.0115, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 1000 }, push: true },
  },
  // As budget, but the refusal text reads "(limit $0.0500)": digits Pi's transient-error pattern matches as HTTP 500, so an unguarded refusal is retried.
  "budget-digits": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      // The first coder request is refused before it is sent, so no coder turn is scripted.
      coder: [],
      reviewer: [],
    },
    priorSpendUsd: 0.04915,
    options: { budget: { maxCostUsd: 0.05, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 1000 }, push: true },
  },
  // A context-overflow error whose recovery compaction the spending guard refuses: the run must end budget_exhausted, not as a recoverable model failure.
  // Six large tool outputs give Pi history to summarize. The run's earlier recorded spend ($0.04288, plus the planner's default $0.00002) is set so the overflowing coder request (~$0.0061 reserved: ~36.6k estimated input tokens plus the 3000-token output cap) still fits, then keeps its full reservation, leaving about $0.0009 against the ~$0.0018 summary reservation, so the recovery summary is refused before it is sent. The tolerance is the summary reservation, dominated by maxOutputTokensPerCall: if the overflow payload drifts by more than about ±$0.0009 (~9k tokens), requestCount or the failure reason changes and the test fails loudly.
  "budget-overflow-compaction": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        bash("python3 -c \"print(chr(10).join(['a' * 30] * 1400))\""),
        bash("python3 -c \"print(chr(10).join(['b' * 30] * 1400))\""),
        bash("python3 -c \"print(chr(10).join(['c' * 30] * 1400))\""),
        bash("python3 -c \"print(chr(10).join(['d' * 30] * 1400))\""),
        bash("python3 -c \"print(chr(10).join(['e' * 30] * 1400))\""),
        bash("python3 -c \"print(chr(10).join(['f' * 30] * 1400))\""),
        { httpError: { status: 400, message: "Your input exceeds the context window of this model" } },
      ],
      summarizer: [],
      reviewer: [],
    },
    priorSpendUsd: 0.04288,
    options: { budget: { maxCostUsd: 0.05, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 3000 }, push: true },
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
  // Browser review: round 1 the smoke pass sees a page error and phone overflow (authoritative, despite a cited approval);
  // round 2 the page is fixed but the approval cites no browser commands, and the reviewer still cites none when asked again (rejected);
  // round 3 the reviewer again approves without citations, is asked once in the same session, drives the browser and approves within that round.
  "browser-review": {
    seed: { "README.md": "# Site\n" },
    task: WEB_TASK,
    scripts: {
      planner: [webPlan()],
      coder: [write("index.html", PAGE_BROKEN), say("STATUS: DONE"), write("index.html", PAGE_FIXED), say("Fixed the error and the layout.\nSTATUS: DONE"), say("Verified.\nSTATUS: DONE")],
      reviewer: [browse(), webVerdict(true), webVerdict(false), webVerdict(false), webVerdict(false), browse(), webVerdict(true)],
    },
    options: { maxReviewRounds: 3 },
  },
  // Baseline (--no-browser-review): the same broken page is approved on code reading alone.
  "browser-review-off": {
    seed: { "README.md": "# Site\n" },
    task: WEB_TASK,
    scripts: {
      planner: [webPlan()],
      coder: [write("index.html", PAGE_BROKEN), say("STATUS: DONE")],
      reviewer: [webVerdict(false)],
    },
    options: { maxReviewRounds: 3, browserReview: false },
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
  // Coder claims a conflict; tests pass but the differential differs; the reviewer confirms it -> tradeoff_required (not pushed).
  // Resumed with decision A plus an operator-permitted differential rule: a fresh coder accepts the preserved candidate, review approves, push.
  tradeoff: {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [write("calc.py", CALC_REGRESSED), write("test_calc.py", TEST), claimConflict()],
      reviewer: [assess(true)],
    },
    options: { push: true, reviewMode: "static" },
    resume: {
      decision: { choice: "A", note: "OPERATOR_NOTE accept the sign rule", permitted: [{ id: "operator-sign-rule", reason: "operator decision A", when: "a < 0" }] },
      scripts: { planner: [], coder: [say("The tree already implements A.\nSTATUS: DONE")], reviewer: [verdict("approve")] },
      // A conflicting --thinking on resume is reported and ignored: the run keeps its original (fixed, default) policy.
      options: { push: true, reviewMode: "static", thinkingLevel: "high" },
    },
  },
  // The reviewer approves (refuting the claim) while the controller's differential still fails: the approval becomes a revision, then the fix is approved.
  "tradeoff-approve-override": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [write("calc.py", CALC_REGRESSED), write("test_calc.py", TEST), claimConflict(), write("calc.py", CALC_FIXED), say("Restored add().\nSTATUS: DONE")],
      reviewer: [assess(false, "approve"), verdict("approve")],
    },
    options: { push: true, reviewMode: "static", maxReviewRounds: 2 },
  },
  // The conflict is confirmed but criterion 2 is also unmet: the coder must fix that first, then the re-raised conflict pauses the run.
  "tradeoff-other-defects": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [write("calc.py", CALC_REGRESSED), write("test_calc.py", TEST), claimConflict(), write("README.md", "# Calculator\n\nsubtract(5, 3) == 2\n"), claimConflict()],
      reviewer: [assess(true, "revise", [2]), assess(true)],
    },
    options: { reviewMode: "static", maxReviewRounds: 3 },
  },
  // Adaptive reasoning: the stalled review (1 -> 1 finding) escalates low -> medium; later coder turns and the next reviewer run at medium.
  "reasoning-stall": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [write("calc.py", CALC_FIXED), write("test_calc.py", TEST), say("STATUS: DONE"), say("Checked it.\nSTATUS: DONE"), write("README.md", "# Calculator\n\nsubtract(5, 3) == 2\n"), say("Redesigned.\nSTATUS: DONE")],
      reviewer: [verdict("revise", ["README.md does not document subtract usage"]), verdict("revise", ["README.md still lacks subtract usage"]), verdict("approve")],
    },
    options: { maxReviewRounds: 2, reviewMode: "static", thinkingLadder: ["low", "medium", "high"] },
  },
  // Adaptive reasoning: verification fails twice in a row (one failed repair) -> escalate before the second repair.
  "reasoning-regression": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [write("calc.py", CALC_BUGGY), write("test_calc.py", TEST), say("STATUS: DONE"), say("Looks fine.\nSTATUS: DONE"), write("calc.py", CALC_FIXED), say("Fixed.\nSTATUS: DONE")],
      reviewer: [verdict("approve")],
    },
    options: { reviewMode: "static", thinkingLadder: ["low", "high"] },
  },
  // At most one escalation per review cycle: a persistent regression escalates low -> medium; the conflict claim handed to the same review is suppressed.
  "reasoning-once-per-cycle": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [write("calc.py", CALC_BUGGY), write("test_calc.py", TEST), say("STATUS: DONE"), say("Looks fine.\nSTATUS: DONE"), write("calc.py", CALC_REGRESSED), claimConflict(), write("calc.py", CALC_FIXED), say("Restored add().\nSTATUS: DONE")],
      reviewer: [assess(false), verdict("approve")],
    },
    options: { reviewMode: "static", maxReviewRounds: 2, thinkingLadder: ["low", "medium", "high"] },
  },
  // Fixed baseline at an explicit level: a stall changes nothing, every request stays at that level.
  "stall-fixed-high": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [write("calc.py", CALC_FIXED), write("test_calc.py", TEST), say("STATUS: DONE"), say("Checked it.\nSTATUS: DONE"), write("README.md", "# Calculator\n\nsubtract(5, 3) == 2\n"), say("Redesigned.\nSTATUS: DONE")],
      reviewer: [verdict("revise", ["README.md does not document subtract usage"]), verdict("revise", ["README.md still lacks subtract usage"]), verdict("approve")],
    },
    options: { maxReviewRounds: 2, reviewMode: "static", thinkingLevel: "high" },
  },
  // A CONFLICT status without a well-formed claim is treated as DONE; the ordinary gates decide.
  "conflict-invalid": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [write("calc.py", CALC_FIXED), write("test_calc.py", TEST), say("STATUS: CONFLICT: I would rather not")],
      reviewer: [verdict("approve")],
    },
    options: { push: true, reviewMode: "static" },
  },
  // The reviewer refutes the claim: the coder is told why and must satisfy every criterion; the run then succeeds normally.
  "tradeoff-refuted": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [write("calc.py", CALC_REGRESSED), write("test_calc.py", TEST), claimConflict(), write("calc.py", CALC_FIXED), say("Restored add().\nSTATUS: DONE")],
      reviewer: [assess(false), verdict("approve")],
    },
    // Adaptive reasoning also covers the conflict-claim trigger: the coder escalates when its claim reaches the reviewer; the reviewer stays on the first rung.
    options: { push: true, reviewMode: "static", maxReviewRounds: 2, thinkingLadder: ["low", "medium"] },
  },
  // The reviewer itself reports a trade-off; the operator rejects every alternative -> failed, nothing pushed.
  "tradeoff-reviewer": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [write("calc.py", CALC_FIXED), write("test_calc.py", TEST), say("STATUS: DONE")],
      reviewer: [reviewerTradeoff()],
    },
    options: { push: true, reviewMode: "static" },
    resume: { decision: { choice: "reject", note: "neither is acceptable" }, scripts: { planner: [], coder: [], reviewer: [] }, options: { push: true } },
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
const queues: Record<Role, FakeTurn[]> = { planner: [...selected.scripts.planner], coder: [...selected.scripts.coder], reviewer: [...selected.scripts.reviewer], summarizer: [...(selected.scripts.summarizer ?? [])] };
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
const common = {
  repo: remote,
  task: selected.task,
  runsRoot: join(scratch, "runs"),
  models: { planner: { provider: "fake", modelId: "scripted" }, coder: { provider: "fake", modelId: "scripted" }, reviewer: { provider: "fake", modelId: "scripted" } },
  plannerTurnTimeoutMs: 60_000,
  coderTurnTimeoutMs: 60_000,
  agentBrowser: { command: process.execPath, args: [fileURLToPath(new URL("../../../../../cli/node_modules/agent-browser/bin/agent-browser.js", import.meta.url))] },
  onEvent: (event: { type: string; message: string }) => events.push(`${event.type}:${event.message}`),
};
let firstOptions: Partial<AutonomousRunOptions> = { ...selected.options };
if (selected.priorSpendUsd !== undefined && firstOptions.budget) {
  const ledgerPath = join(scratch, "ledger.json");
  const runId = `${scenario}-run`;
  writeFileSync(ledgerPath, JSON.stringify({ ceilingUsd: firstOptions.budget.maxCostUsd, runs: { [runId]: { committedUsd: selected.priorSpendUsd, pendingUsd: 0, updatedAt: new Date().toISOString() } } }));
  firstOptions = { ...firstOptions, runId, budget: { ...firstOptions.budget, ledgerPath, ledgerCeilingUsd: firstOptions.budget.maxCostUsd } };
}
let { state, reportPath } = await runAutonomousTask({ ...common, ...firstOptions });
// Snapshot of the paused run, before the resume mutates anything.
let paused: Record<string, any> | null = null;
let resumeAfterReject: string | null = null;
if (selected.resume) {
  const tradeoffMd = existsSync(join(state.runDir, "tradeoff.md")) ? readFileSync(join(state.runDir, "tradeoff.md"), "utf8") : null;
  const candidate = state.interrupt?.payload.candidateCommit;
  const before = readFileSync(join(state.runDir, "state.json"), "utf8");
  const refusal = async (decision: unknown) => runAutonomousTask({ ...common, runId: state.runId, decision }).then(() => "accepted", (error: Error) => `${error.constructor.name}: ${error.message}`);
  const resumeWithoutDecision = await refusal(undefined);
  const invalidDecision = await refusal({ choice: "Z" });
  // Only meaningful (and only refused) with an active differential; elsewhere these would be valid decisions and apply.
  const withDifferential = Boolean(state.differential?.spec);
  const uncompilableRule = withDifferential ? await refusal({ choice: "A", permitted: [{ id: "bad", reason: "r", when: "a <" }] }) : null;
  const choiceWithoutRules = withDifferential ? await refusal({ choice: "A" }) : null;
  paused = {
    state, tradeoffMd, resumeWithoutDecision, invalidDecision, uncompilableRule, choiceWithoutRules,
    candidateRef: state.interrupt && state.workspace ? sh(state.workspace.dir, "rev-parse", `refs/fusion/candidates/${state.interrupt.id}`) : null,
    remoteBranches: sh(remote, "branch", "--format=%(refname:short)").split("\n").filter(Boolean),
    candidateCommitInBranch: Boolean(candidate && state.workspace && sh(state.workspace.dir, "rev-list", "HEAD").split("\n").includes(candidate)),
    stateUnchangedAfterInvalid: readFileSync(join(state.runDir, "state.json"), "utf8") === before,
  };
  queues.planner.push(...selected.resume.scripts.planner);
  queues.coder.push(...selected.resume.scripts.coder);
  queues.reviewer.push(...selected.resume.scripts.reviewer);
  ({ state, reportPath } = await runAutonomousTask({ ...common, ...selected.resume.options, runId: state.runId, decision: selected.resume.decision }));
  if (state.decisions?.at(-1)?.choice === "reject") resumeAfterReject = await runAutonomousTask({ ...common, runId: state.runId }).then(() => "accepted", (error: Error) => `${error.constructor.name}: ${error.message}`);
}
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
  // Trailers of the pushed commit as git itself parses them, and the run's provenance manifest.
  remoteCommitTrailers: state.pushed && state.workspace ? `${sh(remote, "log", "-1", "--format=%(trailers:only,unfold)", state.workspace.branch)}\n` : "",
  provenance: existsSync(join(state.runDir, "provenance.json")) ? JSON.parse(readFileSync(join(state.runDir, "provenance.json"), "utf8")) : null,
  workspaceStatus: ws ? sh(ws, "status", "--porcelain") : null,
  files: { "calc.py": read("calc.py"), "README.md": read("README.md"), "greet.py": read("greet.py") },
  candidatePatchExists: existsSync(join(state.runDir, "candidate.patch")),
  leftover: { planner: queues.planner.length, coder: queues.coder.length, reviewer: queues.reviewer.length, ...(selected.scripts.summarizer ? { summarizer: queues.summarizer.length } : {}) },
  coderSawCompactionAnchor: server.requests.filter((r) => roleOf(r) === "coder").map((r) => JSON.stringify(r.messages).includes("was compacted into a summary")),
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
  plannerSawRepoMap: server.requests.filter((r) => roleOf(r) === "planner").some((r) => JSON.stringify(r.messages).includes("<repo_map>")),
  coderSawRepoMap: server.requests.filter((r) => roleOf(r) === "coder").some((r) => JSON.stringify(r.messages).includes("<repo_map>")),
  repoMapFile: existsSync(join(state.runDir, "repo-map.txt")) ? readFileSync(join(state.runDir, "repo-map.txt"), "utf8") : undefined,
  reviewerSawBrowserTools: server.requests.filter((r) => roleOf(r) === "reviewer").some((r) => JSON.stringify(r.messages).includes("FRONTEND REVIEW")),
  browserEvidence: { smokeScreenshot: existsSync(join(state.runDir, "review-1", "browser", "smoke-375px.png")) },
  reviewerSawBase: server.requests.filter((r) => roleOf(r) === "reviewer").some((r) => JSON.stringify(r.messages).includes("BASE_HAS_NO_1SUBTRACT")),
  reviewerToldOfBase: server.requests.filter((r) => roleOf(r) === "reviewer").map((r) => JSON.stringify(r.messages).includes("UNMODIFIED checkout of the base revision")),
  coderSawCounterexample: server.requests.filter((r) => roleOf(r) === "coder").some((r) => JSON.stringify(r.messages).includes("candidate: returns -2")),
  coderSawPrivateBase: server.requests.filter((r) => roleOf(r) === "coder").some((r) => JSON.stringify(r.messages).includes("differential/base")),
  coderSawReplaySnippet: server.requests.filter((r) => roleOf(r) === "coder").some((r) => JSON.stringify(r.messages).includes("result = calc.add(a, b)")),
  reviewerSawDifferential: server.requests.filter((r) => roleOf(r) === "reviewer").some((r) => JSON.stringify(r.messages).includes("Differential check PASSED")),
  paused,
  // Reasoning effort each request carried, with its role (adaptive reasoning).
  efforts: server.requests.map((r) => `${roleOf(r)}:${String(r.reasoning_effort ?? "none")}`),
  resumeAfterReject,
  branchCommitsOnRemote: state.pushed && state.workspace ? Number(sh(remote, "rev-list", "--count", `main..${state.workspace.branch}`)) : null,
  branchSubjectsOnRemote: state.pushed && state.workspace ? sh(remote, "log", "--format=%s", `main..${state.workspace.branch}`).split("\n") : [],
  coderSawDecision: server.requests.filter((r) => roleOf(r) === "coder").some((r) => JSON.stringify(r.messages).includes("The operator chose alternative A")),
  coderSawRefutation: server.requests.filter((r) => roleOf(r) === "coder").some((r) => JSON.stringify(r.messages).includes("REFUTED_BY_REVIEWER")),
  reviewerAskedToAssess: server.requests.filter((r) => roleOf(r) === "reviewer").map((r) => JSON.stringify(r.messages).includes("REQUIREMENT CONFLICT")),
  reviewerSawOperatorDecision: server.requests.filter((r) => roleOf(r) === "reviewer").some((r) => JSON.stringify(r.messages).includes("[Operator decision")),
  outputCaps: server.requests.map((r) => r.max_completion_tokens ?? r.max_tokens ?? r.max_output_tokens ?? null),
};
console.log(`E2E_RESULT ${JSON.stringify(result)}`);
process.exit(0);
