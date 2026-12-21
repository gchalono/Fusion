import { BUDGET_REFUSAL } from "./budget.js";

/**
 * FNXC:AutonomousRunProviderFailures 2026-12-21-05:56:
 * Requirement (research-informed improvements memo §9): provider policy refusals must be distinguished from network, rate-limit, authentication, context-exhaustion and budget failures, and must terminate the run or go to operator review.
 * Fusion never retries, rephrases, obfuscates or reroutes a refused request to another provider.
 * Observed failure: DealSpec DS-00 attempt ac01 recorded "Invalid prompt: … flagged as potentially violating our usage policy" as a recoverable model error, so `--resume` would have re-sent the refused request; attempt bb29's missing API key was indistinguishable from a transient error.
 * Covered refusal wordings: OpenAI usage-policy flags and `content_filter`, Azure content management policy, Anthropic "content filtering policy" errors and `refusal`/`sensitive` stops, Gemini SAFETY/PROHIBITED_CONTENT/BLOCKLIST/SPII stops (as Pi renders them). A bare `invalid_prompt` code without policy wording is not treated as a refusal, so an unrelated 400 never becomes terminal.
 * Classification is by message text (the only signal Pi passes through); the order matters: budget, then policy (a refusal wins over transport words in the same message), then auth, context, rate limit, network.
 */
export type ProviderFailureClass = "policy_refusal" | "auth" | "rate_limit" | "network" | "context_exhaustion" | "budget" | "unknown";

const POLICY = /usage polic(y|ies)|content[_ ](management[_ ]|filtering[_ ])?polic(y|ies)|content_filter|content_policy_violation|flagged as (potentially )?(violating|inappropriate|harmful)|invalid_prompt[\s\S]*(flagged|polic|safety)|safety system|refused to complete the request|provider stopped with: (sensitive|safety|prohibited_content|blocklist|spii|image_safety|image_prohibited_content)\b/i;
const AUTH = /no api key|invalid[_ ]api[_ ]key|incorrect api key|api key (is )?(missing|invalid|not valid)|unauthori[sz]ed|authentication|\b401\b|permission denied|\/login to log into/i;
const CONTEXT = /context[_ ]length[_ ]exceeded|maximum context length|context window|prompt is too long|too many (input )?tokens/i;
const RATE = /rate.?limit|too many requests|\b429\b|insufficient_quota|exceeded your current quota/i;
const NETWORK = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|timed? ?out|\b50[0-4]\b|overloaded|service unavailable|upstream/i;

export function classifyProviderError(message: string): ProviderFailureClass {
  if (!message) return "unknown";
  if (message.includes(BUDGET_REFUSAL)) return "budget";
  if (POLICY.test(message)) return "policy_refusal";
  if (AUTH.test(message)) return "auth";
  if (CONTEXT.test(message)) return "context_exhaustion";
  if (RATE.test(message)) return "rate_limit";
  if (NETWORK.test(message)) return "network";
  return "unknown";
}
