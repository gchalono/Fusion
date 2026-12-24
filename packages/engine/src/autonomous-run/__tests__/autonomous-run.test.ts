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
import { DIFFERENTIAL_CRITERION, extractJson, parsePlan, parseReview, parseStatus, redesignPrompt, revisionPrompt, STANDARD_CRITERIA } from "../prompts.js";
import { normalizeDifferentialSpec } from "../differential/runner.js";
import { applyOperatorDecision, criteriaProgress, DecisionError, grantGraceRound, MAX_GRACE_REVIEW_ROUNDS, reviewStalled, type RunState } from "../pipeline.js";
import { parseTradeoffClaim, validateDecision, type PendingInterrupt } from "../tradeoff.js";
import { isPythonProject } from "../python-env.js";
import { closePendingEscalations, currentLevel, effectiveEscalations, escalationIsNoop, initialReasoningState, nextRung, normalizeLadder, normalizeThinkingFlag, noteEscalationOutcomes, pendingEscalation, persistentRegression, policyDiffers, type ReasoningEscalation } from "../reasoning.js";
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

  // FNXC:AutonomousRunReview 2026-12-24-20:28: live run 51557681503 kept 3 -> 3 issues while criteria 2 and 8 became met; that is progress, not a stall.
  it("treats a flat or growing count as progress when criteria became met and none became unmet, but not a swap", () => {
    const assessed = (n: number, met: number[]) => ({ ...round(n), criteria: [1, 2, 3, 4].map((id) => ({ id, met: met.includes(id) })) });
    expect(reviewStalled([assessed(3, [1]), assessed(3, [1, 2])])).toBe(false);
    expect(reviewStalled([assessed(3, [1]), assessed(4, [1, 2])])).toBe(false);
    // A swap: criterion 2 fixed, criterion 1 broken.
    expect(reviewStalled([assessed(3, [1]), assessed(3, [2])])).toBe(true);
    // Nothing newly met.
    expect(reviewStalled([assessed(3, [1, 2]), assessed(3, [1, 2])])).toBe(true);
    // Without a recorded assessment the count rule applies unchanged.
    expect(reviewStalled([round(3), { ...round(3), criteria: [{ id: 1, met: true }] }])).toBe(true);
    expect(criteriaProgress(assessed(2, []), assessed(2, [3]))).toBe(true);
    // Progress converges for the grace rule, within the same cap; a swap does not.
    expect(grantGraceRound([assessed(3, [1]), assessed(3, [1, 2])], 2)).toBe(true);
    expect(grantGraceRound([assessed(3, [1]), assessed(3, [2])], 2)).toBe(false);
    // A growing count earns no grace round even with progress (it is still exempt from the redesign above).
    expect(grantGraceRound([assessed(3, [1]), assessed(4, [1, 2])], 2)).toBe(false);
    expect(grantGraceRound([assessed(3, []), assessed(3, [1]), assessed(3, [1, 2]), assessed(3, [1, 2, 3])], 2)).toBe(false);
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

describe("requirement-conflict escalation (TRADEOFF_REQUIRED)", () => {
  const claim = {
    conflictingCriteria: [1, 2], description: "cannot do both", evidence: ["probe output"],
    alternatives: [{ id: "A", description: "fast", satisfies: [1], violates: [2], consequences: "all-fill input returns None" }, { id: "B", description: "compatible", satisfies: [2], violates: [1], consequences: "still slow" }],
    recommendation: { alternative: "A", rationale: "matches maintainers" }, implemented: "A",
  };
  const review = (body: object) => "```json\n" + JSON.stringify(body) + "\n```";

  it("accepts only well-formed claims: >= 2 in-range criteria, >= 2 unique alternatives and a description", () => {
    expect(parseTradeoffClaim(claim, 3)?.recommendation.alternative).toBe("A");
    expect(parseTradeoffClaim({ ...claim, conflictingCriteria: [1] }, 3)).toBeUndefined();
    expect(parseTradeoffClaim({ ...claim, conflictingCriteria: [1, 9] }, 3)).toBeUndefined();
    expect(parseTradeoffClaim({ ...claim, alternatives: [claim.alternatives[0]] }, 3)).toBeUndefined();
    expect(parseTradeoffClaim({ ...claim, alternatives: [claim.alternatives[0], { ...claim.alternatives[1], id: "A" }] }, 3)).toBeUndefined();
    expect(parseTradeoffClaim({ ...claim, description: "" }, 3)).toBeUndefined();
    // An unknown recommendation falls back to the first alternative; an unknown implemented id is dropped.
    const loose = parseTradeoffClaim({ ...claim, recommendation: { alternative: "Q" }, implemented: "Q" }, 3)!;
    expect([loose.recommendation.alternative, loose.implemented]).toEqual(["A", undefined]);
    // Alternatives cannot trade away criteria outside the conflict.
    const wide = parseTradeoffClaim({ ...claim, alternatives: [{ ...claim.alternatives[0], violates: [2, 3] }, claim.alternatives[1]] }, 3)!;
    expect(wide.alternatives[0]!.violates).toEqual([2]);
  });

  it("parses the CONFLICT status and fails a malformed reviewer trade-off closed to revise", () => {
    expect(parseStatus("work\nSTATUS: CONFLICT: speed vs compatibility")).toEqual({ status: "conflict", reason: "speed vs compatibility" });
    const criteria = ["c1", "c2", "c3"];
    const ok = parseReview(review({ verdict: "tradeoff", summary: "s", criteria: [{ id: 1, met: true }, { id: 2, met: false }, { id: 3, met: true }], issues: [], tradeoff: claim }), criteria);
    expect(ok.verdict).toBe("tradeoff");
    expect(ok.tradeoff?.conflictingCriteria).toEqual([1, 2]);
    const bad = parseReview(review({ verdict: "tradeoff", summary: "s", criteria: [{ id: 1, met: true }, { id: 2, met: false }, { id: 3, met: true }], issues: [], tradeoff: { ...claim, alternatives: [] } }), criteria);
    expect(bad.verdict).toBe("revise");
    // A reviewer trade-off on criteria it judged met is a punt: revise.
    const punt = parseReview(review({ verdict: "tradeoff", summary: "s", criteria: [{ id: 1, met: true }, { id: 2, met: true }, { id: 3, met: false }], issues: [], tradeoff: claim }), criteria);
    expect(punt.verdict).toBe("revise");
    expect(parseReview(review({ verdict: "revise", summary: "s", criteria: [], issues: ["x"], conflictGenuine: true, conflictAssessment: "real" }), criteria)).toMatchObject({ conflictGenuine: true, conflictAssessment: "real" });
  });

  const pending = (): PendingInterrupt => ({ id: "abc123", kind: "tradeoff", createdAt: "t", responseSchema: {}, payload: { ...parseTradeoffClaim(claim, 3)!, id: "abc123", raisedBy: "coder", criteriaText: { 1: "c1", 2: "c2" } } });
  const pausedState = (): RunState => ({
    version: 1, runId: "r", runDir: "/tmp/r", task: "Fix it.", repo: "x", createdAt: "t", updatedAt: "t", phase: "reviewing",
    completedPhases: ["preparing", "planning", "coding"], verifications: [], reviews: [], filesChanged: [], outcome: "tradeoff_required", failureReason: "paused",
    usage: {} as RunState["usage"], models: {},
    plan: { title: "t", summary: "s", steps: [], files: [], acceptanceCriteria: ["c1", "c2", "c3"], raw: "" },
    differential: { source: "operator", spec: normalizeDifferentialSpec({ setup: "import m", call: "m.f(x)", examples: [{ x: 1 }] }) },
    interrupt: pending(), tradeoffs: [pending().payload],
  });

  it("validates a decision against the interrupt before anything changes", () => {
    expect(() => validateDecision(pending(), { choice: "C" })).toThrow(/one of: A, B, reject/);
    expect(() => validateDecision(pending(), { choice: "A", extra: 1 })).toThrow(/unknown decision field/);
    expect(() => validateDecision(pending(), { choice: "A", permitted: [{ id: "x" }] })).toThrow(/permitted\[0\]/);
    expect(() => validateDecision(pending(), { choice: "A", permitted: [{ id: "x", reason: "r", when: " " }] })).toThrow(/non-empty when/);
    expect(() => validateDecision(pending(), { choice: "A", interruptId: "other" })).toThrow(/waiting on abc123/);
    expect(validateDecision(pending(), { choice: "A", interruptId: "abc123" }).choice).toBe("A");
    const state = pausedState();
    const snapshot = JSON.stringify(state);
    expect(() => applyOperatorDecision(state, { choice: "A", permitted: [{ id: "dup", reason: "r", when: "x == 1" }, { id: "dup", reason: "r", when: "x == 2" }] })).toThrow(DecisionError);
    expect(() => applyOperatorDecision({ ...state, interrupt: undefined }, { choice: "A" })).toThrow(/not waiting for a decision/);
    expect(JSON.stringify(state)).toBe(snapshot);
  });

  it("applies a choice: records it, amends the violated criterion and the assignment, adds permitted rules, and reopens coding", () => {
    const next = applyOperatorDecision(pausedState(), { choice: "A", note: "ship it", permitted: [{ id: "all-fill", reason: "operator", when: "x == 2" }] }, new Date("2026-12-21T00:00:00Z"));
    expect(next.interrupt).toBeUndefined();
    expect(next.decisions).toEqual([{ interruptId: "abc123", choice: "A", note: "ship it", permitted: [{ id: "all-fill", reason: "operator", when: "x == 2" }], decidedAt: "2026-12-21T00:00:00.000Z" }]);
    expect(next.plan!.acceptanceCriteria[0]).toBe("c1");
    expect(next.plan!.acceptanceCriteria[1]).toMatch(/^c2 \[Operator decision abc123: alternative A accepted, with this consequence: all-fill input returns None\]$/);
    expect(next.task).toMatch(/^Fix it\.\n\nOperator decision on requirement conflict abc123: implement alternative A/);
    expect(next.task).toContain("Operator note: ship it");
    expect(next.differential!.spec!.permitted!.map((r) => r.id)).toEqual(["all-fill"]);
    expect(next.completedPhases).toEqual(["preparing", "planning"]);
    expect([next.outcome, next.failureReason]).toEqual([undefined, undefined]);
    expect(next.pendingDecision).toEqual({ interruptId: "abc123", implementedAlready: true });
    expect(applyOperatorDecision(pausedState(), { choice: "B" }).pendingDecision?.implementedAlready).toBe(false);
    // A decision starts a new review sequence: round limits and the redesign round count from here.
    const reviewed = { ...pausedState(), reviews: [{ round: 1, verdict: "revise" as const, summary: "", issues: ["x"] }], redesignRounds: 1 };
    expect(applyOperatorDecision(reviewed, { choice: "B" })).toMatchObject({ reviewBase: 1, redesignRounds: 0 });
  });

  it("requires permitted rules when the chosen alternative gives up behavior preservation", () => {
    const state = pausedState();
    state.plan!.acceptanceCriteria = ["c1", `${DIFFERENTIAL_CRITERION}`, "c3"];
    expect(() => applyOperatorDecision(state, { choice: "A" })).toThrow(/needs "permitted" rules/);
    expect(applyOperatorDecision(state, { choice: "A", permitted: [{ id: "p", reason: "r", when: "x == 1" }] }).interrupt).toBeUndefined();
    // Alternative B violates criterion 1, not behavior preservation: no rules needed.
    expect(applyOperatorDecision(state, { choice: "B" }).interrupt).toBeUndefined();
  });

  it("ends the run as failed when the operator rejects every alternative", () => {
    const next = applyOperatorDecision(pausedState(), { choice: "reject", note: "rethink" });
    expect(next.outcome).toBe("failed");
    expect(next.failureReason).toMatch(/operator rejected every alternative for requirement conflict abc123: rethink/);
    expect(next.completedPhases).toEqual(["preparing", "planning", "coding"]);
  });
});

describe("adaptive reasoning policy", () => {
  it("accepts only known, strictly increasing ladders of at least two levels", () => {
    expect(normalizeLadder(["Low", " medium", "high"])).toEqual(["low", "medium", "high"]);
    expect(() => normalizeLadder(["low"])).toThrow(/at least two/);
    expect(() => normalizeLadder(["low", "turbo"])).toThrow(/unknown thinking level "turbo"/);
    expect(() => normalizeLadder(["high", "low"])).toThrow(/increase/);
    expect(() => normalizeLadder(["low", "low"])).toThrow(/increase/);
  });

  it("escalates one rung at a time in adaptive mode and never in fixed mode", () => {
    const adaptive = initialReasoningState("medium", ["low", "high"]);
    expect([adaptive.mode, currentLevel(adaptive), nextRung(adaptive)]).toEqual(["adaptive", "low", 1]);
    adaptive.rung = 1;
    expect(nextRung(adaptive)).toBeUndefined();
    const fixed = initialReasoningState("medium", undefined);
    expect([fixed.mode, currentLevel(fixed), nextRung(fixed)]).toEqual(["fixed", "medium", undefined]);
    expect(currentLevel(initialReasoningState(undefined, undefined))).toBeUndefined();
  });

  const esc = (over: Partial<ReasoningEscalation>): ReasoningEscalation => ({ at: "t", trigger: "review-stall", detail: "", from: "low", to: "medium", costUsdBefore: 0, cycle: 0, firstReviewAfter: 1, ...over });

  it("blocks a second escalation until the first one's judging review is recorded (claim then stall)", () => {
    const state = initialReasoningState(undefined, ["low", "medium", "high"]);
    // Claim handed to review 2 (cycle 1): its claim is judged by review 2, its effect by review 3.
    state.escalations.push(esc({ trigger: "conflict-claim", cycle: 1, firstReviewAfter: 3 }));
    // Review 2 recorded: refutes the claim and stalls. The stall must be suppressed: the coder has not worked at medium yet.
    noteEscalationOutcomes(state, 2, "revise", false);
    expect(state.escalations[0]).toMatchObject({ claimConfirmed: false });
    expect(state.escalations[0]!.outcome).toBeUndefined();
    expect(pendingEscalation(state, 2)?.trigger).toBe("conflict-claim");
    // Review 3 judges the escalated work; afterwards a new escalation is allowed.
    noteEscalationOutcomes(state, 3, "approve");
    expect(state.escalations[0]!.outcome).toBe("approve");
    expect(pendingEscalation(state, 3)).toBeUndefined();
  });

  it("judges a stall or regression escalation by the next review and never blocks on no-ops", () => {
    const state = initialReasoningState(undefined, ["low", "medium", "high"]);
    state.escalations.push(esc({ cycle: 2, firstReviewAfter: 3, noop: true }));
    expect(pendingEscalation(state, 2)).toBeUndefined();
    expect(effectiveEscalations(state)).toEqual([]);
    state.escalations.push(esc({ trigger: "persistent-regression", cycle: 2, firstReviewAfter: 3, from: "medium", to: "high" }));
    expect(pendingEscalation(state, 2)?.trigger).toBe("persistent-regression");
    noteEscalationOutcomes(state, 3, "tradeoff_required");
    expect(state.escalations.map((e) => e.outcome)).toEqual(["tradeoff_required", "tradeoff_required"]);
    // claimConfirmed only applies to conflict-claim escalations.
    expect(state.escalations.every((e) => e.claimConfirmed === undefined)).toBe(true);
  });

  it("closes escalations still awaiting review when an operator decision restarts the review sequence", () => {
    const state = initialReasoningState(undefined, ["low", "medium"]);
    state.escalations.push(esc({ trigger: "conflict-claim", firstReviewAfter: 3, outcome: undefined }), esc({ outcome: "revise" }));
    closePendingEscalations(state);
    expect(state.escalations.map((e) => e.outcome)).toEqual(["operator-decision", "revise"]);
  });

  it("treats an escalation as a no-op only when a live coder's effective level did not change", () => {
    expect(escalationIsNoop(false, undefined, undefined)).toBe(false); // next coder session starts at the new level
    expect(escalationIsNoop(true, "low", undefined)).toBe(true); // runtime cannot switch
    expect(escalationIsNoop(true, "high", "high")).toBe(true); // clamped by the model
    expect(escalationIsNoop(true, "off", "off")).toBe(true); // non-reasoning model
    expect(escalationIsNoop(true, "low", "medium")).toBe(false);
  });

  it("accepts auto or a known level for --thinking, case-insensitively", () => {
    expect(normalizeThinkingFlag("AUTO")).toBe("auto");
    expect(normalizeThinkingFlag(" High ")).toBe("high");
    expect(() => normalizeThinkingFlag("turbo")).toThrow(/unknown thinking level "turbo"/);
  });

  it("detects resume options that name a different policy than the persisted one", () => {
    const adaptive = initialReasoningState(undefined, ["low", "medium"]);
    expect(policyDiffers(adaptive, undefined, undefined)).toBe(false);
    expect(policyDiffers(adaptive, undefined, ["low", "medium"])).toBe(false);
    expect(policyDiffers(adaptive, undefined, ["low", "high"])).toBe(true);
    expect(policyDiffers(adaptive, "high", undefined)).toBe(true);
    const fixed = initialReasoningState("low", undefined);
    expect(policyDiffers(fixed, "low", undefined)).toBe(false);
    expect(policyDiffers(fixed, "high", undefined)).toBe(true);
    expect(policyDiffers(fixed, undefined, ["low", "medium"])).toBe(true);
    expect(policyDiffers(initialReasoningState(undefined, undefined), "high", undefined)).toBe(true);
  });

  it("treats the second consecutive failure of the same check as a persistent regression, once per streak", () => {
    expect(persistentRegression(["tests"])).toBe(false);
    expect(persistentRegression(["tests", "tests"])).toBe(true);
    expect(persistentRegression(["tests", "tests", "tests"])).toBe(false);
    expect(persistentRegression(["tests", "differential"])).toBe(false);
    expect(persistentRegression(["tests", "differential", "differential"])).toBe(true);
    expect(persistentRegression(["differential", "differential", "pass"])).toBe(false);
  });
});
