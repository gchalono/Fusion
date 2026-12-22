// FNXC:AutonomousRunBudget 2026-12-22-02:01: only unit tests import this worker double.
import type { CgroupDelegation } from "../worker-limits.js";
import type { runSandboxed as realRun } from "../sandbox.js";

export const workerState = {
  kind: "unshare" as "unshare" | "none",
  calls: [] as Parameters<typeof realRun>[],
  implementation: async (..._args: Parameters<typeof realRun>): ReturnType<typeof realRun> => ({
    exitCode: 0, timedOut: false, output: "worker result", durationMs: 1, command: "test",
  }),
};
export async function commandSandbox() {
  return { kind: workerState.kind, executable: "/synthetic/unshare", limits: { version: 2 as const, roots: { unified: "/synthetic/delegation" } } };
}
export const runSandboxed: typeof realRun = async (...args) => {
  workerState.calls.push(args);
  return workerState.implementation(...args);
};


// Only admission is replaced for the errored-planner test. No untrusted command runs.
export async function mockAdmitRun(delegation: CgroupDelegation) {
  return { delegation, dirs: [], async dispose() {} };
}
export function mockBindRunGroup() {}
export async function mockRetireRunGroup() {}

export async function workerPython(): Promise<never> { throw new Error("unexpected Python worker in controller unit"); }
export function sandboxEnv(): never { throw new Error("unexpected worker environment in controller unit"); }
