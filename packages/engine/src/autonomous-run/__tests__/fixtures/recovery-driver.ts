/**
 * FNXC:AutonomousRunRecovery 2026-12-21-04:07:
 * Offline crash-recovery driver for `fn run`. Phase `first` runs a scenario until it kills its own process with SIGKILL at a scripted point: on a model request (coding, review, compaction), from inside the verification command, or on a pipeline event (commit, delivery). Nothing is cleaned up, exactly like a crash.
 * Phase `resume` (a new process, same scratch dir and HOME) resumes the run with fresh scripted turns, then tries one more resume to record whether the finished run is refused.
 * Everything is real except the model (scripted OpenAI-compatible server): Pi sessions, file edits, `python3` verification, git commit and push to a local bare remote, the spending guard and its ledger.
 * Usage: tsx recovery-driver.ts <scenario> <scratchDir> <first|resume>; phase `resume` prints one line `E2E_RESULT <json>`.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeOpenAIServer, type FakeRequest, type FakeTurn } from "../../fake-openai-server.js";
import { createRoleAgent } from "../../agents.js";
import { runAutonomousTask, type AutonomousRunOptions } from "../../pipeline.js";

type Role = "planner" | "coder" | "reviewer" | "summarizer";
type Step = FakeTurn | "CRASH";
type Scripts = Partial<Record<Role, Step[]>>;
const [scenario, scratch, phase] = process.argv.slice(2) as [string, string, "first" | "resume"];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "seed", GIT_AUTHOR_EMAIL: "seed@example.com", GIT_COMMITTER_NAME: "seed", GIT_COMMITTER_EMAIL: "seed@example.com" } }).trim();

function roleOf(request: FakeRequest): Role {
  const system = JSON.stringify(request.messages.find((m) => m.role === "system" || m.role === "developer") ?? "");
  if (system.includes("planning agent")) return "planner";
  if (system.includes("review agent")) return "reviewer";
  if (system.includes("context summarization assistant")) return "summarizer";
  return "coder";
}

const CALC = "def add(a, b):\n    return a + b\n";
const CALC_FIXED = `${CALC}\n\ndef subtract(a, b):\n    return a - b\n`;
const TEST = "import unittest\nfrom calc import add, subtract\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\n    def test_subtract(self):\n        self.assertEqual(subtract(5, 3), 2)\n";
const README = "# Calculator\n\n```python\nfrom calc import subtract\nsubtract(5, 3)  # 2\n```\n";
const TASK = "Add a subtract(a, b) function to the calculator with unit tests, and document usage in README.md.";
const FINDING = "README.md does not document subtract usage";
const write = (path: string, content: string): FakeTurn => ({ toolCalls: [{ name: "write", arguments: { path, content } }] });
const bash = (command: string): FakeTurn => ({ toolCalls: [{ name: "bash", arguments: { command } }] });
const say = (text: string): FakeTurn => ({ text });
const done = say("Implemented subtract with tests and docs.\nSTATUS: DONE");
const plan = (verifyCommand: string): FakeTurn => say("```json\n" + JSON.stringify({ title: "Add subtract to calculator", summary: "Add subtract() with tests and docs.", steps: ["Implement subtract", "Add tests", "Document usage"], files: ["calc.py", "test_calc.py", "README.md"], verifyCommand, installCommand: null, differential: null }) + "\n```");
const verdict = (v: "approve" | "revise", issues: string[] = []): FakeTurn => say("```json\n" + JSON.stringify({ verdict: v, summary: v === "approve" ? "Implements the assignment with tests." : "Missing documentation.", criteria: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, met: v === "approve", evidence: "checked" })), issues }) + "\n```");
const UNITTEST = "python3 -m unittest discover -v";
const writeAll = [write("calc.py", CALC_FIXED), write("test_calc.py", TEST), write("README.md", README)];

interface RecoveryScenario {
  first: Scripts;
  resume: Scripts;
  options?: Partial<AutonomousRunOptions>;
  resumeOptions?: Partial<AutonomousRunOptions>;
  /** Kill the first phase when an emitted event (`type:message`) starts with this. */
  crashOnEvent?: string;
  /** Edit the workspace by hand between the crash and the resume. */
  tamper?: boolean;
  /** The first coder turn ends with a provider error (as after Pi's retries gave up); the first phase then finishes on its own instead of crashing. */
  providerErrorOnce?: boolean;
  /** Rewrites the stored state between the phases, standing in for a failure the scripted model cannot produce (e.g. ENOSPC). */
  mutateCrashed?: (state: Record<string, unknown>) => void;
}

// Kills the driver from inside the verification command, once (the marker lives outside the workspace so it cannot dirty the diff).
const crashingVerify = `test -e "${join(scratch, "verify-crashed")}" || { touch "${join(scratch, "verify-crashed")}"; kill -9 ${process.pid}; sleep 2; }; ${UNITTEST}`;

// Kills the driver during the second verification (the first repair's result), once; the marker and counter live outside the workspace.
const crashingSecondVerify = `n=$(cat "${join(scratch, "verify-count")}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${join(scratch, "verify-count")}"; if [ $n -eq 2 ]; then kill -9 ${process.pid}; sleep 2; fi; ${UNITTEST}`;
const CALC_BUGGY = `${CALC}\n\ndef subtract(a, b):\n    return b - a\n`;

const scenarios: Record<string, RecoveryScenario> = {
  // FNXC:AutonomousRunStagnation 2026-12-21-10:09: repair attempts survive a crash: a coder that never changes the failing patch stalls after the same number of repairs as without the crash.
  "repair-stall": {
    first: { planner: [plan(crashingSecondVerify)], coder: [write("calc.py", CALC_BUGGY), write("test_calc.py", TEST), done, say("Looks fine to me.\nSTATUS: DONE")] },
    resume: { coder: [say("Still fine.\nSTATUS: DONE"), say("Still fine.\nSTATUS: DONE"), say("Still fine.\nSTATUS: DONE")] },
    options: { maxRepairIterations: 3 },
  },
  // Killed mid coder turn: calc.py is on disk, the rest is not.
  coding: {
    first: { planner: [plan(UNITTEST)], coder: [write("calc.py", CALC_FIXED), "CRASH"] },
    resume: { coder: [write("test_calc.py", TEST), write("README.md", README), done], reviewer: [verdict("approve")] },
  },
  // Killed while the verification command runs, after the coder finished.
  verification: {
    first: { planner: [plan(crashingVerify)], coder: [...writeAll, done] },
    resume: { reviewer: [verdict("approve")] },
  },
  // Killed during the round-2 review: round 1 asked for docs and the coder added them.
  review: {
    first: { planner: [plan(UNITTEST)], coder: [write("calc.py", CALC_FIXED), write("test_calc.py", TEST), done, write("README.md", README), done], reviewer: [verdict("revise", [FINDING]), "CRASH"] },
    resume: { reviewer: [verdict("approve")] },
    options: { maxReviewRounds: 2 },
    resumeOptions: { thinkingLevel: "high" },
  },
  // Killed during the only allowed review round; the resumed review rejects, so the run ends unapproved without extra rounds.
  "review-limit": {
    first: { planner: [plan(UNITTEST)], coder: [...writeAll, done], reviewer: ["CRASH"] },
    resume: { reviewer: [verdict("revise", [FINDING])] },
    options: { maxReviewRounds: 1 },
  },
  // Killed during Pi's context-compaction summary request inside a coder turn.
  compaction: {
    first: {
      planner: [plan(UNITTEST)],
      coder: [...writeAll, ..."abcdef".split("").map((c) => bash(`python3 -c "print(chr(10).join(['${c}' * 30] * 1400))"`)), { text: "Implemented subtract with tests and docs.\nSTATUS: DONE", usage: { prompt_tokens: 120000, completion_tokens: 20, cached_tokens: 110000 } }],
      // FNXC:AutonomousRunBudget 2026-12-21-19:58: 110k of the reported 120k prompt tokens are cache hits, so the billed cost stays within the request's reservation (an actual cost above it is a spending-guard overrun that stops the run).
      summarizer: ["CRASH"],
    },
    resume: { coder: [say("Everything is in place.\nSTATUS: DONE")], reviewer: [verdict("approve")] },
  },
  // Killed between `git commit` and saving the commit to state.
  commit: {
    first: { planner: [plan(UNITTEST)], coder: [...writeAll, done], reviewer: [verdict("approve")] },
    resume: {},
    options: { push: true },
    crashOnEvent: "commit:",
  },
  // Killed after committing, immediately before delivery.
  delivery: {
    first: { planner: [plan(UNITTEST)], coder: [...writeAll, done], reviewer: [verdict("approve")] },
    resume: {},
    options: { push: true },
    crashOnEvent: "phase:delivering",
  },
  // The coder's provider keeps failing until Pi gives up: a recoverable failure, resumed with the same assignment.
  "provider-error": {
    first: { planner: [plan(UNITTEST)] },
    resume: { coder: [...writeAll, done], reviewer: [verdict("approve")] },
    providerErrorOnce: true,
  },
  // Ended unapproved at the round limit, then a later failure (here ENOSPC during the commit) overwrote the outcome as recoverable: resuming must finish only the local commit and never push.
  "unapproved-failed": {
    first: { planner: [plan(UNITTEST)], coder: [...writeAll, done], reviewer: [verdict("revise", [FINDING])] },
    resume: {},
    options: { push: true, maxReviewRounds: 1 },
    crashOnEvent: "phase:committing",
    mutateCrashed: (state) => Object.assign(state, { outcome: "failed", failureReason: "ENOSPC: no space left on device, write changes.patch", failureRecoverable: true }),
  },
  // As delivery, but the workspace is edited by hand before the resume: the approved change no longer matches.
  tampered: {
    first: { planner: [plan(UNITTEST)], coder: [...writeAll, done], reviewer: [verdict("approve")] },
    resume: {},
    options: { push: true },
    crashOnEvent: "phase:delivering",
    tamper: true,
  },
};

const selected = scenarios[scenario];
if (!selected) throw new Error(`unknown scenario ${scenario}`);
const remote = join(scratch, "remote.git");
const runsRoot = join(scratch, "runs");
const ledgerPath = join(scratch, "ledger.json");
const log = join(scratch, "requests.jsonl");

if (phase === "first") {
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const seed = join(scratch, "seed");
  mkdirSync(seed, { recursive: true });
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, "calc.py"), CALC);
  writeFileSync(join(seed, "test_calc.py"), "import unittest\nfrom calc import add\n\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", "seed");
  git(seed, "push", "-q", remote, "main");
}

const scripts = phase === "first" ? selected.first : selected.resume;
const queues: Record<Role, Step[]> = { planner: [...(scripts.planner ?? [])], coder: [...(scripts.coder ?? [])], reviewer: [...(scripts.reviewer ?? [])], summarizer: [...(scripts.summarizer ?? [])] };
const server = await startFakeOpenAIServer((request) => {
  const role = roleOf(request);
  const text = JSON.stringify(request.messages);
  appendFileSync(log, `${JSON.stringify({ phase, role, recovery: text.includes("This run was interrupted"), assignment: text.includes(`<assignment>\\n${TASK}`), priorFinding: text.includes(FINDING), maxTokens: request.max_completion_tokens ?? request.max_tokens ?? null })}\n`);
  const step = queues[role].shift();
  if (step === "CRASH") process.kill(process.pid, "SIGKILL");
  return step === "CRASH" ? undefined : step;
});
mkdirSync(join(process.env.HOME!, ".fusion"), { recursive: true });
writeFileSync(join(process.env.HOME!, ".fusion", "settings.json"), JSON.stringify({
  customProviders: [{ id: "fake", name: "fake", apiType: "openai-compatible", baseUrl: server.baseUrl, apiKey: "offline", models: [{ id: "scripted", name: "scripted", contextWindow: 64000, maxTokens: 4096 }] }],
}));

const events: string[] = [];
const common: AutonomousRunOptions = {
  repo: remote,
  task: TASK,
  runsRoot,
  models: { planner: { provider: "fake", modelId: "scripted" }, coder: { provider: "fake", modelId: "scripted" }, reviewer: { provider: "fake", modelId: "scripted" } },
  plannerTurnTimeoutMs: 60_000,
  coderTurnTimeoutMs: 60_000,
  budget: { maxCostUsd: 1, pricing: { inputPer1M: 0.1, outputPer1M: 0.5, cachedInputPer1M: 0.01 }, maxOutputTokensPerCall: 4000, ledgerPath, ledgerCeilingUsd: 2 },
  ...selected.options,
  ...(selected.providerErrorOnce && phase === "first"
    ? {
        agentFactory: async (options) => {
          const agent = await createRoleAgent(options);
          if (options.role !== "coder") return agent;
          return Object.assign(agent, { prompt: async () => ({ text: "", stopReason: "error", toolCalls: 0, continuations: 0, error: "503 Service Unavailable: upstream overloaded" }) });
        },
      }
    : {}),
  onEvent: (event) => {
    const line = `${event.type}:${event.message}`;
    events.push(line);
    if (phase === "first" && selected.crashOnEvent && line.startsWith(selected.crashOnEvent)) process.kill(process.pid, "SIGKILL");
  },
};

if (phase === "first") {
  const { state } = await runAutonomousTask(common);
  if (selected.providerErrorOnce) process.exit(0);
  // Reaching this line means the scripted crash never happened.
  console.log(`E2E_RESULT ${JSON.stringify({ unexpectedFinish: true, outcome: state.outcome, failureReason: state.failureReason })}`);
  process.exit(1);
}

const runId = readdirSync(runsRoot)[0]!;
const crashed = JSON.parse(readFileSync(join(runsRoot, runId, "state.json"), "utf8"));
if (selected.mutateCrashed) {
  selected.mutateCrashed(crashed);
  writeFileSync(join(runsRoot, runId, "state.json"), JSON.stringify(crashed, null, 2));
}
if (selected.tamper) appendFileSync(join(crashed.workspace.dir, "README.md"), "\nEdited by hand after approval.\n");
const { state, reportPath } = await runAutonomousTask({ ...common, ...selected.resumeOptions, runId });
const again = await runAutonomousTask({ ...common, runId }).then(() => "accepted", (error: Error) => `${error.constructor.name}: ${error.message}`);
await server.close();

const requests = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { phase: string; role: Role; recovery: boolean; assignment: boolean; priorFinding: boolean; maxTokens: number | null });
const ws = state.workspace?.dir;
const ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : null;
console.log(`E2E_RESULT ${JSON.stringify({
  crashed: { phase: crashed.phase, outcome: crashed.outcome ?? null, cursor: crashed.cursor ?? null, completedPhases: crashed.completedPhases, verifications: crashed.verifications.length, reviews: crashed.reviews.length, reasoning: crashed.reasoning ?? null },
  state,
  events,
  again,
  report: readFileSync(reportPath, "utf8"),
  first: requests.filter((r) => r.phase === "first"),
  resumed: requests.filter((r) => r.phase === "resume"),
  leftover: Object.fromEntries(Object.entries(queues).map(([role, queue]) => [role, queue.length])),
  files: { calc: ws && existsSync(join(ws, "calc.py")) ? readFileSync(join(ws, "calc.py"), "utf8") : null, readme: ws && existsSync(join(ws, "README.md")) ? readFileSync(join(ws, "README.md"), "utf8") : null },
  ledgerRun: ledger?.runs?.[runId] ?? null,
  budgetRecord: existsSync(join(runsRoot, runId, "budget.json")) ? JSON.parse(readFileSync(join(runsRoot, runId, "budget.json"), "utf8")) : null,
  remoteCommits: state.workspace && git(remote, "branch", "--list", state.workspace.branch) ? Number(git(remote, "rev-list", "--count", `main..${state.workspace.branch}`)) : 0,
  localCommits: ws ? Number(git(ws, "rev-list", "--count", `${state.workspace!.baseCommit}..HEAD`)) : 0,
})}`);
process.exit(0);
