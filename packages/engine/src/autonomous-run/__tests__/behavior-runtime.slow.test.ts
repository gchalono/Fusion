/** Qualified-host test. No paid models, no external network or browser dependency. */
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { behaviorCommand } from "../behavior-runtime.js";
import { prepareNodeRuntime } from "../runtimes.js";
import { commandSandbox, runSandboxed } from "../sandbox.js";

const qualified = process.env.FUSION_TEST_SANDBOX_NODE === "1";
describe.runIf(qualified)("Node acceptance in the actual worker sandbox", () => {
  it("allows internal HTTP loopback but blocks external network and host-secret reads", async () => {
    const root = mkdtempSync(join(tmpdir(), "fusion-node-sandbox-"));
    const secret = mkdtempSync(join(tmpdir(), "fusion-host-secret-"));
    const toolRoot = mkdtempSync(join(tmpdir(), "fusion-approved-node-"));
    writeFileSync(join(secret, "oracle.json"), '{"hidden":true}');
    try {
      const script = `
        import http from "node:http";
        import fs from "node:fs";
        const server = http.createServer((_req,res) => res.end("ok"));
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        const r = await fetch("http://127.0.0.1:" + server.address().port);
        const internal = await r.text();
        await new Promise(resolve => server.close(resolve));
        let external = false;
        try { await fetch("https://example.com", {signal:AbortSignal.timeout(1500)}); external = true; } catch {}
        let secretReadable = false;
        try { fs.readFileSync(process.argv[2]); secretReadable = true; } catch {}
        console.log(JSON.stringify({internal, external, secretReadable}));
      `;
      writeFileSync(join(root, "check.mjs"), script);
      const sandbox = await commandSandbox();
      expect(sandbox.kind).not.toBe("none");
      const prepared = await prepareNodeRuntime({ dir: toolRoot });
      expect(prepared.runtime).toBeDefined();
      const runtime = prepared.runtime!;
      const result = await runSandboxed(
        sandbox,
        behaviorCommand("node", "check.mjs", [join(secret, "oracle.json")], undefined, runtime.files[0]!),
        { cwd: root, writable: [root], readOnlyWorkspace: true, network: "loopback", runtime },
        { timeoutMs: 30_000, maxOutputChars: 4096 }
      );
      expect(result.exitCode).toBe(0);
      expect(result.timedOut).toBe(false);
      expect(JSON.parse(result.output)).toEqual({ internal: "ok", external: false, secretReadable: false });
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(secret, { recursive: true, force: true });
      rmSync(toolRoot, { recursive: true, force: true });
    }
  });
});
