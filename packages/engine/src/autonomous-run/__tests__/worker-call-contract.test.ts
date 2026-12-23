/**
 * FNXC:AutonomousRunProvider 2026-12-23-08:30:
 * M1-B live run 51284781456 failed its first coder turn because the model sent worker arguments {"command": ..., "timeout": 120000} and the extra key was fatal.
 * workerCallProblem classifies the arguments; the agent loop answers a problem with invalidWorkerCallResult and executes nothing from that batch (end to end in quality-functional.e2e.slow.test.ts).
 */
import { describe, expect, it } from "vitest";
import { invalidWorkerCallResult, MAX_INVALID_WORKER_BATCHES, workerCallProblem } from "../agents.js";

describe("worker call contract", () => {
  it("accepts exactly one non-empty command", () => {
    expect(workerCallProblem(JSON.stringify({ command: "npm test" }))).toBeUndefined();
  });

  it("names each kind of invalid arguments instead of failing the run", () => {
    expect(workerCallProblem(JSON.stringify({ command: "npm test", timeout: 120000 }))).toBe('unsupported argument(s) "timeout"');
    expect(workerCallProblem("{not json")).toBe("arguments are not valid JSON");
    expect(workerCallProblem("[]")).toBe("arguments are not a JSON object");
    expect(workerCallProblem(JSON.stringify({ command: "  " }))).toBe('"command" must be a non-empty string');
    expect(workerCallProblem(JSON.stringify({}))).toBe('"command" must be a non-empty string');
  });

  it("tells the model the contract and that nothing ran", () => {
    const text = invalidWorkerCallResult('unsupported argument(s) "timeout"');
    expect(text).toContain('takes exactly {"command": "<shell command>"}');
    expect(text).toContain("Nothing in this batch was executed");
    expect(MAX_INVALID_WORKER_BATCHES).toBe(3);
  });
});
