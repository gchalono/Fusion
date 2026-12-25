/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Argument contract for `fn run`: required repo+task (or --resume), per-role model overrides, --pr implies --push.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

// runRunCommand exit codes are tested against a stubbed pipeline; argument parsing uses the real module.
const engine = vi.hoisted(() => ({ runAutonomousTask: vi.fn(), loadRunState: vi.fn() }));
vi.mock("@fusion/engine", async (importOriginal) => ({ ...(await importOriginal<typeof import("@fusion/engine")>()), runAutonomousTask: engine.runAutonomousTask, loadRunState: engine.loadRunState }));

import { DecisionError, SpendingPolicyError, defaultRunsRoot } from "@fusion/engine";
import { parseRunArgs, resumeHint, runDiscoveryCommand, runRunCommand } from "../run.js";
import { listStoredRuns, readStoredRun } from "../run-discovery.js";

describe("offline run checkpoint discovery", () => {
  function fixture() {
    const root = mkdtempSync(join(tmpdir(), "fusion-run-discovery-"));
    const id = "20261222-test-abc";
    mkdirSync(join(root, id));
    writeFileSync(join(root, id, "state.json"), JSON.stringify({
      runId: id, phase: "reviewing", updatedAt: "2026-12-22T10:00:00Z",
      task: "Repair a parsing bug", repo: "acme/example", cursor: { step: "verify", repairs: 1 }, verifications: [
        { passed: false, iteration: 0 }, { passed: true, iteration: 1 },
      ], reviews: [{ verdict: "revise" }],
      usage: {
        planner: { inputTokens: 20, outputTokens: 10, toolCalls: 1, costUsd: 0.01 },
        coder: { inputTokens: 100, outputTokens: 50, toolCalls: 5, costUsd: 0.1 },
        reviewer: { inputTokens: 20, outputTokens: 10, toolCalls: 1, costUsd: 0.02 },
      },
      budget: { limitUsd: 0.5, committedUsd: 0.13, pendingUsd: 0.12 },
      workspace: { branch: "fusion/repair" },
    }));
    return { root, id };
  }

  it("summarizes persisted spend, pending reservations, tokens and repairs without running agents", () => {
    const { root, id } = fixture();
    try {
      const run = readStoredRun(root, id);
      expect(run).toMatchObject({
        id, phase: "reviewing", inputTokens: 140, outputTokens: 70,
        toolCalls: 7, spentUsd: 0.13, reservedUsd: 0.12,
        failedVerifications: 1, currentRepairAttempts: 1, checks: { passed: 1, failed: 1 }, reviews: 1,
        branch: "fusion/repair",
      });
      expect(run.budgetRemainingUsd).toBeCloseTo(0.25);
      expect(listStoredRuns(root).runs).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("refuses path traversal and warns about forged or symlinked state instead of silently hiding it", () => {
    const { root, id } = fixture();
    try {
      expect(() => readStoredRun(root, "../outside")).toThrow(/invalid run id/);
      mkdirSync(join(root, "spoofed-run"));
      symlinkSync(join(root, id, "state.json"), join(root, "spoofed-run", "state.json"));
      const output = listStoredRuns(root);
      expect(output.runs.map((r) => r.id)).toEqual([id]);
      expect(output.warnings.join(" ")).toMatch(/spoofed-run/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("redacts embedded repository credentials and provider tokens from persisted checkpoint display", () => {
    const { root, id } = fixture();
    try {
      const statePath = join(root, id, "state.json");
      const state = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>;
      state.repo = "https://my-user:very-private-password@github.com/acme/repo.git?access_token=github_pat_this_is_a_secret_1234567890";
      state.failureReason = "Bearer super.private.key sk-abcdefghijklmnop";
      writeFileSync(statePath, JSON.stringify(state));
      const record = readStoredRun(root, id);
      expect(JSON.stringify(record)).not.toContain("very-private-password");
      expect(JSON.stringify(record)).not.toContain("this_is_a_secret");
      expect(JSON.stringify(record)).not.toContain("super.private.key");
      expect(JSON.stringify(record)).not.toContain("sk-abcdefghijklmnop");
      expect(record.repo).toContain("[credentials]");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("rejects nonsensical or tampered saved spend and token counters", () => {
    const { root, id } = fixture();
    try {
      const statePath = join(root, id, "state.json");
      const state = JSON.parse(readFileSync(statePath, "utf8")) as { usage: Record<string, { inputTokens: unknown }> };
      state.usage.coder!.inputTokens = "12345-secret";
      writeFileSync(statePath, JSON.stringify(state));
      expect(() => readStoredRun(root, id)).toThrow(/invalid saved input tokens/);
      expect(listStoredRuns(root).warnings).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("exposes list/status with strict arguments and no model execution", () => {
    const { root, id } = fixture();
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(runDiscoveryCommand(["list", "--json"], root)).toBe(0);
      expect(JSON.parse(String(out.mock.lastCall?.[0])).runs[0].id).toBe(id);
      expect(runDiscoveryCommand(["status", id], root)).toBe(0);
      expect(String(out.mock.lastCall?.[0])).toMatch(/remaining run cap: \$0.2500/);
      expect(runDiscoveryCommand(["status", "../escape"], root)).toBe(2);
      expect(runDiscoveryCommand(["list", "--what"], root)).toBe(2);
      expect(err).toHaveBeenCalled();
      expect(engine.runAutonomousTask).not.toHaveBeenCalled();
    } finally {
      out.mockRestore();
      err.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("versioned fn run config", () => {
  it("expands a local repository, trusted scope, three roles and price cap through the existing parser", () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-dx-config-"));
    try {
      const config = join(dir, "coding.json");
      writeFileSync(join(dir, "operator-scope.json"), JSON.stringify({ task: "Add tests", baseCommit: "a".repeat(40), baseFiles: [], changes: {}, checks: [] }));
      writeFileSync(config, JSON.stringify({
        version: 1, repo: "./example", task: "Add tests",
        sourceScope: "./operator-scope.json",
        model: "openai/gpt-4.1", reviewerModel: "openai/gpt-4.1",
        maxRepairs: 2,
        budget: { maxCostUsd: 0.5, maxOutputTokens: 4000, pricing: { inputPer1M: 0.1, outputPer1M: 0.5 } },
      }));
      const parsed = parseRunArgs(["--config", config, "--coder-model", "openai/gpt-4.1"]);
      expect(parsed.error).toBeUndefined();
      expect(parsed.options).toMatchObject({
        repo: join(dir, "example"), task: "Add tests", maxRepairIterations: 2,
        models: { planner: { provider: "openai", modelId: "gpt-4.1" }, coder: { provider: "openai", modelId: "gpt-4.1" } },
        budget: { maxCostUsd: 0.5, maxOutputTokensPerCall: 4000 },
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("refuses malformed schemas, missing pricing and unknown keys rather than loosening spending gates", () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-dx-config-bad-"));
    try {
      const p = join(dir, "config.json");
      writeFileSync(p, JSON.stringify({ version: 1, repo: ".", task: "Test", unknownFlag: true }));
      expect(parseRunArgs(["--config", p]).error).toMatch(/unknown key/);
      writeFileSync(p, JSON.stringify({ version: 1, repo: ".", task: "Test", budget: { maxCostUsd: 2 } }));
      expect(parseRunArgs(["--config", p]).error).toMatch(/--price-input and --price-output/);
      writeFileSync(p, JSON.stringify({ version: 1, repo: ".", task: "Test", budget: { maxCostUsd: -1, pricing: { inputPer1M: 1, outputPer1M: 1 } } }));
      expect(parseRunArgs(["--config", p]).error).toMatch(/nonnegative/);
      writeFileSync(p, JSON.stringify({ version: 1, repo: 123, task: "Test" }));
      expect(parseRunArgs(["--config", p]).error).toMatch(/repo must be a valid string/);
      writeFileSync(p, JSON.stringify({ version: 1, repo: ".", task: "Test", plannerModel: 77 }));
      expect(parseRunArgs(["--config", p]).error).toMatch(/plannerModel must be a valid string/);
      writeFileSync(p, JSON.stringify({ version: 99, repo: ".", task: "Test" }));
      expect(parseRunArgs(["--config", p]).error).toMatch(/version: 1/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("parseRunArgs --strategy", () => {
  const base = ["--repo", "o/r", "--task", "t"];
  it("direct is the plain path and the default", () => {
    for (const argv of [base, [...base, "--strategy", "direct"]]) {
      const o = parseRunArgs(argv).options!;
      expect([o.taskGraph, o.taskExecution, o.maxReplans, o.parallelTasks]).toEqual([undefined, undefined, undefined, undefined]);
    }
  });
  it("staged enables an advisory graph, staged execution and one replan", () => {
    const o = parseRunArgs([...base, "--strategy", "staged"]).options!;
    expect([o.taskGraph, o.taskExecution, o.maxReplans, o.parallelTasks]).toEqual(["advisory", "staged", 1, undefined]);
  });
  it("parallel adds two concurrent coder turns; explicit flags override the preset", () => {
    expect(parseRunArgs([...base, "--strategy", "parallel"]).options!.parallelTasks).toBe(2);
    const o = parseRunArgs([...base, "--strategy", "parallel", "--parallel-tasks", "3", "--max-replans", "0", "--task-graph", "required"]).options!;
    expect([o.taskGraph, o.taskExecution, o.maxReplans, o.parallelTasks]).toEqual(["required", "staged", 0, 3]);
  });
  it("refuses unknown and contradictory strategies", () => {
    expect(parseRunArgs([...base, "--strategy", "graph"]).error).toMatch(/direct, staged or parallel/);
    expect(parseRunArgs([...base, "--strategy", "direct", "--staged-tasks"]).error).toMatch(/cannot be combined/);
    expect(parseRunArgs([...base, "--strategy", "staged", "--task-graph", "off"]).error).toMatch(/needs a task graph/);
  });
});

describe("parseRunArgs", () => {
  it("requires --repo and --task unless resuming", () => {
    expect(parseRunArgs([]).error).toMatch(/--repo and --task/);
    expect(parseRunArgs(["--repo", "o/r"]).error).toMatch(/--repo and --task/);
    expect(parseRunArgs(["--resume", "abc"]).error).toBeUndefined();
  });

  it("maps flags to pipeline options", () => {
    const parsed = parseRunArgs(["--repo", "gchalono/test-app", "--task=Add a CLI", "--model", "openai/gpt-4.1", "--reviewer-model", "anthropic/claude-sonnet-4-5", "--verify", "pytest -q", "--max-repairs", "5", "--pr", "--draft", "--no-review"]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.options).toMatchObject({
      repo: "gchalono/test-app",
      task: "Add a CLI",
      verifyCommand: "pytest -q",
      maxRepairIterations: 5,
      push: true,
      pr: true,
      draftPr: true,
      skipReview: true,
      models: {
        planner: { provider: "openai", modelId: "gpt-4.1" },
        coder: { provider: "openai", modelId: "gpt-4.1" },
        reviewer: { provider: "anthropic", modelId: "claude-sonnet-4-5" },
      },
    });
  });

  it("rejects unknown flags, bad numbers and bad model refs", () => {
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--bogus"]).error).toMatch(/Unknown option/);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--max-repairs", "-1"]).error).toMatch(/non-negative/);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--model", "gpt-4.1"]).error).toMatch(/provider\/model/);
    expect(parseRunArgs(["--help"]).help).toBe(true);
  });

  it("builds the spending guard and duration limit, requiring prices", () => {
    const parsed = parseRunArgs(["--repo", "x", "--task", "y", "--max-cost-usd", "1.5", "--price-input", "0.1", "--price-output", "0.5", "--price-cached", "0.01", "--price-cache-write", "0.125", "--long-context-threshold", "272000", "--price-long-input", "0.2", "--price-long-output", "0.75", "--max-output-tokens", "8000", "--budget-ledger", "/tmp/l.json", "--budget-ceiling", "2", "--max-duration-minutes", "30"]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.options?.budget).toEqual({ maxCostUsd: 1.5, pricing: { inputPer1M: 0.1, outputPer1M: 0.5, cachedInputPer1M: 0.01, cacheWritePer1M: 0.125, longContextThreshold: 272000, longInputPer1M: 0.2, longOutputPer1M: 0.75 }, maxOutputTokensPerCall: 8000, ledgerPath: "/tmp/l.json", ledgerCeilingUsd: 2 });
    expect(parsed.options?.maxDurationMs).toBe(30 * 60_000);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--max-cost-usd", "1"]).error).toMatch(/--price-input/);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--budget-ledger", "/tmp/l.json"]).error).toMatch(/require --max-cost-usd/);
  });

  it("prices a reviewer on a different model by its own explicit schedule", () => {
    const base = ["--repo", "x", "--task", "y", "--model", "openai/small", "--max-cost-usd", "1", "--price-input", "0.1", "--price-output", "0.5"];
    const parsed = parseRunArgs([...base, "--reviewer-model", "openai/strong", "--reviewer-price-input", "2", "--reviewer-price-output", "8", "--reviewer-price-cached", "0.2"]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.options?.models?.reviewer).toEqual({ provider: "openai", modelId: "strong" });
    expect(parsed.options?.budget?.additionalPricing).toEqual({ "openai/strong": { inputPer1M: 2, outputPer1M: 8, cachedInputPer1M: 0.2 } });
    expect(parseRunArgs([...base, "--reviewer-price-input", "2", "--reviewer-price-output", "8"]).error).toMatch(/require --reviewer-model/);
    expect(parseRunArgs([...base, "--reviewer-model", "openai/strong", "--reviewer-price-input", "2"]).error).toMatch(/must be given together/);
  });

  it("rejects the removed unsandboxed-command escape hatch", () => {
    const parsed = parseRunArgs(["--repo", "x", "--task", "y", "--allow-unsandboxed-commands"]);
    // FNXC:AutonomousRunRecovery 2026-12-22-06:15: The refusal text has been "Unknown option for fn run: <flag>" since ae638a784; the lowercase regex never matched. Pin the exact refusal, including the rejected flag.
    expect(parsed.error).toBe("Unknown option for fn run: --allow-unsandboxed-commands");
    expect(parsed.options).toBeUndefined();
  });

  // Regression: --differential was handled but missing from the value-flag set, so every use was rejected as an unknown option (found by the first operator-spec benchmark run).
  it("reads an operator differential spec file and disables planner specs with --no-differential", () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-run-args-"));
    try {
      const specPath = join(dir, "spec.json");
      writeFileSync(specPath, JSON.stringify({ setup: "import m", call: "m.f(x)", examples: [{ x: 1 }] }));
      const parsed = parseRunArgs(["--repo", "x", "--task", "y", "--differential", specPath]);
      expect(parsed.error).toBeUndefined();
      expect(parsed.options?.differentialSpec).toEqual({ setup: "import m", call: "m.f(x)", examples: [{ x: 1 }] });
      expect(parseRunArgs(["--repo", "x", "--task", "y", `--differential=${specPath}`]).options?.differentialSpec).toMatchObject({ call: "m.f(x)" });
      expect(parseRunArgs(["--repo", "x", "--task", "y", "--no-differential"]).options?.differential).toBe(false);
      expect(parseRunArgs(["--repo", "x", "--task", "y", "--differential", join(dir, "missing.json")]).error).toMatch(/ENOENT/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts --decision / --decision-file only with --resume and as valid JSON", () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-run-decision-"));
    try {
      expect(parseRunArgs(["--repo", "x", "--task", "y", "--decision", "{\"choice\":\"A\"}"]).error).toMatch(/require --resume/);
      expect(parseRunArgs(["--resume", "r", "--decision", "{choice: A}"]).error).toMatch(/valid JSON/);
      expect(parseRunArgs(["--resume", "r", "--decision", "{\"choice\":\"A\"}"]).options?.decision).toEqual({ choice: "A" });
      const file = join(dir, "decision.json");
      writeFileSync(file, "{\"choice\":\"B\",\"note\":\"n\"}");
      expect(parseRunArgs(["--resume", "r", "--decision-file", file]).options?.decision).toEqual({ choice: "B", note: "n" });
      expect(parseRunArgs(["--resume", "r", "--decision-file", join(dir, "missing.json")]).error).toMatch(/cannot read --decision-file/);
      expect(parseRunArgs(["--resume", "r", "--decision", "{}", "--decision-file", file]).error).toMatch(/not both/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("adaptive reasoning flags", () => {
  it("maps --thinking auto to the default ladder and --thinking-ladder to an explicit one", () => {
    const auto = parseRunArgs(["--repo", "x", "--task", "y", "--thinking", "auto"]).options!;
    expect([auto.thinkingLevel, auto.thinkingLadder]).toEqual([undefined, ["low", "medium", "high"]]);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--thinking-ladder", "minimal,high"]).options?.thinkingLadder).toEqual(["minimal", "high"]);
    const fixed = parseRunArgs(["--repo", "x", "--task", "y", "--thinking", "low"]).options!;
    expect([fixed.thinkingLevel, fixed.thinkingLadder]).toEqual(["low", undefined]);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--thinking-ladder", "high,low"]).error).toMatch(/^--thinking-ladder: .*increase/);
  });

  it("validates --thinking and rejects a fixed level combined with a ladder", () => {
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--thinking", "AUTO"]).options?.thinkingLadder).toEqual(["low", "medium", "high"]);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--thinking", "High"]).options?.thinkingLevel).toBe("high");
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--thinking", "turbo"]).error).toMatch(/unknown thinking level "turbo"/);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--thinking", "high", "--thinking-ladder", "low,medium"]).error).toMatch(/cannot be combined/);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--thinking", "auto", "--thinking-ladder", "low,medium"]).options?.thinkingLadder).toEqual(["low", "medium"]);
  });
});

describe("browser review flag", () => {
  it("keeps browser review on by default and turns it off with --no-browser-review", () => {
    expect(parseRunArgs(["--repo", "x", "--task", "y"]).options?.browserReview).toBeUndefined();
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--no-browser-review"]).options?.browserReview).toBe(false);
  });
});

describe("repository map flags", () => {
  it("keeps the map on by default, turns it off with --no-repo-map and sets its budget", () => {
    expect(parseRunArgs(["--repo", "x", "--task", "y"]).options?.repoMap).toBeUndefined();
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--no-repo-map"]).options?.repoMap).toBe(false);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--repo-map-tokens", "2048"]).options?.repoMapTokens).toBe(2048);
    expect(parseRunArgs(["--repo", "x", "--task", "y", "--repo-map-tokens", "-1"]).error).toMatch(/--repo-map-tokens/);
  });
});

describe("operational resume checkpoint errors", () => {
  it("prints actionable status and exits 2 without exposing corrupt JSON or starting agents", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-corrupt-resume-"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      writeFileSync(join(dir, "state.json"), '{"private":"super-secret-operator-credential",');
      engine.loadRunState.mockRejectedValueOnce(new Error('Unexpected end near super-secret-operator-credential'));
      const result = await runRunCommand(["--resume", dir, "--quiet"]);
      expect(result).toBe(2);
      const message = errors.mock.calls.flat().join("\\n");
      expect(message).toContain("Cannot resume");
      expect(message).toContain("budget ledger");
      expect(message).not.toContain("super-secret-operator-credential");
      expect(engine.runAutonomousTask).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runRunCommand exit codes", () => {
  const state = (outcome: string) => ({ runId: "r", runDir: "/tmp/runs/r", repo: "x", task: "y", outcome });
  const quiet = ["--repo", "x", "--task", "y", "--quiet"];

  it("returns 3 when the run pauses for an operator decision and 0 on success", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    engine.runAutonomousTask.mockResolvedValueOnce({ state: state("tradeoff_required"), reportPath: "/tmp/runs/r/report.md" });
    expect(await runRunCommand(quiet)).toBe(3);
    expect(log.mock.calls.flat().join("\n")).toContain("Decision required: /tmp/runs/r/tradeoff.md");
    engine.runAutonomousTask.mockResolvedValueOnce({ state: state("success"), reportPath: "/tmp/runs/r/report.md" });
    expect(await runRunCommand(quiet)).toBe(0);
    log.mockRestore();
  });

  /*
  FNXC:AutonomousRunDeliveryContract 2026-12-25-03:53:
  Delivery contract: with --push/--pr a candidate the review did not approve is delivered as an unverified draft unless --verified-only; exit 4 reports that draft (a valid outcome, not a verified implementation), 1 everything not delivered.
  */
  it("defaults to unverified draft delivery with --push/--pr, and --verified-only turns it off", () => {
    const base = ["--repo", "x", "--task", "y"];
    expect(parseRunArgs([...base, "--pr"]).options?.deliverUnverified).toBe(true);
    expect(parseRunArgs([...base, "--push"]).options?.deliverUnverified).toBe(true);
    expect(parseRunArgs([...base, "--pr", "--deliver-unverified"]).options?.deliverUnverified).toBe(true);
    expect(parseRunArgs([...base, "--pr", "--verified-only"]).options?.deliverUnverified).toBe(false);
    expect(parseRunArgs(base).options?.deliverUnverified).toBeUndefined();
  });

  it("returns 4 for a delivered unverified draft, labels it unverified, and 1 when nothing was delivered", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const status = { execution: "completed", verification: "passed", review: "incomplete", delivery: "unverified_draft_pr", outcome: "unverified_delivery", outstanding: ["criterion 7 not assessed by the reviewer (the criterion was not assessed): Maintainability"] };
      engine.runAutonomousTask.mockResolvedValueOnce({ state: { ...state("review_escalated"), deliveredAs: "unverified", pushed: true, prUrl: "https://github.com/example/repo/pull/9", status }, reportPath: "/tmp/runs/r/report.md" });
      expect(await runRunCommand(quiet)).toBe(4);
      const output = log.mock.calls.flat().join("\n");
      expect(output).toContain("Draft pull request (UNVERIFIED, not approved): https://github.com/example/repo/pull/9");
      expect(output).toContain("Delivery: unverified_delivery (execution completed; verification passed; review incomplete; delivery unverified_draft_pr)");
      expect(output).toContain("criterion 7 not assessed by the reviewer");
      engine.runAutonomousTask.mockResolvedValueOnce({ state: { ...state("failed"), status: { ...status, execution: "failed", delivery: "refused", outcome: "execution_failure" } }, reportPath: "/tmp/runs/r/report.md" });
      expect(await runRunCommand(quiet)).toBe(1);
      engine.runAutonomousTask.mockResolvedValueOnce({ state: state("review_escalated"), reportPath: "/tmp/runs/r/report.md" });
      expect(await runRunCommand(quiet)).toBe(1);
    } finally { log.mockRestore(); }
  });

  it("prints both candidate commit and pull request for successful authorized delivery", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const commit = "c".repeat(40);
      engine.runAutonomousTask.mockResolvedValueOnce({
        state: { ...state("success"), phase: "done", commit, prUrl: "https://github.com/example/repo/pull/42",
          workspace: { dir: "/tmp/runs/r/repo", branch: "fusion/repair" } },
        reportPath: "/tmp/runs/r/report.md",
      });
      expect(await runRunCommand(quiet)).toBe(0);
      const output = log.mock.calls.flat().join("\n");
      expect(output).toContain("Commit: " + commit);
      expect(output).toContain("Pull request: https://github.com/example/repo/pull/42");
      expect(output).toContain("branch fusion/repair");
      expect(output).toContain("Report: /tmp/runs/r/report.md");
    } finally { log.mockRestore(); }
  });

  it("prints the resume command only for a run that may resume", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const printed = async (fields: Record<string, unknown>) => {
      log.mockClear();
      engine.runAutonomousTask.mockResolvedValueOnce({ state: { ...state("failed"), phase: "coding", ...fields }, reportPath: "/tmp/runs/r/report.md" });
      expect(await runRunCommand(quiet)).toBe(1);
      return log.mock.calls.flat().join("\n");
    };
    expect(await printed({ outcome: "timed_out" })).toContain("fn run --resume r");
    expect(await printed({ outcome: "failed", failureRecoverable: true, failureReason: "coder model error: 500" })).toContain("fn run --resume r");
    expect(await printed({ outcome: "failed", failureRecoverable: false, failureReason: "policy refusal" })).not.toContain("--resume");
    expect(await printed({ outcome: "blocked", failureReason: "needs credentials" })).not.toContain("--resume");
    log.mockClear();
    engine.runAutonomousTask.mockResolvedValueOnce({ state: { ...state("success"), phase: "done" }, reportPath: "/tmp/runs/r/report.md" });
    await runRunCommand(quiet);
    expect(log.mock.calls.flat().join("\n")).not.toContain("--resume");
    log.mockRestore();
  });

  it("never prints the resume hint for tradeoff_required or in --json mode", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // tradeoff_required is resumable only with --decision; it gets its own "Decision required" line instead.
    engine.runAutonomousTask.mockResolvedValueOnce({ state: { ...state("tradeoff_required"), phase: "coding", pendingInterrupt: { id: "i1" } }, reportPath: "/tmp/runs/r/report.md" });
    expect(await runRunCommand(quiet)).toBe(3);
    expect(log.mock.calls.flat().join("\n")).not.toContain("--resume");
    log.mockClear();
    engine.runAutonomousTask.mockResolvedValueOnce({ state: { ...state("timed_out"), phase: "coding" }, reportPath: "/tmp/runs/r/report.md" });
    expect(await runRunCommand(["--repo", "x", "--task", "y", "--json"])).toBe(1);
    const out = log.mock.calls.flat().join("\n");
    expect(JSON.parse(out).outcome).toBe("timed_out");
    expect(out).not.toContain("Resumable");
    log.mockRestore();
  });

  it("returns 2 with the policy message when a paid run is refused for lacking a ceiling", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    engine.runAutonomousTask.mockRejectedValueOnce(new SpendingPolicyError("refusing a paid run without a spending ceiling"));
    expect(await runRunCommand(quiet)).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain("refusing a paid run without a spending ceiling");
    error.mockRestore();
  });

  it("returns 2 for an invalid or missing decision without running anything", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    engine.runAutonomousTask.mockRejectedValueOnce(new DecisionError("invalid decision for abc: \"choice\" must be one of: A, B, reject"));
    expect(await runRunCommand(quiet)).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain("must be one of");
    error.mockRestore();
  });
});

describe("synthetic complete DX journey (mocked provider/engine, no paid calls)", () => {
  it("config -> progress -> failed verification -> interruption -> discovery -> resume -> review -> delivered report", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-dx-journey-"));
    const id = "20261222-dx-journey";
    const runDir = join(dir, id);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const task = "Fix subtract without breaking addition";
    const scope = {
      task, baseCommit: "a".repeat(40), baseFiles: ["calc.py"],
      changes: { "calc.py": "M" },
      checks: [{
        criterion: "subtraction", entry: "calc.py",
        cases: [
          { argv: ["5", "2"], before: "7\n", expected: "3\n" },
          { argv: ["8", "3"], before: "11\n", expected: "5\n" },
        ],
        property: { reference: "import sys\nprint(int(sys.argv[1]) - int(sys.argv[2]))\n", args: [{ int: [-1000, 1000] }, { int: [-1000, 1000] }], count: 8 },
      }],
    };
    const initial = {
      version: 1, runId: id, runDir, repo: join(dir, "public-synthetic-repo"), task,
      phase: "coding", completedPhases: ["preparing", "planning"],
      createdAt: "2026-12-22T00:00:00Z", updatedAt: "2026-12-22T00:01:00Z",
      verifications: [{ iteration: 0, command: "python -m unittest", passed: false, exitCode: 1, durationMs: 20 }],
      reviews: [], filesChanged: ["calc.py"],
      usage: {
        planner: { inputTokens: 30, outputTokens: 10, costUsd: 0.005, modelCalls: 1, toolCalls: 0 },
        coder: { inputTokens: 70, outputTokens: 25, costUsd: 0.02, modelCalls: 2, toolCalls: 1 },
        reviewer: { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0, toolCalls: 0 },
      },
      budget: { limitUsd: 0.50, committedUsd: 0.025, pendingUsd: 0.10 },
      outcome: "timed_out", failureRecoverable: true,
      failureReason: "mocked interruption after a failing controller verification",
      models: { planner: "mock/scripted", coder: "mock/scripted", reviewer: "mock/scripted" },
    };
    let capturedFirst: Record<string, unknown> | undefined;
    let capturedResume: Record<string, unknown> | undefined;
    let saved: Record<string, unknown> = initial;
    mkdirSync(runDir);
    writeFileSync(join(dir, "scope.json"), JSON.stringify(scope));
    writeFileSync(join(dir, "run.json"), JSON.stringify({
      version: 1, repo: "./public-synthetic-repo", task, sourceScope: "./scope.json",
      model: "mock/scripted", maxRepairs: 2,
      budget: { maxCostUsd: 0.50, pricing: { inputPer1M: 0.1, outputPer1M: 0.4 } },
      runsDir: dir, push: true, pr: true,
    }));
    try {
      engine.runAutonomousTask.mockImplementationOnce(async (options: Record<string, unknown>) => {
        capturedFirst = options;
        const onEvent = options.onEvent as (event: { at: string; phase: string; type: string; message: string; role?: string }) => void;
        for (const [phase, type, message, role] of [
          ["planning", "phase", "planning", undefined],
          ["coding", "phase", "coding", undefined],
          ["verifying", "verify-failed", "python -m unittest exit 1", undefined],
          ["coding", "repair", "repair attempt 1/2", "coder"],
          ["coding", "failed", "mocked interruption", undefined],
        ] as const) onEvent({ at: "2026-12-22T00:01:00Z", phase, type, message, ...(role ? { role } : {}) });
        writeFileSync(join(runDir, "state.json"), JSON.stringify(saved));
        writeFileSync(join(runDir, "events.jsonl"), "mocked provider event receipt\n");
        return { state: saved, reportPath: join(runDir, "report.md") };
      });
      expect(await runRunCommand(["--config", join(dir, "run.json")])).toBe(1);
      expect(capturedFirst?.sourceScope).toMatchObject({ baseCommit: scope.baseCommit });
      expect(capturedFirst?.budget).toMatchObject({ maxCostUsd: 0.50 });
      expect(String(log.mock.calls.flat().join("\n"))).toContain("repair attempt 1/2");
      log.mockClear();
      expect(runDiscoveryCommand(["status", id, "--runs-dir", dir])).toBe(0);
      expect(String(log.mock.lastCall?.[0])).toContain("remaining run cap: $0.3750");

      engine.loadRunState.mockResolvedValueOnce(saved);
      engine.runAutonomousTask.mockImplementationOnce(async (options: Record<string, unknown>) => {
        capturedResume = options;
        const onEvent = options.onEvent as (event: { at: string; phase: string; type: string; message: string; role?: string }) => void;
        onEvent({ at: "2026-12-22T00:03:00Z", phase: "verifying", type: "verify-passed", message: "python -m unittest exit 0" });
        onEvent({ at: "2026-12-22T00:03:00Z", phase: "reviewing", type: "review", role: "reviewer", message: "round 1: approve" });
        onEvent({ at: "2026-12-22T00:03:00Z", phase: "delivering", type: "phase", message: "delivering" });
        saved = {
          ...initial, updatedAt: "2026-12-22T00:03:00Z", phase: "done", outcome: "success",
          verifications: [...initial.verifications, { iteration: 1, command: "python -m unittest", passed: true, exitCode: 0, durationMs: 15 }],
          reviews: [{ verdict: "approve" }],
          commit: "b".repeat(40), pushed: true,
          prUrl: "https://github.com/example/synthetic/pull/1",
          workspace: { branch: "fusion/mock-reviewed" },
          failureReason: undefined,
        };
        writeFileSync(join(runDir, "state.json"), JSON.stringify(saved));
        writeFileSync(join(runDir, "report.md"), "MOCK REVIEW/DELIVERY ONLY; NO ACTUAL PUSH\n");
        return { state: saved, reportPath: join(runDir, "report.md") };
      });
      expect(await runRunCommand(["--resume", id, "--runs-dir", dir, "--source-scope", join(dir, "scope.json"),
        "--max-cost-usd", "0.5", "--price-input", "0.1", "--price-output", "0.4"])).toBe(0);
      expect(capturedResume).toMatchObject({ runId: id, runsRoot: dir, sourceScope: scope, budget: { maxCostUsd: 0.50 } });
      expect(String(log.mock.calls.flat().join("\n"))).toContain("Pull request: https://github.com/example/synthetic/pull/1");
      log.mockClear();
      expect(runDiscoveryCommand(["status", id, "--runs-dir", dir])).toBe(0);
      expect(String(log.mock.lastCall?.[0])).toContain("success");
      expect(engine.runAutonomousTask).toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("resumeHint", () => {
  const offline = { planner: "mock/scripted", coder: "mock/scripted", reviewer: "mock/scripted" };
  const paid = { planner: "openai/gpt-6-luna", coder: "openai/gpt-6-luna", reviewer: "openai/gpt-6-luna" };
  /*
  FNXC:AutonomousRunRecovery 2026-12-22-06:15:
  b4af39325 made the operator source scope mandatory on resume (the engine's assertScope re-checks task and base on every run), so every resumable hint names `--source-scope <path>` right after the run id.
  These cases previously expected the pre-scope hint and failed on every clean install (RC3 validation, DealSpec#23); they now pin the scope placeholder and keep the quoting, runs-dir and spending checks.
  `<path>` is an operator placeholder like `<usd>`: tests substitute a real scope file before parsing or shell evaluation.
  */
  const SCOPE = "--source-scope <path>";
  const run = (fields: Record<string, unknown>) => ({ runId: "r", runDir: join(defaultRunsRoot(), "r"), repo: "x", task: "y", phase: "coding", outcome: "timed_out", models: offline, ...fields }) as never;

  it("prints only the run id for an offline run under the default runs root", () => {
    expect(resumeHint(run({ outcome: "failed", failureRecoverable: true, failureReason: "coder model error: 500" }))).toEqual([expect.stringMatching(/^Resumable \(.+\): fn run --resume r --source-scope <path>$/)]);
  });

  it("names a non-default runs directory so the command finds the run", () => {
    const [line] = resumeHint(run({ runDir: "/srv/fusion runs/r" }))!;
    expect(line).toMatch(/fn run --resume r --source-scope <path> --runs-dir '\/srv\/fusion runs'$/);
  });

  it("quotes shell metacharacters in the run id and runs directory so a pasted command runs nothing", () => {
    const dir = "/srv/a'b $HOME `id`";
    const [line] = resumeHint(run({ runId: "r'$x`id`", runDir: join(dir, "r'$x`id`") }), "/srv/default")!;
    const command = line.replace(/^Resumable \(.+\): /, "");
    expect(command).toContain(SCOPE);
    const scopePath = "/srv/scope.json";
    // Each argument is single-quoted with embedded quotes escaped; bash -c prints exactly the original strings.
    const echoed = execFileSync("bash", ["-c", `set -- ${command.replace(/^fn run /, "").replace("<path>", scopePath)}; printf '%s\\0' "$@"`], { encoding: "utf8" }).split("\0").slice(0, -1);
    expect(echoed).toEqual(["--resume", "r'$x`id`", "--source-scope", scopePath, "--runs-dir", dir]);
    // A lone `$` or `'` (no space to force quoting) must still be quoted.
    for (const [id, root] of [["r$HOME", "/srv/it's"], ["it's", "/srv/$HOME"]]) {
      const [only] = resumeHint(run({ runId: id, runDir: join(root, id) }), "/srv/default")!;
      const args = execFileSync("bash", ["-c", `set -- ${only.replace(/^Resumable \(.+\): fn run /, "").replace("<path>", scopePath)}; printf '%s\\0' "$@"`], { encoding: "utf8" }).split("\0").slice(0, -1);
      expect(args).toEqual(["--resume", id, "--source-scope", scopePath, "--runs-dir", root]);
    }
  });

  it("compares runs directories by resolved path, not raw text", () => {
    expect(resumeHint(run({ runDir: "/srv/runs/r" }), "/srv/runs/")![0]).toMatch(/fn run --resume r --source-scope <path>$/);
  });

  it("treats a malformed recorded model as paid", () => {
    expect(resumeHint(run({ outcome: "failed", failureRecoverable: true, models: { ...offline, coder: "mock" } }))![0]).toContain("--max-cost-usd");
  });

  it("asks for the ceiling and prices again for a paid run, and the filled-in command passes argument validation", () => {
    const lines = resumeHint(run({ outcome: "failed", failureRecoverable: true, models: paid }))!;
    expect(lines[0]).toContain("--max-cost-usd <usd> --price-input <usd-per-1M> --price-output <usd-per-1M>");
    expect(lines[1]).toMatch(/never inherits spending authorization/);
    expect(lines[0]).toContain(SCOPE);
    const dir = mkdtempSync(join(tmpdir(), "fn-run-resume-"));
    try {
      const scopePath = join(dir, "scope.json");
      const scope = { task: "y", baseCommit: "a".repeat(40), baseFiles: ["a.txt"], changes: { "a.txt": "M" } };
      writeFileSync(scopePath, JSON.stringify(scope));
      const filled = lines[0].replace(/^Resumable \(.+\): fn run /, "").replace("<path>", scopePath).replace("<usd>", "0.10").replace(/<usd-per-1M>/g, "1").split(" ");
      const parsed = parseRunArgs(filled);
      expect(parsed.error).toBeUndefined();
      expect(parsed.resume).toBe("r");
      expect(parsed.options?.sourceScope).toEqual(scope);
      expect(parsed.options?.budget?.maxCostUsd).toBe(0.1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("treats a run with an unrecorded or default role model as paid", () => {
    expect(resumeHint(run({ outcome: "failed", failureRecoverable: true, models: { ...offline, reviewer: "default" } }))![0]).toContain("--max-cost-usd");
    expect(resumeHint(run({ outcome: "failed", failureRecoverable: true, models: undefined }))![0]).toContain("--max-cost-usd");
  });

  it("notes that a timed-out run's time limit is not carried over", () => {
    expect(resumeHint(run({ outcome: "timed_out" }))!.join("\n")).toContain("--max-duration-minutes");
    expect(resumeHint(run({ outcome: "failed", failureRecoverable: true }))!.join("\n")).not.toContain("--max-duration-minutes");
  });

  it("gives no hint for success, tradeoff_required or a run the engine would refuse", () => {
    expect(resumeHint(run({ outcome: "success", phase: "done" }))).toBeUndefined();
    expect(resumeHint(run({ outcome: "tradeoff_required", pendingInterrupt: { id: "i1" } }))).toBeUndefined();
    expect(resumeHint(run({ outcome: "blocked" }))).toBeUndefined();
    expect(resumeHint(run({ outcome: "failed", failureRecoverable: false }))).toBeUndefined();
  });
});

describe("fn run --record-exchanges", () => {
  it("passes an absolute recording path to the engine on fresh runs and on --resume, and records nothing by default", () => {
    const fresh = parseRunArgs(["--repo", "/r", "--task", "t", "--record-exchanges", "out/exchanges.json"]);
    expect(fresh.error).toBeUndefined();
    expect(fresh.options?.recordExchanges).toBe(resolve("out/exchanges.json"));
    const resumed = parseRunArgs(["--resume", "run-1", "--record-exchanges", "/x/exchanges.json"]);
    expect(resumed.resume).toBe("run-1");
    expect(resumed.options?.recordExchanges).toBe("/x/exchanges.json");
    expect(parseRunArgs(["--repo", "/r", "--task", "t"]).options?.recordExchanges).toBeUndefined();
    expect(parseRunArgs(["--repo", "/r", "--task", "t", "--record-exchanges"]).error).toBeDefined();
  });
});
