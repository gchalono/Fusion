// FNXC:AutonomousRunBudget 2026-12-22-02:01: only unit tests import this worker double.
import type { runSandboxed as realRun } from "../sandbox.js";

export const workerState = {
  kind: "unshare" as "unshare" | "none",
  calls: [] as Parameters<typeof realRun>[],
  implementation: async (): ReturnType<typeof realRun> => ({
    exitCode: 0, timedOut: false, output: "worker result", durationMs: 1, command: "test",
  }),
};
export async function commandSandbox() {
  return { kind: workerState.kind, executable: "/synthetic/unshare" };
}
export const runSandboxed: typeof realRun = async (...args) => {
  workerState.calls.push(args);
  return workerState.implementation(...args);
};
