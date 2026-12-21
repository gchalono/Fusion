/**
 * FNXC:AutonomousRunProviderFailures 2026-12-21-05:56:
 * Provider failures are classified, and a policy refusal ends the run as a terminal failure that `--resume` refuses (no retry, rephrasing or provider switch).
 * Messages are the ones observed in the DealSpec pilot plus common provider wordings.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRoleAgent, emptyUsage, type RoleAgent } from "../agents.js";
import { BUDGET_REFUSAL } from "../budget.js";
import { resumeDisposition, runAutonomousTask, type RunState } from "../pipeline.js";
import { classifyProviderError } from "../provider-errors.js";
import { renderReport } from "../report.js";

// DealSpec DS-00 attempt ac01 (planner call 6).
const OPENAI_POLICY = "Invalid prompt: your prompt was flagged as potentially violating our usage policy. Please try again with a different prompt: https://platform.openai.com/docs/guides/reasoning#advice-on-prompting";
// DealSpec DS-00 attempt bb29.
const NO_KEY = "No API key found for openai.\n\nUse /login to log into a provider via OAuth or API key.";

describe("classifyProviderError", () => {
  it.each([
    [OPENAI_POLICY, "policy_refusal"],
    ["400 {\"error\":{\"code\":\"invalid_prompt\",\"message\":\"Invalid prompt: flagged for safety\"}}", "policy_refusal"],
    // A bare invalid_prompt code without policy wording must not become a terminal refusal.
    ["400 {\"error\":{\"code\":\"invalid_prompt\",\"message\":\"Invalid prompt: messages must not be empty\"}}", "unknown"],
    // Anthropic, as Pi renders it.
    ["400 Output blocked by content filtering policy", "policy_refusal"],
    ["The model refused to complete the request", "policy_refusal"],
    ["Provider stopped with: sensitive", "policy_refusal"],
    // Gemini, as Pi renders it.
    ["Provider stopped with: SAFETY", "policy_refusal"],
    ["Provider stopped with: PROHIBITED_CONTENT", "policy_refusal"],
    ["Provider stopped with: SPII", "policy_refusal"],
    ["Provider stopped with: RECITATION", "unknown"],
    ["The response was filtered due to the prompt triggering Azure OpenAI's content management policy (content_filter)", "policy_refusal"],
    // A refusal must win over transport words that happen to appear in the same message.
    ["503 upstream: your prompt was flagged as potentially violating our usage policy", "policy_refusal"],
    [NO_KEY, "auth"],
    ["401 Incorrect API key provided: sk-****", "auth"],
    ["invalid_api_key", "auth"],
    ["400 This model's maximum context length is 272000 tokens", "context_exhaustion"],
    ["context_length_exceeded", "context_exhaustion"],
    ["429 Rate limit reached for requests", "rate_limit"],
    ["429 You exceeded your current quota (insufficient_quota)", "rate_limit"],
    ["503 Service Unavailable: upstream overloaded", "network"],
    ["fetch failed", "network"],
    ["read ECONNRESET", "network"],
    [`${BUDGET_REFUSAL}: run cap reached`, "budget"],
    ["something odd happened", "unknown"],
    ["", "unknown"],
  ])("%s -> %s", (message, expected) => {
    expect(classifyProviderError(message)).toBe(expected);
  });
});

describe("resuming a refused run", () => {
  it("refuses to resume a policy refusal and names the remedy", () => {
    const d = resumeDisposition({ phase: "planning", outcome: "failed", failureRecoverable: false, failureClass: "policy_refusal", failureReason: `planner provider refusal: ${OPENAI_POLICY}` });
    expect(d.resumable).toBe(false);
    expect(d.reason).toMatch(/refused the request on policy grounds/);
    expect(d.reason).toMatch(/new run/);
  });

  it("refuses a refusal stored by a state file written before classification existed", () => {
    // DealSpec DS-00 attempt ac01 as it is on disk: recoverable, no failureClass.
    const legacy = { phase: "planning" as const, outcome: "failed" as const, failureRecoverable: true, failureReason: `planner model error: ${OPENAI_POLICY}` };
    expect(resumeDisposition(legacy).resumable).toBe(false);
    expect(resumeDisposition({ ...legacy, failureReason: "planner model error: 503 Service Unavailable" }).resumable).toBe(true);
  });

  it("still resumes a recoverable classified failure", () => {
    expect(resumeDisposition({ phase: "coding", outcome: "failed", failureRecoverable: true, failureClass: "network", failureReason: "coder model error: 503" }).resumable).toBe(true);
  });
});

function scratchRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "fusion-provider-errors-repo-"));
  const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  run("init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "# scratch\n");
  run("add", "-A");
  run("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  return dir;
}

/** Runs a real pipeline whose planner fails with `error`; counts planner prompts so a retry would show. */
async function runWithPlannerError(error: string, extra: { maxDurationMs?: number; delayMs?: number } = {}) {
  let plannerPrompts = 0;
  const events: string[] = [];
  const result = await runAutonomousTask({
    repo: scratchRepo(),
    task: "Add a CHANGELOG.md file.",
    runsRoot: mkdtempSync(join(tmpdir(), "fusion-provider-errors-runs-")),
    isolatePython: false,
    repoMap: false,
    browserReview: false,
    differential: false,
    ...(extra.maxDurationMs ? { maxDurationMs: extra.maxDurationMs } : {}),
    agentFactory: async (options) => {
      if (options.role !== "planner") return createRoleAgent(options);
      const agent: RoleAgent = {
        role: "planner",
        prompt: async () => {
          plannerPrompts++;
          if (extra.delayMs) await new Promise((r) => setTimeout(r, extra.delayMs));
          return { text: "", stopReason: "error", toolCalls: 0, continuations: 0, error };
        },
        usage: () => emptyUsage(),
        dispose: async () => {},
      } as unknown as RoleAgent;
      return agent;
    },
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  return { state: result.state as RunState, plannerPrompts, events };
}

describe("a provider failure during a run", () => {
  it("ends a policy refusal as a terminal, classified failure without retrying the request", async () => {
    const { state, plannerPrompts, events } = await runWithPlannerError(OPENAI_POLICY);
    expect(plannerPrompts).toBe(1);
    expect(state.outcome).toBe("failed");
    expect(state.failureClass).toBe("policy_refusal");
    expect(state.failureRecoverable).toBe(false);
    expect(state.failureReason).toContain("flagged as potentially violating");
    expect(resumeDisposition(state).resumable).toBe(false);
    expect(events.some((e) => e.startsWith("provider-refusal:"))).toBe(true);
    expect(renderReport(state)).toContain("policy_refusal");
  });

  it("keeps a refusal that arrives after the run deadline terminal instead of a resumable timeout", async () => {
    const { state } = await runWithPlannerError(OPENAI_POLICY, { maxDurationMs: 1000, delayMs: 1100 });
    expect(state.outcome).toBe("failed");
    expect(state.failureClass).toBe("policy_refusal");
    expect(resumeDisposition(state).resumable).toBe(false);
  });

  it("keeps a missing credential resumable but classified as auth", async () => {
    const { state } = await runWithPlannerError(NO_KEY);
    expect(state.outcome).toBe("failed");
    expect(state.failureClass).toBe("auth");
    expect(state.failureRecoverable).toBe(true);
    expect(resumeDisposition(state).resumable).toBe(true);
  });

  it("keeps a transient provider error resumable and classified as network", async () => {
    const { state } = await runWithPlannerError("503 Service Unavailable: upstream overloaded");
    expect(state.failureClass).toBe("network");
    expect(state.failureRecoverable).toBe(true);
  });
});
