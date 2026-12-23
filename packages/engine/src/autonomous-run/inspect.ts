/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Deterministic (no-model) repository inspection that seeds the planner with structure, manifests and a likely verification command.
 * The model still explores with its own tools; this summary only removes the cold start and lets the pipeline verify independently of what the coder claims.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";

const IGNORED_DIRS = new Set([".git", "node_modules", "dist", "build", ".venv", "venv", "__pycache__", ".next", "target", ".pytest_cache", ".mypy_cache", "coverage", ".fusion", ".pi"]);
const MANIFESTS = ["package.json", "pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "go.mod", "Cargo.toml", "Makefile", "pom.xml", "build.gradle", "Gemfile", "tsconfig.json", "pytest.ini", "tox.ini"];

export interface RepoInspection {
  fileCount: number;
  files: string[];
  truncated: boolean;
  manifests: Record<string, string>;
  readme?: string;
  languages: Record<string, number>;
  detectedVerifyCommand?: string;
  detectedInstallCommand?: string;
  isEmpty: boolean;
  /** Small, deterministic index of entry points and workspace relationships. */
  architectureHints?: string[];
}

async function walk(root: string, dir: string, out: string[], limit: number): Promise<boolean> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  // Important root configuration and entry-point packages must not disappear
  // behind a 400-file alphabetically earlier generated or fixture subtree.
  const priority = (entry: (typeof entries)[number]): number => {
    if (entry.isFile()) {
      if (dir === root && (MANIFESTS.includes(entry.name) || /^(?:pnpm-lock\.yaml|yarn\.lock|package-lock\.json|README(?:\.\w+)?|bun\.lockb?)$/i.test(entry.name) ||
          /^(?:pnpm-workspace\.yaml|turbo\.json|nx\.json|vitest\.config\.[^.]+|jest\.config\.[^.]+|pytest\.ini|tox\.ini|tsconfig(?:\.[^.]+)?\.json|go\.work)$/i.test(entry.name))) return 0;
      if (/^(?:index|main|app|server|cli|test_[^.]+|[^.]+\.test|[^.]+\.spec)\./i.test(entry.name)) return 1;
      return 3;
    }
    if (entry.isDirectory()) {
      if (/^(?:src|lib|packages|apps|services|cmd|internal|tests|test|__tests__|integration|api)$/i.test(entry.name)) return 2;
      return 4;
    }
    return 5;
  };
  entries.sort((a, b) => priority(a) - priority(b) || a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length >= limit) return true;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (await walk(root, full, out, limit)) return true;
    } else if (entry.isFile()) {
      out.push(relative(root, full));
    }
  }
  return false;
}

async function readSmall(path: string, max = 4000): Promise<string | undefined> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return undefined;
    const text = await readFile(path, "utf8");
    return text.length > max ? `${text.slice(0, max)}\n[... truncated ...]` : text;
  } catch {
    return undefined;
  }
}

/** Repository files (sorted walk, ignored build/dependency directories skipped), up to `limit`. */
export async function listRepositoryFiles(dir: string, limit: number): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  const truncated = await walk(dir, dir, files, limit);
  return { files, truncated };
}

/** Best-effort guess of how to run this repository's tests. The planner may override it; `--verify` always wins. */
export function detectCommands(files: string[], manifests: Record<string, string>): { verify?: string; install?: string } {
  const has = (name: string) => files.includes(name);
  if (manifests["package.json"]) {
    try {
      const pkg = JSON.parse(manifests["package.json"]) as { scripts?: Record<string, string>; dependencies?: object; devDependencies?: object };
      const runner = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : "npm";
      const hasDeps = Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length > 0;
      // FNXC:AutonomousRunDependencies 2026-12-22-10:58: P-08 installs run offline from a prepared cache, so a lockfile always gets its exact, frozen install; only a lockfile-less repository falls back to a resolving install (which fails offline with the package manager's own error).
      const lockfile = runner === "npm" ? has("package-lock.json") || has("npm-shrinkwrap.json") : true;
      const install = hasDeps ? (runner === "npm" ? (lockfile ? "npm ci" : "npm install") : `${runner} install --frozen-lockfile`) : undefined;
      const test = pkg.scripts?.test;
      if (test && !/no test specified/.test(test)) return { verify: `${runner} test`, install };
      return { install };
    } catch {
      // fall through
    }
  }
  if (manifests["Cargo.toml"]) return { verify: "cargo test" };
  if (manifests["go.mod"]) return { verify: "go test ./..." };
  const pyFiles = files.filter((f) => f.endsWith(".py"));
  if (pyFiles.length > 0) {
    const usesPytest = Boolean(manifests["pytest.ini"] || /pytest/.test(manifests["pyproject.toml"] ?? "") || /pytest/.test(manifests["requirements.txt"] ?? ""));
    const hasTests = pyFiles.some((f) => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(f));
    if (hasTests) return { verify: usesPytest ? "python3 -m pytest -q" : "python3 -m unittest discover -v" };
  }
  return {};
}

export async function inspectRepository(dir: string, fileLimit = 400): Promise<RepoInspection> {
  const files: string[] = [];
  const truncated = await walk(dir, dir, files, fileLimit);
  const manifests: Record<string, string> = {};
  for (const name of MANIFESTS) {
    if (files.includes(name)) {
      const text = await readSmall(join(dir, name));
      if (text !== undefined) manifests[name] = text;
    }
  }
  const readmeName = files.find((f) => /^readme(\.\w+)?$/i.test(f));
  const readme = readmeName ? await readSmall(join(dir, readmeName), 3000) : undefined;
  const languages: Record<string, number> = {};
  for (const file of files) {
    const ext = file.includes(".") ? file.slice(file.lastIndexOf(".") + 1).toLowerCase() : "(none)";
    languages[ext] = (languages[ext] ?? 0) + 1;
  }
  const detected = detectCommands(files, manifests);
  const hints: string[] = [];
  const pkg = manifests["package.json"];
  if (pkg) {
    try {
      const data = JSON.parse(pkg) as { workspaces?: string[] | { packages?: string[] }; main?: string; bin?: string | Record<string,string>; exports?: unknown };
      const spaces = Array.isArray(data.workspaces) ? data.workspaces : data.workspaces?.packages;
      if (spaces?.length) hints.push("Workspace packages: " + spaces.slice(0, 8).join(", "));
      if (typeof data.main === "string") hints.push("Package entry: " + data.main);
      if (typeof data.bin === "string") hints.push("CLI entry: " + data.bin);
      else if (data.bin && typeof data.bin === "object") hints.push("CLI commands: " + Object.keys(data.bin).slice(0, 8).join(", "));
      if (data.exports !== undefined) hints.push("Package exposes public exports; check downstream import compatibility");
    } catch { /* malformed manifests are handled by the package manager and planner */ }
  }
  const entrypoints = files.filter(x => /(?:^|\/)(?:index|main|app|server|cli)\.(?:tsx?|jsx?|py|go|rs)$/.test(x)).slice(0, 6);
  if (entrypoints.length) hints.push("Entry points: " + entrypoints.join(", "));
  const tests = files.filter(x => /(?:^|\/)(?:__tests__|tests?|integration)\/|(?:\.test|\.spec)\.[jt]sx?$|(?:^|\/)test_.*\.py$/.test(x)).slice(0, 6);
  if (tests.length) hints.push("Test surface: " + tests.join(", "));
  return {
    fileCount: files.length,
    files,
    truncated,
    manifests,
    readme,
    languages,
    detectedVerifyCommand: detected.verify,
    detectedInstallCommand: detected.install,
    isEmpty: files.length === 0,
    architectureHints: hints.slice(0, 8),
  };
}

export function formatInspection(inspection: RepoInspection): string {
  if (inspection.isEmpty) return "The repository is empty (no files yet). You will create the project from scratch.";
  const lines = [
    `Files (${inspection.fileCount}${inspection.truncated ? "+, truncated" : ""}):`,
    ...inspection.files.slice(0, 200).map((f) => `  ${f}`),
  ];
  if (inspection.files.length > 200) lines.push(`  ... ${inspection.files.length - 200} more`);
  for (const [name, text] of Object.entries(inspection.manifests)) lines.push("", `--- ${name} ---`, text);
  if (inspection.architectureHints?.length) lines.push("", "Architecture hints:", ...inspection.architectureHints.map(x => "  " + x));
  if (inspection.readme) lines.push("", "--- README (excerpt) ---", inspection.readme);
  if (inspection.detectedVerifyCommand) lines.push("", `Detected test command: ${inspection.detectedVerifyCommand}`);
  return lines.join("\n");
}
