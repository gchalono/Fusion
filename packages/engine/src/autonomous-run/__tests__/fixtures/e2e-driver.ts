/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Offline end-to-end scenario driver for `fn run`, executed in a child process with an isolated HOME (the Fusion provider registry reads ~/.fusion/settings.json, and worker threads cannot redirect homedir()).
 * Everything is real except the model: real Pi agent sessions and tool loop, real file writes, real `python3 -m unittest` verification, real git clone/commit/push to a local bare "remote".
 * The model is a scripted OpenAI-compatible server routed per role by system prompt.
 * Usage: tsx e2e-driver.ts <scenario> <scratchDir>; prints one line `E2E_RESULT <json>`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeOpenAIServer, type FakeTurn } from "../../fake-openai-server.js";
import { runAutonomousTask, type AutonomousRunOptions } from "../../pipeline.js";
import { STANDARD_CRITERIA } from "../../prompts.js";
import { M1_MAX_OUTPUT_TOKENS, M1_PERMITTED_PATHS } from "./m1-scope.js";
import { CALC, CALC_BUGGY, CALC_FIXED, CALC_SEED, CALC_TASK, CALC_CRITERIA as LEGACY_CALC_CRITERIA, CALC_TEST, OFFLINE_MODELS, OFFLINE_PRICING, calcScope, roleOf, routeControllerToFake, say, worker, writeFile, type ScenarioRole as Role } from "./scenario-kit.js";

const [scenario, scratch] = process.argv.slice(2) as [string, string];
/** File in the scratch dir that carries the scenario result to run-scenario.ts (see the FNXC note at the end of this driver). */
const RESULT_FILE = "e2e-result.json";
// Exact first failing worker call preserved from M1-B live run 51284781456.
const M1B_INVALID_WORKER_CALL = JSON.parse(readFileSync(new URL("./m1b-invalid-worker-call.json", import.meta.url), "utf8")) as { command: string; timeout: number };
// Post-release requirement trace adds exactly one planner review obligation;
// the operator behavioral criterion and all STANDARD_CRITERIA remain unchanged.
const CALC_CRITERIA = LEGACY_CALC_CRITERIA + 1;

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


const plan = (verifyCommand: string | null, differential: unknown = null) => ({
  text: "```json\n" + JSON.stringify({ title: "Add subtract to calculator", summary: "Add subtract() with tests and docs.", steps: ["Implement subtract in calc.py", "Add tests", "Document usage in README.md"], files: ["calc.py", "test_calc.py", "README.md"], acceptanceCriteria: ["Expose subtract(a,b), preserve add(a,b), add regression tests and document README usage"], verifyCommand, installCommand: null, differential }) + "\n```",
});
// 200 uncited planner judgements: structurally valid, but far beyond the default reviewer verdict budget.
const OVERSIZED_PLAN = { text: plan("python3 -m unittest discover -v").text.replace('"acceptanceCriteria":["Expose subtract(a,b), preserve add(a,b), add regression tests and document README usage"]', `"acceptanceCriteria":${JSON.stringify(Array.from({ length: 200 }, (_, i) => `Planner judgement ${i + 1}: subtract behaves correctly for case ${i + 1}`))}`) };
// The coder prompt carries the plan while the planner prompt does not: a long plan step makes the first coder request's byte-sized reservation measurably larger than the planner's, so one prior spend can admit the planner and refuse the coder.
const longPlan = (verifyCommand: string) => { const p = plan(verifyCommand); return { text: p.text.replace("Add tests", `Add tests covering ${Array.from({ length: 400 }, (_, i) => `case ${i}`).join(", ")}`) }; };
// Planner-authored behavioral differential: add() must keep its original results.
const ADD_DIFFERENTIAL = { language: "python", setup: "import calc", importCheck: "calc", call: "calc.add(a, b)", examples: [{ a: 2, b: 3 }, { a: -1, b: 1 }, { a: 0, b: 0 }], timeoutMs: 5000 };
// Passes the unit tests (add(2, 3) == 5) but changes add() for negative inputs.
const INSTALL_CALCDEP = "python3 -c \"import os, sysconfig; open(os.path.join(sysconfig.get_paths()['purelib'], 'calcdep.py'), 'w').write('OFFSET = 0\\n')\"";
const INSTALL_CALCDEP_SCRIPT = "import os, sysconfig\nopen(os.path.join(sysconfig.get_paths()['purelib'], 'calcdep.py'), 'w').write('OFFSET = 0\\n')\n";
/*
FNXC:AutonomousRunStagnation 2026-12-23-10:47:
A repair that leaves the patch byte-identical while the same assertion fails is refused as stalled (detectUnchangedFailingRepair, detectRepairStagnation's unchanged_patch).
Scenarios that need a failed repair (escalation, repair exhaustion) therefore script a real but still-wrong change, never a no-op "looks fine" turn.
*/
const CALC_STILL_BUGGY = `${CALC}\n\ndef subtract(a, b):\n    return b - a\n`;
const failedRepair = (): FakeTurn[] => [writeFile("calc.py", CALC_STILL_BUGGY), say("Changed subtract.\nSTATUS: DONE")];
const CALC_REGRESSED = "def add(a, b):\n    return a + b if a >= 0 else a - b\n\n\ndef subtract(a, b):\n    return a - b\n";
// Approvals report every acceptance criterion as met; the parser requires exactly the plan's criterion ids.
const verdict = (v: "approve" | "revise", issues: string[] = [], count = CALC_CRITERIA): FakeTurn => ({ text: "```json\n" + JSON.stringify({ verdict: v, summary: v === "approve" ? "Implements the assignment with tests." : "Missing documentation.", criteria: Array.from({ length: count }, (_, i) => ({ id: i + 1, met: v === "approve", evidence: "checked" })), issues }) + "\n```" });

// Requirement-conflict fixtures (tradeoff.ts): a well-formed claim whose recommended alternative A is the regressed add() already written.
// With a differential the plan's criteria are STANDARD_CRITERIA plus the behavior-preservation criterion, which comes last.
const DIFF_CRITERION = STANDARD_CRITERIA.length + 2;
/*
FNXC:AutonomousRunDifferential 2026-12-22-02:41:
With the operator behavioral criterion in the plan, an active differential appends its behavior-preservation criterion after it (CALC_CRITERIA + 1).
parseReview requires every criterion id to exist in the plan, so scenarios with an active differential size their verdicts with ACTIVE_DIFF_CRITERION and name it in conflicts the controller must check against the differential.
*/
const ACTIVE_DIFF_CRITERION = CALC_CRITERIA + 1;
const conflict = (a: number, b: number) => ({ conflictingCriteria: [a, b], description: "Negative inputs cannot keep add() unchanged and also follow the new sign rule.", evidence: ["python3 -c 'import calc; print(calc.add(-1, 1))' -> -2"], alternatives: [{ id: "A", description: "Apply the sign rule to add()", satisfies: [a], violates: [b], consequences: "add() changes for negative a" }, { id: "B", description: "Leave add() unchanged", satisfies: [b], violates: [a], consequences: "sign rule not applied" }], recommendation: { alternative: "A", rationale: "the sign rule is the point of the task" }, implemented: "A" });
const claimConflict = (against = DIFF_CRITERION): FakeTurn => say("```json\n" + JSON.stringify({ conflict: conflict(1, against) }) + "\n```\nSTATUS: CONFLICT: add() cannot both change and stay unchanged");
const criteriaExcept = (count: number, ...unmet: number[]) => Array.from({ length: count }, (_, i) => ({ id: i + 1, met: !unmet.includes(i + 1), evidence: "checked" }));
const assess = (genuine: boolean, v: "revise" | "approve" = "revise", alsoUnmet: number[] = [], against = DIFF_CRITERION): FakeTurn => ({ text: "```json\n" + JSON.stringify({ verdict: v, summary: genuine ? "The conflict is real." : "The conflict is not real.", criteria: v === "approve" ? criteriaExcept(Math.max(CALC_CRITERIA, against)) : criteriaExcept(Math.max(CALC_CRITERIA, against), against, ...alsoUnmet), issues: v === "approve" ? [] : ["behavior preservation unmet"], conflictGenuine: genuine, conflictAssessment: genuine ? "CONFIRMED_BY_REVIEWER: probes show every design changes add()" : "REFUTED_BY_REVIEWER: keep add() and put the rule in subtract()" }) + "\n```" });
const reviewerTradeoff = (): FakeTurn => ({ text: "```json\n" + JSON.stringify({ verdict: "tradeoff", summary: "Genuine conflict.", criteria: criteriaExcept(CALC_CRITERIA, 2), issues: [], tradeoff: conflict(1, 2) }) + "\n```" });

const TEST = CALC_TEST;
const SEED = CALC_SEED;
const TASK = CALC_TASK;
// Multi-requirement assignment: its inventory is S-001 (the introductory paragraph) and S-002..S-004 (the three bullets).
const TRACE_TASK = "Calculator changes:\n- Add a subtract(a, b) function to the calculator that returns a - b.\n- Add unit tests for subtract.\n- Document subtract usage in README.md.";
/*
FNXC:AutonomousRunPlanning 2026-12-23-04:49:
Operator directive: the failed planner outputs of M1 live run 51236857612 are a regression fixture. trace-recorded-m1 replays both recorded contents verbatim through the real controller on the exact M1 execution payload (browser review off, as in the authorized M1 command), so the successor's correction and refusal are observed end to end.
*/
const M1_PAYLOAD = readFileSync(fileURLToPath(new URL("./ledgerline-execution-task.md", import.meta.url)), "utf8");
const recordedPlans = (file: string) => (JSON.parse(readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8")) as { responses: { content: string }[] }).responses.map((r) => say(r.content));
const M1_RECORDED = recordedPlans("./m1-recorded-plans.json");
const M1_RECORDED_2 = recordedPlans("./m1-recorded-plans-2.json");
/**
 * FNXC:AutonomousRunScope 2026-12-23-07:45:
 * M1 live run 51277139284 replayed without paid inference: its recorded planner answers and the coder's first turn (verbatim responses; the first coder command creates src/service.js, outside the M1 allowlist), played by the fake provider through the real controller and sandbox.
 */
const M1_SCOPE_RUN = JSON.parse(readFileSync(fileURLToPath(new URL("./m1-recorded-scope-run.json", import.meta.url)), "utf8")) as Record<"planner" | "coder" | "reviewer" | "coderRevision", Array<{ command?: string; text?: string }>>;
const recordedTurn = (t: { command?: string; text?: string }): FakeTurn => (t.command !== undefined ? worker(t.command) : say(t.text!));
/** A calculator change with one file outside calcScope's permitted paths (calc.py M, test_calc.py M, README.md A). */
const SCOPE_CODER_FIRST_TURN = [writeFile("calc.py", CALC_FIXED), writeFile("helper.py", "def unused():\n    return 0\n"), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE")];
const SCOPE_APPROVAL = { text: "```json\n" + JSON.stringify({ verdict: "approve", summary: "Implements subtract with tests and documentation.", criteria: Array.from({ length: CALC_CRITERIA + 1 }, (_, i) => ({ id: i + 1, met: true, evidence: "test_calc.py test_subtract; README.md", ...(i === 2 ? { requirements: { "S-001": true, "S-002": true, "S-003": true, "S-004": true } } : {}) })), issues: [] }) + "\n```" };
// Spec-only approval: no operator criterion leads the plan, so one fewer criterion, with the planner obligation's requirement map one position earlier.
const SPEC_ONLY_APPROVAL = { text: "```json\n" + JSON.stringify({ verdict: "approve", summary: "Implements subtract with tests and documentation.", criteria: Array.from({ length: CALC_CRITERIA }, (_, i) => ({ id: i + 1, met: true, evidence: "test_calc.py test_subtract; README.md", ...(i === 1 ? { requirements: { "S-001": true, "S-002": true, "S-003": true, "S-004": true } } : {}) })), issues: [] }) + "\n```" };
// The same approval with every criterion citing the reviewer's first controller probe (P1).
const PROBED_APPROVAL = { text: SCOPE_APPROVAL.text.replace(/"evidence":"/g, '"evidence":"P1 printed 2; ') };
/*
FNXC:AutonomousRunReviewEvidence 2026-12-24-00:15:
Acceptance finding S1 (DealSpec#23 comment 8014014006): a met criterion needs a cited probe that is a successful, non-trivial candidate probe relevant to a category the criterion names, also on the probe-request retry.
A compliant traced reviewer therefore exercises each criterion and cites the probe that assesses it: behavior (P1), the unit tests (P2), the README example (P3) and the changed sources (P4).
PROBED_APPROVAL above, which cites only the behavior probe for every criterion, is now the adversarial irrelevant-evidence input.
*/
const CRITERION_PROBES: FakeTurn[] = [
  worker("python3 -c 'import calc; print(calc.subtract(5, 3))'"),
  worker("python3 -m unittest -v test_calc.py"),
  worker("grep -q 'subtract(5,3) returns 2' README.md"),
  worker("python3 -B -c \"import ast; [ast.parse(open(f).read()) for f in ('calc.py', 'test_calc.py')]\""),
];
const CITED_EVIDENCE = ["P1 printed 2", "P2 ran test_subtract OK; P3 found the README usage example", "P2 ran test_subtract OK; P3 found the README usage example", "P2 ran the subtract and add tests OK", "P4 parsed calc.py and test_calc.py; subtract sits beside add in calc.py"];
const citedApproval = (withMap: boolean) => ({ text: "```json\n" + JSON.stringify({ verdict: "approve", summary: "Implements subtract with tests and documentation.", criteria: CITED_EVIDENCE.map((evidence, i) => ({ id: i + 1, met: true, evidence, ...(withMap && i === 2 ? { requirements: { "S-002": true, "S-003": true, "S-004": true } } : {}) })), issues: [] }) + "\n```" });
const CITED_APPROVAL = citedApproval(true);
/** The same per-criterion evidence without the grouped criterion's per-requirement map (acceptance S2: map restate in a probe-mode review). */
const CITED_APPROVAL_NO_MAP = citedApproval(false);
/*
FNXC:AutonomousRunReview 2026-12-24-01:40:
Scripted replay of live run 51481197233 (DealSpec#23 comment 8016220330), on the calculator instead of csvstats (general mechanism, no task-specific accommodation).
Round 1: the candidate passes the unit tests but subtract(a, 0) returns 0; the reviewer reports that as a reproducible finding, while its maintainability assessment cites a behavior probe (an assessment gap).
The two completion answers return only the missing criterion, so every criterion ends up assessed but no single answer is a complete final verdict: the live "no complete final reviewer verdict" escalation that left the confirmed defect unrepaired.
The second completion cites a successful inspection of calc.py, which the maintainability criterion now accepts.
*/
const CALC_ZERO_BUG = `${CALC}\n\ndef subtract(a, b):\n    return a - b if b else 0\n`;
// FNXC:AutonomousRunReview 2026-12-25-21:11: LV10-1 — a genuine defect states the task text it rests on ("returns a - b"), so it keeps the direct route to the coder; an unquoted reproducible finding would first go through the controller's specification check (spec-check.test.ts).
const ZERO_FINDING = { id: "F1", severity: "major", kind: "reproducible", criteria: [1], file: "calc.py", line: 5, summary: "subtract(7, 0) returns 0 instead of 7", expected: "7", actual: "0", reproduction: "python3 -c 'import calc; assert calc.subtract(7, 0) == 7, calc.subtract(7, 0)'", acceptance: "subtract(a, 0) returns a", basis: "returns a - b" };
const INCOMPLETE_EVIDENCE = ["F1: subtract(7, 0) returns 0", ...CITED_EVIDENCE.slice(1, 4), "P1 printed 2; subtract sits beside add"];
const INCOMPLETE_REJECTION = { text: "```json\n" + JSON.stringify({ verdict: "revise", summary: "subtract mishandles a zero subtrahend.", criteria: INCOMPLETE_EVIDENCE.map((evidence, i) => ({ id: i + 1, met: i !== 0, evidence, ...(i === 2 ? { requirements: { "S-002": true, "S-003": true, "S-004": true } } : {}) })), issues: [], findings: [ZERO_FINDING] }) + "\n```" };
const partialCompletion = (evidence: string) => ({ text: "```json\n" + JSON.stringify({ verdict: "revise", summary: "Completed the maintainability assessment.", criteria: [{ id: 5, met: true, evidence }], findings: [] }) + "\n```" });
/** A compliant approval whose maintainability evidence is a successful inspection of the changed sources (P4 = `cat calc.py test_calc.py`). */
const INSPECTED_APPROVAL = { text: CITED_APPROVAL.text.replace(CITED_EVIDENCE[4]!, "P4 read calc.py and test_calc.py: subtract sits beside add, conventional formatting") };
const INSPECTION_PROBES: FakeTurn[] = [...CRITERION_PROBES.slice(0, 3), worker("cat calc.py test_calc.py")];
/** An approval that never assesses the maintainability criterion and supports criterion 1 with prose instead of a probe id. */
const OMIT_LAST_APPROVAL = { text: "```json\n" + JSON.stringify({ verdict: "approve", summary: "Implements subtract.", criteria: ["subtract(5, 3) printed 2", ...CITED_EVIDENCE.slice(1, 4)].map((evidence, i) => ({ id: i + 1, met: true, evidence, ...(i === 2 ? { requirements: { "S-002": true, "S-003": true, "S-004": true } } : {}) })), issues: [], findings: [] }) + "\n```" };
/** Round-1 rejection of criterion 1 only (legacy free-text verdict, so no finding reproduction runs). */
const REVERSAL_REJECTION = { text: "```json\n" + JSON.stringify({ verdict: "revise", summary: "Criterion 1 not shown.", criteria: Array.from({ length: CALC_CRITERIA + 1 }, (_, i) => ({ id: i + 1, met: i !== 0, evidence: i === 0 ? "subtract CLI behavior not demonstrated" : "test_calc.py test_subtract; README.md", ...(i === 2 ? { requirements: { "S-001": true, "S-002": true, "S-003": true, "S-004": true } } : {}) })), issues: ["Demonstrate the subtract CLI behavior"] }) + "\n```" };
const withFields = (turn: { text: string }, fields: Record<string, unknown>) => {
  const body = JSON.parse(turn.text.replace(/^```json\n|\n```$/g, ""));
  return { text: "```json\n" + JSON.stringify({ ...body, ...fields }) + "\n```" };
};
const withReversal = (turn: { text: string }, criterion: number, evidence: string) => withFields(turn, { reversals: [{ criterion, evidence }] });
/*
FNXC:AutonomousRunPlanning 2026-12-23-05:54:
Operator directive after M1 live run 51257291642: exercise the actual production planning path on both failed M1 exchanges and the transition into coding.
The M1 replays use the real M1 allowlist as the scope's permitted paths (fixtures/m1-scope.ts), so the inventory exempts the same 15 items the live run will; the coder stops with BLOCKED, since an offline fixture cannot implement Ledgerline, which ends the run at the planning-to-coding boundary.
*/
/**
 * FNXC:AutonomousRunPlanning 2026-12-23-06:44:
 * M1 replays run at the authorized M1 per-call output cap, because the reviewer verdict budget (and so plan acceptance) is derived from it; the driver's generic 4,000-token cap is a different configuration that correctly refuses M1 (run 51262666542).
 */
const M1_BUDGET = { maxCostUsd: 1, pricing: OFFLINE_PRICING, maxOutputTokensPerCall: M1_MAX_OUTPUT_TOKENS };
const m1Scope = (baseCommit: string, baseFiles: string[], task: string) => ({ ...calcScope(baseCommit, baseFiles, task), changes: Object.fromEntries(M1_PERMITTED_PATHS.map((p) => [p, baseFiles.includes(p) ? "M" as const : "A" as const])) });
const M1_STOP = say("STATUS: BLOCKED: offline replay ends at the planning-to-coding boundary");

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
  /** Adversarial fixture: remove trusted operator checks after planning, before browser approval. */
  dropOperatorChecksOnReviewer?: boolean;
  /** Adversarial fixture: kill A or remove the bridge after logged browser observations. */
  breakBrowserAfterObservation?: "app" | "forward";
  /** Second invocation: `fn run --resume <run> --decision <json>` with fresh scripted turns. */
  /** Overrides the default calculator scope (calcScope over the seed). */
  scope?: AutonomousRunOptions["sourceScope"];
  /** Builds the operator scope for a non-calculator seed once its base commit exists. */
  scopeFor?: (baseCommit: string, baseFiles: string[], task: string) => NonNullable<AutonomousRunOptions["sourceScope"]>;
  resume?: { decision: unknown; scripts: Record<Exclude<Role, "summarizer">, FakeTurn[]>; options?: Partial<AutonomousRunOptions> };
  /** FNXC:AutonomousRunPlanning 2026-12-23-10:33: a follow-up run of the first one, with --parent-run-id and --inherit-from-parent (inherit.ts). */
  followUp?: { scripts: Record<Exclude<Role, "summarizer">, FakeTurn[]>; options?: Partial<AutonomousRunOptions> };
}

// Browser review fixtures: a static page served by python3 -m http.server. The plan has 1 own criterion + STANDARD_CRITERIA + the frontend criterion (last).
const WEB_TASK = "Add index.html: a page with a form that subtracts two numbers and shows the result, and an error message for non-numeric input.";
const WEB_FRONTEND_CRITERION = 1 + STANDARD_CRITERIA.length + 1;
const webPlan = (verifyCommand = "python3 -m unittest discover -v"): FakeTurn => ({
  text: "```json\n" + JSON.stringify({
    title: "Add subtraction page", summary: "Static page with a subtraction form.", steps: ["Write index.html"], files: ["index.html"],
    acceptanceCriteria: ["Entering 5 and 3 and pressing Subtract shows 2; non-numeric input shows an error message"],
    verifyCommand, installCommand: null, differential: null,
    frontend: { start: "python3 -m http.server {port} --bind 127.0.0.1", url: "http://127.0.0.1:{port}/index.html", criteria: [1] },
  }) + "\n```",
});
const PAGE = (extra: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Subtract</title></head><body>
<form id="f"><input id="a" aria-label="a"><input id="b" aria-label="b"><button>Subtract</button></form><p id="out"></p>${extra}
<script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); const a = Number(document.getElementById("a").value), b = Number(document.getElementById("b").value); document.getElementById("out").textContent = Number.isNaN(a) || Number.isNaN(b) ? "Please enter numbers" : String(a - b); });</script></body></html>`;
// Operator-trusted check for the page scenarios: does index.html contain the given text?
const PAGE_CHECK = "import os, sys\nprint('yes' if os.path.exists('index.html') and sys.argv[1] in open('index.html').read() else 'no')\n";
// Markup-only unit test for the no-browser baseline: passes on the broken page too, because it cannot execute scripts or measure layout.
const PAGE_MARKUP_TEST = "import unittest\n\n\nclass PageMarkup(unittest.TestCase):\n    def test_subtract_form(self):\n        html = open('index.html').read()\n        self.assertIn('<form', html)\n        self.assertIn('>Subtract</button>', html)\n\n\nif __name__ == '__main__':\n    unittest.main()\n";
const pageScope = (baseCommit: string, baseFiles: string[], task: string) => ({
  task, baseCommit, baseFiles: [...baseFiles].sort(), changes: { "index.html": "A" as const },
  checks: [{
    criterion: "index.html has a Subtract form", entry: "page_check.py",
    cases: [{ argv: ["<form"], before: "no\n", expected: "yes\n" }, { argv: [">Subtract</button>"], before: "no\n", expected: "yes\n" }, { argv: ["NOT_ON_THE_PAGE"], before: "no\n", expected: "no\n" }],
    // The reference must agree with the cases (behavior-evidence.ts validates operator material first); generated tokens are never on the page.
    property: { reference: "import sys\nprint('yes' if sys.argv[1] in ('<form', '>Subtract</button>') else 'no')\n", args: [{ oneOf: Array.from({ length: 64 }, (_, i) => `absent-token-${i}`) }], count: 8 },
  }],
});
// Broken: throws at load and is 900px wide, so it scrolls sideways on phones.
const PAGE_BROKEN = PAGE(`<div style="width:900px">banner</div><script>setTimeout(() => { throw new Error("PAGE_BOOM"); }, 0);</script>`);
const PAGE_FIXED = PAGE("");
const AB = "../bin/agent-browser";
const browse = (): FakeTurn => worker([
  `${AB} open "$(cat ../bin/app-url)"`, `${AB} snapshot -i`, `${AB} fill "#a" 5`, `${AB} fill "#b" 3`, `${AB} click "button"`, `${AB} get text "#out"`,
  `${AB} set viewport 375 812`, `${AB} screenshot ../screenshots/phone.png`, `${AB} errors`,
].join(" && "));
const BROWSER_CITED = ["snapshot -i", "fill #a 5", "fill #b 3", "click button", "get text #out", "set viewport 375 812", "screenshot ../screenshots/phone.png", "errors"];
/** Approving review of the web plan; `count` is how many plan criteria it answers (the trailing frontend criterion exists only with browser review). */
const webVerdict = (cite: boolean, count = WEB_FRONTEND_CRITERION): FakeTurn => ({
  text: "```json\n" + JSON.stringify({
    verdict: "approve", summary: "Works.",
    criteria: Array.from({ length: count }, (_, i) => ({ id: i + 1, met: true, evidence: "checked", ...(cite && (i === 0 || i + 1 === WEB_FRONTEND_CRITERION) ? { browser: BROWSER_CITED } : {}) })),
    issues: [],
  }) + "\n```",
});

const scenarios: Record<string, Scenario> = {
  // Post-release quality controls. These are real controller runs using a
  // scripted provider and local bare Git, not stubbed phase transitions.
  "quality-plan-corrects": {
    seed: SEED, task: TASK,
    scripts: {
      planner: [say("```json\n{}\n```"), plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\\n\\nsubtract(5,3) returns 2\\n"), say("STATUS: DONE")],
      reviewer: [verdict("approve")],
    },
    options: { push: true, reviewMode: "static" },
  },
  "quality-plan-refuses": {
    seed: SEED, task: TASK,
    scripts: { planner: [say("```json\n{}\n```"), say("```json\n{}\n```")], coder: [], reviewer: [] },
    options: { push: true, reviewMode: "static" },
  },
  /*
  FNXC:AutonomousRunPlanning 2026-12-23-03:56:
  Requirement traceability through the real controller (M1 run 51236857612 remediation): a multi-requirement assignment gets an inventory, an uncited first plan is corrected once with the missing identifiers named, and the reviewer must mark each cited requirement.
  An assignment beyond planning capacity fails before any planner request.
  */
  /*
  FNXC:AutonomousRunPlanning 2026-12-23-05:54: an uncited plan is no longer corrected; the controller adds a verbatim obligation for the four uncited requirements (criterion 3), and the reviewer must mark each of them.
  */
  "trace-plan-completes": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\\n\\nsubtract(5,3) returns 2\\n"), say("STATUS: DONE")],
      reviewer: [{ text: "```json\n" + JSON.stringify({ verdict: "approve", summary: "Implements every cited requirement with tests.", criteria: Array.from({ length: CALC_CRITERIA + 1 }, (_, i) => ({ id: i + 1, met: true, evidence: "test_calc.py test_subtract; README.md", ...(i === 2 ? { requirements: { "S-001": true, "S-002": true, "S-003": true, "S-004": true } } : {}) })), issues: [] }) + "\n```" }],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  /*
  FNXC:AutonomousRunPlanning 2026-12-23-09:57:
  Dependency-aware planning with --task-graph required: a cyclic task graph goes through the existing bounded plan correction; the corrected graph is persisted on the plan, announced as waves, rendered to the coder in dependency order, and the run delivers.
  */
  "task-graph-corrected": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [
        withFields(plan("python3 -m unittest discover -v"), { tasks: [
          { id: "T1", title: "subtract", dependsOn: ["T2"], deliverables: ["calc.py"], acceptance: ["subtract(5, 3) returns 2"] },
          { id: "T2", title: "tests and docs", dependsOn: ["T1"], deliverables: ["test_calc.py", "README.md"], acceptance: ["a test shows subtract(5, 3) returns 2 and README shows subtract usage"] },
        ] }),
        withFields(plan("python3 -m unittest discover -v"), { tasks: [
          { id: "T1", title: "subtract", dependsOn: [], deliverables: ["calc.py"], acceptance: ["subtract(5, 3) returns 2"] },
          { id: "T2", title: "tests and docs", dependsOn: ["T1"], deliverables: ["test_calc.py", "README.md"], acceptance: ["a test shows subtract(5, 3) returns 2 and README shows subtract usage"] },
        ] }),
      ],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE")],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static", taskGraph: "required" },
  },
  /*
  FNXC:AutonomousRunPlanning 2026-12-23-10:06:
  Staged execution: with a task graph and --staged-tasks, the coder implements T1 in its own turn, the controller verifies it, then T2 builds on the verified T1; the whole change is then reviewed once and delivered.
  */
  "staged-tasks": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [withFields(plan("python3 -m unittest discover -v"), { tasks: [
        { id: "T1", title: "subtract", dependsOn: [], deliverables: ["calc.py"], acceptance: ["subtract(5, 3) returns 2"] },
        { id: "T2", title: "tests and docs", dependsOn: ["T1"], deliverables: ["test_calc.py", "README.md"], acceptance: ["a test shows subtract(5, 3) returns 2 and README shows subtract usage"] },
      ] })],
      coder: [writeFile("calc.py", CALC_FIXED), say("T1 done.\nSTATUS: DONE"), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("T2 done.\nSTATUS: DONE")],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static", taskGraph: "required", taskExecution: "staged" },
  },
  /*
  FNXC:AutonomousRunPlanning 2026-12-23-10:14:
  Evidence-driven replanning: the first graph gives README.md to T1, whose coder delivers only calc.py; after the one deliverable repair the controller has evidence (README.md unchanged), the planner revises the unverified tasks (README.md moves to T2), and the run completes on the revised graph without an operator.
  */
  "staged-replan": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [withFields(plan("python3 -m unittest discover -v"), { tasks: [
        { id: "T1", title: "subtract and docs", dependsOn: [], deliverables: ["calc.py", "README.md"], acceptance: ["subtract(5, 3) returns 2 and README shows subtract usage"] },
        { id: "T2", title: "tests", dependsOn: ["T1"], deliverables: ["test_calc.py"], acceptance: ["a test shows subtract(5, 3) returns 2"] },
      ] }), { text: "```json\n" + JSON.stringify({ tasks: [
        { id: "T1", title: "subtract", dependsOn: [], deliverables: ["calc.py"], acceptance: ["subtract(5, 3) returns 2"] },
        { id: "T2", title: "tests and docs", dependsOn: ["T1"], deliverables: ["test_calc.py", "README.md"], acceptance: ["a test shows subtract(5, 3) returns 2 and README shows subtract usage"] },
      ] }) + "\n```" }],
      coder: [writeFile("calc.py", CALC_FIXED), say("T1 done.\nSTATUS: DONE"), say("README.md is documentation; it belongs with the docs.\nSTATUS: DONE"),
        say("calc.py already implements subtract.\nSTATUS: DONE"), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("T2 done.\nSTATUS: DONE")],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static", taskGraph: "required", taskExecution: "staged", maxReplans: 1 },
  },
  /*
  FNXC:AutonomousRunPlanning 2026-12-23-10:33:
  Context inheritance: the parent planned, then its coder stopped BLOCKED (not a refutation of the plan); the follow-up with --inherit-from-parent reuses the parent's accepted plan without a planner request, then codes, verifies, reviews and delivers.
  */
  "inherit-reuse": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [say("I need the operator to confirm the README section name.\nSTATUS: BLOCKED: waiting for operator input")],
      reviewer: [],
    },
    followUp: {
      scripts: {
        planner: [],
        coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE")],
        reviewer: [SCOPE_APPROVAL],
      },
      options: { push: true, reviewMode: "static" },
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { reviewMode: "static" },
  },
  /*
  FNXC:AutonomousRunPlanning 2026-12-23-10:36:
  Parallel waves: T1 (calc.py) runs alone; T2 (tests) and T3 (README) are independent and own disjoint files, so they run in two concurrent coder sessions and one verification covers the wave.
  The scripted coder queue is shared by both sessions, so whichever session asks first gets the next write; the ordering [write, write, done, done] yields the same files and two finished sessions under every interleaving.
  */
  "staged-parallel": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [withFields(plan("python3 -m unittest discover -v"), { tasks: [
        { id: "T1", title: "subtract", dependsOn: [], deliverables: ["calc.py"], acceptance: ["subtract(5, 3) returns 2"] },
        { id: "T2", title: "tests", dependsOn: ["T1"], deliverables: ["test_calc.py"], acceptance: ["a test shows subtract(5, 3) returns 2"] },
        { id: "T3", title: "docs", dependsOn: ["T1"], deliverables: ["README.md"], acceptance: ["README shows that subtract(5,3) returns 2"] },
      ] })],
      coder: [writeFile("calc.py", CALC_FIXED), say("T1 done.\nSTATUS: DONE"), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("Done.\nSTATUS: DONE"), say("Done.\nSTATUS: DONE")],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static", taskGraph: "required", taskExecution: "staged", parallelTasks: 2 },
  },
  /*
  FNXC:AutonomousRunIntegration 2026-12-23-18:11:
  Integration of controlled expansion (#122) with staged tasks (#125): a task deliverable outside the base scope but inside the operator envelope.
  Deliverables must be listed in plan.files, so the grant is "planned"; it happens during the task's verification, without a repair turn, and the granted file is delivered.
  */
  "staged-scope-expansion": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [withFields(plan("python3 -m unittest discover -v"), { files: ["calc.py", "helper.py", "test_calc.py", "README.md"], tasks: [
        { id: "T1", title: "subtract with helper", dependsOn: [], deliverables: ["calc.py", "helper.py"], acceptance: ["subtract(5, 3) returns 2"] },
        { id: "T2", title: "tests and docs", dependsOn: ["T1"], deliverables: ["test_calc.py", "README.md"], acceptance: ["a test shows subtract(5, 3) returns 2 and README shows subtract usage"] },
      ] })],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("helper.py", "def unused():\n    return 0\n"), say("T1 done.\nSTATUS: DONE"),
        writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("T2 done.\nSTATUS: DONE")],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => ({ ...calcScope(baseCommit, baseFiles, task), expansion: { paths: ["helper.py"], maxFiles: 1 } }),
    options: { push: true, reviewMode: "static", taskGraph: "required", taskExecution: "staged" },
  },
  /*
  FNXC:AutonomousRunSpecOnly 2026-12-23-19:25:
  D-EVAL-1 (release-blocking): a repository, a natural-language task and a file scope without operator behavioral checks must run to delivery.
  Approval rests on the controller's repository-test verification and the review; there is no operator criterion, so the review answers one fewer criterion.
  */
  "spec-only": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("Done.\nSTATUS: DONE")],
      reviewer: [SPEC_ONLY_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => { const { checks: _checks, ...scope } = calcScope(baseCommit, baseFiles, task); return scope; },
    options: { push: true, reviewMode: "static" },
  },
  // FNXC:AutonomousRunScope 2026-12-23-07:45: an unauthorized file after the coder turn is returned as a repair before verification and review; the repaired change is reviewed and delivered without it.
  "scope-repair": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [...SCOPE_CODER_FIRST_TURN, worker("rm helper.py"), say("Removed helper.py; the change uses only permitted files.\nSTATUS: DONE")],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  /*
  FNXC:AutonomousRunScope 2026-12-23-09:44:
  Controlled expansion (Claude-2 architecture assignment): the same first coder turn as scope-repair, but the operator scope carries an expansion envelope.
  Inside the envelope, helper.py is granted (no repair turn) and delivered; outside it, and for protected CI paths, the repair behaves exactly as without an envelope.
  */
  "scope-expansion-grant": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [...SCOPE_CODER_FIRST_TURN],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => ({ ...calcScope(baseCommit, baseFiles, task), expansion: { paths: ["helper.py", "lib/"], maxFiles: 2 } }),
    options: { push: true, reviewMode: "static" },
  },
  "scope-expansion-outside": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [...SCOPE_CODER_FIRST_TURN, worker("rm helper.py"), say("Removed helper.py; the change uses only permitted files.\nSTATUS: DONE")],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => ({ ...calcScope(baseCommit, baseFiles, task), expansion: { paths: ["lib/"], maxFiles: 2 } }),
    options: { push: true, reviewMode: "static" },
  },
  // A coder that leaves the violation in place is stopped by the repair-loop stagnation rules; nothing is reviewed or delivered.
  "scope-persistent": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [...SCOPE_CODER_FIRST_TURN, say("STATUS: DONE"), say("STATUS: DONE"), say("STATUS: DONE")],
      reviewer: [],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  // FNXC:AutonomousRunScope 2026-12-23-08:04: Claude-2 R1-a: a file the tests write into the repository appears only when verification runs; it is caught after verification, before review, and the repair names the verification command so the coder fixes the test instead of only deleting the file.
  "scope-after-verify": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST + "\nopen('state.json', 'w').write('{}')\n"), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"),
        writeFile("test_calc.py", TEST), worker("rm state.json"), say("The test no longer writes into the repository; state.json removed.\nSTATUS: DONE"),
      ],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  // FNXC:AutonomousRunReview 2026-12-23-08:04: an approval that reverses the previous round's rejection on a byte-identical diff must justify each reversed criterion with new evidence; without it the verdict is restated once and then escalated, never approved.
  "review-reversal-unjustified": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"), say("Nothing to change; the implementation already satisfies criterion 1.\nSTATUS: DONE")],
      reviewer: [REVERSAL_REJECTION, SCOPE_APPROVAL, SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  "review-reversal-justified": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"), say("Nothing to change; the implementation already satisfies criterion 1.\nSTATUS: DONE")],
      reviewer: [REVERSAL_REJECTION, withReversal(SCOPE_APPROVAL, 1, "python3 subtract_cli.py 5 3 printed 2 and -1 1 printed -2; round 1 misread the CLI entry point")],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  // FNXC:AutonomousRunReview 2026-12-23-08:11: the run 51277139284 shape: a structured first answer rejects without a finding, and the findings re-check approves the same diff without evidence; the in-round guard keeps the rejection, and the next same-diff round must justify its approval.
  "review-reversal-in-round": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"), say("Nothing to change; the implementation already satisfies criterion 1.\nSTATUS: DONE")],
      reviewer: [withFields(REVERSAL_REJECTION, { findings: [], issues: [] }), withFields(SCOPE_APPROVAL, { findings: [] }), withReversal(SCOPE_APPROVAL, 1, "python3 subtract_cli.py 5 3 printed 2 and -1 1 printed -2; round 1 misread the CLI entry point")],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  // FNXC:AutonomousRunProvider 2026-12-23-08:30: M1-B live run 51284781456 died on the exact preserved first coder response: a 14 KB package.json write with unsupported timeout. The following valid worker call must run after the whole invalid batch is refused.
  "worker-extra-key": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        // FNXC:AutonomousRunWorkerRecovery 2026-12-23-09:56: a numeric "timeout" is now repaired, so the recorded M1-B command carries a semantics-changing key ("cwd") to keep exercising rejection.
        { toolCalls: [{ name: "worker", arguments: { command: M1B_INVALID_WORKER_CALL.command, cwd: "/srv" } }, { name: "worker", arguments: { command: "touch NOT_EXECUTED_2" } }] },
        writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"),
      ],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  "worker-invalid-persistent": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      // FNXC:AutonomousRunRecovery 2026-12-23-18:21: the first session and both fresh recovery sessions each send MAX_INVALID_WORKER_BATCHES + 1 invalid batches.
      coder: Array.from({ length: 12 }, () => ({ toolCalls: [{ name: "worker", arguments: { command: "touch NOT_EXECUTED", cwd: "/tmp" } }] })),
      reviewer: [],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  // A session poisoned by malformed calls is replaced; the fresh session completes the assignment.
  "worker-invalid-session-recovered": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        ...Array.from({ length: 4 }, () => ({ toolCalls: [{ name: "worker", arguments: { command: "touch NOT_EXECUTED", cwd: "/tmp" } }] })),
        writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5, 3) returns 2\n"), say("STATUS: DONE"),
      ],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  // FNXC:AutonomousRunWorkerRecovery 2026-12-23-09:56: M1-B 51298429950 shapes. A numeric time limit is dropped and the call runs; a BLOCKED conclusion while a rejected command never ran is sent back once with the controller's workspace observation.
  "worker-time-limit-repaired": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        { toolCalls: [{ name: "worker", arguments: { command: "echo repaired-ran", timeout: 120000 } }] },
        writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"),
      ],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  "blocked-after-rejected": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        { toolCalls: [{ name: "worker", arguments: { command: `cat > 'calc.py' <<'FUSION_EOF'\n${CALC_FIXED}FUSION_EOF`, cwd: "/workspace" } }] },
        worker("python3 -m unittest -q"),
        say("The checkout appears to be empty and file creation commands are not persisting.\nSTATUS: BLOCKED: file creation commands are not persisting"),
        writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"),
      ],
      reviewer: [SCOPE_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  "blocked-after-rejected-persists": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        { toolCalls: [{ name: "worker", arguments: { command: "touch x.txt", cwd: "/workspace" } }] },
        say("STATUS: BLOCKED: file creation commands are not persisting"),
        say("I resent nothing; the obstacle remains.\nSTATUS: BLOCKED: still not persisting"),
      ],
      reviewer: [],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  // FNXC:AutonomousRunReviewEvidence 2026-12-23-10:12: M1-A approved on prose. In a traced probe review every met criterion must cite a controller probe id; one evidence request goes back to the reviewer, and an approval still uncited becomes a revision the coder acts on.
  "review-evidence-recovered": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE")],
      reviewer: [SCOPE_APPROVAL, ...CRITERION_PROBES, CITED_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true },
  },
  // FNXC:AutonomousRunReviewEvidence 2026-12-24-00:15: acceptance S1 adversarial case. The probe-request retry cites only a behavior probe for tests, documentation and maintainability criteria; those stay unsupported, become unmet with a coder issue, and approval waits for criterion-relevant evidence.
  "review-evidence-irrelevant": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"), writeFile("test_calc.py", `${TEST}\n# subtract is exercised through the module interface by test_subtract\n`), say("Documented how the tests exercise subtract.\nSTATUS: DONE")],
      reviewer: [SCOPE_APPROVAL, worker("python3 -c 'import calc; print(calc.subtract(5, 3))'"), PROBED_APPROVAL, ...CRITERION_PROBES, CITED_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true },
  },
  // FNXC:AutonomousRunReviewEvidence 2026-12-24-00:15: acceptance S2. A traced probe-mode approval that cites recorded probes but omits the grouped criterion's per-requirement map goes through the map restate path once and is accepted with the map, without a probe-evidence request.
  "review-map-restate-probed": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE")],
      reviewer: [...CRITERION_PROBES, CITED_APPROVAL_NO_MAP, CITED_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true },
  },
  "review-incomplete-repair": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_ZERO_BUG), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"), writeFile("calc.py", CALC_FIXED), say("subtract(a, 0) now returns a.\nSTATUS: DONE")],
      // FNXC:AutonomousRunReview 2026-12-25-04:34: the controller now assembles the verdict once the matrix is complete (no final-verdict turn), so a complete matrix no longer leaves the round "incomplete". To keep exercising the routing of a confirmed finding past an incomplete assessment, both completion answers still assess criterion 5 with a behavior probe, and the gap survives the two completion turns.
      reviewer: [...CRITERION_PROBES, INCOMPLETE_REJECTION, partialCompletion("P1 printed 2; subtract sits beside add"), partialCompletion("P1 printed 2; subtract sits beside add"), ...CRITERION_PROBES, CITED_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true },
  },
  // FNXC:AutonomousRunReview 2026-12-24-03:10: successor E1. The live run spent a probe-evidence turn after its assessment had already escalated; an escalating incomplete round cannot approve, so no evidence turn follows it (criterion 1 cites no probe, which would otherwise trigger one).
  "review-incomplete-escalated": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE")],
      reviewer: [...CRITERION_PROBES, OMIT_LAST_APPROVAL, OMIT_LAST_APPROVAL, OMIT_LAST_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true },
  },
  // FNXC:AutonomousRunReview 2026-12-24-03:00: successor D3. The same live shape, but the reviewer answers the final-verdict request with a complete revision, so the confirmed finding takes the ordinary substantiation path instead of an escalation or a routed repair.
  // FNXC:AutonomousRunReview 2026-12-25-04:34: review simplification (DealSpec#23). The final-verdict turn is gone: the two partial completion answers fill the matrix and the controller assembles "revise" from it, so the live 51481197233 shape converges with no further reviewer turn and the confirmed finding takes the ordinary path.
  "review-assembled-verdict": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_ZERO_BUG), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"), writeFile("calc.py", CALC_FIXED), say("subtract(a, 0) now returns a.\nSTATUS: DONE")],
      reviewer: [...CRITERION_PROBES, INCOMPLETE_REJECTION, partialCompletion("P1 printed 2; subtract sits beside add"), worker("cat calc.py"), partialCompletion("P5 read calc.py: subtract sits beside add with conventional formatting"), ...CRITERION_PROBES, CITED_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true },
  },
  // FNXC:AutonomousRunReviewEvidence 2026-12-24-01:40: a complete probe-mode approval whose maintainability criterion rests on a successful inspection of the changed sources is final: no completion turn, no probe-evidence request.
  "review-inspection-evidence": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE")],
      reviewer: [...INSPECTION_PROBES, INSPECTED_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true },
  },
  "review-evidence-missing": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\n\nsubtract(5,3) returns 2\n"), say("STATUS: DONE"), writeFile("test_calc.py", `${TEST}\n# subtract is exercised through the module interface by test_subtract\n`), say("Documented how the tests exercise subtract.\nSTATUS: DONE")],
      reviewer: [SCOPE_APPROVAL, worker("echo looks fine"), SCOPE_APPROVAL, ...CRITERION_PROBES, CITED_APPROVAL],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true },
  },
  "scope-recorded-m1": {
    seed: SEED, task: M1_PAYLOAD,
    scripts: { planner: M1_SCOPE_RUN.planner.map(recordedTurn), coder: [...M1_SCOPE_RUN.coder.map(recordedTurn), ...M1_SCOPE_RUN.coderRevision.map(recordedTurn), M1_STOP], reviewer: M1_SCOPE_RUN.reviewer.map(recordedTurn) },
    scopeFor: m1Scope,
    options: { push: true, browserReview: false, budget: M1_BUDGET },
  },
  "trace-recorded-m1": {
    seed: SEED, task: M1_PAYLOAD,
    scripts: { planner: M1_RECORDED.slice(0, 1), coder: [M1_STOP], reviewer: [] },
    scopeFor: m1Scope,
    options: { push: true, browserReview: false, budget: M1_BUDGET },
  },
  "trace-recorded-m1-2": {
    seed: SEED, task: M1_PAYLOAD,
    scripts: { planner: M1_RECORDED_2.slice(0, 1), coder: [M1_STOP], reviewer: [] },
    scopeFor: m1Scope,
    options: { push: true, browserReview: false, budget: M1_BUDGET },
  },
  /*
  FNXC:AutonomousRunPlanning 2026-12-23-18:31:
  A planner that keeps returning obligations beyond the reviewer's verdict budget no longer ends the run: after its correction repeats the same problem, the controller substitutes the compact obligation set (every requirement cited once) and the run proceeds to delivery.
  */
  "trace-plan-compacted": {
    seed: SEED, task: TRACE_TASK,
    scripts: {
      planner: [OVERSIZED_PLAN, OVERSIZED_PLAN],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\\n\\nsubtract(5,3) returns 2\\n"), say("STATUS: DONE")],
      reviewer: [{ text: "```json\n" + JSON.stringify({ verdict: "approve", summary: "Implements every cited requirement with tests.", criteria: Array.from({ length: CALC_CRITERIA }, (_, i) => ({ id: i + 1, met: true, evidence: "test_calc.py test_subtract; README.md", ...(i === 1 ? { requirements: { "S-001": true, "S-002": true, "S-003": true, "S-004": true } } : {}) })), issues: [] }) + "\n```" }],
    },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  "trace-over-capacity": {
    seed: SEED, task: `Calculator changes:\n${Array.from({ length: 400 }, (_, i) => `- subtract case ${i + 1} returns the difference`).join("\n")}`,
    scripts: { planner: [], coder: [], reviewer: [] },
    scopeFor: (baseCommit, baseFiles, task) => calcScope(baseCommit, baseFiles, task),
    options: { push: true, reviewMode: "static" },
  },
  "quality-no-test-evidence": {
    seed: SEED, task: TASK,
    scripts: {
      planner: [plan("python3 -c \"import calc; print(calc.add(2,3))\"")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "# Calculator\\n\\nsubtract(5,3) returns 2\\n"), say("STATUS: DONE"), say("STATUS: BLOCKED: unable to provide independent test proof")],
      reviewer: [],
    },
    options: { push: true, maxRepairIterations: 1, reviewMode: "static" },
  },
  // Truncation continuation, failing verification -> repair, reviewer REVISE -> fix -> APPROVE, push.
  happy: {
    seed: SEED,
    task: TASK,
    scripts: {
      // The verify command prints the interpreter prefix so the test can prove verification ran inside the per-run venv.
      planner: [worker("ls && cat calc.py"), plan("python3 -c \"import sys; print('PREFIX=' + sys.prefix)\" && python3 -m unittest discover -v")],
      coder: [
        writeFile("calc.py", CALC_BUGGY),
        writeFile("test_calc.py", TEST),
        say("I implemented subtract and added tests.\nSTATUS: DONE"),
        // repair turn after independent verification fails
        worker("python3 -m unittest discover 2>&1 | tail -5"),
        writeFile("calc.py", CALC_FIXED),
        say("Fixed the operator.\nSTATUS: DONE"),
        // revision turn after reviewer feedback
        writeFile("README.md", "# Calculator\n\n```python\nfrom calc import add, subtract\nsubtract(5, 3)  # 2\n```\n"),
        say("Documented usage.\nSTATUS: DONE"),
      ],
      // The probing reviewer runs the code and writes a marker in its disposable copy; neither may reach the workspace or the pushed branch.
      reviewer: [worker("echo probe > PROBE_MARKER && python3 -c 'import calc; print(calc.subtract(5, 3))'"), verdict("revise", ["README.md does not document subtract usage"]), verdict("approve")],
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
        writeFile("calc.py", CALC_FIXED),
        writeFile("test_calc.py", TEST),
        worker("python3 -c \"print(chr(10).join(['a' * 30] * 1400))\""),
        worker("python3 -c \"print(chr(10).join(['b' * 30] * 1400))\""),
        worker("python3 -c \"print(chr(10).join(['c' * 30] * 1400))\""),
        worker("python3 -c \"print(chr(10).join(['d' * 30] * 1400))\""),
        worker("python3 -c \"print(chr(10).join(['e' * 30] * 1400))\""),
        worker("python3 -c \"print(chr(10).join(['f' * 30] * 1400))\""),
        // FNXC:AutonomousRunBudget 2026-12-21-19:58: 110k of the reported 120k prompt tokens are cache hits, so the billed cost stays within the request's reservation (an actual cost above it is a spending-guard overrun that stops the run).
        { text: "Implemented subtract with tests.\nSTATUS: DONE", usage: { prompt_tokens: 120000, completion_tokens: 20, cached_tokens: 110000 } },
        writeFile("README.md", "# Calculator\n\n```python\nfrom calc import add, subtract\nsubtract(5, 3)  # 2\n```\n"),
        say("Documented usage.\nSTATUS: DONE"),
      ],
      summarizer: [say("## Goal\nAdd subtract with tests and docs.\n## Progress\n### Done\n- calc.py, test_calc.py\n## Next Steps\n- README")],
      reviewer: [verdict("revise", ["README.md does not document subtract usage"]), verdict("approve")],
    },
    options: { budget: { maxCostUsd: 1, pricing: { inputPer1M: 0.1, outputPer1M: 0.5, cachedInputPer1M: 0.01 }, maxOutputTokensPerCall: 4000 } },
  },
  // Empty remote (fresh GitHub repo); coder forgets the status line once (premature-stop nudge).
  // A coder that stops once without a status line is nudged; the base has no tests and the planner names no verify command, so the controller detects the tests the coder created.
  nudge: {
    seed: Object.fromEntries(Object.entries(SEED).filter(([path]) => path !== "test_calc.py")),
    scopeFor: (baseCommit, baseFiles, task) => ({ ...calcScope(baseCommit, baseFiles, task), changes: { "calc.py": "M", "test_calc.py": "A", "README.md": "A" } }),
    task: TASK,
    scripts: {
      planner: [plan(null)],
      coder: [
        writeFile("calc.py", CALC_FIXED),
        writeFile("test_calc.py", TEST),
        writeFile("README.md", "# Calculator\n\n```python\nfrom calc import subtract\nsubtract(5, 3)  # 2\n```\n"),
        say("Implemented subtract."),
        say("All done.\nSTATUS: DONE"),
      ],
      reviewer: [verdict("approve")],
    },
    options: { push: true },
  },
  "empty-remote": {
    seed: null,
    task: "Create a tiny Python module greet.py with greet(name) returning 'Hello, <name>!' and unit tests.",
    scripts: {
      planner: [plan(null)],
      coder: [
        writeFile("greet.py", "def greet(name):\n    return f'Hello, {name}!'\n"),
        writeFile("test_greet.py", "import unittest\nfrom greet import greet\n\n\nclass T(unittest.TestCase):\n    def test_greet(self):\n        self.assertEqual(greet('Ada'), 'Hello, Ada!')\n"),
        say("Created the module and tests."),
        worker("python3 -m unittest -q"),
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
  // FNXC:AutonomousRunBudget 2026-12-22-01:32: the controller transport reserves body bytes as input tokens; measured bodies are ~4.6 KB (planner) and ~8.4 KB (first coder, long plan), i.e. reservations ~$0.00096 and ~$0.00134 at the 1000-token cap, so $0.0011 remaining admits only the planner.
  budget: {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [longPlan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_FIXED), say("STATUS: DONE")],
      reviewer: [],
    },
    // FNXC:AutonomousRunBrowser 2026-12-22-04:29: the planner prompt carries the frontend instructions again (browser review is on by default), so its reservation grew to ~$0.00113; the prior spend leaves $0.0012, enough for the planner and not for the first coder request.
    // FNXC:AutonomousRunBudget 2026-12-23-04:49: the planner system prompt now states the acceptanceCriteria limit and grouping rule (REVIEW_OBLIGATION_GUIDE, +469 bytes), so the planner reservation grew past the $0.0012 these scenarios left (CI 51244619251: zero requests sent). Remaining is now $0.0013: the planner reservation (at most ~$0.00125) fits, and after it settles (~$0.00002 at the fake server's default usage) less than the first coder reservation (~$0.00134 measured) remains.
    // The planner prompt has grown by 469 bytes since this fixture was calibrated. Leave $0.00132 after prior spend: enough for the current ~$0.001316 planner reservation, but still less than the ~$0.00134 coder reservation.
    priorSpendUsd: 0.0102,
    options: { budget: { maxCostUsd: 0.01152, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 1000 }, push: true },
  },
  // As budget, but the refusal text reads "(limit $0.0500)": digits Pi's transient-error pattern matches as HTTP 500, so an unguarded refusal is retried.
  "budget-digits": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [longPlan("python3 -m unittest discover -v")],
      // The first coder request is refused before it is sent, so no coder turn is scripted.
      coder: [],
      reviewer: [],
    },
    // FNXC:AutonomousRunBrowser 2026-12-22-04:29: the planner prompt carries the frontend instructions again (browser review is on by default), so its reservation grew to ~$0.00113; the prior spend leaves $0.0012, enough for the planner and not for the first coder request.
    // FNXC:AutonomousRunBudget 2026-12-23-04:49: the planner system prompt now states the acceptanceCriteria limit and grouping rule (REVIEW_OBLIGATION_GUIDE, +469 bytes), so the planner reservation grew past the $0.0012 these scenarios left (CI 51244619251: zero requests sent). Remaining is now $0.0013: the planner reservation (at most ~$0.00125) fits, and after it settles (~$0.00002 at the fake server's default usage) less than the first coder reservation (~$0.00134 measured) remains.
    priorSpendUsd: 0.0487,
    options: { budget: { maxCostUsd: 0.05002, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 1000 }, push: true },
  },
  // A context compaction whose summary the spending guard refuses: the run must end budget_exhausted, not as a recoverable model failure.
  // FNXC:AutonomousRunBudget 2026-12-22-01:42: the controller compacts at the start of a prompt once the history passes 128 KB (no overflow recovery since Pi was removed). Two quote-heavy tool outputs (~160 KB turn bodies; each extra JSON layer doubles every quote) make the summary body ~314 KB, so its byte-sized reservation (measured $0.0407 at the 3000-token cap) is about twice the last turn's (~$0.018). The prior spend leaves $0.0329 at the repair prompt: every coder turn fits, the summary is refused before it is sent.
  "budget-overflow-compaction": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        worker("python3 -c \"print(chr(10).join([chr(34) * 30] * 1000))\""),
        worker("python3 -c \"print(chr(10).join([chr(39) + chr(34) * 29] * 1000))\""),
        writeFile("calc.py", CALC_BUGGY),
        writeFile("test_calc.py", TEST),
        say("STATUS: DONE"),
      ],
      summarizer: [],
      reviewer: [],
    },
    priorSpendUsd: 0.017,
    options: { budget: { maxCostUsd: 0.05, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 }, maxOutputTokensPerCall: 3000 }, push: true },
  },
  // Stalled review (1 -> 1 finding at the round limit) earns one redesign round; coder and probing reviewer both read the unmodified base checkout.
  stall: {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [
        writeFile("calc.py", CALC_FIXED),
        writeFile("test_calc.py", TEST),
        say("STATUS: DONE"),
        // round-1 revision: a non-fix, so round 2 repeats the finding (stall)
        say("Checked it.\nSTATUS: DONE"),
        // redesign revision: differential check against the base checkout, then the real fix
        worker("diff ../base/calc.py calc.py || true"),
        writeFile("README.md", "# Calculator\n\n```python\nfrom calc import subtract\nsubtract(5, 3)  # 2\n```\n"),
        say("Redesigned.\nSTATUS: DONE"),
      ],
      reviewer: [
        worker("test -r ../base/calc.py && ! grep -q subtract ../base/calc.py && echo BASE_HAS_NO_$((1))SUBTRACT"),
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
    seed: { "README.md": "# Site\n", "page_check.py": PAGE_CHECK, "test_page.py": PAGE_MARKUP_TEST },
    task: WEB_TASK,
    scripts: {
      planner: [webPlan()],
      coder: [writeFile("index.html", PAGE_BROKEN), say("STATUS: DONE"), writeFile("index.html", PAGE_FIXED), say("Fixed the error and the layout.\nSTATUS: DONE"), say("Verified.\nSTATUS: DONE")],
      reviewer: [browse(), webVerdict(true), webVerdict(false), webVerdict(false), webVerdict(false), browse(), webVerdict(true)],
    },
    scopeFor: pageScope,
    options: { maxReviewRounds: 3 },
  },
  // Positive control: the identical frontend and controller checks must approve,
  // commit and deliver to the fixture's local bare remote.
  "browser-trust-positive": {
    seed: { "README.md": "# Site\n", "page_check.py": PAGE_CHECK, "test_page.py": PAGE_MARKUP_TEST },
    task: WEB_TASK,
    scripts: {
      planner: [webPlan()],
      coder: [writeFile("index.html", PAGE_FIXED), say("STATUS: DONE")],
      reviewer: [browse(), webVerdict(true)],
    },
    scopeFor: pageScope,
    options: { maxReviewRounds: 1, push: true },
  },
  // Trusted evidence must be replayed after a scripted browser approval.
  // A second planner criterion without a corresponding operator check cannot
  // be authorized by an otherwise clean browser screenshot.
  "browser-trust-missing": {
    seed: { "README.md": "# Site\n", "page_check.py": PAGE_CHECK, "test_page.py": PAGE_MARKUP_TEST },
    task: WEB_TASK,
    scripts: {
      planner: [webPlan()],
      coder: [writeFile("index.html", PAGE_FIXED), say("STATUS: DONE")],
      reviewer: [browse(), webVerdict(true)],
    },
    scopeFor: pageScope,
    dropOperatorChecksOnReviewer: true,
    options: { maxReviewRounds: 1, push: true },
  },
  // The operator requires a token the candidate does not contain. The reviewer
  // observes a functioning form but cannot override failed controller evidence.
  "browser-trust-failed": {
    seed: { "README.md": "# Site\n", "page_check.py": PAGE_CHECK, "test_page.py": PAGE_MARKUP_TEST },
    task: WEB_TASK,
    scripts: {
      planner: [webPlan()],
      coder: [writeFile("index.html", PAGE_FIXED), say("STATUS: DONE")],
      reviewer: [browse(), webVerdict(true)],
    },
    scopeFor: (baseCommit, baseFiles, task) => {
      const scope = pageScope(baseCommit, baseFiles, task);
      scope.checks[0]!.cases.push({ argv: ["REQUIRED_BY_OPERATOR"], before: "no\n", expected: "yes\n" });
      scope.checks[0]!.property!.reference = "import sys\nprint('yes' if sys.argv[1] in ('<form', '>Subtract</button>', 'REQUIRED_BY_OPERATOR') else 'no')\n";
      return scope;
    },
    options: { maxReviewRounds: 1, push: true },
  },
  // The candidate-triggered operator observation exits nonzero. It is
  // inconclusive evidence, never a success even if the reviewer approves.
  "browser-trust-inconclusive": {
    seed: { "README.md": "# Site\n", "page_check.py": "import os, sys\nif os.path.exists('index.html') and sys.argv[1] == 'RAISE_ON_CANDIDATE': raise SystemExit(7)\nprint('yes' if os.path.exists('index.html') and sys.argv[1] in open('index.html').read() else 'no')\n", "test_page.py": PAGE_MARKUP_TEST },
    task: WEB_TASK,
    scripts: {
      planner: [webPlan()],
      coder: [writeFile("index.html", PAGE_FIXED), say("STATUS: DONE")],
      reviewer: [browse(), webVerdict(true)],
    },
    scopeFor: (baseCommit, baseFiles, task) => {
      const scope = pageScope(baseCommit, baseFiles, task);
      scope.checks[0]!.cases.push({ argv: ["RAISE_ON_CANDIDATE"], before: "no\n", expected: "yes\n" });
      scope.checks[0]!.property!.reference = "import sys\nprint('yes' if sys.argv[1] in ('<form', '>Subtract</button>', 'RAISE_ON_CANDIDATE') else 'no')\n";
      return scope;
    },
    options: { maxReviewRounds: 1, push: true },
  },
  "browser-health-app-died": {
    seed: { "README.md": "# Site\n", "page_check.py": PAGE_CHECK, "test_page.py": PAGE_MARKUP_TEST },
    task: WEB_TASK,
    scripts: {
      planner: [webPlan()],
      coder: [writeFile("index.html", PAGE_FIXED), say("STATUS: DONE")],
      reviewer: [browse(), webVerdict(true)],
    },
    scopeFor: pageScope,
    breakBrowserAfterObservation: "app",
    options: { maxReviewRounds: 1, push: true },
  },
  "browser-health-forward-died": {
    seed: { "README.md": "# Site\n", "page_check.py": PAGE_CHECK, "test_page.py": PAGE_MARKUP_TEST },
    task: WEB_TASK,
    scripts: {
      planner: [webPlan()],
      coder: [writeFile("index.html", PAGE_FIXED), say("STATUS: DONE")],
      reviewer: [browse(), webVerdict(true)],
    },
    scopeFor: pageScope,
    breakBrowserAfterObservation: "forward",
    options: { maxReviewRounds: 1, push: true },
  },
  // Baseline (--no-browser-review): the same broken page is approved on code reading alone.
  /*
  FNXC:AutonomousRunBrowser 2026-12-23-11:14:
  A planner-selected verifier must produce recognizable evidence (probes.ts classifyVerification): `test -f index.html` only sets an exit status and is refused as unsubstantiated, which sent this baseline into an unscripted repair.
  Every page scenario therefore seeds a markup unittest and the page plan verifies with it; the runtime error and phone overflow it cannot see remain what only browser review catches.
  */
  "browser-review-off": {
    seed: { "README.md": "# Site\n", "page_check.py": PAGE_CHECK, "test_page.py": PAGE_MARKUP_TEST },
    task: WEB_TASK,
    scripts: {
      planner: [webPlan()],
      coder: [writeFile("index.html", PAGE_BROKEN), say("STATUS: DONE")],
      // FNXC:AutonomousRunBrowser 2026-12-23-10:47: operator checks now lead the plan (operator, planner obligation, standard criteria), so the browser-free plan has WEB_FRONTEND_CRITERION criteria and the verdict must cover all of them.
      reviewer: [webVerdict(false)],
    },
    scopeFor: pageScope,
    options: { maxReviewRounds: 3, browserReview: false },
  },
  // Tests pass but add() regressed: the controller's differential check catches it and the counterexample drives a repair.
  differential: {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [
        writeFile("calc.py", CALC_REGRESSED),
        writeFile("test_calc.py", TEST),
        writeFile("README.md", "# Calculator\n\nsubtract(5, 3) == 2\n"),
        say("STATUS: DONE"),
        // repair turn driven by the differential counterexample
        writeFile("calc.py", CALC_FIXED),
        say("Restored add().\nSTATUS: DONE"),
      ],
      reviewer: [verdict("approve", [], ACTIVE_DIFF_CRITERION)],
    },
    options: { push: true, reviewMode: "static" },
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
      coder: [writeFile("calc.py", CALC_REGRESSED), writeFile("test_calc.py", TEST), say("STATUS: DONE")],
      reviewer: [verdict("approve")],
    },
    options: { differential: false, reviewMode: "static" },
  },
  // Planner spec with a typo always raises (vacuous): one correction turn, the planner withdraws it, checking is disabled visibly.
  "differential-vacuous": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", { ...ADD_DIFFERENTIAL, call: "calc.addd(a, b)" }), say("```json\nnull\n```")],
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), writeFile("README.md", "subtract(5, 3) == 2\n"), say("STATUS: DONE")],
      reviewer: [verdict("approve")],
    },
    options: { reviewMode: "static" },
  },
  // The coder tries to edit the controller's private base checkout. Its sandbox hides the run directory, so the base stays intact and the differential still catches the regression.
  "differential-tamper": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [writeFile("calc.py", CALC_REGRESSED), writeFile("test_calc.py", TEST), worker("mkdir -p ../differential/base/__pycache__ && echo planted > ../differential/base/__pycache__/calc.cpython-313.pyc"), say("STATUS: DONE"), writeFile("calc.py", CALC_FIXED), say("Restored add().\nSTATUS: DONE")],
      reviewer: [verdict("approve", [], ACTIVE_DIFF_CRITERION)],
    },
    options: { reviewMode: "static" },
  },
  // The coder never fixes the regression: the run fails once repairs are exhausted, without pushing.
  "differential-exhausted": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [writeFile("calc.py", CALC_REGRESSED), writeFile("test_calc.py", TEST), say("STATUS: DONE"), say("It is fine.\nSTATUS: DONE")],
      reviewer: [],
    },
    options: { maxRepairIterations: 1, push: true, reviewMode: "static" },
  },
  // The project imports a dependency that only the install command provides (into the run venv): the self-check must run after installing.
  // FNXC:AutonomousRunVerification 2026-12-22-03:36: the operator check builds its own per-revision dependency environments with the same install command, so the run delivers; push exercises the delivery replay of the evidence.
  "differential-deps": {
    seed: { ...SEED, "calc.py": "import calcdep\n\n\ndef add(a, b):\n    return a + b + calcdep.OFFSET\n" },
    task: TASK,
    scripts: {
      planner: [{ text: "```json\n" + JSON.stringify({ title: "Add subtract", summary: "s", steps: ["x"], files: ["calc.py"], acceptanceCriteria: ["Implement subtract and preserve add compatibility"], verifyCommand: "python3 -m unittest discover -v", installCommand: INSTALL_CALCDEP, differential: ADD_DIFFERENTIAL }) + "\n```" }],
      coder: [writeFile("calc.py", "import calcdep\n\n\ndef add(a, b):\n    return a + b + calcdep.OFFSET\n\n\ndef subtract(a, b):\n    return a - b\n"), say("STATUS: DONE")],
      reviewer: [verdict("approve", [], ACTIVE_DIFF_CRITERION)],
    },
    options: { reviewMode: "static", push: true },
  },
  /*
  FNXC:AutonomousRunVerification 2026-12-22-05:34:
  Pipeline-level fail-closed path for D-E (RC3 validation gap reported by Claude-2): the candidate breaks its own dependency install in a file that is not an install manifest, so the run venv keeps the base install and verification passes.
  The operator check then cannot build the candidate's dependency environment; the run must abstain (outcome unapproved), record no behavioral verdict, and deliver nothing.
  */
  "differential-deps-abstain": {
    seed: { ...SEED, "calc.py": "import calcdep\n\n\ndef add(a, b):\n    return a + b + calcdep.OFFSET\n", "install_calcdep.py": INSTALL_CALCDEP_SCRIPT },
    task: TASK,
    scopeFor: (baseCommit, baseFiles, task) => ({ ...calcScope(baseCommit, baseFiles, task), changes: { "calc.py": "M", "install_calcdep.py": "M" } }),
    scripts: {
      planner: [{ text: "```json\n" + JSON.stringify({ title: "Add subtract", summary: "s", steps: ["x"], files: ["calc.py"], acceptanceCriteria: ["Implement subtract and preserve add compatibility"], verifyCommand: "python3 -m unittest discover -v", installCommand: "python3 install_calcdep.py", differential: ADD_DIFFERENTIAL }) + "\n```" }],
      coder: [writeFile("calc.py", "import calcdep\n\n\ndef add(a, b):\n    return a + b + calcdep.OFFSET\n\n\ndef subtract(a, b):\n    return a - b\n"), writeFile("install_calcdep.py", "raise SystemExit(3)\n"), say("STATUS: DONE")],
      reviewer: [verdict("approve", [], ACTIVE_DIFF_CRITERION)],
    },
    options: { reviewMode: "static", push: true },
  },
  // Coder claims a conflict; tests pass but the differential differs; the reviewer confirms it -> tradeoff_required (not pushed).
  // Resumed with decision A plus an operator-permitted differential rule: a fresh coder accepts the preserved candidate, review approves, push.
  tradeoff: {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v", ADD_DIFFERENTIAL)],
      coder: [writeFile("calc.py", CALC_REGRESSED), writeFile("test_calc.py", TEST), claimConflict(ACTIVE_DIFF_CRITERION)],
      reviewer: [assess(true, "revise", [], ACTIVE_DIFF_CRITERION)],
    },
    options: { push: true, reviewMode: "static" },
    resume: {
      decision: { choice: "A", note: "OPERATOR_NOTE accept the sign rule", permitted: [{ id: "operator-sign-rule", reason: "operator decision A", when: "a < 0" }] },
      scripts: { planner: [], coder: [say("The tree already implements A.\nSTATUS: DONE")], reviewer: [verdict("approve", [], ACTIVE_DIFF_CRITERION)] },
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
      coder: [writeFile("calc.py", CALC_REGRESSED), writeFile("test_calc.py", TEST), claimConflict(ACTIVE_DIFF_CRITERION), writeFile("calc.py", CALC_FIXED), say("Restored add().\nSTATUS: DONE")],
      reviewer: [assess(false, "approve", [], ACTIVE_DIFF_CRITERION), verdict("approve", [], ACTIVE_DIFF_CRITERION)],
    },
    options: { push: true, reviewMode: "static", maxReviewRounds: 2 },
  },
  // The conflict is confirmed but criterion 2 is also unmet: the coder must fix that first, then the re-raised conflict pauses the run.
  "tradeoff-other-defects": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_REGRESSED), writeFile("test_calc.py", TEST), claimConflict(), writeFile("README.md", "# Calculator\n\nsubtract(5, 3) == 2\n"), claimConflict()],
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
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), say("STATUS: DONE"), say("Checked it.\nSTATUS: DONE"), writeFile("README.md", "# Calculator\n\nsubtract(5, 3) == 2\n"), say("Redesigned.\nSTATUS: DONE")],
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
      coder: [writeFile("calc.py", CALC_BUGGY), writeFile("test_calc.py", TEST), say("STATUS: DONE"), ...failedRepair(), writeFile("calc.py", CALC_FIXED), say("Fixed.\nSTATUS: DONE")],
      reviewer: [verdict("approve")],
    },
    options: { reviewMode: "static", thinkingLadder: ["low", "high"] },
  },
  // At most one escalation per review cycle: a persistent regression escalates low -> medium; the conflict claim handed to the same review is suppressed.
  "reasoning-once-per-cycle": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_BUGGY), writeFile("test_calc.py", TEST), say("STATUS: DONE"), ...failedRepair(), writeFile("calc.py", CALC_REGRESSED), claimConflict(), writeFile("calc.py", CALC_FIXED), say("Restored add().\nSTATUS: DONE")],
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
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), say("STATUS: DONE"), say("Checked it.\nSTATUS: DONE"), writeFile("README.md", "# Calculator\n\nsubtract(5, 3) == 2\n"), say("Redesigned.\nSTATUS: DONE")],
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
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), say("STATUS: CONFLICT: I would rather not")],
      reviewer: [verdict("approve")],
    },
    options: { push: true, reviewMode: "static" },
  },
  // The reviewer refutes the claim: the coder is told why and must satisfy every criterion; the run then succeeds normally.
  "tradeoff-refuted": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_REGRESSED), writeFile("test_calc.py", TEST), claimConflict(), writeFile("calc.py", CALC_FIXED), say("Restored add().\nSTATUS: DONE")],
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
      coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", TEST), say("STATUS: DONE")],
      reviewer: [reviewerTradeoff()],
    },
    options: { push: true, reviewMode: "static" },
    resume: { decision: { choice: "reject", note: "neither is acceptable" }, scripts: { planner: [], coder: [], reviewer: [] }, options: { push: true } },
  },
  /*
  FNXC:AutonomousRunStagnation 2026-12-23-17:55:
  Unchanged failing repairs (Claude-3 review of #130): with a higher reasoning rung available, the stall yields to the one persistent-regression escalation and the escalated repair can still complete; at a fixed level the same no-op repair stalls at once, spending no further turns.
  */
  "reasoning-noop-repair": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_BUGGY), writeFile("test_calc.py", TEST), say("STATUS: DONE"), say("Looks fine.\nSTATUS: DONE"), writeFile("calc.py", CALC_FIXED), say("Fixed.\nSTATUS: DONE")],
      reviewer: [verdict("approve")],
    },
    options: { reviewMode: "static", thinkingLadder: ["low", "high"] },
  },
  "repair-noop-fixed": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_BUGGY), writeFile("test_calc.py", TEST), say("STATUS: DONE"), say("I think it is fine.\nSTATUS: DONE")],
      reviewer: [],
    },
    options: { maxRepairIterations: 3, push: true },
  },
  // --deliver-unverified: the same exhausted repair loop still pushes its candidate as an explicitly unverified delivery; the outcome stays failed.
  "repair-exhausted-unverified": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_BUGGY), writeFile("test_calc.py", TEST), say("STATUS: DONE"), ...failedRepair()],
      reviewer: [],
    },
    options: { maxRepairIterations: 1, push: true, deliverUnverified: true },
  },
  "repair-exhausted": {
    seed: SEED,
    task: TASK,
    scripts: {
      planner: [plan("python3 -m unittest discover -v")],
      coder: [writeFile("calc.py", CALC_BUGGY), writeFile("test_calc.py", TEST), say("STATUS: DONE"), ...failedRepair()],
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
let scopeDropped = false;
let reviewerRequests = 0;
let faultInjected: "app" | "forward" | undefined;
let observationsConfirmed = false;
const server = await startFakeOpenAIServer((request) => {
  const role = roleOf(request);
  seen.push(role);
  if (role === "reviewer" && selected.dropOperatorChecksOnReviewer && !scopeDropped) {
    scopeDropped = true;
    // Simulate a lost trusted check after planning. The reviewer still sees and
    // approves a working page, but no controller observation can be recorded.
    (sourceScope as { checks: unknown[] }).checks.splice(0);
  }
  if (role === "reviewer" && selected.breakBrowserAfterObservation && ++reviewerRequests === 2) {
    // Require a successful real broker tool result before breaking the transport:
    // a crash before observation must never satisfy a post-observation test.
    const toolReplies = (request.messages as Array<{ role: string; content?: string }>).filter((m) => m.role === "tool");
    observationsConfirmed = toolReplies.some((message) => {
      try {
        const reply = JSON.parse(message.content ?? "{}") as { exit?: number };
        return reply.exit === 0;
      } catch { return false; }
    });
    if (!observationsConfirmed) throw new Error("post-observation fixture received no successful reviewer browser command");
    /*
    FNXC:AutonomousRunBrowser 2026-12-22-09:25:
    Qualified-host run of 023a71e: the app relay serves an independent snapshot under the OS temp directory (/tmp/fusion-review-XXXXXX/app-run), never under this scenario's scratch, so matching config.appDir against the scratch prefix found nothing and the fault was never injected.
    The app relay is identified instead as a descendant of this driver process whose relay config is the app side (start command and appDir present; the browser side carries agentBrowser instead).
    Every matching process of that one relay is killed, and its single bridge path is removed, so the fault remains a post-observation failure of the app side only.
    */
    const parentOf = (pid: string): string | undefined => {
      try { return /^\d+ \(.*\) \S+ (\d+)/s.exec(readFileSync(`/proc/${pid}/stat`, "utf8"))?.[1]; } catch { return undefined; }
    };
    const descendsFromDriver = (pid: string): boolean => {
      let current: string | undefined = pid;
      for (let hops = 0; current && current !== "0" && hops < 64; hops++) {
        if (current === String(process.pid)) return true;
        current = parentOf(current);
      }
      return false;
    };
    const appRelays = readdirSync("/proc").filter((name) => /^\d+$/.test(name) && descendsFromDriver(name)).flatMap((name) => {
      try {
        const argv = readFileSync(`/proc/${name}/cmdline`, "utf8").split("\0").filter(Boolean);
        if (!argv.some((arg) => arg.endsWith("/relay.py"))) return [];
        const config = JSON.parse(readFileSync(argv.at(-1)!, "utf8")) as { appDir?: string; start?: string; bridge?: string };
        return config.appDir && config.start ? [{ pid: Number(name), bridge: config.bridge, configPath: argv.at(-1)! }] : [];
      } catch { return []; }
    });
    if (!appRelays.length) throw new Error("adversarial fixture did not find its app relay");
    if (new Set(appRelays.map((relay) => relay.configPath)).size !== 1) throw new Error("adversarial fixture found more than one app relay");
    const target = appRelays[0]!;
    if (selected.breakBrowserAfterObservation === "app") for (const relay of appRelays) process.kill(relay.pid, "SIGKILL");
    else {
      if (!target.bridge) throw new Error("adversarial fixture found no bridge path");
      unlinkSync(target.bridge);
    }
    faultInjected = selected.breakBrowserAfterObservation;
  }
  return queues[role].shift();
});
routeControllerToFake(server.baseUrl);
// The operator scope binds the run to the seeded base commit and its exact files.
const baseCommit = selected.seed ? sh(remote, "rev-parse", "main") : "";
const sourceScope = selected.scope ?? (selected.seed && baseCommit
  ? (selected.scopeFor ?? calcScope)(baseCommit, Object.keys(selected.seed), selected.task)
  : undefined);

const events: string[] = [];
const common = {
  repo: remote,
  task: selected.task,
  runsRoot: join(scratch, "runs"),
  models: OFFLINE_MODELS,
  ...(sourceScope ? { sourceScope } : {}),
  // A priced ceiling is mandatory for the controller transport; scenarios that test the guard set their own.
  budget: { maxCostUsd: 1, pricing: OFFLINE_PRICING, maxOutputTokensPerCall: 4000 },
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
let parentState: Record<string, any> | null = null;
let plannerRequestsBeforeFollowUp = 0;
if (selected.followUp) {
  parentState = state;
  plannerRequestsBeforeFollowUp = server.requests.filter((r) => roleOf(r) === "planner").length;
  queues.planner.push(...selected.followUp.scripts.planner);
  queues.coder.push(...selected.followUp.scripts.coder);
  queues.reviewer.push(...selected.followUp.scripts.reviewer);
  events.push("follow-up:start");
  ({ state, reportPath } = await runAutonomousTask({ ...common, ...selected.followUp.options, parentRunId: state.runId, inheritFromParent: true }));
}
await server.close();

const remoteBranches = sh(remote, "branch", "--format=%(refname:short)").split("\n").filter(Boolean);
const ws = state.workspace?.dir;
const read = (file: string) => (ws && existsSync(join(ws, file)) ? readFileSync(join(ws, file), "utf8") : null);
const result = {
  state,
  events,
  faultInjection: { expected: selected.breakBrowserAfterObservation ?? null, actual: faultInjected ?? null, observationsConfirmed },
  operatorEvidenceRemoved: scopeDropped,
  report: readFileSync(reportPath, "utf8"),
  remoteBranches,
  remoteBranchFiles: state.pushed && state.workspace ? sh(remote, "ls-tree", "--name-only", state.workspace.branch).split("\n") : [],
  // Trailers of the pushed commit as git itself parses them, and the run's provenance manifest.
  remoteCommitTrailers: state.pushed && state.workspace ? `${sh(remote, "log", "-1", "--format=%(trailers:only,unfold)", state.workspace.branch)}\n` : "",
  provenance: existsSync(join(state.runDir, "provenance.json")) ? JSON.parse(readFileSync(join(state.runDir, "provenance.json"), "utf8")) : null,
  workspaceStatus: ws ? sh(ws, "status", "--porcelain") : null,
  files: { "calc.py": read("calc.py"), "README.md": read("README.md"), "greet.py": read("greet.py") },
  candidatePatchExists: existsSync(join(state.runDir, "candidate.patch")),
  parentState,
  followUpPlannerRequests: selected.followUp ? server.requests.filter((r) => roleOf(r) === "planner").length - plannerRequestsBeforeFollowUp : 0,
  leftover: { planner: queues.planner.length, coder: queues.coder.length, reviewer: queues.reviewer.length, ...(selected.scripts.summarizer ? { summarizer: queues.summarizer.length } : {}) },
  // Per coder request: does it carry the controller's history summary, and does it still state the assignment?
  coderSawCompactionAnchor: server.requests.filter((r) => roleOf(r) === "coder").map((r) => JSON.stringify(r.messages).includes("## Progress")),
  coderKeptAssignment: server.requests.filter((r) => roleOf(r) === "coder").map((r) => JSON.stringify(r.messages).includes(selected.task)),
  roleSequence: seen,
  coderFirstPrompt: scenario.startsWith("trace-recorded-m1") ? JSON.stringify(server.requests.find((r) => roleOf(r) === "coder")?.messages ?? []) : "",
  requestCount: server.requests.length,
  // FNXC:AutonomousRunScope 2026-12-23-07:45: the scope repair instructions the coder received (last message of each coder request that carries one).
  coderFirstPromptText: JSON.stringify(server.requests.find((r) => roleOf(r) === "coder")?.messages ?? []),
  coderToolResults: server.requests.filter((r) => roleOf(r) === "coder").flatMap((r) => (r.messages as Array<{ role: string; content?: unknown }>).filter((m) => m.role === "tool").map((m) => String(m.content))),
  reviewerPrompts: server.requests.filter((r) => roleOf(r) === "reviewer").map((r) => JSON.stringify((r.messages as unknown[]).at(-1))),
  coderBlockedChallengePrompts: [...new Set(server.requests.filter((r) => roleOf(r) === "coder").flatMap((r) => (r.messages as Array<{ role: string; content?: unknown }>).filter((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("NEVER EXECUTED")).map((m) => m.content as string)))],
  coderRepairHistoryPrompts: [...new Set(server.requests.filter((r) => roleOf(r) === "coder").flatMap((r) => (r.messages as Array<{ role: string; content?: unknown }>).filter((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("Repair history:")).map((m) => m.content as string)))],
  coderScopeRepairPrompts: [...new Set(server.requests.filter((r) => roleOf(r) === "coder").flatMap((r) => (r.messages as Array<{ role: string; content?: unknown }>).filter((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("file-scope check refused")).map((m) => m.content as string)))],
  // The last message of each planner request (the planning prompt, then the correction), for the recorded-plan replay only.
  plannerLastPrompts: scenario.startsWith("trace-recorded-m1") ? server.requests.filter((r) => roleOf(r) === "planner").map((r) => { const last = r.messages[r.messages.length - 1]; return typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? ""); }) : [],
  // Per reviewer request: did it carry the earlier round's finding (review-convergence contract)?
  pythonEnv: state.pythonEnv ?? null,
  verifyLog: existsSync(join(state.runDir, "verify-1.log")) ? readFileSync(join(state.runDir, "verify-1.log"), "utf8") : "",
  virtualEnvAfterRun: process.env.VIRTUAL_ENV ?? null,
  // Distinct reviewer probe calls (PROBE_MARKER) whose worker result came back with exit 0; controller tool events name only the tool, so the transcript is the evidence.
  reviewerProbeOutput: new Set(server.requests.filter((r) => roleOf(r) === "reviewer").flatMap((r) => {
    const messages = r.messages as Array<{ role: string; content?: string; tool_call_id?: string; tool_calls?: Array<{ id: string; function: { arguments: string } }> }>;
    const calls = new Set(messages.flatMap((m) => (m.tool_calls ?? []).filter((c) => c.function.arguments.includes("PROBE_MARKER")).map((c) => c.id)));
    return messages.filter((m) => m.role === "tool" && calls.has(m.tool_call_id ?? "") && (JSON.parse(m.content ?? "{}") as { exit?: number }).exit === 0).map((m) => m.tool_call_id);
  })).size,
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
/*
FNXC:AutonomousRun 2026-12-23-06:50:
The result is handed to the test runner through a file written synchronously before exit, not only through stdout.
A piped stdout may still be flushing when process.exit runs, so a large result line (the M1 replays carry the full coder prompt, ~150 KB) can arrive truncated: build-only run 51268960572 failed trace-recorded-m1 with "Unterminated string in JSON" while the same-sized trace-recorded-m1-2 passed.
*/
writeFileSync(join(scratch, RESULT_FILE), JSON.stringify(result));
console.log(`E2E_RESULT ${JSON.stringify(result)}`);
process.exit(0);
