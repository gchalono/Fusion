/*
FNXC:QuarantineGate 2026-12-22-05:16:
Operator directive (RC3): quarantined autonomous-run tests that verify fail-closed or isolation behavior stay mandatory standalone acceptance gates until rescued or deleted by the ratchet.
This config runs exactly one file named by FUSION_QUARANTINE_GATE_FILE (path relative to packages/engine), and only if scripts/lib/test-quarantine.json lists it, so it cannot become a general exclude bypass.
It reuses the engine config unchanged (aliases, setup, testTimeout 30 s, hookTimeout); only the project split and its excludes are dropped. Single worker: the gate runs alone.
*/
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import base from "./vitest.config";

const file = process.env.FUSION_QUARANTINE_GATE_FILE ?? "";
const ledger = JSON.parse(readFileSync(resolve(__dirname, "../../scripts/lib/test-quarantine.json"), "utf8")) as { entries: { file: string }[] };
if (!ledger.entries.some((e) => e.file === `packages/engine/${file}`)) {
  throw new Error(`FUSION_QUARANTINE_GATE_FILE must name a quarantined packages/engine test listed in scripts/lib/test-quarantine.json; got "${file}"`);
}

export default {
  ...base,
  test: { ...base.test, projects: undefined, include: [file], exclude: [], maxWorkers: 1, minWorkers: 1, fileParallelism: false },
};
