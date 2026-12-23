/*
FNXC:DesktopPackaging 2026-12-23-09:48:
The CLI build may reuse packages/desktop/dist only when a successful-build stamp matches the current desktop source hash.
These tests pin the invariant across every input surface: the desktop package itself, each workspace dependency in its closure, the global build inputs (lockfile), and uncommitted working-tree edits.
They also pin the fail-closed cases: missing dist, missing or unreadable stamp, wrong schema, and an unavailable hash.
*/
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  DESKTOP_RUNTIME_STAMP,
  computeDesktopRuntimeSourceHash,
  evaluateDesktopRuntimeReuse,
  writeDesktopRuntimeStamp,
} from "../lib/desktop-runtime-stamp.mjs";

function git(root, ...args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

function writePackage(root, dir, manifest, source) {
  mkdirSync(path.join(root, dir, "src"), { recursive: true });
  writeFileSync(path.join(root, dir, "package.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(path.join(root, dir, "src", "index.ts"), source);
}

function createWorkspace() {
  const root = mkdtempSync(path.join(tmpdir(), "fusion-desktop-stamp-"));
  writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n");
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "workspace-root", private: true }));
  writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(path.join(root, ".gitignore"), "dist/\n");
  writePackage(root, "packages/core", { name: "@fusion/core", scripts: { build: "tsc" } }, "export const core = 1;\n");
  writePackage(root, "packages/engine", { name: "@fusion/engine", scripts: { build: "tsc" }, dependencies: { "@fusion/core": "workspace:*" } }, "export const engine = 1;\n");
  writePackage(root, "packages/unrelated", { name: "@fusion/unrelated", scripts: { build: "tsc" } }, "export const u = 1;\n");
  writePackage(root, "packages/desktop", { name: "@fusion/desktop", scripts: { build: "tsx scripts/build.ts" }, dependencies: { "@fusion/engine": "workspace:*" } }, "export const desktop = 1;\n");
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  return root;
}

test("desktop source hash changes for every input surface and ignores unrelated packages and dist", (t) => {
  const root = createWorkspace();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = computeDesktopRuntimeSourceHash(root);
  assert.match(base, /^[0-9a-f]{16,}$/);

  // Unrelated package and gitignored desktop dist do not invalidate.
  writeFileSync(path.join(root, "packages/unrelated/src/index.ts"), "export const u = 2;\n");
  mkdirSync(path.join(root, "packages/desktop/dist"), { recursive: true });
  writeFileSync(path.join(root, "packages/desktop/dist/main.js"), "built\n");
  assert.equal(computeDesktopRuntimeSourceHash(root), base);

  const surfaces = [
    ["desktop source (uncommitted edit)", "packages/desktop/src/index.ts", "export const desktop = 2;\n"],
    ["direct dependency", "packages/engine/src/index.ts", "export const engine = 2;\n"],
    ["transitive dependency", "packages/core/src/index.ts", "export const core = 2;\n"],
    ["lockfile", "pnpm-lock.yaml", "lockfileVersion: '9.0'\n# changed\n"],
    ["new untracked desktop file", "packages/desktop/src/extra.ts", "export {};\n"],
  ];
  let previous = base;
  for (const [label, file, content] of surfaces) {
    writeFileSync(path.join(root, file), content);
    const next = computeDesktopRuntimeSourceHash(root);
    assert.notEqual(next, previous, `${label} must change the desktop source hash`);
    previous = next;
  }
});

test("reuse requires a matching stamp from a successful build", (t) => {
  const root = createWorkspace();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const distDir = path.join(root, "packages/desktop/dist");
  const hash = computeDesktopRuntimeSourceHash(root);

  assert.deepEqual(evaluateDesktopRuntimeReuse({ distDir, currentHash: hash }), { reuse: false, reason: "missing" });
  mkdirSync(distDir, { recursive: true });
  assert.deepEqual(evaluateDesktopRuntimeReuse({ distDir, currentHash: hash }), { reuse: false, reason: "unstamped" });

  writeDesktopRuntimeStamp(distDir, hash);
  assert.deepEqual(evaluateDesktopRuntimeReuse({ distDir, currentHash: hash }), { reuse: true, reason: "current" });

  writeFileSync(path.join(root, "packages/core/src/index.ts"), "export const core = 3;\n");
  const changed = computeDesktopRuntimeSourceHash(root);
  assert.deepEqual(evaluateDesktopRuntimeReuse({ distDir, currentHash: changed }), { reuse: false, reason: "stale" });
});

test("reuse fails closed on unreadable stamps and unavailable hashes", (t) => {
  const root = createWorkspace();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const distDir = path.join(root, "packages/desktop/dist");
  mkdirSync(distDir, { recursive: true });
  const hash = computeDesktopRuntimeSourceHash(root);

  for (const body of ["not json", JSON.stringify({ sourceHash: hash }), JSON.stringify({ schema: "other", sourceHash: hash }), "null"]) {
    writeFileSync(path.join(distDir, DESKTOP_RUNTIME_STAMP), body);
    assert.deepEqual(evaluateDesktopRuntimeReuse({ distDir, currentHash: hash }), { reuse: false, reason: "unreadable-stamp" }, body);
  }

  writeDesktopRuntimeStamp(distDir, hash);
  for (const currentHash of [null, undefined, ""]) {
    assert.deepEqual(evaluateDesktopRuntimeReuse({ distDir, currentHash }), { reuse: false, reason: "no-source-hash" });
  }
  // Outside a git work tree the hash is unavailable, so nothing can be reused.
  assert.equal(computeDesktopRuntimeSourceHash(root, { gitFn: () => null }), null);
});

test("a workspace without @fusion/desktop yields no hash", (t) => {
  const root = createWorkspace();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  rmSync(path.join(root, "packages/desktop"), { recursive: true, force: true });
  assert.equal(computeDesktopRuntimeSourceHash(root), null);
});
