import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/*
 * FNXC:InstallPreflight 2026-12-23-00:23:
 * Exercises the real launcher in an isolated package copy: a stub dist entry proves whether bundled code was reached,
 * and a preload overrides process.versions.node so older runtimes are simulated without installing them.
 */
const launcher = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin.mjs");
const dirs: string[] = [];

function makePackage(engines: Record<string, string> | undefined): string {
  const dir = mkdtempSync(join(tmpdir(), "fn-preflight-"));
  dirs.push(dir);
  copyFileSync(launcher, join(dir, "bin.mjs"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@runfusion/fusion", type: "module", ...(engines ? { engines } : {}) }));
  mkdirSync(join(dir, "dist"));
  writeFileSync(join(dir, "dist", "bin.js"), 'console.log("DIST-REACHED");\n');
  return dir;
}

function run(dir: string, fakeNodeVersion: string) {
  const preload = `data:text/javascript,Object.defineProperty(process.versions,"node",{value:${JSON.stringify(fakeNodeVersion)}})`;
  return spawnSync(process.execPath, ["--import", preload, join(dir, "bin.mjs"), "--help"], { encoding: "utf8", cwd: dir });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("bin.mjs Node.js prerequisite preflight", () => {
  it.each(["20.11.1", "22.18.9", "21.99.99"])("refuses Node %s below engines.node >=22.19.0 before loading bundled code", (version) => {
    const result = run(makePackage({ node: ">=22.19.0" }), version);
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("DIST-REACHED");
    expect(result.stderr).toContain("Fusion requires Node.js >=22.19.0");
    expect(result.stderr).toContain(`this is Node.js ${version}`);
  });

  it.each(["22.19.0", "22.20.1", "24.0.0"])("starts normally on Node %s", (version) => {
    const result = run(makePackage({ node: ">=22.19.0" }), version);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("DIST-REACHED");
    expect(result.stderr).not.toContain("Fusion requires Node.js");
  });

  it("does not block when package.json declares no recognisable node range", () => {
    expect(run(makePackage(undefined), "18.0.0").stdout).toContain("DIST-REACHED");
    expect(run(makePackage({ node: "^22 || ^24" }), "18.0.0").stdout).toContain("DIST-REACHED");
  });
});
