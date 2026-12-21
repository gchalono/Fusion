/**
 * FNXC:AutonomousRunBudget 2026-12-20-22:05:
 * Application-level inference spending guard for `fn run` (operator requirement: never exceed an authorized dollar ceiling, accounting for requests still in flight).
 * - Every model request is intercepted before transport (Pi `agent.onPayload`). It reserves its worst case: estimated input tokens (request bytes / 3, deliberately high) at the input rate plus the capped `max_output_tokens` at the output rate. If committed + pending + this reservation would exceed the limit, the request is refused and never sent.
 * - When the provider reports usage, the reservation is replaced by the actual cost at the configured prices. A request that ends without usage (error/abort) keeps its full reservation as spent, because the provider may still bill it.
 * - The output cap is written into the payload, so the reservation is a real upper bound on output (including reasoning tokens).
 * - A cumulative ledger file lets several runs (retries) share one authorization; it is rewritten on every change so a crash still leaves the spend recorded.
 * This is not a provider-side hard cap or billing measurement; prices are operator-supplied.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface ModelPricing {
  /** USD per 1M uncached input tokens. */
  inputPer1M: number;
  /** USD per 1M cached input tokens (defaults to the input rate). */
  cachedInputPer1M?: number;
  /**
   * USD per 1M input tokens written to the provider prompt cache.
   * FNXC:AutonomousRun 2026-12-20-23:22: the first live GPT-6 Luna call reported 18k cache-write tokens billed at $0.125/M; charging them at the $0.10/M input rate undercharged by ~20%.
   * Defaults to 1.25x the input rate so an unconfigured guard still errs high.
   */
  cacheWritePer1M?: number;
  /** USD per 1M output tokens (reasoning included). */
  outputPer1M: number;
  /** Optional long-context tier: applies when a request's input exceeds this many tokens. */
  longContextThreshold?: number;
  longInputPer1M?: number;
  longOutputPer1M?: number;
}

export interface BudgetOptions {
  /** Maximum USD this run may commit (before the ledger ceiling is applied). */
  maxCostUsd: number;
  pricing: ModelPricing;
  /** Hard cap written into every request's output-token limit. */
  maxOutputTokensPerCall: number;
  /** Cumulative ledger shared by runs under one authorization. */
  ledgerPath?: string;
  /** Total USD authorized across all runs in the ledger. */
  ledgerCeilingUsd?: number;
}

export interface BudgetSnapshot {
  limitUsd: number;
  committedUsd: number;
  pendingUsd: number;
  reservations: number;
  settled: number;
  refused: number;
  priorLedgerUsd: number;
}

interface LedgerFile {
  ceilingUsd: number;
  runs: Record<string, { committedUsd: number; pendingUsd: number; updatedAt: string }>;
}

export const BUDGET_REFUSAL = "FUSION_BUDGET_EXHAUSTED";

export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(`${BUDGET_REFUSAL}: ${message}`);
    this.name = "BudgetExceededError";
  }
}

export interface Reservation {
  id: number;
  usd: number;
  estimatedInputTokens: number;
  maxOutputTokens: number;
}

export interface SettleUsage {
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  /** Provider-reported total cost; the guard charges the larger of this and its own price computation. */
  costUsd?: number;
}

function readLedger(path: string, ceiling: number): LedgerFile {
  if (!existsSync(path)) return { ceilingUsd: ceiling, runs: {} };
  const parsed = JSON.parse(readFileSync(path, "utf8")) as LedgerFile;
  return { ceilingUsd: parsed.ceilingUsd ?? ceiling, runs: parsed.runs ?? {} };
}

export class BudgetGuard {
  private committed = 0;
  private readonly pending = new Map<number, Reservation>();
  private nextId = 1;
  private settledCount = 0;
  private refusedCount = 0;
  readonly limitUsd: number;
  readonly priorLedgerUsd: number;

  constructor(readonly options: BudgetOptions, private readonly runId: string, onChange?: (snapshot: BudgetSnapshot) => void) {
    this.onChange = onChange;
    let prior = 0;
    let limit = options.maxCostUsd;
    if (options.ledgerPath) {
      const ceiling = options.ledgerCeilingUsd ?? options.maxCostUsd;
      const ledger = readLedger(options.ledgerPath, ceiling);
      // Spend already recorded for this run id (a resume) still counts against this run.
      const own = ledger.runs[runId];
      this.committed = own ? own.committedUsd + own.pendingUsd : 0;
      prior = Object.entries(ledger.runs).filter(([id]) => id !== runId).reduce((sum, [, r]) => sum + r.committedUsd + r.pendingUsd, 0);
      limit = Math.min(limit + this.committed, Math.min(ceiling, ledger.ceilingUsd) - prior);
    }
    this.priorLedgerUsd = prior;
    this.limitUsd = Math.max(0, limit);
    if (!(options.pricing.inputPer1M >= 0 && options.pricing.outputPer1M >= 0)) throw new Error("budget pricing must be non-negative");
    if (!Number.isInteger(options.maxOutputTokensPerCall) || options.maxOutputTokensPerCall <= 0) throw new Error("maxOutputTokensPerCall must be a positive integer");
  }

  private onChange?: (snapshot: BudgetSnapshot) => void;

  snapshot(): BudgetSnapshot {
    return {
      limitUsd: this.limitUsd,
      committedUsd: this.committed,
      pendingUsd: [...this.pending.values()].reduce((sum, r) => sum + r.usd, 0),
      reservations: this.nextId - 1,
      settled: this.settledCount,
      refused: this.refusedCount,
      priorLedgerUsd: this.priorLedgerUsd,
    };
  }

  remainingUsd(): number {
    const s = this.snapshot();
    return this.limitUsd - s.committedUsd - s.pendingUsd;
  }

  private rates(inputTokens: number): { input: number; cached: number; cacheWrite: number; output: number } {
    const p = this.options.pricing;
    const long = p.longContextThreshold !== undefined && inputTokens > p.longContextThreshold;
    const input = long ? p.longInputPer1M ?? p.inputPer1M : p.inputPer1M;
    const output = long ? p.longOutputPer1M ?? p.outputPer1M : p.outputPer1M;
    const cached = p.cachedInputPer1M ?? p.inputPer1M;
    const cacheWrite = p.cacheWritePer1M ?? p.inputPer1M * 1.25;
    // Scale cached and cache-write rates with the long-context input multiplier.
    const scale = long && p.inputPer1M > 0 ? input / p.inputPer1M : 1;
    return { input, cached: cached * scale, cacheWrite: cacheWrite * scale, output };
  }

  /** Conservative token estimate: real tokenizers average ~4 bytes/token for code and English. */
  static estimateInputTokens(payload: unknown): number {
    return Math.ceil(Buffer.byteLength(JSON.stringify(payload) ?? "", "utf8") / 3);
  }

  /** Reserve worst-case cost for one request, or refuse it. */
  reserve(estimatedInputTokens: number, maxOutputTokens: number): Reservation {
    const r = this.rates(estimatedInputTokens);
    // Any input token may be billed as a cache write, so reserve at the higher of the two rates.
    const usd = (estimatedInputTokens * Math.max(r.input, r.cacheWrite) + maxOutputTokens * r.output) / 1_000_000;
    if (usd > this.remainingUsd() + 1e-12) {
      this.refusedCount += 1;
      this.persist();
      throw new BudgetExceededError(`request reservation $${usd.toFixed(6)} exceeds remaining budget $${Math.max(0, this.remainingUsd()).toFixed(6)} (limit $${this.limitUsd.toFixed(4)})`);
    }
    const reservation: Reservation = { id: this.nextId++, usd, estimatedInputTokens, maxOutputTokens };
    this.pending.set(reservation.id, reservation);
    this.persist();
    return reservation;
  }

  /** Cost of reported usage at the configured prices. */
  costOf(usage: SettleUsage): number {
    const input = usage.input ?? 0;
    const cacheRead = usage.cacheRead ?? 0;
    const cacheWrite = usage.cacheWrite ?? 0;
    const r = this.rates(input + cacheRead + cacheWrite);
    const computed = (input * r.input + cacheWrite * r.cacheWrite + cacheRead * r.cached + (usage.output ?? 0) * r.output) / 1_000_000;
    return Math.max(computed, usage.costUsd ?? 0);
  }

  /**
   * Replace the oldest pending reservation with actual cost. Without usage the reservation is kept in full (the provider may still bill an errored request).
   */
  settle(usage: SettleUsage | undefined, reservationId?: number): number {
    const id = reservationId ?? [...this.pending.keys()][0];
    if (id === undefined) return 0;
    const reservation = this.pending.get(id);
    if (!reservation) return 0;
    this.pending.delete(id);
    const hasUsage = usage !== undefined && ((usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)) > 0;
    const cost = hasUsage ? this.costOf(usage) : reservation.usd;
    this.committed += cost;
    this.settledCount += 1;
    this.persist();
    return cost;
  }

  private persist(): void {
    const snapshot = this.snapshot();
    this.onChange?.(snapshot);
    const { ledgerPath } = this.options;
    if (!ledgerPath) return;
    const ledger = readLedger(ledgerPath, this.options.ledgerCeilingUsd ?? this.options.maxCostUsd);
    ledger.runs[this.runId] = { committedUsd: snapshot.committedUsd, pendingUsd: snapshot.pendingUsd, updatedAt: new Date().toISOString() };
    mkdirSync(dirname(ledgerPath), { recursive: true });
    const tmp = `${ledgerPath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, ledgerPath);
  }

  /** Pre-transport step for one request: cap the output-token field, then reserve (or throw) before it leaves the process. */
  guardPayload(payload: Record<string, unknown>): Record<string, unknown> {
    return this.guardRequest(payload).payload;
  }

  /**
   * FNXC:AutonomousRunBudget 2026-12-21-03:31:
   * guardPayload plus the reservation id, for requests that settle by id rather than oldest-first (context-compaction summaries run outside the turn's message stream).
   */
  guardRequest(payload: Record<string, unknown>): { payload: Record<string, unknown>; reservationId: number } {
    const capped: Record<string, unknown> = { ...payload };
    const cap = this.options.maxOutputTokensPerCall;
    const fields = ["max_output_tokens", "max_completion_tokens", "max_tokens"].filter((f) => f in capped);
    if (fields.length === 0) {
      // Responses API uses max_output_tokens; chat completions accept max_completion_tokens.
      capped["input" in capped ? "max_output_tokens" : "max_completion_tokens"] = cap;
    } else {
      for (const field of fields) {
        const value = Number(capped[field]);
        capped[field] = Number.isFinite(value) && value > 0 ? Math.min(value, cap) : cap;
      }
    }
    const reservation = this.reserve(BudgetGuard.estimateInputTokens(capped), cap);
    return { payload: capped, reservationId: reservation.id };
  }
}
