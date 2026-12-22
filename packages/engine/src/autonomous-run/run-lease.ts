/**
 * Exclusive Linux run ownership across processes.
 *
 * Linux flock on the run DIRECTORY (not an unlinkable lockfile) is released by
 * the kernel when the keeper dies. The small Python standard-library keeper
 * exits on stdin EOF if its Node parent crashes; no PID-based stale lock
 * stealing or manual deletion is required. Never run two model sessions for
 * the same checkpoint concurrently.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

const KEEPER = `
import os, sys, fcntl
try:
    fd = os.open(sys.argv[1], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    print("BUSY", flush=True)
    raise SystemExit(73)
except OSError:
    print("UNAVAILABLE", flush=True)
    raise SystemExit(74)
print("LOCKED", flush=True)
sys.stdin.buffer.read()
`;

export interface RunLease {
  assertHeld(): void;
  release(): Promise<void>;
}

export async function acquireRunLease(runDir: string): Promise<RunLease> {
  if (process.platform !== "linux") throw new Error("run ownership requires Linux flock");
  const child: ChildProcessWithoutNullStreams = spawn("/usr/bin/python3", ["-u", "-c", KEEPER, runDir], {
    stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", PYTHONNOUSERSITE: "1" },
  });
  let released = false, acquired = false, exited = false, settled = false;
  let output = "", errors = "";
  // A BUSY keeper exits before the parent writes/ends stdin. EPIPE is expected
  // during that refusal and must never crash the controller process.
  child.stdin.on("error", () => {});
  child.stderr.on("data", (chunk: Buffer) => { errors = (errors + String(chunk)).slice(-240); });
  child.once("exit", () => { exited = true; });
  const stop = () => {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const complete = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => complete(new Error("run ownership keeper did not start within 10 seconds")), 10_000);
      child.once("error", (error) => complete(new Error(`cannot launch run ownership keeper: ${error.message}`)));
      child.once("exit", (code) => complete(new Error(code === 73
        ? "this run is already active in another process; do not resume it concurrently"
        : `run ownership keeper exited without locking the run directory (exit ${code}; ${errors})`)));
      child.stdout.on("data", (chunk: Buffer) => {
        if (settled) return;
        output += String(chunk);
        if (output.length > 256) return complete(new Error("unexpected run ownership response"));
        const line = output.split("\n")[0];
        if (line === "LOCKED") { acquired = true; complete(); }
        else if (line === "BUSY") complete(new Error("this run is already active in another process; do not resume it concurrently"));
        else if (line === "UNAVAILABLE") complete(new Error("Linux directory flock is unavailable; refuse to start a run without exclusive ownership"));
      });
    });
  } catch (error) {
    stop();
    throw error;
  }
  if (!acquired || exited) { stop(); throw new Error("run ownership keeper exited before acquisition completed"); }
  return {
    assertHeld() {
      if (released || exited || child.exitCode !== null || child.signalCode !== null) {
        throw new Error("run ownership was lost; refusing further model calls, commit or delivery");
      }
    },
    async release() {
      if (released) return;
      released = true;
      if (exited || child.exitCode !== null) return;
      child.stdin.end();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 2_000);
        child.once("exit", () => { clearTimeout(timer); resolve(); });
      });
    },
  };
}
