/** Offline operational mechanisms at exact HEAD; requires Node 22 --experimental-strip-types.
 * No models, network, git push or untrusted code. Qualified sandbox tests
 * remain separate and mandatory for release.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { replaceCheckpoint } from "../packages/engine/src/autonomous-run/checkpoint-store.ts";
import { acquireRunLease } from "../packages/engine/src/autonomous-run/run-lease.ts";
import { validateRepositorySpec, assertOperationalSpace } from "../packages/engine/src/autonomous-run/operational-preflight.ts";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "fusion-ops-test-"));
  const file = join(dir, "state.json");
  const state = { version: 1, runId: "run-one", completedPhases: [], phase: "coding" };
  writeFileSync(file, JSON.stringify(state));
  return { dir, file, state };
}

test("short/failed checkpoint write never corrupts the last complete state", async () => {
  const { dir, file, state } = fixture();
  try {
    await assert.rejects(replaceCheckpoint(file, { ...state, phase: "reviewing" }, {
      afterStage: (stage) => { if (stage === "synced-temp") throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); },
    }), /ENOSPC/);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), state);
    assert.deepEqual(readdirSync(dir), ["state.json"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("full checkpoint replacement and post-rename fault both produce complete JSON", async () => {
  const { dir, file, state } = fixture();
  try {
    await replaceCheckpoint(file, { ...state, phase: "reviewing" });
    assert.equal(JSON.parse(readFileSync(file, "utf8")).phase, "reviewing");
    await assert.rejects(replaceCheckpoint(file, { ...state, phase: "delivering" }, {
      afterStage: (stage) => { if (stage === "renamed") throw new Error("after rename"); },
    }), /after rename/);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).phase, "delivering");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("SIGKILL after temporary-file fsync retains the previous state", async () => {
  const { dir, file, state } = fixture();
  const source = `import {replaceCheckpoint} from ${JSON.stringify(new URL("../packages/engine/src/autonomous-run/checkpoint-store.ts", import.meta.url).href)};
await replaceCheckpoint(process.argv[1], { runId: "run-one", phase:"delivering", payload: "x".repeat(500000) }, {afterStage: async (stage) => { if (stage === "synced-temp") { console.log("TEMP_SYNCED"); await new Promise(() => {}); }} });`;
  const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", source, file], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("fault child did not fsync temp")), 6_000);
      child.stdout.on("data", (chunk) => { if (String(chunk).includes("TEMP_SYNCED")) { clearTimeout(timeout); resolve(); } });
      child.once("exit", (code) => { clearTimeout(timeout); reject(new Error("early child exit " + code)); });
    });
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), state);
  } finally { child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});
test("flock refuses concurrent same-run writer and permits clean resume", async () => {
  const { dir } = fixture();
  const lease = await acquireRunLease(dir);
  try {
    lease.assertHeld();
    await assert.rejects(acquireRunLease(dir), /already active/);
  } finally { await lease.release(); }
  const resumed = await acquireRunLease(dir);
  try { resumed.assertHeld(); } finally { await resumed.release(); rmSync(dir, { recursive: true, force: true }); }
});
test("independent run IDs do not block each other", async () => {
  const a = fixture(), b = fixture();
  const first = await acquireRunLease(a.dir), second = await acquireRunLease(b.dir);
  try { first.assertHeld(); second.assertHeld(); } finally {
    await Promise.all([first.release(), second.release()]);
    rmSync(a.dir, { recursive: true, force: true }); rmSync(b.dir, { recursive: true, force: true });
  }
});
test("SIGKILL of controller releases the lease without unsafe stale-PID stealing", async () => {
  const { dir } = fixture();
  const source = `import {acquireRunLease} from ${JSON.stringify(new URL("../packages/engine/src/autonomous-run/run-lease.ts", import.meta.url).href)};
await acquireRunLease(process.argv[1]); console.log("ACQUIRED"); setInterval(() => {}, 10000);`;
  const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", source, dir], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("controller never acquired run lock")), 6_000);
      child.stdout.on("data", (chunk) => { if (String(chunk).includes("ACQUIRED")) { clearTimeout(timeout); resolve(); } });
      child.once("exit", (code) => { clearTimeout(timeout); reject(new Error("early controller exit " + code)); });
    });
    await assert.rejects(acquireRunLease(dir), /already active/);
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    let reclaimed = false;
    for (let i = 0; i < 40 && !reclaimed; i++) {
      try {
        const lease = await acquireRunLease(dir);
        lease.assertHeld();
        await lease.release();
        reclaimed = true;
      } catch { await new Promise((resolve) => setTimeout(resolve, 40)); }
    }
    assert.equal(reclaimed, true);
  } finally { child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});
test("rejects token-bearing and control-character repository specifications", () => {
  for (const repo of ["owner/repo", "git@github.com:owner/repo.git", "ssh://git@github.com/owner/repo.git"]) validateRepositorySpec(repo);
  for (const repo of ["https://username:password@github.com/x/y", "https://ghp_secret@github.com/x/y", "https://github.com/x/y?access_token=s", "https://github.com/x/y#token=s", "x\nAuthorization: Bearer secret", ""]) assert.throws(() => validateRepositorySpec(repo));
});
test("checks workspace disk capacity before provider execution", () => {
  assert.throws(() => assertOperationalSpace("/unused", 512 * 1024 * 1024, { bsize: 4096, bavail: 10 }), /insufficient/);
  assert.equal(assertOperationalSpace("/unused", 512 * 1024 * 1024, { bsize: 4096, bavail: 200000 }), 819200000);
  assert.throws(() => assertOperationalSpace("/unused", 1, { bsize: 0, bavail: 1 }), /cannot verify/);
});
