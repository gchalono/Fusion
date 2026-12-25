/**
 * FNXC:AutonomousRunBrowser 2026-12-22-03:54:
 * Conditions for the opt-in `network: "loopback"` sandbox mode (lead decision on DealSpec#23, issuecomment-7936187650):
 * the default stays as it was (no loopback argument or ioctl, socket syscalls denied); with "loopback" a process inside cannot reach a host 127.0.0.1 TCP listener or a host unix socket outside its mounts, while two processes in the same launch reach each other on 127.0.0.1;
 * and only the browser-review session passes "loopback" (a code-construct guard over the engine sources).
 */
import { createServer as createTcpServer, type Server } from "node:net";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { detectSandbox, runSandboxed, sandboxEnv, sandboxInvocation, type SandboxCapability, type SandboxSpec } from "../sandbox.js";

const host = await detectSandbox();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "fusion-sbx-net-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const listen = (server: Server, ...where: [number, string] | [string]) => new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(...(where as [number, string]), () => resolve()); });

describe("sandbox network mode: invocation", () => {
  const specFor = (dir: string, network?: SandboxSpec["network"]): SandboxSpec => ({ cwd: dir, writable: [dir], ...(network ? { network } : {}) });
  for (const capability of [{ kind: "unshare", executable: "/usr/bin/unshare" }, { kind: "bwrap", executable: "/usr/bin/bwrap" }] as SandboxCapability[]) {
    it(`keeps the default ${capability.kind} invocation free of any loopback argument or interface set-up`, () => {
      const dir = scratch();
      const omitted = sandboxInvocation(capability, "true", specFor(dir), "/stage");
      expect(sandboxInvocation(capability, "true", specFor(dir, "none"), "/stage")).toEqual(omitted);
      expect(omitted.args).not.toContain("loopback");
      expect(omitted.args.join("\n")).not.toContain("0x8914");
      const loopback = sandboxInvocation(capability, "true", specFor(dir, "loopback"), "/stage");
      expect(loopback.args.at(-1)).toBe("loopback");
      expect(loopback.args.slice(0, -1).filter((a, i) => a !== omitted.args[i]).length).toBe(1);
    });
  }
});

describe.skipIf(host.kind === "none")(`sandbox network mode in the OS sandbox (host: ${host.kind})`, () => {
  const run = (command: string, network?: SandboxSpec["network"]) => {
    const dir = scratch();
    return runSandboxed(host, command, { cwd: dir, writable: [dir], ...(network ? { network } : {}) }, { timeoutMs: 20_000, env: sandboxEnv({}, dir) });
  };
  const probe = (body: string) => `/usr/bin/python3 -I -S -c '${body.replaceAll("'", "'\\''")}'`;

  it("still denies socket creation by default", async () => {
    const result = await run(probe(`import socket, sys
try:
    socket.socket(socket.AF_INET, socket.SOCK_STREAM)
except PermissionError:
    print("DENIED"); sys.exit(0)
print("CREATED")`));
    expect(result.output.trim()).toBe("DENIED");
  });

  it("with loopback, cannot connect to a TCP listener on the host's 127.0.0.1", async () => {
    const server = createTcpServer((socket) => { socket.end("HOST\n"); });
    await listen(server, 0, "127.0.0.1");
    cleanups.push(() => new Promise((resolve) => server.close(resolve)));
    const port = (server.address() as { port: number }).port;
    let accepted = 0;
    server.on("connection", () => { accepted += 1; });
    const result = await run(probe(`import socket
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.settimeout(3)
try:
    s.connect(("127.0.0.1", ${port})); print("CONNECTED", s.recv(16))
except OSError as e:
    print("REFUSED", type(e).__name__)`), "loopback");
    expect(result.output).toMatch(/^REFUSED/m);
    expect(accepted).toBe(0);
  });

  it("with loopback, cannot connect to a host unix socket outside its mounts", async () => {
    const outside = scratch();
    const path = join(outside, "host.sock");
    const server = createTcpServer((socket) => { socket.end("HOST\n"); });
    await listen(server, path);
    cleanups.push(() => new Promise((resolve) => server.close(resolve)));
    const result = await run(probe(`import socket
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
try:
    s.connect(${JSON.stringify(path)}); print("CONNECTED", s.recv(16))
except OSError as e:
    print("REFUSED", type(e).__name__)`), "loopback");
    expect(result.output).toMatch(/^REFUSED/m);
  });

  it("with loopback, two processes in the same launch connect to each other on 127.0.0.1", async () => {
    const result = await run([
      probe(`import socket
s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(1)
open("port", "w").write(str(s.getsockname()[1]))
c, _ = s.accept(); c.sendall(b"INSIDE"); c.close()`) + " &",
      "while [ ! -s port ]; do sleep 0.05; done",
      probe(`import socket
c = socket.create_connection(("127.0.0.1", int(open("port").read())), timeout=5)
print("GOT", c.recv(16).decode())`),
      "wait",
    ].join("\n"), "loopback");
    expect(result.output).toContain("GOT INSIDE");
    expect(result.exitCode).toBe(0);
  });
});

describe("sandbox network mode: callers", () => {
  it("only the browser-review session passes network: \"loopback\"", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "..");
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === "__tests__" ? [] : files(join(dir, e.name))) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []);
    const callers = files(src).filter((f) => /network:\s*"loopback"/.test(readFileSync(f, "utf8"))).map((f) => f.slice(src.length + 1));
    expect(callers).toEqual(["browser.ts"]);
  });
});
