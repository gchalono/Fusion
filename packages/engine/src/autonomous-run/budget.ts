/**
 * FNXC:AutonomousRunBudget 2026-12-20-22:05:
 * Application-level inference spending guard for `fn run` (operator requirement: never exceed an authorized dollar ceiling, accounting for requests still in flight).
 * - Every model request is intercepted before transport (Pi `agent.onPayload`). It reserves its worst case: input tokens bounded by the UTF-8 byte length of the serialized request at the input rate plus the capped `max_output_tokens` at the output rate. If committed + pending + this reservation would exceed the limit, the request is refused and never sent.
 *
 * FNXC:AutonomousRunBudget 2026-12-22-19:40:
 * Operator M1 directive: keep conservative pre-request input and output reservations and replace the bytes/3 input estimate with a more conservative bound.
 * Input tokens are bounded by request UTF-8 bytes (byte-level BPE tokenizers emit at most one token per byte), so every path now reserves the full byte count. Pre-dispatch refusal is unchanged.
 * - When the provider reports usage, the reservation is replaced by the actual cost at the configured prices. A request that ends without usage (error/abort) keeps its full reservation as spent, because the provider may still bill it.
 * - The output cap is written into the payload, so the reservation is a real upper bound on output (including reasoning tokens).
 * - A cumulative ledger file lets several runs (retries) share one authorization; it is rewritten on every change so a crash still leaves the spend recorded.
 * This is not a provider-side hard cap or billing measurement; prices are operator-supplied.
 */
import { closeSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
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
  /** Exact provider/model identity covered by `pricing`; production runs refuse any other invoked model. */
  authorizedModel?: string;
  /**
   * FNXC:AutonomousRunBudget 2026-12-25-21:04:
   * Requirement: a role may run on a different (e.g. stronger reviewer) model under the same ceiling. Each additional identity is authorized only with its own explicit price schedule; every reservation and settlement is priced by the identity it was made for, and any identity outside this map or `authorizedModel` is still refused.
   */
  additionalPricing?: Record<string, ModelPricing>;
  /** Hard cap written into every request's output-token limit. */
  maxOutputTokensPerCall: number;
  /** Cumulative ledger shared by runs under one authorization. */
  ledgerPath?: string;
  /** Total USD authorized across all runs in the ledger. */
  ledgerCeilingUsd?: number;
  /**
   * This run's own budget record, rewritten atomically on every reservation, settlement and refusal (independent of the shared ledger), and read back when the run resumes.
   * FNXC:AutonomousRunRecovery 2026-12-21-04:07:
   * Requirement: recovery preserves the spending ledger and never settles a reservation twice. state.json is only written at checkpoints, so it can lag the real spend of an interrupted turn; this record cannot.
   * `maxCostUsd` covers the whole run across resumes, so prior spend counts against it; raising the cap is an explicit operator decision.
   * Reservations an interrupted process left open are closed at their full worst-case amount (the request may have been sent and billed) and never settled again; reservation ids continue after the prior ones.
   */
  runRecordPath?: string;
}

type RunRecord = Pick<BudgetSnapshot, "committedUsd" | "pendingUsd" | "reservations" | "settled" | "refused" | "abandoned" | "abandonedUsd" | "overruns" | "overrunUsd"> & { owner?: LeaseOwner };

/** The live guard that owns a run id's spending authority (see BudgetGuard's lease). */
interface LeaseOwner {
  pid: number;
  host: string;
  token: string;
  /** Kernel start time of `pid` (Linux), so a reused pid is not mistaken for the owner. */
  start?: string;
  acquiredAt: string;
}

export interface BudgetSnapshot {
  limitUsd: number;
  committedUsd: number;
  pendingUsd: number;
  reservations: number;
  settled: number;
  refused: number;
  priorLedgerUsd: number;
  /** Reservations left open by interrupted attempts, charged at their worst case. */
  abandoned?: number;
  abandonedUsd?: number;
  /** Settlements whose actual cost exceeded the request's reservation, and the excess over those reservations (USD). */
  overruns?: number;
  overrunUsd?: number;
}

interface LedgerFile {
  ceilingUsd: number;
  runs: Record<string, { committedUsd: number; pendingUsd: number; updatedAt: string; owner?: LeaseOwner; overrunUsd?: number }>;
}

export const BUDGET_REFUSAL = "FUSION_BUDGET_EXHAUSTED";

/**
 * FNXC:AutonomousRunBudget 2026-12-21-04:33:
 * The refusal reaches Pi as a provider error, and Pi retries any error whose text matches its transient pattern, which includes bare HTTP status digits ("429", "500", "503") that dollar amounts like $0.050000 contain.
 * "out of budget" is in Pi's non-retryable provider-limit vocabulary, which is checked before the transient pattern, so turns and compaction summaries fail fast instead of being retried.
 * Pi does not document that word list; budget-refusal-retry.test.ts runs Pi's real classifier, so a Pi upgrade that drops the phrase fails that test.
 */
export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(`${BUDGET_REFUSAL}: out of budget: ${message}`);
    this.name = "BudgetExceededError";
  }
}

/** Marker in every overrun message; the pipeline records the stop as a spending-guard overrun. */
export const BUDGET_OVERRUN = "spending guard overrun";

/**
 * FNXC:AutonomousRunBudget 2026-12-21-19:12:
 * Codex acceptance F1: `settle({input:1100000})` after a $0.75 reservation recorded $1.10 against a $1 ceiling as ordinary spend.
 * A reservation is the guard's estimate of a request's worst case; the provider's reported usage is what was actually billed. An actual cost above the reservation means the estimate (or the operator's prices) was wrong and the ceiling may already be exceeded, so it is not ordinary spend:
 * the actual cost is still recorded in full (it was billed), the excess is recorded separately as an overrun in the run record, the ledger and the snapshot, the guard refuses every later reservation, and settle throws this error so the caller stops the run.
 */
export class BudgetOverrunError extends Error {
  constructor(readonly costUsd: number, readonly reservedUsd: number, readonly committedUsd: number, readonly limitUsd: number) {
    super(`${BUDGET_REFUSAL}: out of budget: ${BUDGET_OVERRUN}: a request's actual cost $${costUsd.toFixed(6)} exceeded its reservation $${reservedUsd.toFixed(6)}; run spend is now $${committedUsd.toFixed(6)} against a limit of $${limitUsd.toFixed(6)}${committedUsd > limitUsd + 1e-12 ? " (ceiling exceeded)" : ""}; no further requests are authorized`);
    this.name = "BudgetOverrunError";
  }
}

/**
 * FNXC:AutonomousRunBudget 2026-12-21-19:12:
 * Codex acceptance F1: two guards with the same run id each overwrote `ledger.runs[runId]` with their own totals, so two $0.75 reservations under a $1 ceiling were both granted and the ledger showed $0.750001.
 * A guard with a ledger or run record now holds an exclusive lease on its run id, recorded in that file under the ledger lock; a second live guard for the same run id is refused at construction, and every write re-checks the lease (see BudgetGuard).
 */
export class BudgetLeaseError extends Error {
  constructor(message: string) {
    super(`${BUDGET_REFUSAL}: out of budget: ${message}`);
    this.name = "BudgetLeaseError";
  }
}

/** Kernel start time of a process (field 22 of /proc/<pid>/stat), or undefined where /proc is unavailable. */
function processStart(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

/**
 * Whether a recorded lease owner may still be spending. Unknowable cases count as live (fail closed): another host's process, or a live pid whose start time cannot be compared.
 * Only an owner on this host whose pid is gone, or whose pid now belongs to a process started at a different time, is stale.
 */
function ownerLive(owner: LeaseOwner): boolean {
  if (owner.host !== hostname()) return true;
  if (!processAlive(owner.pid)) return false;
  if (owner.start === undefined) return true;
  const start = processStart(owner.pid);
  return start === undefined || start === owner.start;
}

export interface Reservation {
  id: number;
  usd: number;
  estimatedInputTokens: number;
  maxOutputTokens: number;
  modelIdentity?: string;
  pricingIdentity?: string;
  requestIdentity?: string;
}

export interface SettleUsage {
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  /** Provider-reported total cost; the guard charges the larger of this and its own price computation. */
  costUsd?: number;
  modelIdentity?: string;
}

function writeAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

/**
 * FNXC:AutonomousRunBudget 2026-12-21-11:07:
 * Audit finding "concurrent budget over-authorization" (independently reproduced): each guard read the shared ledger once at start-up, so two runs started together each saw the whole ceiling as available and could both spend it; ledger writes were unlocked read-modify-write, so concurrent settlements lost each other's spend.
 * Every reservation, settlement and refusal now holds an exclusive lock file (`<ledger>.lock`, created with O_EXCL) and re-reads the other runs' committed and pending spend before deciding, so all runs sharing a ledger share one ceiling.
 * A lock is taken over only when its recorded same-host holder is confirmed dead; a live holder is waited for up to LOCK_WAIT_MS, after which the request is refused rather than sent without the lock.
 * Known limit: lock files are host-local; runs on different machines must not share one ledger file over a network filesystem.
 */
const LOCK_WAIT_MS = 10_000;
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export class BudgetLockError extends Error {
  constructor(message: string) {
    super(`${BUDGET_REFUSAL}: out of budget: ${message}`);
    this.name = "BudgetLockError";
  }
}

/**
 * FNXC:AutonomousRunBudget 2026-12-21-12:23:
 * Independent review (R2): the stale-lock takeover compared and unlinked in two steps, so a second taker could delete the lock a first taker had just created (both then ran unlocked), and release unlinked unconditionally, deleting a successor's lock after a takeover.
 * Every lock carries a random owner token. Judging a lock stale and removing it is serialized by `<lock>.break` (O_EXCL), and release removes the lock under the same break-lock only while it still holds this process's token.
 * A live or unidentifiable lock is never stolen based on time alone. An abandoned break-lock requires operator recovery after all writers have stopped; refusing spend is preferable to concurrent authorization.
 */
function underBreakLock(lock: string, fn: () => void): boolean {
  const breaker = `${lock}.break`;
  // FNXC:AutonomousRunBudget 2026-12-21-21:55: publish complete owner records atomically, even if a writer dies during creation.
  const owner = { pid: process.pid, host: hostname(), start: processStart(process.pid), token: randomBytes(16).toString("hex"), acquiredAt: new Date().toISOString() };
  const pending = breaker + "." + owner.token;
  writeFileSync(pending, JSON.stringify(owner), { flag: "wx", mode: 0o600 });
  try {
    linkSync(pending, breaker);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return false;
  } finally {
    unlinkSync(pending);
  }
  try {
    fn();
    return true;
  } finally {
    try {
      unlinkSync(breaker);
    } catch {
      // already removed
    }
  }
}

/**
 * Recover an abandoned break lock only after an operator has stopped every writer and explicitly confirms that fact.
 * New-format locks also have to name a dead local process. Empty/legacy locks and remote or live owners remain fail-closed.
 */
export function recoverAbandonedBudgetBreakLock(ledgerPath: string, confirmation: "all-budget-writers-stopped"): void {
  if (confirmation !== "all-budget-writers-stopped") throw new BudgetLockError("operator recovery requires confirmation that all budget writers are stopped");
  const breaker = `${ledgerPath}.lock.break`;
  const before = lstatSync(breaker, { throwIfNoEntry: false });
  if (!before) return;
  if (!before.isFile() || before.size > 4096) throw new BudgetLockError("invalid break lock file");
  let raw: string;
  try {
    raw = readFileSync(breaker, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  let owner: { pid?: number; host?: string; start?: string; token?: string };
  try {
    owner = JSON.parse(raw) as typeof owner;
  } catch {
    throw new BudgetLockError("break lock has no verifiable owner record; inspect it and recover it manually only after stopping all writers");
  }
  if (!owner || !Number.isSafeInteger(owner.pid) || owner.pid! < 1 || owner.pid! > 2147483647 || typeof owner.token !== "string" || !owner.token || owner.host !== hostname()) {
    throw new BudgetLockError("break lock owner is incomplete or remote; refusing operator recovery");
  }
  if (processAlive(owner.pid!)) throw new BudgetLockError(`break lock names live process ${owner.pid}; refusing operator recovery`);
  const primary = ledgerPath + ".lock";
  if (existsSync(primary)) {
    const holder = JSON.parse(readFileSync(primary, "utf8")) as { pid: number; host?: string };
    if ((holder.host && holder.host !== hostname()) || !Number.isSafeInteger(holder.pid) || holder.pid <= 0 || processAlive(holder.pid)) {
      throw new BudgetLockError("primary budget lock may still be live");
    }
  }
  const current = lstatSync(breaker);
  if (current.dev !== before.dev || current.ino !== before.ino || readFileSync(breaker, "utf8") !== raw) {
    throw new BudgetLockError("break lock changed during operator recovery");
  }
  unlinkSync(breaker);
}

/** Remove `lock` only if it still holds exactly `expected`; false when another process is breaking or releasing it right now. */
export function breakLockIfUnchanged(lock: string, expected: string): boolean {
  return underBreakLock(lock, () => {
    try {
      if (readFileSync(lock, "utf8") === expected) unlinkSync(lock);
    } catch {
      // gone already
    }
  });
}

/** Run `fn` while holding the exclusive lock for the ledger at `path`. */
export function withLedgerLock<T>(path: string, fn: () => T, waitMs = LOCK_WAIT_MS): T {
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  const deadline = Date.now() + waitMs;
  const mine = JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), token: randomBytes(16).toString("hex") });
  for (;;) {
    if (lstatSync(lock + ".break", { throwIfNoEntry: false })) {
      if (Date.now() >= deadline) throw new BudgetLockError("locked by process unknown: budget break lock present");
      sleepSync(5);
      continue;
    }
    try {
      const fd = openSync(lock, "wx", 0o600);
      writeSync(fd, mine);
      closeSync(fd);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    let raw = "";
    try {
      raw = readFileSync(lock, "utf8");
    } catch {
      continue; // released between our attempt and the read
    }
    let holder: number | undefined;
    try {
      const entry = JSON.parse(raw) as { pid?: number; host?: string };
      const pid = entry.host === undefined || entry.host === hostname() ? entry.pid : undefined;
      holder = typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
    } catch {
      holder = undefined; // incomplete or invalid owner: fail closed
    }
    if (holder !== undefined && !processAlive(holder)) {
      // Take over a stale lock only if it is still the one we judged stale, serialized with every other taker and releaser.
      if (breakLockIfUnchanged(lock, raw)) continue;
    }
    if (Date.now() >= deadline) throw new BudgetLockError(`the budget ledger ${path} is locked by process ${holder ?? "?"}; refusing the request rather than spending without the lock`);
    sleepSync(5);
  }
  try {
    return fn();
  } finally {
    // Never remove a lock another process took over meanwhile; retry briefly while a breaker is busy.
    const until = Date.now() + LOCK_WAIT_MS;
    while (!breakLockIfUnchanged(lock, mine) && Date.now() < until) sleepSync(1);
  }
}

function readLedger(path: string, ceiling: number): LedgerFile {
  if (!existsSync(path)) return { ceilingUsd: ceiling, runs: {} };
  const parsed = JSON.parse(readFileSync(path, "utf8")) as LedgerFile;
  return { ceilingUsd: parsed.ceilingUsd ?? ceiling, runs: parsed.runs ?? {} };
}

function readRunRecord(path: string | undefined): RunRecord | undefined {
  return path && existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as RunRecord) : undefined;
}

/*
FNXC:AutonomousRunBudget 2026-12-21-19:12:
Run-id lease (Codex acceptance F1). The lease lives in the authority file: the shared ledger's entry for the run id when there is a ledger, otherwise the run's own record.
- Acquire: at construction, under the ledger lock (the run record's lock without a ledger), the recorded owner is read; a live owner with another token refuses the new guard, including a second guard in the same process. A missing, released or stale owner is replaced by this guard. Reading and replacing happen in one critical section, so there is no separate break-lease step to race.
- Stale means: same host, and the owner pid is gone or now belongs to a process with a different kernel start time. That is the legitimate resume after a crash or kill. There is no time-based expiry: a slow but live owner is never taken over.
- Fence: every reservation, settlement and refusal re-reads the owner under the lock and refuses to write if this guard no longer holds the lease.
- Release: close() removes the owner entry if it is still this guard's; a process that dies without closing leaves a stale owner that the next resume replaces.
Known limits: an owner recorded on another host is never judged stale (the operator removes the `owner` field by hand after making sure that run is gone); without /proc a reused pid looks live, which refuses a legitimate resume (fail closed) until the operator removes the field; the files are records in a directory the run's own commands can write, not tamper-proof state.
*/

export class BudgetGuard {
  private committed = 0;
  private readonly pending = new Map<number, Reservation>();
  private nextId = 1;
  private settledCount = 0;
  private refusedCount = 0;
  private limit: number;
  private prior = 0;
  /** True while this guard holds the ledger lock (persist then writes without re-locking). */
  private locked = false;
  private abandoned = 0;
  private abandonedUsd = 0;
  private overruns = 0;
  private overrunUsd = 0;
  /** Set once a settlement exceeded its reservation in this process; every later reservation is refused. */
  private overrunLatched?: string;
  /** This guard's lease on its run id; undefined without a ledger or run record (nothing shared to own). */
  private readonly lease?: LeaseOwner;
  private readonly pricingIdentity: string;
  private readonly inputPricing: ModelPricing;
  /** Authorized identity -> [frozen pricing, fingerprint, caller's pricing object (checked for mutation)]. */
  private readonly priced = new Map<string, { pricing: ModelPricing; fingerprint: string; input: ModelPricing }>();
  private closed = false;

  constructor(readonly options: BudgetOptions, private readonly runId: string, onChange?: (snapshot: BudgetSnapshot) => void) {
    this.onChange = onChange;
    this.inputPricing = options.pricing;
    const additional = Object.fromEntries(Object.entries(options.additionalPricing ?? {}).map(([id, p]) => [id, Object.freeze({ ...p })]));
    this.options = Object.freeze({ ...options, pricing: Object.freeze({ ...options.pricing }), ...(options.additionalPricing ? { additionalPricing: Object.freeze(additional) } : {}) });
    this.pricingIdentity = pricingFingerprint(this.options.pricing);
    if (options.additionalPricing && Object.keys(options.additionalPricing).length) {
      if (!options.authorizedModel) throw new Error("additional model pricing requires an authorized primary model");
      for (const [id, p] of Object.entries(options.additionalPricing)) {
        if (id === options.authorizedModel || !/^[^/\s]+\/\S+$/.test(id) || validPricing(p) !== true) throw new Error(`provider accounting requires an explicit identity and reliable pricing for ${id}`);
        this.priced.set(id, { pricing: additional[id], fingerprint: pricingFingerprint(additional[id]), input: p });
      }
    }
    if (options.authorizedModel) this.priced.set(options.authorizedModel, { pricing: this.options.pricing, fingerprint: this.pricingIdentity, input: options.pricing });
    if (options.authorizedModel && (!/^[^/\s]+\/\S+$/.test(options.authorizedModel) ||
        ![options.maxCostUsd, options.pricing.inputPer1M, options.pricing.outputPer1M].every(v => Number.isFinite(v) && v > 0)
        || Object.entries(options.pricing).some(([key, value]) => value !== undefined && (!Number.isFinite(value) || (key === "cachedInputPer1M" || key === "cacheWritePer1M" ? value < 0 : value <= 0))))) {
      throw new Error("provider accounting requires an explicit identity, ceiling and reliable pricing");
    }
    if (options.ledgerCeilingUsd !== undefined && !(Number.isFinite(options.ledgerCeilingUsd) && options.ledgerCeilingUsd > 0)) throw new Error("invalid ledger ceiling");
    this.limit = Math.max(0, options.maxCostUsd);
    if (!(options.pricing.inputPer1M >= 0 && options.pricing.outputPer1M >= 0)) throw new Error("budget pricing must be non-negative");
    if (!Number.isInteger(options.maxOutputTokensPerCall) || options.maxOutputTokensPerCall <= 0) throw new Error("maxOutputTokensPerCall must be a positive integer");
    if (this.authorityPath) {
      const start = processStart(process.pid);
      this.lease = { pid: process.pid, host: hostname(), token: randomBytes(16).toString("hex"), ...(start ? { start } : {}), acquiredAt: new Date().toISOString() };
    }
    this.locking(() => {
      // With a ledger, the run record's owner is checked too (best effort: that file is not under the ledger lock), so the same run directory resumed against a different ledger is still refused.
      const owner = [this.recordedOwner(), options.ledgerPath ? readRunRecord(options.runRecordPath)?.owner : undefined].find((o) => o && ownerLive(o));
      if (owner) {
        throw new BudgetLeaseError(`run ${runId} is already spending under a live guard (process ${owner.pid} on ${owner.host}, since ${owner.acquiredAt}); refusing a second guard for the same run id`);
      }
      // Read under the lock and after the lease check, so the record is the dead owner's final state.
      const carried = readRunRecord(options.runRecordPath);
      if (carried) {
        const open = Math.max(0, carried.reservations - carried.settled);
        this.committed = carried.committedUsd + carried.pendingUsd;
        this.nextId = carried.reservations + 1;
        this.settledCount = carried.reservations;
        this.refusedCount = carried.refused;
        this.abandoned = (carried.abandoned ?? 0) + open;
        this.abandonedUsd = (carried.abandonedUsd ?? 0) + carried.pendingUsd;
        this.overruns = carried.overruns ?? 0;
        this.overrunUsd = carried.overrunUsd ?? 0;
      }
      if (options.ledgerPath) {
        // Spend already recorded for this run id (a resume) still counts against this run; the higher of the ledger and the run's own record wins.
        const own = readLedger(options.ledgerPath, this.ledgerCeiling()).runs[runId];
        this.committed = Math.max(this.committed, own ? own.committedUsd + own.pendingUsd : 0);
        this.overrunUsd = Math.max(this.overrunUsd, own?.overrunUsd ?? 0);
      }
      if (this.overrunUsd > 0) this.overrunLatched = "prior overrun";
      this.refreshLedger();
      // Record the lease, and the closed reservations at once, so a second interruption before any new request cannot count them as abandoned twice.
      if (this.lease) this.persist(true);
    });
  }

  /** The file that holds this run id's lease and whose lock serializes its writes: the shared ledger, else the run record. */
  private get authorityPath(): string | undefined {
    return this.options.ledgerPath ?? this.options.runRecordPath;
  }

  /** The lease owner recorded in the authority file. Call with the lock held. */
  private recordedOwner(): LeaseOwner | undefined {
    const { ledgerPath, runRecordPath } = this.options;
    if (ledgerPath) return readLedger(ledgerPath, this.ledgerCeiling()).runs[this.runId]?.owner;
    return readRunRecord(runRecordPath)?.owner;
  }

  /** Refuse to act unless this guard still holds its lease. Call with the lock held. */
  private assertLease(): void {
    if (this.closed) throw new BudgetLeaseError(`the spending guard for run ${this.runId} is closed`);
    if (!this.lease) return;
    if (this.recordedOwner()?.token !== this.lease.token) throw new BudgetLeaseError(`run ${this.runId} is no longer owned by this guard (its lease was replaced); refusing to spend or record under it`);
  }

  /**
   * Release this guard's lease on its run id (idempotent). Spend and open reservations stay recorded; a later guard for the run id resumes from them.
   * The guard refuses every request afterwards.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (!this.lease) return;
    this.locking(() => {
      if (this.recordedOwner()?.token !== this.lease!.token) return;
      const { ledgerPath, runRecordPath } = this.options;
      if (ledgerPath) {
        const ledger = readLedger(ledgerPath, this.ledgerCeiling());
        delete ledger.runs[this.runId]!.owner;
        writeAtomic(ledgerPath, ledger);
      }
      const record = readRunRecord(runRecordPath);
      if (record?.owner) {
        delete record.owner;
        writeAtomic(runRecordPath!, record);
      }
    });
  }

  private ledgerCeiling(): number {
    return this.options.ledgerCeilingUsd ?? this.options.maxCostUsd;
  }

  /** Run `fn` holding the authority file's lock (a no-op wrapper without a ledger or run record, or when already held). */
  private locking<T>(fn: () => T): T {
    const path = this.authorityPath;
    if (!path || this.locked) return fn();
    return withLedgerLock(path, () => {
      this.locked = true;
      try {
        return fn();
      } finally {
        this.locked = false;
      }
    });
  }

  /** Re-read the other runs' committed and pending spend; this run's limit is what the shared ceiling leaves of it. Call with the lock held. */
  private refreshLedger(): void {
    const { ledgerPath } = this.options;
    if (!ledgerPath) return;
    const ledger = readLedger(ledgerPath, this.ledgerCeiling());
    this.prior = Object.entries(ledger.runs).filter(([id]) => id !== this.runId).reduce((sum, [, r]) => sum + r.committedUsd + r.pendingUsd, 0);
    this.limit = Math.max(0, Math.min(this.options.maxCostUsd, Math.min(this.ledgerCeiling(), ledger.ceilingUsd) - this.prior));
  }

  /** This run's limit as of the last ledger read: its own cap, reduced by what other runs sharing the ledger have committed or reserved. */
  get limitUsd(): number {
    return this.limit;
  }

  /** Other runs' committed and pending spend as of the last ledger read. */
  get priorLedgerUsd(): number {
    return this.prior;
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
      ...(this.abandoned ? { abandoned: this.abandoned, abandonedUsd: this.abandonedUsd } : {}),
      ...(this.overruns || this.overrunUsd ? { overruns: this.overruns, overrunUsd: this.overrunUsd } : {}),
    };
  }

  remainingUsd(): number {
    const s = this.snapshot();
    return this.limitUsd - s.committedUsd - s.pendingUsd;
  }

  /** Pricing for an identity: its own schedule when it is an additional identity, otherwise the primary schedule. */
  private pricingFor(identity?: string): ModelPricing {
    return (identity && identity !== this.options.authorizedModel ? this.priced.get(identity)?.pricing : undefined) ?? this.options.pricing;
  }

  /** Throw unless `identity` is authorized (when accounting is identity-bound) and its pricing object is unchanged. */
  private assertPriced(identity: string | undefined, what: string): void {
    if (!this.options.authorizedModel) return;
    const entry = identity ? this.priced.get(identity) : undefined;
    if (!entry) throw new Error(`provider accounting refused ${what} ${identity ?? "(unknown)"}; authorized model is ${[...this.priced.keys()].join(", ")}`);
    if (pricingFingerprint(entry.input) !== entry.fingerprint) throw new Error("provider accounting refused a request because the authorized pricing identity changed");
  }

  private rates(inputTokens: number, identity?: string): { input: number; cached: number; cacheWrite: number; output: number } {
    const p = this.pricingFor(identity);
    const long = p.longContextThreshold !== undefined && inputTokens > p.longContextThreshold;
    const input = long ? p.longInputPer1M ?? p.inputPer1M : p.inputPer1M;
    const output = long ? p.longOutputPer1M ?? p.outputPer1M : p.outputPer1M;
    const cached = p.cachedInputPer1M ?? p.inputPer1M;
    const cacheWrite = p.cacheWritePer1M ?? p.inputPer1M * 1.25;
    // Scale cached and cache-write rates with the long-context input multiplier.
    const scale = long && p.inputPer1M > 0 ? input / p.inputPer1M : 1;
    return { input, cached: cached * scale, cacheWrite: cacheWrite * scale, output };
  }

  /**
   * FNXC:AutonomousRunBudget 2026-12-22-19:40:
   * Upper bound on input tokens: the UTF-8 byte length of the serialized request (at most one token per byte), replacing the former bytes/3 average that was not a proven bound.
   */
  static estimateInputTokens(payload: unknown): number {
    return Buffer.byteLength(JSON.stringify(payload) ?? "", "utf8");
  }

  /** Reserve worst-case cost for one request, or refuse it. */
  reserve(estimatedInputTokens: number, maxOutputTokens: number, modelIdentity?: string): Reservation {
    return this.locking(() => {
      this.assertLease();
      this.refreshLedger();
      return this.reserveLocked(estimatedInputTokens, maxOutputTokens, modelIdentity);
    });
  }

  private reserveLocked(estimatedInputTokens: number, maxOutputTokens: number, modelIdentity?: string): Reservation {
    const r = this.rates(estimatedInputTokens, modelIdentity);
    // Any input token may be billed as a cache write, so reserve at the higher of the two rates.
    const usd = (estimatedInputTokens * Math.max(r.input, r.cached, r.cacheWrite) + maxOutputTokens * r.output) / 1_000_000;
    if (this.overrunLatched) {
      this.refusedCount += 1;
      this.persist();
      throw new BudgetExceededError(`${BUDGET_OVERRUN} earlier in this run (${this.overrunLatched}); no further requests are authorized`);
    }
    if (!Number.isFinite(usd) || usd < 0 || !Number.isFinite(this.remainingUsd()) || usd > this.remainingUsd() + 1e-12) {
      this.refusedCount += 1;
      this.persist();
      throw new BudgetExceededError(`request reservation $${usd.toFixed(6)} exceeds remaining budget $${Math.max(0, this.remainingUsd()).toFixed(6)} (limit $${this.limitUsd.toFixed(4)})`);
    }
    const reservation: Reservation = { id: this.nextId++, usd, estimatedInputTokens, maxOutputTokens, ...(modelIdentity ? { modelIdentity } : {}) };
    this.pending.set(reservation.id, reservation);
    this.persist();
    return reservation;
  }

  /** Cost of reported usage at the configured prices. */
  costOf(usage: SettleUsage, modelIdentity?: string): number {
    const input = usage.input ?? 0;
    const cacheRead = usage.cacheRead ?? 0;
    const cacheWrite = usage.cacheWrite ?? 0;
    const r = this.rates(input + cacheRead + cacheWrite, modelIdentity);
    const computed = (input * r.input + cacheWrite * r.cacheWrite + cacheRead * r.cached + (usage.output ?? 0) * r.output) / 1_000_000;
    return Math.max(computed, usage.costUsd ?? 0);
  }

  /**
   * Replace the oldest pending reservation with actual cost. Without usage the reservation is kept in full (the provider may still bill an errored request).
   */
  settle(usage: SettleUsage | undefined, reservationId?: number, modelIdentity?: string): number {
    const settledModel = usage?.modelIdentity ?? modelIdentity;
    if (this.options.authorizedModel && !this.priced.has(settledModel ?? "")) {
      throw new Error(`provider accounting refused settlement for model ${settledModel ?? "(unknown)"}; authorized model is ${[...this.priced.keys()].join(", ")}`);
    }
    return this.locking(() => {
      this.assertLease();
      return this.settleLocked(usage, reservationId, settledModel);
    });
  }

  private settleLocked(usage: SettleUsage | undefined, reservationId?: number, settledModel?: string): number {
    const id = reservationId ?? [...this.pending.keys()][0];
    if (id === undefined) return 0;
    const reservation = this.pending.get(id);
    if (!reservation) return 0;
    // A settlement is priced by the identity its reservation was made for; a different settled identity is refused rather than priced at another schedule.
    if (this.options.authorizedModel && reservation.modelIdentity && settledModel && settledModel !== reservation.modelIdentity) {
      throw new Error(`provider accounting refused settlement for model ${settledModel}; reservation ${id} was made for ${reservation.modelIdentity}`);
    }
    this.pending.delete(id);
    const hasUsage = usage !== undefined && ((usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)) > 0;
    const valid = usage && [usage.input, usage.cacheRead, usage.cacheWrite, usage.output, usage.costUsd].every(v => v === undefined || (Number.isFinite(v) && v >= 0));
    const reported = valid && hasUsage ? this.costOf(usage, reservation.modelIdentity) : undefined;
    const cost = reported !== undefined && Number.isFinite(reported) ? reported
      : Math.max(reservation.usd, Number.isFinite(usage?.costUsd) ? usage!.costUsd! : 0);
    // What was billed is recorded in full either way; spend above the reservation is also recorded as an overrun and stops the guard.
    this.committed += cost;
    this.settledCount += 1;
    // FNXC:AutonomousRunBudget 2026-12-22-02:02: unknown usage retains the full
    // reservation as spend, with the same abandoned accounting as crash recovery.
    if (reported === undefined || !Number.isFinite(reported)) {
      this.abandoned += 1;
      this.abandonedUsd += cost;
    }
    const excess = cost - reservation.usd;
    if (excess > 1e-12) {
      this.overruns += 1;
      this.overrunUsd += excess;
      this.overrunLatched = `request ${id}: actual $${cost.toFixed(6)} > reserved $${reservation.usd.toFixed(6)}`;
      this.persist();
      throw new BudgetOverrunError(cost, reservation.usd, this.committed, this.limitUsd);
    }
    this.persist();
    return cost;
  }

  /** Write the run record and the ledger entry. Call with the lock held; `acquire` records this guard as the lease owner instead of checking it. */
  private persist(acquire = false): void {
    if (!acquire) this.assertLease();
    const snapshot = this.snapshot();
    this.onChange?.(snapshot);
    const { ledgerPath, runRecordPath } = this.options;
    const owner = this.lease && !this.closed ? { owner: this.lease } : {};
    if (runRecordPath) {
      const { committedUsd, pendingUsd, reservations, settled, refused, abandoned, abandonedUsd, overruns, overrunUsd } = snapshot;
      writeAtomic(runRecordPath, { committedUsd, pendingUsd, reservations, settled, refused, ...(abandoned ? { abandoned, abandonedUsd } : {}), ...(overruns || overrunUsd ? { overruns, overrunUsd } : {}), ...owner } satisfies RunRecord);
    }
    if (!ledgerPath) return;
    // Called with the lock held (reserve, settle, construction), so this read-modify-write cannot lose another run's update, and the lease check above cannot go stale before the write.
    const ledger = readLedger(ledgerPath, this.ledgerCeiling());
    ledger.runs[this.runId] = { committedUsd: snapshot.committedUsd, pendingUsd: snapshot.pendingUsd, updatedAt: new Date().toISOString(), ...(snapshot.overrunUsd ? { overrunUsd: snapshot.overrunUsd } : {}), ...owner };
    writeAtomic(ledgerPath, ledger);
  }

  /** Pre-transport step for one request: cap the output-token field, then reserve (or throw) before it leaves the process. */
  guardPayload(payload: Record<string, unknown>, modelIdentity?: string): Record<string, unknown> {
    return this.guardRequest(payload, modelIdentity).payload;
  }

  /**
   * FNXC:AutonomousRunBudget 2026-12-21-03:31:
   * guardPayload plus the reservation id, for requests that settle by id rather than oldest-first (context-compaction summaries run outside the turn's message stream).
   */
  guardRequest(payload: Record<string, unknown>, modelIdentity?: string): { payload: Record<string, unknown>; reservationId: number } {
    this.assertPriced(modelIdentity, "model");
    if (pricingFingerprint(this.inputPricing) !== this.pricingIdentity) {
      throw new Error("provider accounting refused a request because the authorized pricing identity changed");
    }
    // FNXC:AutonomousRunBudget 2026-12-21-21:51: authorize the serialized value after hooks and detach nested mutable references.
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("invalid provider payload");
    if (this.options.authorizedModel) assertPayloadModel(modelIdentity!, payload);
    const capped = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
    if (!capped || typeof capped !== "object" || Array.isArray(capped)) throw new Error("invalid serialized payload");
    if (this.options.authorizedModel) assertPayloadModel(modelIdentity!, capped);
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
    const body = JSON.stringify(capped);
    const reservation = this.reserve(Buffer.byteLength(body, "utf8"), cap, modelIdentity);
    reservation.modelIdentity = modelIdentity;
    reservation.pricingIdentity = modelIdentity && this.priced.has(modelIdentity) ? this.priced.get(modelIdentity)!.fingerprint : this.pricingIdentity;
    reservation.requestIdentity = createHash("sha256").update(JSON.stringify(capped)).digest("hex");
    return { payload: freezeRequest(capped), reservationId: reservation.id };
  }

  /** Consume the exact approved bytes once, immediately before entering the HTTP client. */
  takeDispatch(id: number, identity: string, body: string): void {
    const reservation = this.pending.get(id);
    const entry = this.priced.get(identity);
    if (!reservation || !this.options.authorizedModel || !entry ||
        identity !== reservation.modelIdentity || pricingFingerprint(entry.input) !== reservation.pricingIdentity || pricingFingerprint(this.inputPricing) !== this.pricingIdentity ||
        createHash("sha256").update(body).digest("hex") !== reservation.requestIdentity) {
      throw new Error("provider accounting refused a changed, missing or reused dispatch reservation");
    }
    this.assertLease();
    delete reservation.requestIdentity;
  }
}

function freezeRequest<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeRequest(child);
    Object.freeze(value);
  }
  return value;
}

/** True when a price schedule is reliable enough for provider accounting (positive input/output, valid optional rates). */
function validPricing(p: ModelPricing): boolean {
  return [p.inputPer1M, p.outputPer1M].every(v => Number.isFinite(v) && v > 0) &&
    !Object.entries(p).some(([key, value]) => value !== undefined && (!Number.isFinite(value) || (key === "cachedInputPer1M" || key === "cacheWritePer1M" ? value < 0 : value <= 0)));
}

function pricingFingerprint(pricing: ModelPricing): string {
  return createHash("sha256").update(JSON.stringify(Object.keys(pricing).sort().map((key) => [key, pricing[key as keyof ModelPricing]]))).digest("hex");
}

/** The provider/model object selects the transport; request fields that can override it must agree before reservation or dispatch. */
function assertPayloadModel(authorizedIdentity: string, payload: Record<string, unknown>): void {
  const separator = authorizedIdentity.indexOf("/");
  const provider = authorizedIdentity.slice(0, separator);
  const modelId = authorizedIdentity.slice(separator + 1);
  if (["modelId", "model_id", "models", "deployment", "deployment_id", "baseURL", "baseUrl", "extra_body", "service_tier"].some(k => Object.hasOwn(payload, k)) ||
      (Object.hasOwn(payload, "n") && payload.n !== 1)) throw new Error("unsupported provider routing or billing override");
  if (!Object.hasOwn(payload, "model") || payload.model !== modelId) {
    throw new Error(`provider accounting refused outgoing request model ${String(payload.model)}; authorized model is ${modelId}`);
  }
  if (Object.hasOwn(payload, "provider") && payload.provider !== provider) {
    throw new Error(`provider accounting refused outgoing request provider ${String(payload.provider)}; authorized provider is ${provider}`);
  }
}
