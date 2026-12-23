/**
 * FNXC:AutonomousRunPersistence 2026-12-23-21:00:
 * Candidate code must remain reconstructable after a failed, rejected, escalated, or interrupted run so independent acceptance can examine the exact base and patch. Persist the patch and its identity atomically, and keep acceptance status separate from delivery status.
 */
import { createHash, randomBytes } from "node:crypto";
import { access, open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { replaceCheckpoint } from "./checkpoint-store.js";
import { baseTreeSha, binaryDiffAgainstBase, stagedCandidate, type Workspace } from "./workspace.js";

export type CandidateDisposition = "in_progress" | "success" | "failed" | "blocked" | "unapproved" | "review_escalated" | "stalled" | "budget_exhausted" | "timed_out" | "tradeoff_required";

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
  diagnostics: { state: "state.json"; events: "events.jsonl"; report: "report.md" };
}

export type CandidateWriteStage = "synced-temp" | "renamed";
export interface CandidateWriteHooks {
  /** Synthetic fault injection for durability tests only. */
  afterStage?(stage: CandidateWriteStage): Promise<void> | void;
}

/** Replace candidate.patch without exposing a truncated file after interruption. */
export async function replaceCandidatePatch(path: string, contents: string, hooks?: CandidateWriteHooks): Promise<void> {
  const dir = dirname(path);
  const temp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  let handle;
  let renamed = false;
  try {
    handle = await open(temp, "wx", 0o600);
    await handle.writeFile(contents, "utf8");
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

/** Persist a stable patch/fingerprint pair; retry if the workspace changes between the two private Git reads. */
export async function persistCandidateSnapshot(input: CandidateSnapshotInput): Promise<CandidateSnapshot> {
  let patch = "";
  let candidateSha256 = "";
  let recordedBaseTreeSha = "";
  let candidateTreeSha = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const [candidatePatch, staged, baseTree] = await Promise.all([
      binaryDiffAgainstBase(input.workspace),
      stagedCandidate(input.workspace),
      baseTreeSha(input.workspace),
    ]);
    const patchSha256 = createHash("sha256").update(candidatePatch).digest("hex");
    if (patchSha256 !== staged.fingerprint) continue;
    patch = candidatePatch;
    candidateSha256 = staged.fingerprint;
    recordedBaseTreeSha = baseTree;
    candidateTreeSha = staged.tree;
    break;
  }
  if (!candidateSha256) throw new Error("candidate changed while its persistent snapshot was being captured");

  const runExitCode = input.disposition === "success" ? 0 : input.disposition === "in_progress" ? null : 1;
  const modelConfigSha256 = createHash("sha256").update(canonicalJson({ models: input.models, ...input.modelConfig })).digest("hex");

  const patchPath = patch ? join(input.runDir, `candidate-${candidateSha256}.patch`) : null;
  if (patch && patchPath) {
    try {
      await access(patchPath);
      const existing = await readFile(patchPath);
      if (createHash("sha256").update(existing).digest("hex") !== candidateSha256) throw new Error("content-addressed candidate patch does not match its filename");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await replaceCandidatePatch(patchPath, patch);
    }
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
    patchSha256: patch ? candidateSha256 : null,
    patchSizeBytes: Buffer.byteLength(patch, "utf8"),
    candidateSha256,
    updatedAt: new Date().toISOString(),
    disposition: input.disposition,
    accepted: input.disposition === "success",
    ...(input.commit ? { commit: input.commit } : {}),
    verification: input.verification,
    reviews: input.reviews,
    diagnostics: { state: "state.json", events: "events.jsonl", report: "report.md" },
  };
  await replaceCheckpoint(join(input.runDir, "candidate.json"), snapshot);
  // candidate.json is authoritative: it switches only after the immutable patch exists. candidate.patch is a convenient current-version alias.
  if (patch) await replaceCandidatePatch(join(input.runDir, "candidate.patch"), patch);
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
