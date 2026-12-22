import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runSkillsGet } from "../skills-get.js";
import { COMPUTER_USE_GUIDE_HEADINGS } from "../computer/guide.js";

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const builtCli = join(cliRoot, "bin.mjs");

type BuiltCliResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

function runBuiltCli(args: string[], cwd = cliRoot, entry = builtCli): Promise<BuiltCliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

describe("fn skills get", () => {
  it("prints the in-process computer-use guide", async () => {
    let output = "";
    await expect(runSkillsGet(["computer-use"], { stdout: (x) => { output += x; } })).resolves.toBe(0);
    for (const heading of COMPUTER_USE_GUIDE_HEADINGS) expect(output).toContain(heading);
  });

  it("rejects unknown and missing names with known skills", async () => {
    let errors = "";
    await expect(runSkillsGet(["nope"], { stderr: (x) => { errors += x; } })).resolves.toBe(1);
    expect(errors).toContain("computer-use");
    await expect(runSkillsGet([], { stderr: () => undefined })).resolves.toBe(1);
  });

  it("renders without a guide file or PATH lookup", async () => {
    /*
     * FNXC:ComputerUseSkill 2026-08-11-07:43:
     * Rendering in this process, with no guide markdown in cwd and no PATH, makes this guide belong
     * to the exact binary that will execute computer commands instead of a stale file or other fn.
     */
    const cwd = mkdtempSync(join(tmpdir(), "fn-skills-get-empty-"));
    const originalCwd = process.cwd();
    const originalPath = process.env.PATH;
    let output = "";
    try {
      process.chdir(cwd);
      process.env.PATH = "";
      await expect(runSkillsGet(["computer-use"], { stdout: (text) => { output += text; } })).resolves.toBe(0);
    } finally {
      process.chdir(originalCwd);
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      rmSync(cwd, { recursive: true, force: true });
    }
    for (const heading of COMPUTER_USE_GUIDE_HEADINGS) expect(output).toContain(heading);
  });

  it("keeps the get branch free of markdown, network, and child-process sources", async () => {
    const source = await import("node:fs/promises").then(({ readFile }) => readFile(join(cliRoot, "src", "commands", "skills-get.ts"), "utf8"));
    const branch = source.slice(source.indexOf("export async function runSkillsGet"));
    expect(branch).not.toMatch(/\b(?:readFile|readFileSync|fetch|spawn|exec)\s*\(/);
  });

  /*
   * FNXC:ComputerUseSkill 2026-12-21-12:59:
   * Quarantine rescue (FN-9425): these built-entry tests timed out under full-suite load because each spawned the FULL CLI bundle (`--version`, `--help`, flag validation) several times, about 1 s warm and 3 s cold per process, against vitest's 5 s default.
   * What they guard is unchanged: plain guide requests take the fast entry and print the guide of the exact installed version; global terminal flags and invalid global flag forms fall through to full CLI parsing.
   * The guide is still rendered by the real built fast entry (tens of ms). Routing is checked by running a verbatim copy of the shipped bin.mjs whose two dist entries are stubs that report which one was selected, so no test cold-starts the full CLI.
   * Full-CLI behavior of those flags is covered in-process by bin.test.ts, which runs main(): `--version`/`-v` (also after `skills get`), `--help`, and duplicate/missing --project.
   *
   * FNXC:ComputerUseSkill 2026-12-21-18:55:
   * Independent review found the first rescue claimed cli-version.test.ts covered full-CLI `--version`; it only unit-tests the resolver. The coverage now lives in bin.test.ts and fails when main()'s `--version` exit is removed.
   */
  it("prints a guide for the installed CLI version from the built fast entry", async () => {
    const pkgVersion = (JSON.parse(readFileSync(join(cliRoot, "package.json"), "utf8")) as { version: string }).version;
    const guide = await runBuiltCli(["skills", "get", "computer-use"]);
    expect(guide).toMatchObject({ code: 0, signal: null });
    for (const heading of COMPUTER_USE_GUIDE_HEADINGS) expect(guide.stdout).toContain(heading);
    expect(guide.stdout).toContain(`# Fusion computer-use guide (v${pkgVersion})`);

    const unknown = await runBuiltCli(["skills", "get", "definitely-not-a-skill"]);
    const missing = await runBuiltCli(["skills", "get"]);
    expect(unknown).toMatchObject({ code: 1, signal: null, stderr: expect.stringContaining("computer-use") });
    expect(missing).toMatchObject({ code: 1, signal: null, stderr: expect.stringContaining("computer-use") });
  });

  it("routes only plain guide requests to the fast entry; global terminal and invalid global flags get full CLI parsing", async () => {
    const pkg = mkdtempSync(join(tmpdir(), "fn-bin-route-"));
    try {
      copyFileSync(builtCli, join(pkg, "bin.mjs"));
      mkdirSync(join(pkg, "dist"));
      writeFileSync(join(pkg, "dist", "bin.js"), "console.log('full');\n");
      writeFileSync(join(pkg, "dist", "skills-get-bin.js"), "console.log('fast');\n");
      const route = async (args: string[]) => (await runBuiltCli(args, pkg, join(pkg, "bin.mjs"))).stdout.trim();
      for (const args of [
        ["skills", "get", "computer-use"],
        ["skills", "get"],
        ["--quiet", "skills", "get", "computer-use"],
        ["skills", "get", "computer-use", "-q", "--skip-onboarding"],
        ["-P", "one", "skills", "get", "computer-use"],
      ]) expect(await route(args), args.join(" ")).toBe("fast");
      for (const args of [
        ["skills", "get", "computer-use", "--version"],
        ["skills", "get", "computer-use", "-v"],
        ["skills", "get", "computer-use", "--help"],
        ["-h", "skills", "get"],
        ["skills", "get", "computer-use", "--project", "one", "-P", "two"],
        ["skills", "get", "computer-use", "--project"],
        ["skills", "get", "computer-use", "--project", "--quiet"],
        ["skills", "list"],
        ["task", "list"],
        [],
      ]) expect(await route(args), args.join(" ")).toBe("full");
    } finally {
      rmSync(pkg, { recursive: true, force: true });
    }
  });

  it("finishes the built guide before cwd bootstrap configuration", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "fn-skills-get-bootstrap-"));
    writeFileSync(join(cwd, ".env"), "FUSION_QUIET=1\n");
    try {
      const guide = await runBuiltCli(["skills", "get", "computer-use"], cwd);
      expect(guide).toMatchObject({ code: 0, signal: null });
      expect(guide.stdout).toContain(COMPUTER_USE_GUIDE_HEADINGS[0]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
