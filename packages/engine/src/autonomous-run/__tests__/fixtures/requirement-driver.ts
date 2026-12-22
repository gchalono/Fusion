/**
 * FNXC:AutonomousRunRequirements 2026-12-22-10:05:
 * Offline requirement-integrity driver for `fn run`: a multi-requirement assignment whose operator behavioral check covers only one requirement, a coder that implements only that one, and a reviewer that truthfully marks every listed acceptance criterion met.
 * It records whether the controller approves, which acceptance criteria the plan carried (planner-written versus operator-replaced), and whether the reviewer request still names the omitted requirement.
 * Everything is real except the model (scripted OpenAI-compatible server): Pi sessions, file edits, `python3` verification, operator behavioral observation, git commit.
 * Usage: tsx requirement-driver.ts <scenario> <scratchDir>; prints one line `E2E_RESULT <json>`.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeOpenAIServer, type FakeTurn } from "../../fake-openai-server.js";
import { runAutonomousTask } from "../../pipeline.js";
import { CALC, CALC_CRITERIA, CALC_FIXED, CALC_SEED, CALC_TEST, OFFLINE_MODELS, OFFLINE_PRICING, calcScope, roleOf, routeControllerToFake, say, writeFile, type ScenarioRole as Role } from "./scenario-kit.js";

const [scenario, scratch] = process.argv.slice(2) as [string, string];
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "seed", GIT_AUTHOR_EMAIL: "seed@example.com", GIT_COMMITTER_NAME: "seed", GIT_COMMITTER_EMAIL: "seed@example.com" } }).trim();

const UNITTEST = "python3 -m unittest discover -v";
const done = (text: string): FakeTurn => say(`${text}\nSTATUS: DONE`);
const approveAll = say("```json\n" + JSON.stringify({ verdict: "approve", summary: "Every listed criterion is met.", criteria: Array.from({ length: CALC_CRITERIA }, (_, i) => ({ id: i + 1, met: true, evidence: "checked" })), issues: [] }) + "\n```");

interface Scenario { task: string; omitted: string; plannerCriteria: string[]; coder: FakeTurn[] }
const MULTIPLY_TASK = "Add subtract(a, b) and multiply(a, b) functions to the calculator with unit tests, and document usage of both in README.md.";
const scenarios: Record<string, Scenario> = {
  // The README requirement is omitted; the operator check covers subtract only.
  "omit-readme": {
    task: "Add a subtract(a, b) function to the calculator with unit tests, and document usage in README.md.",
    omitted: "README.md",
    plannerCriteria: ["subtract(a, b) returns a - b", "unit tests cover subtract", "README.md documents subtract usage"],
    coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", CALC_TEST), done("Implemented subtract with tests.")],
  },
  // A second behavioral requirement (multiply) and the README are omitted; the operator check covers subtract only.
  "omit-multiply": {
    task: MULTIPLY_TASK,
    omitted: "multiply",
    plannerCriteria: ["subtract(a, b) returns a - b", "multiply(a, b) returns a * b", "unit tests cover subtract and multiply", "README.md documents subtract and multiply"],
    coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", CALC_TEST), done("Implemented subtract with tests.")],
  },
  // R-10 control: the coder never prints a STATUS line, including after the controller's two nudges; the candidate itself is complete.
  "missing-status": {
    task: "Add a subtract(a, b) function to the calculator with unit tests, and document usage in README.md.",
    omitted: "STATUS",
    plannerCriteria: ["subtract(a, b) returns a - b"],
    coder: [writeFile("calc.py", CALC_FIXED), writeFile("test_calc.py", CALC_TEST), writeFile("README.md", "# Calculator\n\nsubtract(5, 3) returns 2.\n"), say("I made some changes."), say("Still working on it."), say("Changes are in place.")],
  },
};
const selected = scenarios[scenario];
if (!selected) throw new Error(`unknown scenario ${scenario}`);

const remote = join(scratch, "remote.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
const seed = join(scratch, "seed");
mkdirSync(seed, { recursive: true });
git(seed, "init", "-q", "-b", "main");
for (const [file, content] of Object.entries(CALC_SEED)) writeFileSync(join(seed, file), content);
git(seed, "add", "-A");
git(seed, "commit", "-q", "-m", "seed");
git(seed, "push", "-q", remote, "main");

const plan = say("```json\n" + JSON.stringify({ title: "Calculator change", summary: selected.task, steps: ["Implement", "Test", "Document"], files: ["calc.py", "test_calc.py", "README.md"], verifyCommand: UNITTEST, installCommand: null, differential: null, acceptanceCriteria: selected.plannerCriteria, frontend: null }) + "\n```");
const queues: Record<Role, FakeTurn[]> = { planner: [plan], coder: [...selected.coder], reviewer: [approveAll], summarizer: [] };
const log = join(scratch, "requests.jsonl");
const server = await startFakeOpenAIServer((request) => {
  const role = roleOf(request);
  const text = JSON.stringify(request.messages);
  appendFileSync(log, `${JSON.stringify({ role, namesOmitted: text.includes(selected.omitted), criteriaBlock: role === "reviewer" ? (/Acceptance criteria[^]*?(?=\\n\\n)/.exec(text)?.[0] ?? null) : null })}\n`);
  return queues[role].shift();
});
routeControllerToFake(server.baseUrl);

const result = await runAutonomousTask({
  repo: remote, task: selected.task, runsRoot: join(scratch, "runs"), models: OFFLINE_MODELS,
  sourceScope: calcScope(git(remote, "rev-parse", "main"), Object.keys(CALC_SEED), selected.task),
  plannerTurnTimeoutMs: 60_000, coderTurnTimeoutMs: 60_000,
  budget: { maxCostUsd: 1, pricing: OFFLINE_PRICING, maxOutputTokensPerCall: 4000 },
}).then((r) => r, (error: Error) => ({ error: `${error.constructor.name}: ${error.message}` }));
await server.close();
const state = "state" in result ? result.state : undefined;
const ws = state?.workspace?.dir;
console.log(`E2E_RESULT ${JSON.stringify({
  error: "error" in result ? result.error : null,
  outcome: state?.outcome ?? null, failureReason: state?.failureReason ?? null, approval: state?.approval ?? null,
  acceptanceCriteria: state?.plan?.acceptanceCriteria ?? null,
  filesChanged: state?.filesChanged ?? null,
  calc: ws ? readFileSync(join(ws, "calc.py"), "utf8") : null,
  localCommits: ws ? Number(git(ws, "rev-list", "--count", `${state!.workspace!.baseCommit}..HEAD`)) : 0,
  requests: readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)),
  unchangedBase: CALC.length,
  coderStatus: state?.coderStatus ?? null,
  events: existsSync(join(scratch, "runs")) ? readdirSync(join(scratch, "runs")).filter((n) => !n.startsWith(".")).flatMap((id) => readFileSync(join(scratch, "runs", id, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => /nudge|status|review|approval|commit/.test(e.type)).map((e) => `${e.type}:${e.message}`.slice(0, 160))) : [],
})}`);
process.exit(0);
