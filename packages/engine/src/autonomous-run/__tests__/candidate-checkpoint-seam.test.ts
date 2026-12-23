/**
 * FNXC:AutonomousRunRecovery 2026-12-23-22:59:
 * The controller checkpoint (state.json) decides on resume which model turns already happened, so a candidate snapshot must never block, delay or replace it.
 * Before this seam, save() staged and wrote the candidate snapshot first: a failing snapshot (ENOSPC, a busy workspace) threw out of save(), the completed turn's accounting never reached state.json and the run itself rejected, so a resume would replay a paid turn.
 * These cases run a real run whose planner returns a recoverable provider error, with the candidate store replaced by a controllable stand-in.
 * Needs the delegated fusion-workers cgroup, like provider-errors.test.ts.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRoleAgent, emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const store = vi.hoisted(() => ({ fail: false, dispositions: [] as string[], active: 0, maxActive: 0 }));

vi.mock("../candidate-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../candidate-store.js")>();
  return {
    ...actual,
    persistCandidateSnapshot: vi.fn(async (input: { disposition: string }) => {
      store.active++;
      store.maxActive = Math.max(store.maxActive, store.active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 5));
        store.dispositions.push(input.disposition);
        if (store.fail) throw new Error("ENOSPC: no space left on device, write candidate.patch");
        return {};
      } finally {
        store.active--;
      }
    }),
  };
});

async function runWithRecoverablePlannerError() {
  const events: string[] = [];
  const runsRoot = mkdtempSync(join(tmpdir(), "fusion-candidate-seam-runs-"));
  const fx = valueFixture({ bare: false });
  const result = await runAutonomousTask({
    repo: fx.remote,
    task: VALUE_TASK,
    sourceScope: fx.scope,
    runsRoot,
    isolatePython: false,
    repoMap: false,
    browserReview: false,
    differential: false,
    agentFactory: async (options) => {
      if (options.role !== "planner") return createRoleAgent(options);
      return {
        role: "planner",
        prompt: async () => ({ text: "", stopReason: "error", toolCalls: 0, continuations: 0, error: "503 Service Unavailable: upstream overloaded" }),
        usage: () => emptyUsage(),
        dispose: async () => {},
      } as unknown as RoleAgent;
    },
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  const runId = readdirSync(runsRoot).filter((name) => !name.startsWith("."))[0]!;
  const onDisk = JSON.parse(readFileSync(join(runsRoot, runId, "state.json"), "utf8")) as RunState;
  return { state: result.state as RunState, onDisk, events, runDir: join(runsRoot, runId) };
}

describe("candidate snapshots never block the controller checkpoint", () => {
  beforeEach(() => {
    store.fail = false;
    store.dispositions = [];
    store.active = 0;
    store.maxActive = 0;
  });

  it("records a completed turn in state.json and finishes the run when every candidate snapshot fails", async () => {
    store.fail = true;
    const { state, onDisk, events } = await runWithRecoverablePlannerError();
    // The run ended through its own failure path (recoverable provider error), not through the snapshot error.
    expect(state).toMatchObject({ outcome: "failed", failureRecoverable: true });
    expect(state.failureReason).toContain("planner model error: 503");
    // The planner turn reached the durable checkpoint, so a resume knows it happened.
    expect(onDisk.turns?.filter((turn) => turn.role === "planner")).toHaveLength(1);
    expect(onDisk.outcome).toBe("failed");
    expect(store.dispositions.length).toBeGreaterThan(0);
    expect(events.some((e) => e.startsWith("candidate-checkpoint-error:") && e.includes("ENOSPC"))).toBe(true);
  });

  it("serializes snapshots and ends with one carrying the terminal disposition", async () => {
    const { state, onDisk, runDir } = await runWithRecoverablePlannerError();
    expect(state.outcome).toBe("failed");
    expect(onDisk.turns?.filter((turn) => turn.role === "planner")).toHaveLength(1);
    expect(store.maxActive).toBe(1);
    expect(store.dispositions.at(-1)).toBe("failed");
    expect(existsSync(join(runDir, "state.json"))).toBe(true);
  });
});
