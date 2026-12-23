import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { acquireRunLease } from "../run-lease.js";

const linux = process.platform === "linux";
describe.skipIf(!linux)("exclusive operational run ownership", () => {
  it("rejects a second simultaneous controller for the same run directory and releases for recovery", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-ops-lease-"));
    const first = await acquireRunLease(dir);
    try {
      await expect(acquireRunLease(dir)).rejects.toThrow(/already active/);
      first.assertHeld();
    } finally {
      await first.release();
    }
    const resume = await acquireRunLease(dir);
    try { resume.assertHeld(); } finally { await resume.release(); rmSync(dir, { recursive: true, force: true }); }
  });

  it("the OS releases ownership after the parent controller is killed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-ops-abrupt-"));
    const source = fileURLToPath(new URL("../run-lease.ts", import.meta.url));
    const code = `import { acquireRunLease } from ${JSON.stringify(source)}; await acquireRunLease(process.argv[1]); console.log("ACQUIRED"); setInterval(() => {}, 10_000);`;
    const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code, dir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("nested process did not acquire lock")), 6_000);
        let buffer = "";
        child.stdout.on("data", (chunk: Buffer) => {
          buffer += String(chunk);
          if (buffer.includes("ACQUIRED")) { clearTimeout(timer); resolve(); }
        });
        child.once("exit", () => { clearTimeout(timer); reject(new Error("nested process exited before signal")); });
      });
      await expect(acquireRunLease(dir)).rejects.toThrow(/already active/);
      child.kill("SIGKILL");
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
      // The kernel drops flock after the keeper sees EOF on its parent pipe.
      let recovered = false;
      for (let i = 0; i < 30 && !recovered; i++) {
        try {
          const next = await acquireRunLease(dir);
          next.assertHeld();
          await next.release();
          recovered = true;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      expect(recovered).toBe(true);
    } finally {
      child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("different run directories can proceed independently", async () => {
    const one = mkdtempSync(join(tmpdir(), "fusion-ops-a-"));
    const two = mkdtempSync(join(tmpdir(), "fusion-ops-b-"));
    const a = await acquireRunLease(one);
    const b = await acquireRunLease(two);
    try { a.assertHeld(); b.assertHeld(); }
    finally {
      await Promise.all([a.release(), b.release()]);
      rmSync(one, { recursive: true, force: true });
      rmSync(two, { recursive: true, force: true });
    }
  });
});
