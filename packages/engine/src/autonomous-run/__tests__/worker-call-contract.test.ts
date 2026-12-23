/**
 * FNXC:AutonomousRunProvider 2026-12-23-08:30:
 * M1-B live run 51284781456 failed its first coder turn because the model sent worker arguments {"command": ..., "timeout": 120000} and the extra key was fatal.
 * workerCallProblem classifies the arguments; the agent loop answers a problem with invalidWorkerCallResult and executes nothing from that batch (end to end in quality-functional.e2e.slow.test.ts).
 *
 * FNXC:AutonomousRunWorkerRecovery 2026-12-23-09:56:
 * M1-B live run 51298429950: the rejected implementation command was never resent. Numeric time-limit keys are now dropped and the command executes under the controller's own limit (reported, never silent); every other extra key is still rejected, and the rejection names the command that did not run.
 */
import { describe, expect, it } from "vitest";
import { commandPreview, invalidWorkerCallResult, MAX_INVALID_WORKER_BATCHES, parseWorkerCall, skippedWorkerCallResult, workerCallProblem } from "../agents.js";

describe("worker call contract", () => {
  it("accepts exactly one non-empty command", () => {
    expect(workerCallProblem(JSON.stringify({ command: "npm test" }))).toBeUndefined();
    expect(parseWorkerCall(JSON.stringify({ command: "npm test" }))).toEqual({ command: "npm test", ignored: [] });
  });

  it("executes a call whose only extra keys are numeric time limits, unchanged, and reports the ignored keys", () => {
    for (const key of ["timeout", "timeout_ms", "timeoutMs", "timeout_seconds", "timeoutSeconds", "timeout_sec"]) {
      expect(parseWorkerCall(JSON.stringify({ command: "npm test", [key]: 120000 }))).toEqual({ command: "npm test", ignored: [key] });
    }
    expect(parseWorkerCall(JSON.stringify({ command: "a\nb", timeout: 0, timeout_ms: 5 }))).toEqual({ command: "a\nb", ignored: ["timeout", "timeout_ms"] });
  });

  it("never repairs ambiguous or semantics-changing arguments", () => {
    expect(workerCallProblem(JSON.stringify({ command: "npm test", cwd: "/" }))).toBe('unsupported argument(s) "cwd"');
    expect(workerCallProblem(JSON.stringify({ command: "npm test", env: { A: "1" } }))).toBe('unsupported argument(s) "env"');
    expect(workerCallProblem(JSON.stringify({ command: "npm test", sudo: true }))).toBe('unsupported argument(s) "sudo"');
    expect(workerCallProblem(JSON.stringify({ command: "npm test", timeout: "120" }))).toBe('unsupported argument(s) "timeout"');
    expect(workerCallProblem(JSON.stringify({ command: "npm test", timeout: -1 }))).toBe('unsupported argument(s) "timeout"');
    expect(workerCallProblem(JSON.stringify({ command: "npm test", timeout: null }))).toBe('unsupported argument(s) "timeout"');
    expect(workerCallProblem(JSON.stringify({ command: "npm test", timeout: 5, cwd: "/" }))).toBe('unsupported argument(s) "cwd"');
    expect(workerCallProblem(JSON.stringify({ timeout: 5 }))).toBe('"command" must be a non-empty string');
    expect(parseWorkerCall(JSON.stringify({ command: "npm test", cwd: "/" }))).toEqual({ problem: 'unsupported argument(s) "cwd"', command: "npm test" });
  });

  it("names each kind of invalid arguments instead of failing the run", () => {
    expect(workerCallProblem("{not json")).toBe("arguments are not valid JSON");
    expect(workerCallProblem("[]")).toBe("arguments are not a JSON object");
    expect(workerCallProblem(JSON.stringify({ command: "  " }))).toBe('"command" must be a non-empty string');
    expect(workerCallProblem(JSON.stringify({}))).toBe('"command" must be a non-empty string');
  });

  it("tells the model the contract, that nothing ran, and which command did not run", () => {
    const text = invalidWorkerCallResult('unsupported argument(s) "cwd"', "cat > package.json <<'EOF'\n{}\nEOF");
    expect(text).toContain('takes exactly {"command": "<shell command>"}');
    expect(text).toContain("Nothing in this batch was executed");
    expect(text).toContain(`NOT EXECUTED: ${JSON.stringify("cat > package.json <<'EOF' …")}`);
    expect(skippedWorkerCallResult("npm test")).toContain('NOT EXECUTED: "npm test"');
    expect(commandPreview("x".repeat(500))).toHaveLength(162);
    expect(MAX_INVALID_WORKER_BATCHES).toBe(3);
  });
});
