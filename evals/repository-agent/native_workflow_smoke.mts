/**
 * FNXC:NativeIndependentGate 2026-12-20-08:08:
 * Execute the generated fragment using native gate routing and script/command
 * seams with a fake task store, real synthetic worktree and real verifier.
 * Separately exercise native Pi launch argument resolution, without spawning
 * Pi, contacting a model, installing workflow settings or running a daemon.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { GateNodeRunner } from "../../packages/engine/src/workflow-node-runners/gate-runner.js";
import { executeScriptWorkflowStep } from "../../packages/engine/src/executor/workflow-script-step.js";
import { runConfiguredCommand } from "../../packages/engine/src/executor/configured-command.js";
import { resolveCliExecutorConfig } from "../../packages/engine/src/executor/cli-executor-config.js";
import { piAdapter } from "../../packages/engine/src/cli-agent/adapters/pi.js";
import type { Settings, TaskStore, TaskDetail, WorkflowIrNode, WorkflowStep } from "@fusion/core";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "fusion-native-gate-smoke-"));
const authority = join(root, "authority");
const evidence = join(authority, "evidence with spaces");
const candidate = join(root, "candidate");
const seedFile = join(authority, "seed");
const python = process.argv[2] ?? "python3";

function py(args: string[]) {
  const result = spawnSync(python, ["-E", "-s", "-B", ...args], {
    cwd: here, encoding: "utf8", timeout: 30_000,
    env: { PATH: process.env.PATH, HOME: "/nonexistent" },
  });
  assert.equal(result.status, 0, result.stderr || "fixture preparation failed");
  return result.stdout;
}

try {
  mkdirSync(authority, { mode: 0o700 });
  mkdirSync(evidence, { mode: 0o700 });
  writeFileSync(seedFile, "1326", { mode: 0o600 });
  py(["-c", "from pathlib import Path; import sys; from multifile_benchmark import TASKS,fixture; s=TASKS[0]; p=Path(sys.argv[1]); fixture(s,p); (p/'policy.py').write_text(s.repaired['policy.py']); (p/'service.py').write_text(s.repaired['service.py'])", candidate]);
  const fragment = JSON.parse(py([join(here, "native_workflow_config.py"), "--task",
    "order-rollup", "--seed-file", seedFile, "--evidence-dir", evidence]));
  const node = fragment.node as WorkflowIrNode;
  const settings = fragment.settings as Settings;
  const task = { id: "synthetic-native-gate", worktree: candidate } as TaskDetail;
  const store = { logEntry: async () => undefined } as unknown as TaskStore;
  const controllers = new Set<AbortController>();
  let calls = 0;
  const runner = new GateNodeRunner(async (current, live) => {
    calls++;
    const now = new Date().toISOString();
    const step: WorkflowStep = {
      id: "graph:" + current.id, name: String(current.config?.name),
      description: "", mode: "script", phase: "pre-merge", gateMode: "gate",
      prompt: "", toolMode: "readonly", scriptName: String(current.config?.scriptName),
      enabled: true, createdAt: now, updatedAt: now,
    };
    const result = await executeScriptWorkflowStep({
      store, getRunContextFor: () => undefined,
      registerConfiguredCommandController: (_, controller) => { controllers.add(controller); },
      unregisterConfiguredCommandController: (_, controller) => { controllers.delete(controller); },
      runConfiguredCommand,
    }, live, step, candidate, settings);
    return { outcome: result.success ? "success" : "failure", value: result.success ? "passed" : "failed" };
  });
  const run = () => runner.run(node, { task, context: {}, signal: undefined } as never);
  assert.equal((await run()).outcome, "success");
  assert.equal(calls, 1);
  assert.equal(controllers.size, 0);
  const files = readdirSync(evidence);
  assert.equal(files.length, 1);
  const proof = JSON.parse(readFileSync(join(evidence, files[0]!), "utf8"));
  assert.equal(proof.accepted, true);
  assert.equal(proof.passed, 12);
  assert.equal(proof.tests, 12);
  py(["-c", "from pathlib import Path; import sys; from multifile_benchmark import TASKS; (Path(sys.argv[1])/'policy.py').write_text(TASKS[0].baseline['policy.py'])", candidate]);
  assert.equal((await run()).outcome, "failure");
  assert.equal(calls, 2);
  assert.equal(controllers.size, 0);
  const second = readdirSync(evidence);
  assert.equal(second.length, 2);
  const proofs = second.map((name) => JSON.parse(readFileSync(join(evidence, name), "utf8")));
  assert.equal(proofs.filter((record) => record.accepted).length, 1);
  assert.notEqual(proofs[0].candidate, proofs[1].candidate);
  writeFileSync(join(candidate, "unauthorized.py"), "pass\n");
  assert.equal((await run()).outcome, "failure");
  assert.equal(calls, 3);
  assert.equal(readdirSync(evidence).length, 2);

  const config = resolveCliExecutorConfig({
    cliAdapterId: "pi", cliSettings: { provider: "openai", model: "gpt-6-luna" },
  });
  assert.ok(config);
  assert.equal(config.cliAdapterId, "pi");
  const launch = piAdapter.buildLaunch({ settings: config.settings ?? {}, posture: null });
  assert.deepEqual(launch, { command: "pi", args: ["--provider", "openai", "--model", "gpt-6-luna"] });
  const resume = piAdapter.buildResume!({
    settings: config.settings ?? {}, posture: null, nativeSessionId: "synthetic-session",
  });
  assert.deepEqual(resume.args, [...launch.args, "--session", "synthetic-session"]);
  process.stdout.write(JSON.stringify({
    classification: "NATIVE_SCRIPT_GATE_SMOKE_FAKE_STORE_NO_DAEMON",
    gateDispatches: calls, independentPassed: proof.passed, independentTests: proof.tests,
    incorrectCandidateBlocked: true, scopeViolationBlocked: true,
    piLaunchAndResumeArgumentsVerified: true, providerRequests: 0,
  }) + "\n");
} finally {
  rmSync(root, { recursive: true, force: true });
}
