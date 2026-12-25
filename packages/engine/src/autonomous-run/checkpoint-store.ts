/** Crash-consistent, same-directory replacement of the controller-owned run state.
 *
 * A short write, ENOSPC, process SIGKILL or malformed JSON while writing a
 * temporary file must not corrupt the last complete state.json checkpoint.
 * Do not silently fall back to an older checkpoint: unknown paid-model or Git
 * side effects require explicit reconciliation.
 */
import { randomBytes } from "node:crypto";
import { appendFile, open, rename, rm } from "node:fs/promises";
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

/**
 * Append one JSON event line to an append-only log (events.jsonl), first closing a torn final line.
 *
 * FNXC:AutonomousRunEvidence 2026-12-24-09:19:
 * Runtime durability audit: a hard stop (SIGKILL, host loss) during an append can leave a final line without its newline.
 * The resumed process's first event used to be appended onto that torn line, so a line-based evaluator lost the first valid post-restart event together with the torn one.
 * The torn tail is closed with a newline once per log per process, so damage is confined to the torn line itself.
 * Best effort: event logging never fails the run.
 */
export async function appendEventLine(path: string, line: string, checked: Set<string>): Promise<void> {
  try {
    if (!checked.has(path)) {
      checked.add(path);
      const handle = await open(path, "r").catch(() => undefined);
      if (handle) {
        try {
          const { size } = await handle.stat();
          if (size > 0) {
            const last = Buffer.alloc(1);
            await handle.read(last, 0, 1, size - 1);
            if (last[0] !== 0x0a) await appendFile(path, "\n");
          }
        } finally {
          await handle.close();
        }
      }
    }
    await appendFile(path, line.endsWith("\n") ? line : `${line}\n`);
  } catch {
    // Event logging is best effort; state.json is the recovery authority.
  }
}
