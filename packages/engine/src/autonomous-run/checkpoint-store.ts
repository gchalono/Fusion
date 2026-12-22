/** Crash-consistent, same-directory replacement of the controller-owned run state.
 *
 * A short write, ENOSPC, process SIGKILL or malformed JSON while writing a
 * temporary file must not corrupt the last complete state.json checkpoint.
 * Do not silently fall back to an older checkpoint: unknown paid-model or Git
 * side effects require explicit reconciliation.
 */
import { randomBytes } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export type CheckpointStage = "synced-temp" | "renamed";
export interface CheckpointFaultHooks {
  /** Synthetic failure injection only. Never supplied by production callers. */
  afterStage?(stage: CheckpointStage): Promise<void> | void;
}

export async function replaceCheckpoint(path: string, value: unknown, hooks?: CheckpointFaultHooks): Promise<void> {
  const dir = dirname(path);
  const temp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  let handle;
  let renamed = false;
  try {
    const body = JSON.stringify(value, null, 2) + "\n";
    handle = await open(temp, "wx", 0o600);
    await handle.writeFile(body, { encoding: "utf8" });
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
