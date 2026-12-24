import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { appendEventLine, replaceCheckpoint } from "../checkpoint-store.js";

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "fusion-checkpoint-"));
  roots.push(root);
  const path = join(root, "state.json");
  const prior = { version: 1, runId: "run-one", phase: "coding", counter: 12, completedPhases: ["preparing"] };
  writeFileSync(path, JSON.stringify(prior));
  return { root, path, prior };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("durable run state replacement", () => {
  it("preserves the prior checkpoint if disk becomes full before rename", async () => {
    const { root, path, prior } = fixture();
    await expect(replaceCheckpoint(path, { ...prior, phase: "verifying" }, {
      afterStage: (stage) => {
        if (stage === "synced-temp") throw Object.assign(new Error("injected ENOSPC"), { code: "ENOSPC" });
      },
    })).rejects.toThrow(/ENOSPC/);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(prior);
    expect(readdirSync(root)).toEqual(["state.json"]);
  });

  it("replaces an existing state atomically and leaves no temporary files", async () => {
    const { root, path, prior } = fixture();
    await replaceCheckpoint(path, { ...prior, phase: "reviewing" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ runId: prior.runId, phase: "reviewing" });
    expect(readdirSync(root)).toEqual(["state.json"]);
  });

  it("never returns a truncated checkpoint when an error follows rename", async () => {
    const { path, prior } = fixture();
    await expect(replaceCheckpoint(path, { ...prior, phase: "delivering" }, {
      afterStage: (stage) => { if (stage === "renamed") throw new Error("injected crash after rename"); },
    })).rejects.toThrow(/after rename/);
    expect(JSON.parse(readFileSync(path, "utf8")).phase).toBe("delivering");
  });

  it("preserves prior state under an actual SIGKILL before rename", async () => {
    const { path, prior } = fixture();
    const childSource = `import { replaceCheckpoint } from ${JSON.stringify(fileURLToPath(new URL("../checkpoint-store.ts", import.meta.url)))}; 
      await replaceCheckpoint(process.argv[1], { version: 1, runId: "run-one", phase: "delivering", payload: "x".repeat(500000) }, {
        afterStage: async () => { process.stdout.write("TEMP_SYNCED\\n"); await new Promise(() => {}); },
      });`;
    const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", childSource, path], { stdio: ["ignore", "pipe", "pipe"] });
    try {
      await new Promise<void>((resolve, reject) => {
        let output = "";
        const timer = setTimeout(() => reject(new Error("child did not reach synced temp stage")), 6000);
        child.stdout.on("data", (chunk: Buffer) => {
          output += String(chunk);
          if (output.includes("TEMP_SYNCED")) { clearTimeout(timer); resolve(); }
        });
        child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`child unexpectedly exited: ${code}`)); });
      });
      child.kill("SIGKILL");
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(prior);
    } finally {
      child.kill("SIGKILL");
    }
  });
});

/*
FNXC:AutonomousRunEvidence 2026-12-24-09:19:
A hard stop mid-append leaves a torn final line; the next process's first event must start on its own line, so a line-based evaluator loses only the torn line.
*/
describe("append-only event log after an abrupt stop", () => {
  const lines = (path: string) => readFileSync(path, "utf8").split("\n").filter(Boolean);

  it("closes a torn final line before the first append of a new process, and only once", async () => {
    const { root } = fixture();
    const path = join(root, "events.jsonl");
    writeFileSync(path, `${JSON.stringify({ type: "phase", message: "coding" })}\n{"type":"turn","mess`);
    const checked = new Set<string>();
    await appendEventLine(path, JSON.stringify({ type: "resumed", message: "after restart" }), checked);
    await appendEventLine(path, JSON.stringify({ type: "phase", message: "reviewing" }), checked);
    const parsed = lines(path).map((line) => { try { return JSON.parse(line) as { type: string }; } catch { return "torn"; } });
    expect(parsed).toEqual([{ type: "phase", message: "coding" }, "torn", { type: "resumed", message: "after restart" }, { type: "phase", message: "reviewing" }]);
  });

  it("adds nothing to an intact log and creates a missing one", async () => {
    const { root } = fixture();
    const intact = join(root, "intact.jsonl");
    writeFileSync(intact, `${JSON.stringify({ type: "a" })}\n`);
    await appendEventLine(intact, JSON.stringify({ type: "b" }), new Set());
    expect(readFileSync(intact, "utf8")).toBe(`${JSON.stringify({ type: "a" })}\n${JSON.stringify({ type: "b" })}\n`);
    const fresh = join(root, "fresh.jsonl");
    await appendEventLine(fresh, JSON.stringify({ type: "c" }), new Set());
    expect(readFileSync(fresh, "utf8")).toBe(`${JSON.stringify({ type: "c" })}\n`);
  });
});
