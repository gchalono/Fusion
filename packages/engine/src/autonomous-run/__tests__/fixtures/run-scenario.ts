/**
 * FNXC:AutonomousRun 2026-12-21-03:53:
 * Shared launcher for the offline `fn run` end-to-end scenarios in e2e-driver.ts, so a scenario can live in its own test file (and be quarantined alone) without duplicating the child-process harness.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * FNXC:AutonomousRun 2026-12-21-05:02:
 * The scenarios are offline: the model is a local fake server, so no Pi session may contact the network.
 * `PI_OFFLINE=1` stops the per-session remote model-catalog fetch, which cost ~0.8 s per session where the catalog host is unreachable and pushed the browser-review scenario past its 30 s timeout.
 */
function offlineEnv(scratch: string): NodeJS.ProcessEnv {
  return { ...process.env, HOME: join(scratch, "home"), FUSION_QUIET: "1", PI_OFFLINE: "1" };
}
const engineRoot = resolve(here, "../../../..");

/**
 * Registers scratch cleanup for the calling test file and returns its scenario runners.
 * `runPhases` runs successive driver processes in one scratch dir (recovery-driver.ts: a crashing first phase, then a resume) and returns each phase's exit plus the last phase's result.
 */
export function scenarioRunner(driverFile = "e2e-driver.ts"): { runScenario: (name: string) => any; runPhases: (name: string, phases: string[]) => { exits: Array<{ status: number | null; signal: string | null }>; result: any } } {
  const driver = join(here, driverFile);
  const scratchDirs: string[] = [];
  function runScenario(name: string): any {
    const scratch = mkdtempSync(join(tmpdir(), `fusion-run-e2e-${name}-`));
    scratchDirs.push(scratch);
    mkdirSync(join(scratch, "home"));
    const child = spawnSync(process.execPath, ["--import", "tsx", driver, name, scratch], {
      cwd: engineRoot,
      env: offlineEnv(scratch),
      encoding: "utf8",
      timeout: 240_000,
    });
    const line = `${child.stdout}`.split("\n").find((l) => l.includes("E2E_RESULT "));
    if (!line) throw new Error(`scenario ${name} produced no result (exit ${child.status}):\n${child.stdout}\n${child.stderr}`);
    return JSON.parse(line.slice(line.indexOf("E2E_RESULT ") + "E2E_RESULT ".length));
  }

  function runPhases(name: string, phases: string[]) {
    const scratch = mkdtempSync(join(tmpdir(), `fusion-run-recovery-${name}-`));
    scratchDirs.push(scratch);
    mkdirSync(join(scratch, "home"));
    const exits: Array<{ status: number | null; signal: string | null }> = [];
    let output = "";
    for (const phase of phases) {
      const child = spawnSync(process.execPath, ["--import", "tsx", driver, name, scratch, phase], {
        cwd: engineRoot,
        env: offlineEnv(scratch),
        encoding: "utf8",
        timeout: 240_000,
      });
      exits.push({ status: child.status, signal: child.signal });
      output = `${child.stdout}\n${child.stderr}`;
    }
    const line = output.split("\n").find((l) => l.includes("E2E_RESULT "));
    if (!line) throw new Error(`scenario ${name} produced no result (exits ${JSON.stringify(exits)}):\n${output}`);
    return { exits, result: JSON.parse(line.slice(line.indexOf("E2E_RESULT ") + "E2E_RESULT ".length)) };
  }

  afterAll(() => {
    for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
  });
  return { runScenario, runPhases };
}
