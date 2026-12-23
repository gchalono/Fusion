/**
 * FNXC:AutonomousRunBudget 2026-12-21-19:16:
 * Test helper: make a guard's run-id lease look like its process died (crash or kill) without releasing it, by pointing the recorded owner at a pid that has exited.
 * This drives the real stale-owner path a resume takes after a crash, rather than the clean release `close()` performs.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

/** A pid that belonged to a process that has already exited and been reaped. */
export function deadPid(): number {
  const pid = spawnSync(process.execPath, ["-e", ""]).pid;
  if (!pid) throw new Error("could not spawn a short-lived process");
  return pid;
}

/** Rewrite the lease owner recorded for `runId` in a ledger (`runs[runId].owner`) or a run record (`owner`) so it names a dead process. */
export function simulateCrash(path: string, runId?: string): void {
  const file = JSON.parse(readFileSync(path, "utf8")) as { owner?: { pid: number }; runs?: Record<string, { owner?: { pid: number } }> };
  const owner = runId !== undefined ? file.runs?.[runId]?.owner : file.owner;
  if (!owner) throw new Error(`no lease owner recorded in ${path}${runId !== undefined ? ` for ${runId}` : ""}`);
  owner.pid = deadPid();
  writeFileSync(path, JSON.stringify(file));
}
