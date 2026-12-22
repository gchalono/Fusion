import { BUDGET_REFUSAL } from "./budget.js";

/**
 * FNXC:AutonomousRunProviderFailures 2026-12-21-05:56:
 * Requirement (research-informed improvements memo §9): provider policy refusals must be distinguished from network, rate-limit, authentication, context-exhaustion and budget failures, and must terminate the run or go to operator review.
 * Fusion never retries, rephrases, obfuscates or reroutes a refused request to another provider.
 * Observed failure: DealSpec DS-00 attempt ac01 recorded "Invalid prompt: … flagged as potentially violating our usage policy" as a recoverable model error, so `--resume` would have re-sent the refused request; attempt bb29's missing API key was indistinguishable from a transient error.
 * Covered refusal wordings: OpenAI usage-policy flags and `content_filter`, Azure content management policy, Anthropic "content filtering policy" errors and `refusal`/`sensitive` stops, Gemini SAFETY/PROHIBITED_CONTENT/BLOCKLIST/SPII stops (as Pi renders them). A bare `invalid_prompt` code without policy wording is not treated as a refusal, so an unrelated 400 never becomes terminal.
 *
 * FNXC:AutonomousRunProviderFailures 2026-12-21-07:54:
 * Requirement (PR14): distinguish policy refusals, transient provider failures, rate limits, malformed responses and unknown failures using structured evidence wherever available.
 * Evidence order: the provider's raw stop reason (Pi keeps it as `rawStopReason`), then the error body's `code`/`type` and the HTTP status (Pi renders HTTP failures as `<status>: <JSON body>`), then message wording.
 * Policy evidence from any source wins over every other signal, so a refusal delivered with a 5xx status or retry wording is still terminal.
 * `network` is the transient class (connection failures, timeouts, 408, 5xx, overloaded); `malformed_response` covers unparseable or structurally invalid provider output.
 * Unrecognized refusal wording stays `unknown` (recoverable, reported for operator review) rather than being guessed terminal.
 */
export type ProviderFailureClass = "policy_refusal" | "auth" | "rate_limit" | "network" | "malformed_response" | "context_exhaustion" | "budget" | "unknown";

/** Which signal decided the class: the provider's stop reason, the error body's code/type, the HTTP status, message wording, Fusion's own refusal guard, or nothing. */
export type ProviderFailureBasis = "stop_reason" | "error_code" | "http_status" | "message_text" | "runtime_guard" | "none";

export interface ProviderFailureEvidence {
  stopReason?: string;
  rawStopReason?: string;
  errorMessage?: string;
}

export interface ProviderFailureClassification {
  failureClass: ProviderFailureClass;
  basis: ProviderFailureBasis;
  /** The structured value that decided it (raw stop reason, error code or HTTP status), when one did. */
  detail?: string;
}

/**
 * FNXC:AutonomousRunProviderFailures 2026-12-21-07:54:
 * Error text of a provider request Fusion refused to send because the same session already received a policy refusal.
 * It must not match Pi's retryable-error pattern (no status digits or retry wording), so the runtime never loops on it.
 */
export const REFUSAL_LATCH = "fn run blocked this provider request: the session already received a provider policy refusal";

/**
 * FNXC:AutonomousRunProviderFailures 2026-12-21-08:40:
 * Refusal wording is split by strength, because a refusal latch suppresses every later request and must not swallow a legitimate retry.
 * POLICY_EXPLICIT phrasings only appear when a provider refused the request, so they decide on their own.
 * POLICY_GENERIC words also appear in transient errors ("see our usage policy" in a rate-limit message, a "safety system" gateway timeout), so they count only when no structured evidence says the failure is transient (a non-policy error code, or HTTP 408, 429 or 5xx) and the message has no transport-failure wording (TRANSPORT).
 * Accepted trade-off: POLICY_EXPLICIT wording and policy error codes win over a transient status, so a 5xx body that names content_filter is latched; a refusal delivered as 5xx with only generic wording is retried by Pi (at most 4 requests) before the run stops as a recoverable network failure.
 */
const POLICY_EXPLICIT = /content_filter|content_policy_violation|flagged as (potentially )?(violating|inappropriate|harmful)|input was flagged for|requires moderation|invalid_prompt[\s\S]*(flagged|polic|safety)|refused to complete the request|provider stopped with: (sensitive|safety|prohibited_content|blocklist|spii|image_safety|image_prohibited_content)\b/i;
const POLICY_GENERIC = /usage polic(y|ies)|content[_ ](management[_ ]|filtering[_ ])?polic(y|ies)|safety system/i;
const AUTH = /no api key|invalid[_ ]api[_ ]key|incorrect api key|api key (is )?(missing|invalid|not valid)|unauthori[sz]ed|authentication|\b401\b|permission denied|\/login to log into/i;
const CONTEXT = /context[_ ]length[_ ]exceeded|maximum context length|context window|prompt is too long|too many (input )?tokens/i;
const RATE = /rate.?limit|too many requests|\b429\b|insufficient_quota|exceeded your current quota/i;
const NETWORK = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|stream ended without|network|timed? ?out|\b50[0-4]\b|overloaded|service unavailable|upstream/i;
/** Transport-level wording: generic policy words next to it describe where a connection failed, not a refusal. */
const TRANSPORT = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|timed? ?out|temporarily unavailable|please retry|try again later/i;
const MALFORMED = /malformed|failed to parse|could not parse|unexpected (token|end of (json|input))|invalid json|not valid json|unterminated string|unhandled stop reason/i;

/** Provider stop reasons (lowercased) that mean the provider's safety system refused or filtered the response. */
const POLICY_STOPS = new Set(["content_filter", "refusal", "sensitive", "safety", "prohibited_content", "blocklist", "spii", "image_safety", "image_prohibited_content", "content_filtered", "guardrail_intervened"]);
const MALFORMED_STOPS = new Set(["malformed_function_call", "unexpected_tool_call"]);

const POLICY_CODES = new Set(["content_policy_violation", "content_filter", "moderation_blocked", "safety_violation"]);
const CODE_CLASSES: Record<string, ProviderFailureClass> = {
  rate_limit_exceeded: "rate_limit",
  rate_limit_error: "rate_limit",
  insufficient_quota: "rate_limit",
  authentication_error: "auth",
  invalid_api_key: "auth",
  permission_error: "auth",
  context_length_exceeded: "context_exhaustion",
  overloaded_error: "network",
  server_error: "network",
  api_error: "network",
  // google.rpc status names (@google/genai error bodies).
  resource_exhausted: "rate_limit",
  unavailable: "network",
  deadline_exceeded: "network",
  internal: "network",
};

/**
 * HTTP status and error body `code`/`type`/`status` strings, when present.
 * FNXC:AutonomousRunProviderFailures 2026-12-21-09:25:
 * An independent integration review found transient 5xx/429 errors latched as refusals because only a leading "<status>:" was read.
 * Pi 1.1.0 formatProviderError renders "<status>: <body>", "<prefix> (<status>): <body>" (OpenAI Responses, Azure, classifiers), or passes an SDK message that already carries the body: the OpenAI SDK's "<status> <text>", @google/genai's "got status: <status> ..." or its raw JSON whose numeric error.code is the HTTP status.
 */
function structuredError(message: string): { status?: number; codes: string[] } {
  let status = /^(\d{3})(?=[\s:])/.exec(message)?.[1] ?? /^[^{\n]*?\((\d{3})\):/.exec(message)?.[1] ?? /\bgot status:? (\d{3})\b/i.exec(message)?.[1];
  const codes: string[] = [];
  const json = firstJsonObject(message);
  if (json) {
    try {
      const body = JSON.parse(json) as Record<string, unknown>;
      const inner = (typeof body.error === "object" && body.error !== null ? body.error : body) as Record<string, unknown>;
      for (const key of ["code", "type", "status"]) if (typeof inner[key] === "string") codes.push((inner[key] as string).toLowerCase());
      if (status === undefined && typeof inner.code === "number" && inner.code >= 100 && inner.code <= 599) status = String(inner.code);
    } catch {
      // Not a JSON body; wording rules still apply.
    }
  }
  return { ...(status ? { status: Number(status) } : {}), codes };
}

/** The first balanced `{...}` in the message (string-aware), so trailing text such as an appended upstream body or a truncation marker does not hide the error code. */
function firstJsonObject(message: string): string | undefined {
  const start = message.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  for (let i = start; i < message.length; i++) {
    const ch = message[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return message.slice(start, i + 1);
  }
  return undefined;
}

export function classifyProviderFailure(evidence: ProviderFailureEvidence): ProviderFailureClassification {
  const message = evidence.errorMessage ?? "";
  const raw = evidence.rawStopReason?.toLowerCase();
  const rawLeaf = raw?.split(".").at(-1);
  if (message.includes(BUDGET_REFUSAL)) return { failureClass: "budget", basis: "runtime_guard" };
  if (message.includes(REFUSAL_LATCH)) return { failureClass: "policy_refusal", basis: "runtime_guard" };
  if (rawLeaf && POLICY_STOPS.has(rawLeaf)) return { failureClass: "policy_refusal", basis: "stop_reason", detail: evidence.rawStopReason };
  const { status, codes } = structuredError(message);
  const policyCode = codes.find((code) => POLICY_CODES.has(code));
  if (policyCode) return { failureClass: "policy_refusal", basis: "error_code", detail: policyCode };
  if (POLICY_EXPLICIT.test(message)) return { failureClass: "policy_refusal", basis: "message_text" };
  if (rawLeaf && MALFORMED_STOPS.has(rawLeaf)) return { failureClass: "malformed_response", basis: "stop_reason", detail: evidence.rawStopReason };
  const knownCode = codes.find((code) => CODE_CLASSES[code]);
  if (knownCode) return { failureClass: CODE_CLASSES[knownCode]!, basis: "error_code", detail: knownCode };
  const transientStatus = status === 408 || status === 429 || (status !== undefined && status >= 500 && status <= 599);
  if (!transientStatus && !TRANSPORT.test(message) && POLICY_GENERIC.test(message)) return { failureClass: "policy_refusal", basis: "message_text" };
  // FNXC:AutonomousRunProviderFailures 2026-12-21-08:20: only 401 is auth by status alone; a 403 is also how some gateways (OpenRouter moderation) deliver refusals, so it needs auth wording or an auth code.
  if (status === 401) return { failureClass: "auth", basis: "http_status", detail: String(status) };
  if (status === 429) return { failureClass: "rate_limit", basis: "http_status", detail: String(status) };
  if (transientStatus) return { failureClass: "network", basis: "http_status", detail: String(status) };
  if (!message) return { failureClass: "unknown", basis: "none" };
  if (AUTH.test(message)) return { failureClass: "auth", basis: "message_text" };
  if (CONTEXT.test(message)) return { failureClass: "context_exhaustion", basis: "message_text" };
  if (RATE.test(message)) return { failureClass: "rate_limit", basis: "message_text" };
  if (NETWORK.test(message)) return { failureClass: "network", basis: "message_text" };
  if (MALFORMED.test(message)) return { failureClass: "malformed_response", basis: "message_text" };
  return { failureClass: "unknown", basis: "none" };
}

/** A credential that was never configured locally: the runtime refused before any request reached the provider. */
const MISSING_LOCAL_CREDENTIAL = /no api key found|\/login to log into|api key (is )?(missing|not set|not configured)/i;
/** Evidence that the provider itself rejected the credential (status, error code or rejection wording). */
const PROVIDER_REJECTION = /\b401\b|unauthori[sz]ed|invalid[_ ]api[_ ]key|incorrect api key|authentication_error|permission_error|permission denied/i;

/** True only for known permanent credential or explicitly exhausted quota conditions.
 * Generic 429/rate-limit and 5xx/network failures are not treated as permanent.
 *
 * FNXC:AutonomousRunProviderFailures 2026-12-22-19:28:
 * Two acceptance requirements met here: a credential the provider rejected, or an exhausted quota, must not be resent with unchanged authorization (provider recovery, b9f66f1e7); a credential that was never configured stays resumable once the operator configures it (provider classification, 2ba5fb377).
 * They do not conflict: a missing local credential never reached the provider, so nothing was rejected and nothing is resent unchanged.
 * Any provider-rejection evidence (401, invalid key, authentication or permission error) wins over missing-key wording.
 */
export function providerFailureNeedsCorrection(
  failureClass: ProviderFailureClass | undefined,
  detail?: string,
  message?: string,
): boolean {
  if (failureClass === "auth") {
    const evidence = `${detail ?? ""} ${message ?? ""}`;
    return PROVIDER_REJECTION.test(evidence) || !MISSING_LOCAL_CREDENTIAL.test(evidence);
  }
  if (failureClass !== "rate_limit") return false;
  return /\binsufficient_quota\b|\bexceeded your current quota\b/i.test(`${detail ?? ""} ${message ?? ""}`);
}

/** Classify by message text alone (legacy run states store only the failure message). */
export function classifyProviderError(message: string): ProviderFailureClass {
  return classifyProviderFailure({ errorMessage: message }).failureClass;
}
