/**
 * FNXC:AutonomousRunProviderFailures 2026-12-21-05:56:
 * Provider failures are classified, and a policy refusal ends the run as a terminal failure that `--resume` refuses (no retry, rephrasing or provider switch).
 * Messages are the ones observed in the DealSpec pilot plus common provider wordings.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createRoleAgent, emptyUsage, type RoleAgent } from "../agents.js";
import { BUDGET_REFUSAL } from "../budget.js";
import { resumeDisposition, runAutonomousTask, type RunState } from "../pipeline.js";
import { classifyProviderError, classifyProviderFailure, providerFailureNeedsCorrection, REFUSAL_LATCH, type ProviderFailureClassification } from "../provider-errors.js";
import { renderReport } from "../report.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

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

/**
 * FNXC:AutonomousRunProviderFailures 2026-12-21-07:54:
 * Structured evidence first: the provider's raw stop reason, then the error body code/type and HTTP status in Pi's `<status>: <JSON body>` rendering, then wording.
 * Policy evidence from any source wins over status codes and retry wording.
 */
describe("classifyProviderFailure", () => {
  const pi = (status: number, body: object) => `${status}: ${JSON.stringify(body)}`;
  it.each<[string, Parameters<typeof classifyProviderFailure>[0], ProviderFailureClassification]>([
    ["OpenAI content_filter stop", { stopReason: "error", rawStopReason: "content_filter", errorMessage: "Provider finish_reason: content_filter" }, { failureClass: "policy_refusal", basis: "stop_reason", detail: "content_filter" }],
    ["OpenAI Responses incomplete content_filter", { stopReason: "error", rawStopReason: "incomplete.content_filter", errorMessage: "Response incomplete: content_filter" }, { failureClass: "policy_refusal", basis: "stop_reason", detail: "incomplete.content_filter" }],
    ["Anthropic refusal stop with a custom explanation", { stopReason: "error", rawStopReason: "refusal", errorMessage: "I can't assist with that." }, { failureClass: "policy_refusal", basis: "stop_reason", detail: "refusal" }],
    ["Gemini SAFETY stop", { stopReason: "error", rawStopReason: "SAFETY", errorMessage: "Provider stopped with: SAFETY" }, { failureClass: "policy_refusal", basis: "stop_reason", detail: "SAFETY" }],
    ["Bedrock guardrail stop", { stopReason: "error", rawStopReason: "guardrail_intervened", errorMessage: "Provider stopped with: guardrail_intervened" }, { failureClass: "policy_refusal", basis: "stop_reason", detail: "guardrail_intervened" }],
    ["Gemini malformed function call", { stopReason: "error", rawStopReason: "MALFORMED_FUNCTION_CALL", errorMessage: "Provider stopped with: MALFORMED_FUNCTION_CALL" }, { failureClass: "malformed_response", basis: "stop_reason", detail: "MALFORMED_FUNCTION_CALL" }],
    ["policy code inside a 503 with retry wording", { errorMessage: pi(503, { message: "please retry your request", code: "content_policy_violation" }) }, { failureClass: "policy_refusal", basis: "error_code", detail: "content_policy_violation" }],
    ["policy wording beats a rate-limit code", { errorMessage: pi(429, { message: "flagged as potentially violating our usage policy", code: "rate_limit_exceeded" }) }, { failureClass: "policy_refusal", basis: "message_text" }],
    ["rate-limit code", { errorMessage: pi(429, { message: "slow down", code: "rate_limit_exceeded" }) }, { failureClass: "rate_limit", basis: "error_code", detail: "rate_limit_exceeded" }],
    // Generic policy wording is not refusal evidence when structured evidence says the failure is transient: a refusal latch here would suppress a legitimate retry.
    ["a rate-limit code beats a passing mention of a usage policy", { errorMessage: pi(429, { message: "Rate limit reached on tokens per min. Please see our usage policy for limits", code: "rate_limit_exceeded" }) }, { failureClass: "rate_limit", basis: "error_code", detail: "rate_limit_exceeded" }],
    ["a non-policy error code beats generic policy wording on a non-retryable status", { errorMessage: pi(400, { message: "Prompt exceeds the context length allowed by our usage policy", code: "context_length_exceeded" }) }, { failureClass: "context_exhaustion", basis: "error_code", detail: "context_length_exceeded" }],
    ["a 5xx outage of a policy service is transient", { errorMessage: "500 Internal server error (content policy service unavailable)" }, { failureClass: "network", basis: "http_status", detail: "500" }],
    ["a gateway timeout in a safety system is transient", { errorMessage: "502 Bad Gateway: upstream safety system timed out" }, { failureClass: "network", basis: "http_status", detail: "502" }],
    // Pi 1.1.0 formatProviderError also renders "<prefix> (<status>): <body>" (OpenAI Responses, Azure, classifiers) and passes SDK messages that carry the body unchanged (@google/genai: "got status: 503 ..." or the raw JSON with a numeric code).
    ["a prefixed OpenAI Responses 503 in a safety system is transient", { errorMessage: 'OpenAI API error (503): {"message":"Upstream safety system unavailable, please retry"}' }, { failureClass: "network", basis: "http_status", detail: "503" }],
    ["a prefixed Azure 500 from content management policy is transient", { errorMessage: 'Azure OpenAI API error (500): {"message":"content management policy evaluation failed"}' }, { failureClass: "network", basis: "http_status", detail: "500" }],
    ["a Google 'got status' 503 of a content policy service is transient", { errorMessage: 'got status: 503 Service Unavailable. {"error":{"code":503,"message":"The content policy service is temporarily unavailable","status":"UNAVAILABLE"}}' }, { failureClass: "network", basis: "error_code", detail: "unavailable" }],
    ["a Google 'got status' 503 without a JSON body is transient", { errorMessage: "got status: 503 Service Unavailable. The safety system is overloaded" }, { failureClass: "network", basis: "http_status", detail: "503" }],
    ["a Google raw-JSON 503 without a status name is transient by its numeric code", { errorMessage: '{"error":{"code":503,"message":"The content policy service is temporarily overloaded"}}' }, { failureClass: "network", basis: "http_status", detail: "503" }],
    ["a Google raw-JSON 429 mentioning usage policies is a rate limit", { errorMessage: '{"error":{"code":429,"message":"Quota exceeded; see usage policies","status":"RESOURCE_EXHAUSTED"}}' }, { failureClass: "rate_limit", basis: "error_code", detail: "resource_exhausted" }],
    ["a transport failure mentioning a safety system is not a refusal", { errorMessage: "fetch failed: ECONNRESET while contacting safety system" }, { failureClass: "network", basis: "message_text" }],
    ["a prefixed 400 with generic policy wording is still a refusal", { errorMessage: 'OpenAI API error (400): {"message":"This request violates our usage policies."}' }, { failureClass: "policy_refusal", basis: "message_text" }],
    ["generic policy wording on a non-retryable status is still a refusal", { errorMessage: pi(400, { message: "Your request was rejected as a result of our safety system." }) }, { failureClass: "policy_refusal", basis: "message_text" }],
    ["generic policy wording without a status is still a refusal", { stopReason: "error", errorMessage: "Request blocked by the content management policy" }, { failureClass: "policy_refusal", basis: "message_text" }],
    ["Anthropic nested overloaded type", { errorMessage: pi(529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }) }, { failureClass: "network", basis: "error_code", detail: "overloaded_error" }],
    ["bare 429", { errorMessage: pi(429, { message: "x" }) }, { failureClass: "rate_limit", basis: "http_status", detail: "429" }],
    ["bare 401", { errorMessage: pi(401, { message: "x" }) }, { failureClass: "auth", basis: "http_status", detail: "401" }],
    ["bare 403 is not assumed to be auth", { errorMessage: pi(403, { message: "x" }) }, { failureClass: "unknown", basis: "none" }],
    ["403 with an auth code", { errorMessage: pi(403, { message: "x", type: "permission_error" }) }, { failureClass: "auth", basis: "error_code", detail: "permission_error" }],
    ["OpenRouter moderation 403", { errorMessage: pi(403, { code: 403, message: "m requires moderation on OpenRouter. Your input was flagged for \"harassment\"" }) }, { failureClass: "policy_refusal", basis: "message_text" }],
    ["error code survives appended upstream text", { errorMessage: `${pi(503, { message: "x", code: "content_policy_violation" })}\n{"upstream": "raw" }` }, { failureClass: "policy_refusal", basis: "error_code", detail: "content_policy_violation" }],
    ["error code survives a truncation marker", { errorMessage: `${pi(429, { message: "an unbalanced } brace in a string", code: "rate_limit_exceeded" })}... [truncated 812 chars]` }, { failureClass: "rate_limit", basis: "error_code", detail: "rate_limit_exceeded" }],
    ["bare 503", { errorMessage: pi(503, { message: "x" }) }, { failureClass: "network", basis: "http_status", detail: "503" }],
    ["request timeout status", { errorMessage: "408 Request Timeout" }, { failureClass: "network", basis: "http_status", detail: "408" }],
    ["truncated stream", { stopReason: "error", errorMessage: "Stream ended without finish_reason" }, { failureClass: "network", basis: "message_text" }],
    ["malformed SSE", { stopReason: "error", errorMessage: "Error reading response: malformed server-sent event JSON." }, { failureClass: "malformed_response", basis: "message_text" }],
    ["unparseable body", { errorMessage: "Unexpected token < in JSON at position 0" }, { failureClass: "malformed_response", basis: "message_text" }],
    ["the guard's own latch", { stopReason: "error", errorMessage: REFUSAL_LATCH }, { failureClass: "policy_refusal", basis: "runtime_guard" }],
    ["unrecognized refusal-like wording stays unknown", { errorMessage: pi(400, { message: "I'm sorry, but I can't help with that." }) }, { failureClass: "unknown", basis: "none" }],
    ["unknown 400 code", { errorMessage: pi(400, { message: "Unsupported parameter", code: "unsupported_parameter" }) }, { failureClass: "unknown", basis: "none" }],
    ["benign stop reason does not mask the message", { stopReason: "error", rawStopReason: "RECITATION", errorMessage: "Provider stopped with: RECITATION" }, { failureClass: "unknown", basis: "none" }],
  ])("%s", (_label, evidence, expected) => {
    expect(classifyProviderFailure(evidence)).toEqual(expected);
  });
});

describe("permanent provider failure recovery", () => {
  it("requires credential correction after 401/invalid API keys, including legacy state", () => {
    expect(providerFailureNeedsCorrection("auth", "401")).toBe(true);
    expect(resumeDisposition({ phase: "coding", outcome: "failed", failureRecoverable: true, failureClass: "auth", failureReason: "coder model error: 401 invalid_api_key" })).toMatchObject({ resumable: false });
    expect(resumeDisposition({ phase: "coding", outcome: "failed", failureRecoverable: true, failureReason: "coder model error: No API key found for openai" })).toMatchObject({ resumable: false });
  });

  it("treats insufficient_quota as permanent but ordinary 429 rate limits as retryable", () => {
    expect(providerFailureNeedsCorrection("rate_limit", "insufficient_quota")).toBe(true);
    expect(providerFailureNeedsCorrection("rate_limit", "rate_limit_exceeded", "429 slow down")).toBe(false);
    expect(resumeDisposition({ phase: "coding", outcome: "failed", failureRecoverable: true, failureClass: "rate_limit", failureEvidence: { basis: "error_code", detail: "insufficient_quota" }, failureReason: "coder model error: 429" })).toMatchObject({ resumable: false });
    expect(resumeDisposition({ phase: "coding", outcome: "failed", failureRecoverable: true, failureClass: "rate_limit", failureEvidence: { basis: "http_status", detail: "429" }, failureReason: "coder model error: 429 too many requests" })).toMatchObject({ resumable: true });
    expect(resumeDisposition({ phase: "coding", outcome: "failed", failureRecoverable: true, failureClass: "network", failureReason: "coder model error: 503" })).toMatchObject({ resumable: true });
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

/** Runs a real pipeline whose planner fails with `error`; counts planner prompts so a retry would show. */
/*
FNXC:AutonomousRunProviderFailures 2026-12-23-22:59:
Refusal-after-deadline cases must place the deadline inside the planner turn. A 1000 ms run budget slept past in real time also had to cover repository preparation; once checkpoints took a candidate snapshot, preparation alone exceeded it and the run correctly timed out before the planner was asked (runs 51442223775, 51444156815), so the case no longer tested the race it names.
`pastDeadline` moves the controller clock beyond a generous deadline while the turn is in flight, independent of host speed, and the cases assert that the planner was prompted.
*/
async function runWithPlannerError(error: string, extra: { maxDurationMs?: number; pastDeadline?: boolean; deadlineBeforeTurn?: boolean; failure?: ProviderFailureClassification; guard?: { retriesSuppressed: number; requestsBlocked: number }; stopReason?: string } = {}) {
  let plannerPrompts = 0;
  const events: string[] = [];
  const fx = valueFixture({ bare: false });
  const result = await runAutonomousTask({
    repo: fx.remote,
    task: VALUE_TASK,
    sourceScope: fx.scope,
    runsRoot: mkdtempSync(join(tmpdir(), "fusion-provider-errors-runs-")),
    isolatePython: false,
    repoMap: false,
    browserReview: false,
    differential: false,
    ...(extra.maxDurationMs ? { maxDurationMs: extra.maxDurationMs } : {}),
    agentFactory: async (options) => {
      if (options.role !== "planner") return createRoleAgent(options);
      if (extra.deadlineBeforeTurn) {
        // Preparation finished but used the whole budget: the clock passes the deadline before the planner's first request.
        const realNow = Date.now.bind(Date);
        const shift = (extra.maxDurationMs ?? 0) + 1;
        vi.spyOn(Date, "now").mockImplementation(() => realNow() + shift);
      }
      const agent: RoleAgent = {
        role: "planner",
        prompt: async () => {
          plannerPrompts++;
          if (extra.pastDeadline) {
            const realNow = Date.now.bind(Date);
            const shift = (extra.maxDurationMs ?? 0) + 1;
            vi.spyOn(Date, "now").mockImplementation(() => realNow() + shift);
          }
          return { text: "", stopReason: extra.stopReason ?? "error", toolCalls: 0, continuations: 0, error, ...(extra.failure ? { failure: extra.failure } : {}) };
        },
        ...(extra.guard ? { refusalGuard: () => extra.guard } : {}),
        usage: () => emptyUsage(),
        dispose: async () => {},
      } as unknown as RoleAgent;
      return agent;
    },
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  }).finally(() => vi.restoreAllMocks());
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
    const { state, plannerPrompts } = await runWithPlannerError(OPENAI_POLICY, { maxDurationMs: 10 * 60_000, pastDeadline: true });
    expect(plannerPrompts).toBe(1);
    expect(state.outcome).toBe("failed");
    expect(state.failureClass).toBe("policy_refusal");
    expect(resumeDisposition(state).resumable).toBe(false);
  });

  // FNXC:AutonomousRunProviderErrors 2026-12-23-10:55: b9f66f1e made credential failures need an explicit operator correction (providerFailureNeedsCorrection); resending with unchanged authorization is never automatic.
  it("ends a missing credential as an auth failure that needs operator correction", async () => {
    const { state } = await runWithPlannerError(NO_KEY);
    expect(state.outcome).toBe("failed");
    expect(state.failureClass).toBe("auth");
    expect(state.failureRecoverable).toBe(false);
    expect(resumeDisposition(state)).toMatchObject({ resumable: false, reason: expect.stringContaining("explicit operator correction") });
  });

  it("ends the run on a refusal identified only by structured evidence, and reports that evidence", async () => {
    const { state, plannerPrompts } = await runWithPlannerError("Provider finish_reason: content_filter_v2", { failure: { failureClass: "policy_refusal", basis: "stop_reason", detail: "content_filter" }, guard: { retriesSuppressed: 1, requestsBlocked: 0 } });
    expect(plannerPrompts).toBe(1);
    expect(state).toMatchObject({ outcome: "failed", failureClass: "policy_refusal", failureRecoverable: false, failureEvidence: { basis: "stop_reason", detail: "content_filter", retriesSuppressed: 1 } });
    expect(resumeDisposition(state).resumable).toBe(false);
    expect(renderReport(state)).toContain("evidence: stop reason `content_filter`; runtime retries suppressed: 1");
  });

  it("keeps a latched refusal terminal when the turn itself ended by deadline after the run deadline", async () => {
    const { state, plannerPrompts } = await runWithPlannerError("provider policy refusal observed during this turn (turn ended with: turn deadline (1s) exceeded)", { stopReason: "aborted", maxDurationMs: 10 * 60_000, pastDeadline: true, failure: { failureClass: "policy_refusal", basis: "error_code", detail: "content_policy_violation" } });
    expect(plannerPrompts).toBe(1);
    expect(state).toMatchObject({ outcome: "failed", failureClass: "policy_refusal", failureRecoverable: false });
    expect(resumeDisposition(state).resumable).toBe(false);
  });

  /*
  FNXC:AutonomousRunProviderFailures 2026-12-24-20:25:
  Round 6 deadline investigation: the review branch's "refusal after the run deadline" failures (run 51571432345: timed_out instead of failed/policy_refusal) came from the pre-1bd19138 test, which slept 1100 ms against a real 1000 ms run budget. On hosted runners preparation alone takes about 1.2-2.5 s (successor-3 51562482762, successor-4 51576830595), so the deadline passed before the planner was asked and the refusal under test never happened.
  This case pins that boundary deterministically: a deadline that passes after preparation but before the first request ends the run as a resumable timeout with no request sent and no turn recorded. It is the only route to timed_out without a refusal class, so that signature never means a refusal was mislabelled.
  */
  it("ends the run as a resumable timeout without sending a request when the deadline passes before the planner's first turn", async () => {
    const { state, plannerPrompts } = await runWithPlannerError(OPENAI_POLICY, { maxDurationMs: 10 * 60_000, deadlineBeforeTurn: true });
    expect(plannerPrompts).toBe(0);
    expect(state.outcome).toBe("timed_out");
    expect(state.failureClass).toBeUndefined();
    expect((state.turns ?? []).filter((t) => t.role === "planner")).toHaveLength(0);
    expect(resumeDisposition(state).resumable).toBe(true);
  });

  // Control for the two cases above: the same in-turn deadline passage without a refusal is a resumable timeout, so those cases exercise the refusal precedence rather than an unconditional "failed".
  it("ends a transient provider error that arrives after the run deadline as a resumable timeout", async () => {
    const { state, plannerPrompts } = await runWithPlannerError("503 Service Unavailable: upstream overloaded", { maxDurationMs: 10 * 60_000, pastDeadline: true });
    expect(plannerPrompts).toBe(1);
    expect(state.outcome).toBe("timed_out");
    expect(resumeDisposition(state).resumable).toBe(true);
  });

  it("records the structured class and evidence of a recoverable failure", async () => {
    const { state } = await runWithPlannerError("upstream said: slow down, we are being nice about it", { failure: { failureClass: "rate_limit", basis: "http_status", detail: "429" } });
    expect(state).toMatchObject({ failureClass: "rate_limit", failureRecoverable: true, failureEvidence: { basis: "http_status", detail: "429" } });
  });

  it("keeps a transient provider error resumable and classified as network", async () => {
    const { state } = await runWithPlannerError("503 Service Unavailable: upstream overloaded");
    expect(state.failureClass).toBe("network");
    expect(state.failureRecoverable).toBe(true);
  });
});
