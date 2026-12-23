/**
 * Offline run discovery: read existing fn run checkpoints, never start agents,
 * repair state, or initiate a model call. The engine remains the sole executor.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { RunState } from "@fusion/engine";

export interface RunSummary {
  id: string;
  phase: string;
  outcome: string;
  task: string;
  updatedAt: string;
  repo: string;
  spentUsd: number;
  reservedUsd: number;
  budgetRemainingUsd?: number;
  inputTokens: number;
  outputTokens: number;
  toolCalls: number;
  failedVerifications: number;
  /** Only the current loop's actual emitted repair count, when checkpointed. */
  currentRepairAttempts?: number;
  checks: { passed: number; failed: number };
  reviews: number;
  branch?: string;
  prUrl?: string;
  failureReason?: string;
}

const safe = (value: unknown, limit = 160): string =>
  String(value ?? "")
    .replace(/(https?:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi, "$1[credentials]@")
    .replace(/((?:api[_-]?key|access[_-]?token|token|password|secret)=)[^\s&]+/gi, "$1[redacted]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|sk-[A-Za-z0-9_-]{10,})\b/g, "[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/[\x00-\x1f\x7f\x1b]/g, " ").slice(0, limit);

function counter(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`invalid saved ${label}`);
  return value;
}

function summary(state: RunState): RunSummary {
  const usage = Object.values(state.usage ?? {});
  const spent = usage.reduce((n, u) => n + counter(u?.costUsd ?? 0, "usage cost"), 0);
  const budget = state.budget;
  const committed = budget ? counter(budget.committedUsd, "committed budget") : spent;
  const pending = budget ? counter(budget.pendingUsd, "reserved budget") : 0;
  if (budget) counter(budget.limitUsd, "budget ceiling");
  const verifications = state.verifications ?? [];
  return {
    id: safe(state.runId, 120),
    phase: safe(state.phase, 40),
    outcome: safe(state.outcome ?? "interrupted / in progress", 50),
    task: safe(state.task),
    updatedAt: safe(state.updatedAt, 40),
    repo: safe(state.repo, 160),
    spentUsd: committed,
    reservedUsd: pending,
    ...(budget ? { budgetRemainingUsd: Math.max(0, budget.limitUsd - committed - pending) } : {}),
    inputTokens: usage.reduce((n, u) => n + counter(u?.inputTokens ?? 0, "input tokens"), 0),
    outputTokens: usage.reduce((n, u) => n + counter(u?.outputTokens ?? 0, "output tokens"), 0),
    toolCalls: usage.reduce((n, u) => n + counter(u?.toolCalls ?? 0, "tool calls"), 0),
    failedVerifications: verifications.filter((v) => !v.passed).length,
    ...(state.cursor?.repairs !== undefined ? { currentRepairAttempts: counter(state.cursor.repairs, "current repair attempts") } : {}),
    checks: { passed: verifications.filter((v) => v.passed).length, failed: verifications.filter((v) => !v.passed).length },
    reviews: (state.reviews ?? []).length,
    ...(state.workspace?.branch ? { branch: safe(state.workspace.branch) } : {}),
    ...(state.prUrl ? { prUrl: safe(state.prUrl, 500) } : {}),
    ...(state.failureReason ? { failureReason: safe(state.failureReason, 300) } : {}),
  };
}

const VALID_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
export function readStoredRun(root: string, id: string): RunSummary {
  if (!VALID_ID.test(id) || id === "." || id === "..") throw new Error("invalid run id; use fn run list to discover IDs");
  const dir = join(root, id);
  const path = join(dir, "state.json");
  if (!lstatSync(dir).isDirectory()) throw new Error(`run ${id} is not a regular checkpoint directory`);
  // Bind an open descriptor to the checkpoint. Never follow a substituted
  // symlink between the metadata check and read.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let state: RunState;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`run ${id} checkpoint is not a regular file`);
    if (st.size > 2 * 1024 * 1024) throw new Error(`run ${id} checkpoint exceeds the 2 MiB inspection limit`);
    state = JSON.parse(readFileSync(fd, "utf8")) as RunState;
  } finally {
    closeSync(fd);
  }
  if (state.runId !== id || !state.updatedAt || !state.repo || !state.phase) throw new Error(`run ${id} has inconsistent checkpoint metadata`);
  return summary(state);
}

export function listStoredRuns(root: string): { runs: RunSummary[]; warnings: string[] } {
  const runs: RunSummary[] = [], warnings: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { runs, warnings };
    throw error;
  }
  for (const id of entries.sort()) {
    if (!VALID_ID.test(id) || id === "." || id === "..") continue;
    try {
      runs.push(readStoredRun(root, id));
    } catch (error) {
      // Warn instead of presenting incomplete data as a complete run inventory.
      warnings.push(`${id}: ${safe((error as Error).message, 220)}`);
    }
  }
  runs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  return { runs, warnings };
}

function usd(amount: number): string { return `$${amount.toFixed(4)}`; }
export function formatRunSummary(r: RunSummary): string {
  const budget = r.budgetRemainingUsd === undefined ? "unbounded / not reported" : usd(r.budgetRemainingUsd);
  return [
    `${r.id} | ${r.outcome} | ${r.phase} | ${r.updatedAt}`,
    `  task: ${r.task}`,
    `  repo: ${r.repo}${r.branch ? ` | branch: ${r.branch}` : ""}`,
    `  tokens: ${r.inputTokens} in / ${r.outputTokens} out | tools: ${r.toolCalls} | spent: ${usd(r.spentUsd)} + reserved ${usd(r.reservedUsd)} | remaining run cap: ${budget} (shared ledger may bind)`,
    `  tests: ${r.checks.passed} passed / ${r.checks.failed} failed | reviews: ${r.reviews}${r.currentRepairAttempts === undefined ? "" : ` | current loop repairs: ${r.currentRepairAttempts}`}`,
    ...(r.prUrl ? [`  PR: ${r.prUrl}`] : []),
    ...(r.failureReason ? [`  failure: ${r.failureReason}`] : []),
  ].join("\n");
}
