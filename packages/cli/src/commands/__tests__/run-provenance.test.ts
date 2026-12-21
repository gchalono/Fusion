/**
 * FNXC:AutonomousRunProvenance 2026-12-21-06:24:
 * Reproduces the cross-worktree resolution failure at the CLI bundle boundary.
 * The CLI build inlines @fusion/engine from whatever packages/cli/node_modules/@fusion/engine points at, so a worktree linked to another checkout ships that checkout's engine while import.meta.url only ever names dist/bin.js.
 * The engine build stamp records the real source; the preflight refuses a foreign one.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";
import { describe, expect, it } from "vitest";
import { engineBuildStampPlugin, type EngineBuildStampOptions } from "../../../build/engine-build-stamp";
import { engineBuildStamp } from "@fusion/engine";
import { cliInvoker, fusionResolutionPreflight } from "../run";

const here = dirname(fileURLToPath(import.meta.url));
const cliPackageDir = resolve(here, "..", "..", "..");
/** The engine package of THIS checkout, which is a foreign checkout from the scratch CLI's point of view. */
const realEngineDir = realpathSync(resolve(cliPackageDir, "..", "engine"));

function sh(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

/** A scratch Fusion-shaped checkout whose CLI links @fusion/engine to `engineDir`; returns its CLI package dir. */
function scratchCli(engineDir: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "fusion-cli-provenance-")));
  const cli = join(root, "packages", "cli");
  mkdirSync(join(cli, "node_modules", "@fusion"), { recursive: true });
  writeFileSync(join(cli, "package.json"), JSON.stringify({ name: "@runfusion/fusion", version: "0.0.0-test" }));
  // Its own engine package makes it a Fusion source checkout, which the preflight polices.
  mkdirSync(join(root, "packages", "engine"), { recursive: true });
  writeFileSync(join(root, "packages", "engine", "package.json"), JSON.stringify({ name: "@fusion/engine", version: "0.0.0-test" }));
  writeFileSync(join(root, ".gitignore"), "node_modules\n");
  sh(root, "init", "-q", "-b", "main");
  sh(root, "add", "-A");
  sh(root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  symlinkSync(engineDir, join(cli, "node_modules", "@fusion", "engine"));
  return cli;
}

/** Bundles a tiny entry that imports the engine provenance module through the CLI's node_modules link, runs it, and returns what the engine reports about itself. */
async function bundledEngineSource(cli: string, stamp: false | EngineBuildStampOptions): Promise<{ file: string; bundled: boolean }> {
  const entry = join(cli, "entry.ts");
  writeFileSync(entry, `import { engineSourceFile } from "./node_modules/@fusion/engine/src/autonomous-run/provenance.ts";\nconsole.log(JSON.stringify(engineSourceFile()));\n`);
  const outfile = join(cli, "dist", "bin.mjs");
  try {
    await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", outfile, logLevel: "silent", plugins: stamp ? [engineBuildStampPlugin(stamp)] : [] });
  } finally {
    // The esbuild service is a child process; stop it so no subprocess outlives the test.
    await stop();
  }
  return JSON.parse(execFileSync(process.execPath, [outfile], { encoding: "utf8" }));
}

describe("CLI bundle built through a foreign @fusion/engine link", () => {
  it("without the build stamp the bundled engine can only name the bundle (the old blind spot)", async () => {
    const cli = scratchCli(realEngineDir);
    const reported = await bundledEngineSource(cli, false);
    expect(reported).toEqual({ file: join(cli, "dist", "bin.mjs"), bundled: false });
  });

  it("the build refuses to bundle engine sources from outside the building checkout", async () => {
    const cli = scratchCli(realEngineDir);
    await expect(bundledEngineSource(cli, { checkoutRoot: resolve(cli, "..", "..") })).rejects.toThrow(/refusing to bundle sources from outside this checkout/);
  });

  it("a stamped bundle that bypassed the build guard names the foreign engine source, and the runtime preflight refuses it", async () => {
    const cli = scratchCli(realEngineDir);
    const reported = await bundledEngineSource(cli, { guardSources: false });
    expect(reported.bundled).toBe(true);
    expect(reported.file).toBe(join(realEngineDir, "src", "autonomous-run", "provenance.ts"));
    const stamp = { engineSourceFile: reported.file, builtAt: new Date().toISOString() };
    const problems = await fusionResolutionPreflight({ name: "@runfusion/fusion", packageDir: cli }, stamp);
    expect(problems.join("\n")).toContain("the engine executing this command comes from");
    expect(problems.join("\n")).toContain(`@fusion/engine resolves to ${realEngineDir}`);
  });

  it("refuses a local but stale bundle before a run starts", async () => {
    const cli = scratchCli(realEngineDir);
    const root = resolve(cli, "..", "..");
    const ownEngine = join(root, "packages", "engine");
    rmSync(join(cli, "node_modules", "@fusion", "engine"));
    symlinkSync(ownEngine, join(cli, "node_modules", "@fusion", "engine"));
    const stamp = { engineSourceFile: join(ownEngine, "package.json"), engineCommit: "0".repeat(40), sourceTrees: { packages: "0".repeat(40) }, builtAt: new Date().toISOString() };
    const problems = await fusionResolutionPreflight({ name: "@runfusion/fusion", packageDir: cli }, stamp);
    expect(problems.join("\n")).toContain("rebuild the CLI (pnpm build)");
  });

  it("accepts this checkout's own CLI, whose links and engine are local", async () => {
    const invoker = cliInvoker();
    expect(invoker.packageDir).toBe(realpathSync(cliPackageDir));
    // Unbundled (vitest) run: no stamp, the engine module's own path is local.
    expect(engineBuildStamp()).toBeUndefined();
    expect(await fusionResolutionPreflight(invoker)).toEqual([]);
  });
});
