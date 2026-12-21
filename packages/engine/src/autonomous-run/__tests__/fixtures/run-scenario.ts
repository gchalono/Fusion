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
const engineRoot = resolve(here, "../../../..");
const driver = join(here, "e2e-driver.ts");

/** Registers scratch cleanup for the calling test file and returns its scenario runner. */
export function scenarioRunner(): { runScenario: (name: string) => any } {
  const scratchDirs: string[] = [];
  function runScenario(name: string): any {
    const scratch = mkdtempSync(join(tmpdir(), `fusion-run-e2e-${name}-`));
    scratchDirs.push(scratch);
    mkdirSync(join(scratch, "home"));
    const child = spawnSync(process.execPath, ["--import", "tsx", driver, name, scratch], {
      cwd: engineRoot,
      env: { ...process.env, HOME: join(scratch, "home"), FUSION_QUIET: "1" },
      encoding: "utf8",
      timeout: 240_000,
    });
    const line = `${child.stdout}`.split("\n").find((l) => l.includes("E2E_RESULT "));
    if (!line) throw new Error(`scenario ${name} produced no result (exit ${child.status}):\n${child.stdout}\n${child.stderr}`);
    return JSON.parse(line.slice(line.indexOf("E2E_RESULT ") + "E2E_RESULT ".length));
  }

  afterAll(() => {
    for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
  });
  return { runScenario };
}
