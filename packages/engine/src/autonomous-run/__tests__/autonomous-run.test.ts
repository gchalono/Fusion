/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Fast unit coverage for `fn run` contracts: plan/review/status parsing (review fails closed), test-command detection, model refs, and the session wrapper's truncation continuation, tool cap and deadline.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseModelRef, wrapSession } from "../agents.js";
import { detectCommands } from "../inspect.js";
import { extractJson, parsePlan, parseReview, parseStatus, redesignPrompt, revisionPrompt, STANDARD_CRITERIA } from "../prompts.js";
import { normalizeDifferentialSpec } from "../differential/runner.js";
import { grantGraceRound, MAX_GRACE_REVIEW_ROUNDS, reviewStalled } from "../pipeline.js";
import { isPythonProject } from "../python-env.js";
import { normalizeRepoSpec, parseGitHubRepo } from "../workspace.js";

describe("acceptance-criteria review contract", () => {
  const criteria = ["add command stores cents", "README documents budgets"];
  const review = (body: object) => "```json\n" + JSON.stringify(body) + "\n```";

  it("appends the standard criteria to every plan, including unparseable ones", () => {
    const plan = parsePlan(review({ title: "t", summary: "s", steps: [], files: [], acceptanceCriteria: ["a", "b"] }), "task");
    expect(plan.acceptanceCriteria).toEqual(["a", "b", ...STANDARD_CRITERIA]);
    expect(parsePlan("no json", "task").acceptanceCriteria).toEqual([...STANDARD_CRITERIA]);
  });

  it("approves only when every criterion is explicitly met", () => {
    const allMet = parseReview(review({ verdict: "approve", summary: "ok", criteria: [{ id: 1, met: true, evidence: "test_add" }, { id: 2, met: true, evidence: "README" }], issues: [] }), criteria);
    expect(allMet.verdict).toBe("approve");
    expect(allMet.criteria).toHaveLength(2);
  });

  it("turns an approval with an unmet, missing or non-boolean criterion into a revision naming it", () => {
    const unmet = parseReview(review({ verdict: "approve", criteria: [{ id: 1, met: true }, { id: 2, met: false, evidence: "no budget section" }], issues: [] }), criteria);
    expect(unmet.verdict).toBe("revise");
    expect(unmet.issues).toEqual(["Acceptance criterion 2 not met: README documents budgets — no budget section"]);
    const missing = parseReview(review({ verdict: "approve", criteria: [{ id: 1, met: true }] }), criteria);
    expect(missing.verdict).toBe("revise");
    expect(missing.issues[0]).toMatch(/criterion 2 was not assessed/);
    const stringly = parseReview(review({ verdict: "approve", criteria: [{ id: 1, met: "true" }, { id: 2, met: true }] }), criteria);
    expect(stringly.verdict).toBe("revise");
    // Without criteria the legacy contract still holds.
    expect(parseReview(review({ verdict: "approve", issues: [] })).verdict).toBe("approve");
  });
});

describe("prompt contracts", () => {
  it("parses a fenced JSON plan and falls back to raw text", () => {
    const plan = parsePlan('Plan:\n```json\n{"title":"Add x","summary":"s","steps":["a","b"],"files":["x.py"],"verifyCommand":"pytest","installCommand":null}\n```', "task");
    expect(plan).toMatchObject({ title: "Add x", steps: ["a", "b"], files: ["x.py"], verifyCommand: "pytest" });
    expect(plan.installCommand).toBeUndefined();
    const fallback = parsePlan("just do it", "Implement feature X\nmore");
    expect(fallback.title).toBe("Implement feature X");
    expect(fallback.steps).toEqual([]);
  });

  it("treats anything but an explicit approval as a revision request", () => {
    expect(parseReview('```json\n{"verdict":"approve","summary":"ok","issues":[]}\n```').verdict).toBe("approve");
    expect(parseReview('{"verdict":"revise","issues":["missing test"]}').issues).toEqual(["missing test"]);
    const garbage = parseReview("looks good to me!");
    expect(garbage.verdict).toBe("revise");
    expect(garbage.issues).toHaveLength(1);
    expect(parseReview('{"verdict":"revise"}').issues).toHaveLength(1);
  });

  it("finds the status line, including one spliced onto a sentence by a continuation", () => {
    expect(parseStatus("work\nSTATUS: DONE")).toEqual({ status: "done" });
    expect(parseStatus("added tests. STATUS: DONE")).toEqual({ status: "done" });
    expect(parseStatus("**STATUS: BLOCKED: no network**")).toEqual({ status: "blocked", reason: "no network" });
    expect(parseStatus("I wrote the files.")).toEqual({ status: "missing" });
  });

  it("extracts the last JSON block", () => {
    expect(extractJson('```json\n{"a":1}\n```\ntext\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJson("no json")).toBeUndefined();
  });
});

describe("repository helpers", () => {
  it("detects verification and install commands", () => {
    expect(detectCommands(["package.json", "package-lock.json"], { "package.json": '{"scripts":{"test":"vitest run"},"devDependencies":{"vitest":"1"}}' })).toEqual({ verify: "npm test", install: "npm ci" });
    expect(detectCommands(["package.json"], { "package.json": '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' }).verify).toBeUndefined();
    expect(detectCommands(["calc.py", "test_calc.py"], {})).toEqual({ verify: "python3 -m unittest discover -v" });
    expect(detectCommands(["a.py", "tests/test_a.py", "pytest.ini"], { "pytest.ini": "[pytest]" }).verify).toBe("python3 -m pytest -q");
    expect(detectCommands(["main.go", "go.mod"], { "go.mod": "module x" }).verify).toBe("go test ./...");
    expect(detectCommands(["notes.txt"], {})).toEqual({});
  });

  it("normalizes repo specs and parses GitHub remotes", () => {
    expect(normalizeRepoSpec("gchalono/test-app")).toBe("https://github.com/gchalono/test-app");
    expect(parseGitHubRepo("https://github.com/gchalono/test-app.git")).toEqual({ owner: "gchalono", repo: "test-app" });
    expect(parseGitHubRepo("git@github.com:o/r.git")).toEqual({ owner: "o", repo: "r" });
    expect(parseGitHubRepo("/tmp/remote.git")).toBeUndefined();
  });

  it("parses provider/model refs", () => {
    expect(parseModelRef("openai/gpt-4.1")).toEqual({ provider: "openai", modelId: "gpt-4.1" });
    expect(parseModelRef("openrouter/anthropic/claude-sonnet-4")).toEqual({ provider: "openrouter", modelId: "anthropic/claude-sonnet-4" });
    expect(parseModelRef(undefined)).toBeUndefined();
    expect(() => parseModelRef("gpt-4.1")).toThrow(/provider\/model/);
  });
});

type Listener = (event: any) => void;
/** Minimal AgentSession double: each prompt replays the next scripted list of events. */
function fakeSession(turns: Array<Array<any> | "hang">) {
  const listeners: Listener[] = [];
  let aborted = 0;
  const session = {
    subscribe(listener: Listener) {
      listeners.push(listener);
      return () => {};
    },
    async prompt() {
      const turn = turns.shift();
      if (turn === "hang" || turn === undefined) return new Promise<void>(() => {});
      for (const event of turn) listeners.forEach((l) => l(event));
    },
    abort() {
      aborted += 1;
    },
    dispose() {},
  };
  return { session: session as any, aborted: () => aborted };
}
const assistant = (text: string, stopReason = "stop", usage = { input: 10, output: 5, cost: { total: 0.01 } }) => ({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason, usage } });

describe("wrapSession", () => {
  const base = { role: "coder" as const, cwd: "/tmp", systemPrompt: "", turnTimeoutMs: 1000, maxToolCallsPerTurn: 3 };

  it("continues truncated output and accumulates usage", async () => {
    const { session } = fakeSession([[assistant("part one ", "length")], [assistant("part two\nSTATUS: DONE")]]);
    const agent = wrapSession(session, base);
    const result = await agent.prompt("go");
    expect(result.continuations).toBe(1);
    expect(result.text).toBe("part one part two\nSTATUS: DONE");
    expect(result.error).toBeUndefined();
    expect(agent.usage()).toMatchObject({ modelCalls: 2, inputTokens: 20, outputTokens: 10 });
  });

  it("aborts when the tool-call cap is exceeded", async () => {
    const tool = { type: "tool_execution_start", toolName: "bash", args: { command: "ls" } };
    const { session, aborted } = fakeSession([[tool, tool, tool, tool, assistant("x", "aborted")]]);
    const result = await wrapSession(session, base).prompt("go");
    expect(aborted()).toBeGreaterThan(0);
    expect(result.error).toMatch(/tool call limit/);
  });

  it("aborts a hung turn at the deadline", async () => {
    const { session, aborted } = fakeSession(["hang"]);
    const result = await wrapSession(session, { ...base, turnTimeoutMs: 50 }).prompt("go");
    expect(aborted()).toBe(1);
    expect(result.error).toMatch(/deadline/);
  });

  it("reports provider errors", async () => {
    const { session } = fakeSession([[{ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "429 rate limited" } }]]);
    const result = await wrapSession(session, base).prompt("go");
    expect(result).toMatchObject({ stopReason: "error", error: "429 rate limited" });
  });
});

describe("review convergence grace", () => {
  const round = (n: number, verdict = "revise") => ({ verdict, issues: Array.from({ length: n }, (_, i) => `issue ${i}`) });

  it("grants an extra round only while findings strictly decrease, up to the grace cap", () => {
    expect(grantGraceRound([round(10), round(6), round(2)], 3)).toBe(true);
    expect(grantGraceRound([round(10), round(6), round(2), round(1)], 3)).toBe(true);
    // Cap: maxRounds + MAX_GRACE_REVIEW_ROUNDS reviews already happened.
    expect(grantGraceRound([round(10), round(6), round(2), round(1), round(0, "revise")], 3)).toBe(false);
    expect(MAX_GRACE_REVIEW_ROUNDS).toBe(2);
  });

  it("refuses when findings are flat or growing, or there is no trend yet", () => {
    expect(grantGraceRound([round(3), round(3)], 2)).toBe(false);
    expect(grantGraceRound([round(1), round(2)], 2)).toBe(false);
    expect(grantGraceRound([round(2)], 1)).toBe(false);
    expect(grantGraceRound([round(2), round(1)], 0)).toBe(false);
  });
});

describe("stalled review redesign", () => {
  const round = (n: number, verdict = "revise") => ({ verdict, issues: Array.from({ length: n }, (_, i) => `issue ${i}`) });

  it("detects flat or growing findings, but not converging, approved or single rounds", () => {
    expect(reviewStalled([round(4), round(3), round(3)])).toBe(true);
    expect(reviewStalled([round(2), round(5)])).toBe(true);
    expect(reviewStalled([round(4), round(3)])).toBe(false);
    expect(reviewStalled([round(3), round(0, "approve")])).toBe(false);
    expect(reviewStalled([round(3)])).toBe(false);
  });

  it("hands the coder every finding from every round, the base commit and the reference checkout", () => {
    const prompt = redesignPrompt(
      [{ round: 1, summary: "slow", issues: ["left alignment still quadratic"] }, { round: 2, summary: "regression", issues: ["single-character values no longer match"] }],
      "cf27a9b",
      "/runs/x/base",
    );
    expect(prompt).toContain("left alignment still quadratic");
    expect(prompt).toContain("single-character values no longer match");
    expect(prompt).toContain("git diff cf27a9b");
    expect(prompt).toContain("/runs/x/base");
    expect(prompt).toMatch(/ROOT CAUSE/);
  });

  it("offers the reference checkout in ordinary revisions only when one exists", () => {
    expect(revisionPrompt(["x"], "s", "/runs/x/base")).toContain("/runs/x/base");
    expect(revisionPrompt(["x"], "s")).not.toContain("unmodified checkout");
  });
});

describe("revision prompt", () => {
  it("asks for invariant-level fixes across every path, not only the reported example", () => {
    const prompt = revisionPrompt(["budget FOOD then expense food shows two spellings"], "spelling");
    expect(prompt).toContain("1. budget FOOD then expense food shows two spellings");
    expect(prompt).toMatch(/invariant/);
    expect(prompt).toMatch(/EVERY code path/);
  });
});

describe("python project detection", () => {
  it("recognises manifests, requirements files and nested modules, and ignores other projects", () => {
    const make = (files: string[]) => {
      const dir = mkdtempSync(join(tmpdir(), "fusion-pyproj-"));
      for (const file of files) {
        mkdirSync(join(dir, file, ".."), { recursive: true });
        writeFileSync(join(dir, file), "");
      }
      return dir;
    };
    expect(isPythonProject(make(["pyproject.toml"]))).toBe(true);
    expect(isPythonProject(make(["requirements-dev.txt"]))).toBe(true);
    expect(isPythonProject(make(["expense_tracker/cli.py", "README.md"]))).toBe(true);
    expect(isPythonProject(make(["package.json", "src/index.js"]))).toBe(false);
    expect(isPythonProject(make(["node_modules/x/setup.py"]))).toBe(false);
  });
});

describe("differential spec validation", () => {
  it("normalises defaults and clamps limits", () => {
    const spec = normalizeDifferentialSpec({ setup: "import m", call: "f(x)", examples: [{ x: 1 }], timeoutMs: 1, maxExamples: 10 ** 9 });
    expect(spec).toMatchObject({ language: "python", setup: "import m", importCheck: "m", exceptions: "type", seed: 0, timeoutMs: 50, maxExamples: 20_000, permitted: [] });
  });

  it("derives importCheck from setup, requires one, and rejects reserved input names", () => {
    expect(normalizeDifferentialSpec({ setup: "import pkg.sub as s", call: "s.f()", examples: [{}] }).importCheck).toBe("pkg.sub");
    expect(() => normalizeDifferentialSpec({ call: "f(x)", examples: [{ x: 1 }] })).toThrow(/importCheck/);
    expect(() => normalizeDifferentialSpec({ setup: "import m", call: "m.f(base)", inputs: { base: { integers: {} } } })).toThrow(/input name "base"/);
  });

  it("rejects specs the driver could not run, with a message naming the problem", () => {
    expect(() => normalizeDifferentialSpec({ examples: [{}] })).toThrow(/"call"/);
    expect(() => normalizeDifferentialSpec({ call: "f()" })).toThrow(/inputs.*examples/);
    expect(() => normalizeDifferentialSpec({ call: "f(x)", inputs: { x: { strings: {} } } })).toThrow(/inputs.x: unknown generator "strings"/);
    expect(() => normalizeDifferentialSpec({ call: "f(x)", inputs: { x: { oneOf: [{ text: {} }, { bogus: 1 }] } } })).toThrow(/oneOf\[1\]/);
    expect(() => normalizeDifferentialSpec({ call: "f(x)", examples: [{ x: 1 }], permitted: [{ id: "a", when: "True" }] })).toThrow(/permitted\[0\]/);
    expect(() => normalizeDifferentialSpec({ call: "f(x)", examples: [{ x: 1 }], language: "ruby" })).toThrow(/not supported/);
  });
});
