/*
FNXC:AutonomousRunIsolation 2026-12-21-00:15:
Assignment 4 (fixing a bug in python-humanize) ran `pip install -e .` against the host's global Python, leaving `humanize` installed editable from the run workspace.
A later run could then import that global package instead of its own workspace code, so controller verification could pass or fail against the wrong code, and the host was mutated.
For Python repositories every run now gets its own virtual environment under the run directory, activated for the whole run (coder shell, installs, verification, probing reviewer) and deactivated afterwards.
*/
import { existsSync, readdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import { runProcess } from "./process.js";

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

/** Create (or reuse on resume) a virtual environment. Returns undefined when no usable interpreter/venv module exists. */
export async function createPythonEnv(venvDir: string, python = "python3", run?: (python: string, args: string[]) => Promise<string | undefined>): Promise<PythonEnv | undefined> {
  const binDir = join(venvDir, process.platform === "win32" ? "Scripts" : "bin");
  if (!existsSync(join(venvDir, "pyvenv.cfg"))) {
    if (run) {
      if (await run(python, ["-m", "venv", venvDir])) return undefined;
    } else {
      const result = await runProcess(python, ["-m", "venv", venvDir], { cwd: process.cwd(), timeoutMs: 120_000 });
      if (result.exitCode !== 0) return undefined;
    }
  }
  return { venvDir, binDir };
}

/** Activate a virtual environment for this process and its children; returns a function restoring the previous environment. */
export function activatePythonEnv(env: PythonEnv): () => void {
  const saved = { PATH: process.env.PATH, VIRTUAL_ENV: process.env.VIRTUAL_ENV, PYTHONHOME: process.env.PYTHONHOME, PIP_USER: process.env.PIP_USER };
  process.env.PATH = [env.binDir, process.env.PATH].filter(Boolean).join(delimiter);
  process.env.VIRTUAL_ENV = env.venvDir;
  delete process.env.PYTHONHOME;
  delete process.env.PIP_USER;
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
