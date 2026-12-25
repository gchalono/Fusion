/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Async, bounded command execution for the autonomous run pipeline.
 * Never blocks the event loop (engine rule: no execSync for user-configured commands); every command has a timeout and an output cap so a hung test or a chatty build cannot wedge or flood the run.
 */
import { spawn } from "node:child_process";

export interface CommandResult {
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  /** Combined stdout+stderr, truncated from the front to `maxOutputChars`. */
  output: string;
  durationMs: number;
}

export interface RunCommandOptions {
  cwd: string;
  timeoutMs?: number;
  maxOutputChars?: number;
  env?: NodeJS.ProcessEnv;
  /** Written to stdin, which is then closed; stdin is not connected when absent. */
  input?: string;
  /**
   * FNXC:AutonomousRunSandbox 2026-12-21-19:14:
   * false: the child gets exactly `env` (sandboxed commands receive an allowlisted environment, nothing inherited from the controller). Default true: `env` is merged over the controller's environment.
   */
  inheritEnv?: boolean;
}

/** Keep the tail: failures are usually reported at the end of test output. */
export function tailText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `[... ${text.length - maxChars} earlier characters omitted ...]\n${text.slice(-maxChars)}`;
}

function collect(child: ReturnType<typeof spawn>, cap: number): () => string {
  let buffer = "";
  let discarded = 0;
  const append = (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    if (buffer.length > cap * 2) {
      discarded += buffer.length - cap;
      buffer = buffer.slice(-cap);
    }
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  return () => discarded ? `[... ${discarded + buffer.length - cap} earlier characters omitted ...]\n${buffer.slice(-cap)}` : tailText(buffer, cap);
}

/** Byte-exact result: stdout is never decoded or mixed with stderr. */
export interface ByteCommandResult {
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  stdout: Buffer;
  /** stdout exceeded `maxStdoutBytes`; `stdout` is then empty and must not be used. */
  overflowed: boolean;
  /** Decoded stderr tail for diagnostics only. */
  stderr: string;
  durationMs: number;
}

/**
 * FNXC:AutonomousRunPersistence 2026-12-23-22:55:
 * Candidate patches must reconstruct the exact candidate bytes. `runProcess` decodes output as UTF-8 and interleaves stderr, which replaces non-UTF-8 text bytes (Latin-1, Shift-JIS, stray 0x80-0xFF in files Git treats as text) with U+FFFD and can splice warnings into a patch.
 * This runner keeps stdout as raw bytes, separate from stderr, and fails closed (overflowed=true, empty stdout) instead of truncating a patch.
 */
export function runProcessBytes(file: string, args: string[], options: Omit<RunCommandOptions, "maxOutputChars"> & { maxStdoutBytes: number }, label = [file, ...args].join(" ")): Promise<ByteCommandResult> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.inheritEnv === false ? { ...options.env } : { ...process.env, GIT_TERMINAL_PROMPT: "0", CI: process.env.CI ?? "1", ...options.env },
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    if (options.input !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(options.input);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let overflowed = false;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (overflowed) return;
      size += chunk.length;
      if (size > options.maxStdoutBytes) { overflowed = true; chunks.length = 0; return; }
      chunks.push(chunk);
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => { stderr = tailText(stderr + chunk.toString("utf8"), 20_000); });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    let settled = false;
    const finish = (exitCode: number | null, extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ command: label, exitCode, timedOut, stdout: overflowed ? Buffer.alloc(0) : Buffer.concat(chunks), overflowed, stderr: stderr + extra, durationMs: Date.now() - started });
    };
    child.on("error", (error) => finish(null, `\n[spawn error] ${error.message}`));
    child.on("close", (code) => finish(timedOut ? null : code));
  });
}

/** Run an executable with argv (git plumbing). */
export function runProcess(file: string, args: string[], options: RunCommandOptions, label = [file, ...args].join(" ")): Promise<CommandResult> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  const cap = options.maxOutputChars ?? 20_000;
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.inheritEnv === false ? { ...options.env } : { ...process.env, GIT_TERMINAL_PROMPT: "0", CI: process.env.CI ?? "1", ...options.env },
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    if (options.input !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(options.input);
    }
    const read = collect(child, cap);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        // Kill the whole process group so test runners' children die too.
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    const finish = (exitCode: number | null, extra = "") => {
      clearTimeout(timer);
      resolve({ command: label, exitCode, timedOut, output: read() + extra, durationMs: Date.now() - started });
    };
    child.on("error", (error) => finish(null, `\n[spawn error] ${error.message}`));
    child.on("close", (code) => finish(timedOut ? null : code));
  });
}
