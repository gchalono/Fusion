/**
 * FNXC:DesktopPackaging 2026-12-23-09:48:
 * The full CLI package stages `packages/desktop/dist`. The CLI build used to reuse that directory whenever it existed, with no check that it matched the current sources.
 * A desktop dist left from an earlier checkout, branch or cache restore was therefore packaged as if current, and CI could not cache it safely, so every warm full-package build rebuilt desktop (about 140 s of a 150 s warm build phase in Artifex integrated run 51283591563).
 * Reuse now requires a stamp written by a successful desktop build whose source hash equals the current one. The hash is build-workspace's own package content hash for `@fusion/desktop` (its directory, its workspace dependency closure and the global build inputs, including the lockfile its `pnpm deploy` stages), so desktop invalidates exactly when `pnpm build` would rebuild its inputs.
 * No hash (git unavailable), no stamp, an unreadable stamp or a different hash all rebuild. Nothing here can make a stale build count as current.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { computePackageSourceHash, discoverWorkspacePackages } from "../build-workspace.mjs";

export const DESKTOP_PACKAGE_NAME = "@fusion/desktop";
export const DESKTOP_RUNTIME_STAMP = ".fusion-desktop-build.json";
export const DESKTOP_RUNTIME_STAMP_SCHEMA = "fusion-desktop-runtime-stamp-v1";

/**
 * Content hash of the desktop runtime's build inputs, or null when it cannot be computed.
 *
 * @param {string} rootDir workspace root
 * @param {{ gitFn?: (args: string[], cwd: string) => string|null, packages?: object[] }} [options]
 * @returns {string|null}
 */
export function computeDesktopRuntimeSourceHash(rootDir, { gitFn, packages } = {}) {
  const all = packages ?? discoverWorkspacePackages(rootDir);
  const desktop = all.find((pkg) => pkg.name === DESKTOP_PACKAGE_NAME);
  if (!desktop) return null;
  return computePackageSourceHash(desktop, rootDir, gitFn ? { gitFn } : {});
}

/**
 * Decide whether an existing desktop dist may be reused for `currentHash`.
 *
 * @param {{ distDir: string, currentHash: string|null, existsFn?: (p: string) => boolean, readFn?: (p: string) => string }} input
 * @returns {{ reuse: boolean, reason: "missing" | "no-source-hash" | "unstamped" | "unreadable-stamp" | "stale" | "current" }}
 */
export function evaluateDesktopRuntimeReuse({ distDir, currentHash, existsFn = existsSync, readFn = (p) => readFileSync(p, "utf8") }) {
  if (!existsFn(distDir)) return { reuse: false, reason: "missing" };
  if (typeof currentHash !== "string" || currentHash.length === 0) return { reuse: false, reason: "no-source-hash" };
  const stampPath = path.join(distDir, DESKTOP_RUNTIME_STAMP);
  if (!existsFn(stampPath)) return { reuse: false, reason: "unstamped" };
  let stamp;
  try {
    stamp = JSON.parse(readFn(stampPath));
  } catch {
    return { reuse: false, reason: "unreadable-stamp" };
  }
  if (!stamp || stamp.schema !== DESKTOP_RUNTIME_STAMP_SCHEMA || typeof stamp.sourceHash !== "string") {
    return { reuse: false, reason: "unreadable-stamp" };
  }
  return stamp.sourceHash === currentHash ? { reuse: true, reason: "current" } : { reuse: false, reason: "stale" };
}

/**
 * Record that `distDir` was built from inputs hashing to `sourceHash`. Call only after a successful build.
 *
 * @param {string} distDir
 * @param {string} sourceHash
 */
export function writeDesktopRuntimeStamp(distDir, sourceHash) {
  writeFileSync(
    path.join(distDir, DESKTOP_RUNTIME_STAMP),
    `${JSON.stringify({ schema: DESKTOP_RUNTIME_STAMP_SCHEMA, sourceHash }, null, 2)}\n`,
  );
}

/*
FNXC:DesktopPackaging 2026-12-23-09:48:
CLI: `node scripts/lib/desktop-runtime-stamp.mjs --print-source-hash` prints the desktop source hash for CI cache keys.
It exits non-zero when no hash can be computed, so a workflow never keys a cache on an empty value.
*/
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes("--print-source-hash")) {
  const hash = computeDesktopRuntimeSourceHash(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));
  if (!hash) {
    console.error("[desktop-runtime-stamp] desktop source hash unavailable");
    process.exit(1);
  }
  console.log(hash);
}
