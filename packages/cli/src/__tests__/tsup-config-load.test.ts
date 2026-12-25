import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/*
FNXC:DesktopPackaging 2026-12-23-10:02:
tsup loads tsup.config.ts by bundling it with esbuild (bundle-require) before any build runs.
A static import of a repository script that pulls in a shebang module (scripts/build-workspace.mjs) is inlined and fails to parse, breaking every CLI build (PR Checks run 51302733530).
Load the config exactly the way tsup does so that class of break fails here, not in CI packaging.
*/
const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("tsup.config.ts", () => {
  it("loads through tsup's own config bundler", async () => {
    const require = createRequire(join(cliDir, "package.json"));
    const tsupDir = dirname(require.resolve("tsup/package.json"));
    const bundleRequirePath = createRequire(join(tsupDir, "package.json")).resolve("bundle-require");
    const { bundleRequire } = await import(pathToFileURL(bundleRequirePath).href);
    // bundle-require starts the esbuild service; stop that same instance so no child process outlives the test.
    const esbuild = await import(pathToFileURL(createRequire(bundleRequirePath).resolve("esbuild")).href);
    try {
      const { mod } = await bundleRequire({ filepath: join(cliDir, "tsup.config.ts"), cwd: cliDir });
      expect(mod.default).toBeTruthy();
    } finally {
      await esbuild.stop();
    }
  }, 60_000);
});
