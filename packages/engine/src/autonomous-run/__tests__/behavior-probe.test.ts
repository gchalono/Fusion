import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { behaviorProbeCommand, probeFilename, validateOperatorProbe } from "../behavior-runtime.js";
import { behavioralContract, type BehaviorProperty } from "../behavior-evidence.js";
import type { SourceScope } from "../source-scope.js";

const source = `import { spawnSync } from "node:child_process";
const run = spawnSync(process.execPath, [process.cwd() + "/src/calc.mjs", process.argv[2]], { encoding: "utf8", timeout: 1000, env: { PATH: "/usr/bin:/bin" } });
if (run.status !== 0) process.exit(2);
process.stdout.write(run.stdout);`;
const property: BehaviorProperty = { reference: "import sys\nprint(2 * int(sys.argv[1]))\n", args: [{ int: [-1000, 1000] }], count: 8 };
const base = ["README.md", "src/calc.mjs"];

describe("controller-private executable operator probes", () => {
  it("accepts a changed or newly-added target, but refuses an unapproved target", () => {
    const probe = { runtime: "node" as const, source };
    expect(validateOperatorProbe(probe, "src/calc.mjs", base, { "src/calc.mjs": "M" })).toBe("node");
    expect(validateOperatorProbe(probe, "src/new-api.js", base, { "src/new-api.js": "A" })).toBe("node");
    for (const invalid of ["../../secret.js", "/tmp/evil.js", ".git/hooks/pre-commit", "src/../app.js", "not-approved.js"]) {
      expect(() => validateOperatorProbe(probe, invalid, base, { "src/calc.mjs": "M" })).toThrow();
    }
  });

  it("keeps the external probe independent of candidate writable files", () => {
    const scope = {
      task: "Double input", baseCommit: "a".repeat(40), baseFiles: base,
      changes: { "src/calc.mjs": "M" },
      checks: [{ criterion: "double integers", entry: "src/calc.mjs", probe: { runtime: "node", source },
        cases: [{ argv: ["3"], before: "3\n", expected: "6\n" }, { argv: ["-2"], before: "-2\n", expected: "-4\n" }],
        property }],
    } as SourceScope;
    expect(behavioralContract(scope)).toHaveLength(1);
    scope.checks![0]!.probe!.source = "";
    expect(() => behavioralContract(scope)).toThrow();
  });

  it("runs the operator program from a separate directory against the current checkout", () => {
    const root = mkdtempSync(join(tmpdir(), "fusion-probe-test-"));
    const cwd = join(root, "repo");
    const controller = join(root, "evaluator");
    mkdirSync(cwd);
    mkdirSync(controller);
    mkdirSync(join(cwd, "src"));
    writeFileSync(join(controller, probeFilename("node")), source);
    writeFileSync(join(cwd, "src/calc.mjs"), "console.log(Number(process.argv[2]) * 2);\n");
    try {
      const command = behaviorProbeCommand("node", join(controller, "probe.mjs"), ["-11"], undefined, process.execPath);
      const out = execFileSync("/bin/sh", ["-c", command], { cwd, encoding: "utf8" });
      expect(out).toBe("-22\n");
      writeFileSync(join(cwd, "src/calc.mjs"), "console.log(6);\n");
      expect(execFileSync("/bin/sh", ["-c", command], { cwd, encoding: "utf8" })).not.toBe(out);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects private programs with unsupported runtime, empty source and embedded NUL", () => {
    for (const probe of [
      { runtime: "bash", source }, { runtime: "node", source: "" },
      { runtime: "node", source: "x\0y" }, { runtime: "node", source: "x".repeat(65537) }
    ]) {
      expect(() => validateOperatorProbe(probe as any, "src/calc.mjs", base, { "src/calc.mjs": "M" })).toThrow();
    }
  });

  it("quotes argv for the private program without shell evaluation", () => {
    const cmd = behaviorProbeCommand("node", "/tmp/fusion-private/probe.mjs", ["$(touch /tmp/NEVER)", "a'b"], undefined, process.execPath);
    expect(cmd).toContain("'$(touch /tmp/NEVER)'");
    expect(cmd).toContain("a'");
    expect(() => behaviorProbeCommand("node", "relative/probe.mjs", [], undefined, process.execPath)).toThrow();
  });
});
