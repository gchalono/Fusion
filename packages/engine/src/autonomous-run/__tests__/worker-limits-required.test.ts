/**
 * FNXC:AutonomousRunSandbox 2026-12-21-23:55:
 * Master mandate priority 4, fail closed: a run whose verified OS sandbox has no enforced cgroup delegation never starts a model session or repository command.
 * The negative case strips the limits from the real host capability; the positive control runs the same pipeline on the unmodified capability, so the refusal is attributable to the missing limits alone.
 * Both need a host with a working sandbox and a `fusion-workers` delegation, like every other real pipeline run.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { MAX_CONCURRENT_RUNS, RUN_LIMITS, WORKER_LIMITS } from "../worker-limits.js";
import { VALUE_TASK, valueFixture } from "./value-cli-fixture.js";

const control = vi.hoisted(() => ({ stripLimits: false }));
vi.mock("../sandbox.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sandbox.js")>();
  return { ...actual, commandSandbox: async () => {
    const capability = await actual.commandSandbox();
    return control.stripLimits ? { ...capability, limits: undefined } : capability;
  } };
});

async function run() {
  const fx = valueFixture({ criteria: ["value.txt contains 42"] });
  const sessions: string[] = [];
  const result = await runAutonomousTask({
    repo: fx.remote, task: VALUE_TASK, sourceScope: fx.scope, runsRoot: mkdtempSync(join(tmpdir(), "fusion-limits-runs-")),
    isolatePython: false, repoMap: false, browserReview: false, differential: false, push: false,
    agentFactory: async (options) => {
      sessions.push(options.role);
      // Ends the run at planning: only the isolation verdict is under test.
      return { role: options.role, prompt: async () => ({ text: "", stopReason: "stop", toolCalls: 0, continuations: 0, error: "stop here" }), usage: () => emptyUsage(), dispose: async () => {} } as unknown as RoleAgent;
    },
  });
  return { state: result.state as RunState, sessions };
}

it("refuses to start without enforced worker limits, and records the limits it ran under otherwise", async () => {
  control.stripLimits = true;
  const refused = await run();
  expect(refused.state.outcome).toBe("failed");
  expect(refused.state.failureReason).toMatch(/^refusing to start untrusted repository execution without enforced worker resource limits: no fusion-workers cgroup delegation/);
  expect(refused.state.commandSandbox?.limits).toBeUndefined();
  expect(refused.sessions).toEqual([]);
  expect(refused.state.completedPhases).not.toContain("planning");

  control.stripLimits = false;
  const allowed = await run();
  expect(allowed.state.failureReason).toBe("planner model error: stop here");
  expect(allowed.sessions).toEqual(["planner"]);
  expect(allowed.state.commandSandbox?.limits).toEqual({ cgroup: expect.stringMatching(/^v[12]$/), ...WORKER_LIMITS, run: RUN_LIMITS, maxConcurrentRuns: MAX_CONCURRENT_RUNS });
});
