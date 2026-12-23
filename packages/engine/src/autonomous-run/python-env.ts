/*
FNXC:AutonomousRunIsolation 2026-12-21-00:15:
Assignment 4 (fixing a bug in python-humanize) ran `pip install -e .` against the host's global Python, leaving `humanize` installed editable from the run workspace.
A later run could then import that global package instead of its own workspace code, so controller verification could pass or fail against the wrong code, and the host was mutated.
For Python repositories every run now gets its own virtual environment under the run directory, activated only inside a worker after setup.
*/
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { workerPython } from "./sandbox.js";

const PYTHON_MARKERS = ["pyproject.toml", "setup.py", "setup.cfg", "Pipfile", "tox.ini"];

/** A repository is treated as Python when it has a Python manifest/requirements file or .py files at the top two levels. */
export function isPythonProject(dir: string): boolean {
  const top = safeList(dir);
  if (top.some((name) => PYTHON_MARKERS.includes(name) || /^requirements.*\.txt$/.test(name) || name.endsWith(".py"))) return true;
  return top.filter((name) => !name.startsWith(".") && name !== "node_modules").some((name) => safeList(join(dir, name)).some((child) => child.endsWith(".py")));
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export interface PythonEnv {
  venvDir: string;
  binDir: string;
}

/** FNXC:AutonomousRunIsolation 2026-12-21-21:50: the controller never activates or executes a repository-writable interpreter. */
export async function createPythonEnv(venvDir: string): Promise<PythonEnv | undefined> {
  await mkdir(venvDir, { recursive: true });
  const binDir = join(venvDir, "bin");
  if (!existsSync(join(venvDir, "pyvenv.cfg"))) {
    const result = await workerPython(["-m", "venv", venvDir], venvDir);
    if (result.exitCode !== 0) {
      await rm(venvDir, { recursive: true, force: true });
      throw new Error(`worker venv initialization failed: ${result.output.slice(-400)}`);
    }
  }
  return existsSync(join(binDir, "python")) ? { venvDir, binDir } : undefined;
}
