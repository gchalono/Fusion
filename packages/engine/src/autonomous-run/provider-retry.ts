/**
 * FNXC:AutonomousRunProviderRecovery 2026-12-23-09:47:
 * Bounded in-turn recovery for the controller transport (wire-provider.ts), the only path that sends billable fn run requests.
 * Operator assignment (Fusion autonomous failure recovery): provider interruptions, truncated responses and transient failures must not need manual intervention, valid partial work must be preserved, and persistent failures must terminate within a bound.
 * Root cause (candidate 6d27f926): the controller transport had no retry of any kind, so one HTTP 503/429, one socket reset or one `finish_reason: length` failed the turn, poisoned the role session and failed the run (`fn run --resume` by hand, redoing the interrupted step).
 *
 * What is retried, and how often:
 * - transport failures (fetch rejected without our abort) and HTTP 408/409/429/5xx whose body is not a refusal, auth failure or exhausted quota: at most MAX_TRANSIENT_RETRIES more requests per send, with Retry-After (capped) or exponential backoff;
 * - a `finish_reason: length` response: discarded unexecuted and re-requested at most MAX_TRUNCATION_RETRIES time with a concise-output note appended to the outbound request only, never to the stored conversation.
 * Never retried: policy refusals and the refusal latch, auth failures, insufficient_quota, budget refusals and overruns, a different response model, missing usage, structurally invalid responses, other 4xx, and any abort (session disposed or turn deadline).
 * Every attempt is a fresh BudgetGuard reservation (the transport reserves per call), so the spending ceiling binds retries exactly as it binds first requests, and an interrupted attempt stays charged in full.
 * A retry is skipped when its wait would not leave RETRY_DEADLINE_MARGIN_MS before the turn deadline.
 */
import { classifyProviderFailure, providerFailureNeedsCorrection } from "./provider-errors.js";
import { ProviderTransportError, type Message } from "./wire-provider.js";

// FNXC:AutonomousRunProviderRecovery 2026-12-23-18:11: operator direction (completion over inference savings): 4 in-turn transient retries (backoff 1, 4, 16, 30 s, still deadline-bounded) instead of 2, so a provider outage of about a minute no longer fails the turn.
export const MAX_TRANSIENT_RETRIES = 4;
export const MAX_TRUNCATION_RETRIES = 1;
/** Longest provider-requested wait honoured; a longer Retry-After is clamped, not obeyed. */
export const MAX_RETRY_WAIT_MS = 30_000;
const RETRY_DEADLINE_MARGIN_MS = 1_000;
/** Outbound-only note for a re-requested truncated reply. */
export const TRUNCATION_NOTE = "Your previous reply reached the output limit and was discarded; nothing from it was executed. Reply again more concisely. Write large files with several smaller worker commands instead of one long command.";

export type RecoveryKind = "transient" | "truncated";
export interface RecoveryEvent { kind: RecoveryKind; attempt: number; delayMs: number; reason: string }

type Send = (messages: Message[], signal: AbortSignal, purpose: "turn" | "summary", thinking?: string) => Promise<Message>;

/** Base backoff; FUSION_PROVIDER_RETRY_BASE_MS exists only so fault-injection suites need not wait seconds. */
function baseDelayMs(): number {
  const configured = Number(process.env.FUSION_PROVIDER_RETRY_BASE_MS);
  return Number.isFinite(configured) && configured >= 0 ? configured : 1_000;
}

/** Whether a transport failure is worth another request, judged by the same classifier that decides refusals. */
export function transientFailure(error: unknown): error is ProviderTransportError {
  if (!(error instanceof ProviderTransportError)) return false;
  if (error.kind === "network") return true;
  if (error.kind !== "http" || error.status === undefined) return false;
  if (!(error.status === 408 || error.status === 409 || error.status === 429 || error.status >= 500)) return false;
  const { failureClass, detail } = classifyProviderFailure({ errorMessage: error.message });
  if (failureClass === "policy_refusal" || failureClass === "auth" || failureClass === "budget") return false;
  return !providerFailureNeedsCorrection(failureClass, detail, error.message);
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Send once, recovering transient failures and one truncation as described above.
 * The caller's conversation (`messages`) is never modified; the last error is rethrown unchanged when recovery is exhausted or not allowed.
 */
export async function sendWithRecovery(send: Send, messages: Message[], signal: AbortSignal, purpose: "turn" | "summary",
  thinking: string | undefined, options: { deadline: number; onRetry?: (event: RecoveryEvent) => void }): Promise<Message> {
  let transient = 0;
  let truncated = 0;
  let outbound = messages;
  for (;;) {
    try {
      return await send(outbound, signal, purpose, thinking);
    } catch (error) {
      if (signal.aborted) throw error;
      let kind: RecoveryKind;
      let delayMs = 0;
      if (error instanceof ProviderTransportError && error.kind === "truncated" && truncated < MAX_TRUNCATION_RETRIES) {
        kind = "truncated";
        truncated++;
        outbound = [...messages, { role: "user", content: TRUNCATION_NOTE }];
      } else if (transientFailure(error) && transient < MAX_TRANSIENT_RETRIES) {
        kind = "transient";
        transient++;
        delayMs = Math.min(MAX_RETRY_WAIT_MS, error.retryAfterMs ?? baseDelayMs() * 4 ** (transient - 1));
      } else throw error;
      if (Date.now() + delayMs > options.deadline - RETRY_DEADLINE_MARGIN_MS) throw error;
      options.onRetry?.({ kind, attempt: kind === "truncated" ? truncated : transient, delayMs, reason: error instanceof Error ? error.message.slice(0, 200) : String(error) });
      await wait(delayMs, signal);
    }
  }
}
