/**
 * FNXC:AutonomousRunDelivery 2026-12-21-23:34:
 * Shared test-only factory for pipeline suites (DIAGNOSIS S1-S4): the pipeline refuses to prepare without an operator source scope and behavioral checks, so suites that still built a bare value.txt repository stopped in `preparing` and never reached the phase they test.
 * The fixture is a small committed Python CLI whose output depends on value.txt: `app.py N` prints int(value.txt) * N.
 * The operator scope names the exact base files, permits only `value.txt: M`, and checks two argument arrays whose base observation fails (1 * N) while the expected output holds only for 42 (42 * N), so a wrong value or an unchanged tree cannot pass.
 * Each check also carries the trusted property (reference prints 42 * N) that approval evaluates on inputs generated from the candidate tree.
 * Suites assert the phases they reached (`state.completedPhases`) so a fixture that stops early fails loudly instead of passing a refusal test by accident.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SourceScope } from "../source-scope.js";

export const VALUE_TASK = "Make value.txt contain 42.";
export const VALUE_APP = "import sys\nwith open('value.txt') as f:\n    value = int(f.read().strip())\nprint(value * int(sys.argv[1]))\n";

export const VALUE_PROPERTY = { reference: "import sys\nprint(42 * int(sys.argv[1]))\n", args: [{ int: [-1000, 1000] as [number, number] }], count: 8 };

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export interface ValueFixture {
  /** Bare remote whose main holds the base commit. */
  remote: string;
  baseCommit: string;
  scope: SourceScope;
}

/**
 * Builds the base repository (app.py, value.txt=1, plus `extraFiles`) and the matching operator scope.
 * `criteria` become the behavioral criteria, in order; each is checked with the same two argument arrays.
 */
export function valueFixture(options: { task?: string; criteria?: string[]; extraFiles?: Record<string, string>; bare?: boolean } = {}): ValueFixture {
  const task = options.task ?? VALUE_TASK;
  const seed = mkdtempSync(join(tmpdir(), "fusion-value-seed-"));
  git(seed, "init", "-q", "-b", "main");
  const files: Record<string, string> = { "app.py": VALUE_APP, "value.txt": "1\n", ...options.extraFiles };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(seed, name)), { recursive: true });
    writeFileSync(join(seed, name), content);
  }
  git(seed, "add", "-A");
  git(seed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  const baseCommit = git(seed, "rev-parse", "HEAD");
  let remote = seed;
  if (options.bare !== false) {
    remote = mkdtempSync(join(tmpdir(), "fusion-value-remote-"));
    git(remote, "init", "-q", "--bare", "-b", "main");
    git(seed, "push", "-q", remote, "main");
  }
  const cases = [
    { argv: ["2"], before: "2\n", expected: "84\n" },
    { argv: ["3"], before: "3\n", expected: "126\n" },
  ];
  const scope: SourceScope = {
    task, baseCommit, baseFiles: Object.keys(files).sort(), changes: { "value.txt": "M" },
    // The trusted reference holds the intended behavior (value 42) for the generated inputs.
    checks: (options.criteria ?? ["value.txt contains exactly 42"]).map((criterion) => ({ criterion, entry: "app.py", cases, property: VALUE_PROPERTY })),
  };
  return { remote, baseCommit, scope };
}
