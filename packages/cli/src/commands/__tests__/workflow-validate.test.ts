import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILTIN_PR_WORKFLOW_IR } from "@fusion/core";

/*
FNXC:CliTests 2026-12-22-10:44:
`fn workflow validate` had no test, and R-11 faked @fusion/engine in bin.test's routing tests.
This file drives runWorkflowValidate against the REAL @fusion/engine validateWorkflowIrDryRun (no engine mock).
Only the project store seam is faked, so the test needs no database.
Requirements under test: validation never mutates workflows; exit 0 for valid IR, 1 for invalid IR, 2 for usage, unreadable-file and unknown-id errors; and the store owner is shut down before any process exit.
*/
const storeState = vi.hoisted(() => ({
  definitions: new Map<string, { ir: unknown }>(),
  shutdownBeforeExit: [] as boolean[],
  shutdownCalls: 0,
}));

vi.mock("../../project-resolver.js", () => ({
  getStore: vi.fn(async () => ({
    getWorkflowDefinition: vi.fn(async (id: string) => storeState.definitions.get(id)),
  })),
  cleanupProjectResolution: vi.fn(async () => {
    storeState.shutdownCalls += 1;
  }),
}));

const output = vi.hoisted(() => ({ text: "" }));
vi.mock("../../output.js", () => ({
  result: (text: string) => {
    output.text += text;
  },
}));

import { runWorkflowValidate } from "../workflow.js";

class ExitSignal extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit:${code}`);
  }
}

async function runAndCaptureExit(opts: Parameters<typeof runWorkflowValidate>[0]): Promise<number | undefined> {
  try {
    await runWorkflowValidate(opts);
  } catch (error) {
    if (error instanceof ExitSignal) return error.code;
    throw error;
  }
  throw new Error("runWorkflowValidate returned without exiting");
}

/** Deep copy so a test's mutation never leaks into the shared built-in IR. */
function builtinIrCopy(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(BUILTIN_PR_WORKFLOW_IR)) as Record<string, unknown>;
}

describe("fn workflow validate against the real engine validator", () => {
  let dir: string;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fn-workflow-validate-"));
    storeState.definitions.clear();
    storeState.shutdownBeforeExit = [];
    storeState.shutdownCalls = 0;
    output.text = "";
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      storeState.shutdownBeforeExit.push(storeState.shutdownCalls > 0);
      throw new ExitSignal(code);
    }) as typeof process.exit);
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  function writeIr(ir: unknown): string {
    const file = join(dir, "workflow.json");
    writeFileSync(file, JSON.stringify(ir));
    return file;
  }

  it("accepts the built-in PR workflow IR from a file and exits 0 after shutting the store down", async () => {
    const code = await runAndCaptureExit({ file: writeIr(builtinIrCopy()), json: true });

    expect(code).toBe(0);
    expect(JSON.parse(output.text)).toEqual({ valid: true });
    expect(storeState.shutdownBeforeExit).toEqual([true]);
  });

  it("rejects IR whose edge targets an unknown node with a typed workflow-ir error and exit 1", async () => {
    const ir = builtinIrCopy();
    (ir.edges as unknown[]).push({ from: "start", to: "no-such-node" });

    const code = await runAndCaptureExit({ file: writeIr(ir), json: true });

    expect(code).toBe(1);
    const payload = JSON.parse(output.text) as { valid: boolean; errors: Array<{ type: string; message: string }> };
    expect(payload.valid).toBe(false);
    expect(payload.errors).toHaveLength(1);
    expect(payload.errors[0]?.type).toBe("workflow-ir");
    expect(payload.errors[0]?.message).toContain("no-such-node");
    expect(storeState.shutdownBeforeExit).toEqual([true]);
  });

  it("reports an invalid IR in human mode on stderr with exit 1", async () => {
    const ir = builtinIrCopy();
    (ir.edges as unknown[]).push({ from: "start", to: "no-such-node" });

    const code = await runAndCaptureExit({ file: writeIr(ir) });

    expect(code).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith("✗ Workflow IR is invalid:");
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("validates a saved workflow by id and does not modify the stored definition", async () => {
    const stored = { ir: builtinIrCopy() };
    const before = JSON.stringify(stored);
    storeState.definitions.set("wf-pr", stored);

    const code = await runAndCaptureExit({ workflowId: "wf-pr" });

    expect(code).toBe(0);
    expect(logSpy).toHaveBeenCalledWith("✓ Workflow IR is valid. No workflow was created or mutated.");
    expect(JSON.stringify(stored)).toBe(before);
    expect(storeState.shutdownBeforeExit).toEqual([true]);
  });

  it("exits 2 for an unknown workflow id", async () => {
    const code = await runAndCaptureExit({ workflowId: "missing", json: true });

    expect(code).toBe(2);
    expect(JSON.parse(output.text)).toEqual({ valid: false, error: "Workflow 'missing' not found" });
    expect(storeState.shutdownBeforeExit).toEqual([true]);
  });

  it("exits 2 for an unparseable IR file", async () => {
    const file = join(dir, "broken.json");
    writeFileSync(file, "{ not json");

    const code = await runAndCaptureExit({ file, json: true });

    expect(code).toBe(2);
    const payload = JSON.parse(output.text) as { valid: boolean; error: string };
    expect(payload.valid).toBe(false);
    expect(payload.error).toContain("Failed to read or parse workflow IR file");
  });

  it("exits 2 with usage when neither an id nor a file is given, without opening a store", async () => {
    const code = await runAndCaptureExit({ json: true });

    expect(code).toBe(2);
    expect(JSON.parse(output.text)).toEqual({ valid: false, error: "Usage: fn workflow validate <id> | --file <path> [--json]" });
    expect(storeState.shutdownCalls).toBe(0);
  });
});
