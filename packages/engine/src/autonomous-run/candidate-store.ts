/**
 * FNXC:AutonomousRunPersistence 2026-12-23-21:00:
 * Candidate code must remain reconstructable after a failed, rejected, escalated, or interrupted run so independent acceptance can examine the exact base and patch. Persist the patch and its identity atomically, and keep acceptance status separate from delivery status.
 */
import { createHash, randomBytes } from "node:crypto";
import { open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { replaceCheckpoint } from "./checkpoint-store.js";
import { baseTreeSha, stagedCandidateArtifact, type Workspace } from "./workspace.js";

export type CandidateDisposition = "in_progress" | "interrupted" | "success" | "failed" | "blocked" | "unapproved" | "review_escalated" | "stalled" | "budget_exhausted" | "timed_out" | "tradeoff_required";

export interface CandidateSnapshotInput {
  runDir: string;
  runId: string;
  task: string;
  arm: string;
  createdAt: string;
  phase: string;
  models: Record<string, string>;
  modelConfig: {
    budget?: Record<string, unknown>;
    reasoning?: unknown;
    verifyCommand?: string;
    installCommand?: string;
    scopeDigest?: string;
    delivery?: { push: boolean; pr: boolean; draftPr: boolean };
  };
  workspace: Workspace;
  disposition: CandidateDisposition;
  commit?: string;
  verification: Array<{ command: string; exitCode: number | null; timedOut: boolean; passed: boolean }>;
  reviews: Array<{ round: number; verdict: string; summary: string; escalation?: string }>;
  /** Reviewer approval of a fingerprinted tree, independent of delivery outcome. */
  approval?: CandidateApproval;
  delivery?: CandidateDelivery;
  /** Set when an operator or CI signal stopped the process; the run stays resumable. */
  interrupted?: { signal: string; at: string };
}

/**
 * FNXC:AutonomousRunPersistence 2026-12-23-22:55:
 * An approved candidate whose publication failed (push rejected, PR refused, network loss) must stay identifiable as approved so it can be re-delivered without re-running the model.
 * `accepted` stays true only for a fully successful run; `approval` and `delivery` record the review verdict and publication result separately.
 */
export interface CandidateApproval { diffSha256: string; round: number; at: string; tree?: string }
export type CandidateDeliveryStatus = "not_requested" | "pending" | "skipped" | "pushed" | "pr_opened" | "failed";
export interface CandidateDelivery {
  status: CandidateDeliveryStatus;
  requested: { push: boolean; pr: boolean; draftPr: boolean };
  branch?: string;
  baseBranch?: string;
  deliveredAs?: "verified" | "unverified";
  prUrl?: string;
  /** Bounded failure text when publication was attempted and failed. */
  error?: string;
}

export interface CandidateSnapshot {
  schemaVersion: 2;
  runId: string;
  task: string;
  taskSha256: string;
  arm: string;
  createdAt: string;
  phase: string;
  runExitCode: number | null;
  models: Record<string, string>;
  modelConfigSha256: string;
  repo: string;
  baseCommit: string;
  baseTreeSha: string;
  candidateTreeSha: string;
  patchPath: string | null;
  patchSha256: string | null;
  patchSizeBytes: number;
  candidateSha256: string;
  updatedAt: string;
  disposition: CandidateDisposition;
  accepted: boolean;
  commit?: string;
  verification: CandidateSnapshotInput["verification"];
  reviews: CandidateSnapshotInput["reviews"];
  approved: boolean;
  approval?: CandidateApproval;
  delivery?: CandidateDelivery;
  interrupted?: { signal: string; at: string };
  diagnostics: { state: "state.json"; events: "events.jsonl"; report: "report.md" };
}

export type CandidateWriteStage = "synced-temp" | "renamed";
export interface CandidateWriteHooks {
  /** Synthetic fault injection for durability tests only. */
  afterStage?(stage: CandidateWriteStage): Promise<void> | void;
}

/** Replace candidate.patch without exposing a truncated file after interruption. */
export async function replaceCandidatePatch(path: string, contents: string | Buffer, hooks?: CandidateWriteHooks): Promise<void> {
  const dir = dirname(path);
  const temp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  let handle;
  let renamed = false;
  try {
    handle = await open(temp, "wx", 0o600);
    if (typeof contents === "string") await handle.writeFile(contents, "utf8");
    else await handle.writeFile(contents);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await hooks?.afterStage?.("synced-temp");
    await rename(temp, path);
    renamed = true;
    const parent = await open(dir, "r");
    try { await parent.sync(); }
    finally { await parent.close(); }
    await hooks?.afterStage?.("renamed");
  } finally {
    await handle?.close().catch(() => {});
    if (!renamed) await rm(temp, { force: true }).catch(() => {});
  }
}

/** Persist a patch and tree identity captured from one private Git staging. */
export async function persistCandidateSnapshot(input: CandidateSnapshotInput): Promise<CandidateSnapshot> {
  const [staged, recordedBaseTreeSha] = await Promise.all([
    stagedCandidateArtifact(input.workspace),
    baseTreeSha(input.workspace),
  ]);
  const { patch, fingerprint: candidateSha256, tree: candidateTreeSha } = staged;

  const runExitCode = input.disposition === "success" ? 0 : input.disposition === "in_progress" || input.disposition === "interrupted" ? null : 1;
  const modelConfigSha256 = createHash("sha256").update(canonicalJson({ models: input.models, ...input.modelConfig })).digest("hex");

  const patchPath = patch.length ? join(input.runDir, `candidate-${candidateSha256}.patch`) : null;
  if (patch.length && patchPath) {
    /*
    FNXC:AutonomousRunPersistence 2026-12-24-10:10:
    Durability audit (DealSpec#23 sprint item 3, corrupted artifacts): a content-addressed patch whose bytes no longer hash to its filename (disk corruption, an external writer) used to throw on every later snapshot, so the run could no longer persist any candidate, including at cancellation.
    The staged bytes in hand hash to that filename by construction, so the file is atomically rewritten from them; every manifest that named this path becomes true again and no other evidence is touched.
    A file that cannot be read for any reason other than absence still fails closed.
    */
    let existing: Buffer | undefined;
    try {
      existing = await readFile(patchPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (!existing || createHash("sha256").update(existing).digest("hex") !== candidateSha256) await replaceCandidatePatch(patchPath, patch);
  }
  const snapshot: CandidateSnapshot = {
    schemaVersion: 2,
    runId: input.runId,
    task: input.task,
    taskSha256: createHash("sha256").update(input.task).digest("hex"),
    arm: input.arm,
    createdAt: input.createdAt,
    phase: input.phase,
    runExitCode,
    models: input.models,
    modelConfigSha256,
    repo: input.workspace.repo,
    baseCommit: input.workspace.baseCommit,
    baseTreeSha: recordedBaseTreeSha,
    candidateTreeSha,
    patchPath,
    patchSha256: patch.length ? candidateSha256 : null,
    patchSizeBytes: patch.length,
    candidateSha256,
    updatedAt: new Date().toISOString(),
    disposition: input.disposition,
    accepted: input.disposition === "success",
    ...(input.commit ? { commit: input.commit } : {}),
    verification: input.verification,
    reviews: input.reviews,
    approved: Boolean(input.approval),
    ...(input.approval ? { approval: input.approval } : {}),
    ...(input.delivery ? { delivery: input.delivery } : {}),
    ...(input.interrupted ? { interrupted: input.interrupted } : {}),
    diagnostics: { state: "state.json", events: "events.jsonl", report: "report.md" },
  };
  await replaceCheckpoint(join(input.runDir, "candidate.json"), snapshot);
  // candidate.json is authoritative: it switches only after the immutable patch exists. candidate.patch is a convenient current-version alias.
  if (patch.length) await replaceCandidatePatch(join(input.runDir, "candidate.patch"), patch);
  else await rm(join(input.runDir, "candidate.patch"), { force: true });
  return snapshot;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
