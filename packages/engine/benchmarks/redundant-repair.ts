/** Offline, deterministic model-call simulation. No Fusion API/provider/sandbox requests.
 * Models a controller that ALWAYS runs fresh verification after a coder turn
 * and only suppresses the next repair call on strong negative no-progress evidence.
 */
import { performance } from "node:perf_hooks";
import { detectUnchangedFailingRepair } from "../src/autonomous-run/redundant-repair.js";

type Case = "success" | "unchanged_assertion" | "evolving_failure" | "infrastructure_abstention";
function simulate(kind: Case, optimized: boolean) {
  const attempts: Array<{ diffSha256: string; outcome: "tests"; signature: string }> = [];
  const verifications: Array<{ iteration: number; command: string; exitCode: number; timedOut: boolean; passed: boolean; outputTail: string }> = [];
  let modelCalls = 1; // initial coding
  let verifyCalls = 0;
  let outcome = "stalled";
  let redundantRepairPromptsAvoided = 0;
  for (let i = 0; i < 3; i++) {
    const isSuccess = kind === "success" && i === 1;
    const infrastructure = kind === "infrastructure_abstention";
    const code = kind === "evolving_failure" ? `patch-${i}` : "same-patch";
    const signature = kind === "evolving_failure" ? `failure-${i}` : "same-assertion";
    attempts.push({ diffSha256: code, outcome: "tests", signature });
    verifications.push({ iteration: i, command: "python -m pytest -q", exitCode: isSuccess ? 0 : 1,
      timedOut: false, passed: isSuccess,
      outputTail: infrastructure ? "ModuleNotFoundError: No module named pytest" : "AssertionError: Expected: 7, got 8" });
    verifyCalls++;
    if (infrastructure) { outcome = "abstention"; break; }
    if (isSuccess) { outcome = "accepted"; break; }
    if (optimized && detectUnchangedFailingRepair(attempts, verifications, false)) {
      redundantRepairPromptsAvoided++;
      outcome = "stalled";
      break;
    }
    if (i < 2) modelCalls++;
  }
  return { outcome, modelCalls, verifyCalls, redundantRepairPromptsAvoided };
}
const results = (["success", "unchanged_assertion", "evolving_failure", "infrastructure_abstention"] as const).map((kind) => {
  const baseline = simulate(kind, false), optimized = simulate(kind, true);
  if (baseline.outcome !== optimized.outcome || optimized.modelCalls > baseline.modelCalls)
    throw new Error(`invariant violation ${kind}`);
  return { kind, baseline, optimized, modelCallsAvoided: baseline.modelCalls - optimized.modelCalls };
});
const begin = performance.now();
for (let n = 0; n < 10_000; n++) for (const k of ["success","unchanged_assertion","evolving_failure","infrastructure_abstention"] as const) simulate(k, true);
const overheadMs = performance.now() - begin;
console.log(JSON.stringify({ kind: "synthetic_mock_controller", iterations: 10_000,
  results, totalSimulationWallMs: +overheadMs.toFixed(2),
  promptBytes: null, providerReportedTokens: null, liveCostUsd: null,
  limitation: "No real model, Git tree, sandbox, external environment or independent acceptance was exercised." }, null, 2));
