/**
 * FNXC:AutonomousRunSandbox 2026-12-22-10:47:
 * P-07 (FA-1, demonstrated): the sandbox exposed only /usr/bin-style system directories, so a Node installed anywhere else (nvm, official tarballs, /usr/local, /opt) was invisible and every `npm install`, `npm test` or Node start command exited 127.
 * Operator requirement: approved Node, npm, npx and package-manager runtimes are available inside the sandboxes without exposing unnecessary host resources.
 * These tests pin the contract: the runtime works inside the sandbox, only the Node binary and each package manager's own package directory are bound (read-only), siblings stay invisible, a venv keeps the runtime on PATH, and `localhost` resolves to loopback (P-09/FA-4).
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectSandbox, runSandboxed, sandboxEnv, sandboxInvocation, sandboxOperations, type SandboxCapability, type SandboxSpec } from "../sandbox.js";
import { nodeHeadersFor, prepareNodeRuntime } from "../runtimes.js";
import { startBrowserSandbox } from "../browser.js";

const host = await detectSandbox();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
const scratch = (prefix = "fusion-sbx-rt-") => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const nodeReal = realpathSync(process.execPath);
const nodeIsSystem = /^\/(usr\/bin|bin)\//.test(nodeReal);
const run = (spec: SandboxSpec, command: string) => runSandboxed(host, command, spec, { timeoutMs: 60_000, maxOutputChars: 8000, env: sandboxEnv({}, "/tmp") });

describe("prepareNodeRuntime (no sandbox needed)", () => {
  it("uses the approved Node's installed headers for node-gyp only when they match its version", async () => {
    const prefix = realpathSync(scratch());
    const node = join(prefix, "bin", "node");
    expect(await nodeHeadersFor(node, "v22.1.2")).toEqual({});
    const include = join(prefix, "include", "node");
    mkdirSync(include, { recursive: true });
    writeFileSync(join(include, "common.gypi"), "{}");
    writeFileSync(join(include, "node_version.h"), "#define NODE_MAJOR_VERSION 22\n#define NODE_MINOR_VERSION 1\n#define NODE_PATCH_VERSION 2\n");
    expect(await nodeHeadersFor(node, "v22.1.2")).toEqual({ dir: include });
    const mismatch = await nodeHeadersFor(node, "v22.1.3");
    expect(mismatch.dir).toBeUndefined();
    expect(mismatch.problem).toMatch(/v22\.1\.2.*v22\.1\.3/);
  });

  it("resolves the controller's own Node and its bundled npm/npx into a curated bin directory", async () => {
    const { runtime, problems } = await prepareNodeRuntime({ dir: scratch() });
    expect(problems).toEqual([]);
    expect(runtime).toBeDefined();
    expect(runtime!.files).toEqual([nodeReal]);
    expect(Object.keys(runtime!.tools)).toEqual(expect.arrayContaining(["node", "npm", "npx"]));
    for (const name of Object.keys(runtime!.tools)) expect(existsSync(join(runtime!.bin, name))).toBe(true);
    // Only package directories of the tools themselves and the approved Node's own headers, never the prefix or a shared node_modules root.
    const headers = runtime!.env.npm_config_nodedir ? join(runtime!.env.npm_config_nodedir, "include", "node") : undefined;
    for (const dir of runtime!.dirs.filter((d) => d !== runtime!.bin && d !== headers)) expect(["npm", "pnpm", "yarn"]).toContain(basename(dir));
    if (headers) expect(runtime!.dirs).toContain(headers);
  });

  it("resolves an adjacent vetted pnpm package rather than executing a PATH shell shim", async () => {
    const root = scratch();
    const bin = join(root, "node_modules", ".bin");
    const pkg = join(root, "node_modules", "pnpm");
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(pkg, "bin"), { recursive: true });
    const shim = join(bin, "pnpm");
    writeFileSync(shim, "#!/bin/sh\necho SHIM_SHOULD_NOT_EXECUTE\nexit 99\n");
    chmodSync(shim, 0o755);
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "pnpm", version: "10.33.0" }));
    writeFileSync(join(pkg, "bin", "pnpm.cjs"), "console.log('10.33.0')\n");
    const { runtime, problems } = await prepareNodeRuntime({
      dir: scratch(), env: { ...process.env, PATH: bin + ":" + (process.env.PATH ?? "") },
    });
    expect(problems.some((p) => p.startsWith("pnpm:"))).toBe(false);
    expect(runtime?.tools.pnpm).toBe("10.33.0");
    expect(runtime?.dirs).toContain(realpathSync(pkg));
    expect(readFileSync(join(runtime!.bin, "pnpm"), "utf8")).not.toContain("SHIM_SHOULD_NOT_EXECUTE");
  });

  it("refuses a PATH package-manager shim without an independently verified package", async () => {
    const root = scratch();
    const bin = join(root, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    const shim = join(bin, "pnpm");
    writeFileSync(shim, "#!/bin/sh\necho UNTRUSTED_SHIM\n");
    chmodSync(shim, 0o755);
    const { runtime, problems } = await prepareNodeRuntime({
      dir: scratch(), env: { ...process.env, PATH: bin + ":" + (process.env.PATH ?? "") },
    });
    expect(runtime?.tools.pnpm).toBeUndefined();
    expect(problems.some((p) => p.startsWith("pnpm:"))).toBe(true);
  });

  it("reports an unusable Node instead of guessing", async () => {
    const dir = scratch();
    const fake = join(dir, "node");
    writeFileSync(fake, "not an executable");
    const { runtime, problems } = await prepareNodeRuntime({ dir: join(dir, "rt"), node: fake });
    expect(runtime).toBeUndefined();
    expect(problems.join("\n")).toMatch(/node/i);
  });
});

describe("sandboxOperations: runtime mounts", () => {
  it("binds runtime files and directories read-only and refuses unsafe runtime paths", async () => {
    const work = scratch();
    const { runtime } = await prepareNodeRuntime({ dir: scratch() });
    const ops = sandboxOperations({ cwd: work, writable: [work], runtime: runtime! });
    expect(ops).toContainEqual(["f", nodeReal]);
    for (const dir of runtime!.dirs) expect(ops).toContainEqual(["r", dir]);
    for (const bad of ["/", "/etc", "/proc/self", "/dev"]) {
      expect(() => sandboxOperations({ cwd: work, writable: [work], runtime: { ...runtime!, dirs: [bad] } })).toThrow(/runtime/);
    }
    expect(() => sandboxOperations({ cwd: work, writable: [work], runtime: { ...runtime!, env: { LD_PRELOAD: "/x.so" } } })).toThrow(/runtime/);
  });

  it("gives the bubblewrap backend the same read-only runtime bindings and an /etc/hosts", async () => {
    const work = scratch();
    const stage = scratch();
    const { runtime } = await prepareNodeRuntime({ dir: scratch() });
    const { args } = sandboxInvocation({ kind: "bwrap", executable: "/usr/bin/bwrap" } as SandboxCapability, "true", { cwd: work, writable: [work], runtime: runtime! }, stage);
    const joined = args.join("\u0000");
    expect(joined).toContain(["--ro-bind", nodeReal, nodeReal].join("\u0000"));
    expect(joined).toContain(["--ro-bind", join(stage, "hosts"), "/etc/hosts"].join("\u0000"));
  });
});

describe.skipIf(host.kind === "none")(`runtime inside the OS sandbox (host: ${host.kind}${host.reason ? `; ${host.reason}` : ""})`, () => {
  it.skipIf(nodeIsSystem)("control: without a runtime, node and npm are not found (the FA-1 symptom)", async () => {
    const work = scratch();
    const result = await run({ cwd: work, writable: [work] }, "node --version; echo node=$?; npm --version; echo npm=$?");
    expect(result.output).toContain("node=127");
    expect(result.output).toContain("npm=127");
  });

  it("runs node, npm and npx from the approved runtime; the node is the controller's own", async () => {
    const work = scratch();
    const { runtime } = await prepareNodeRuntime({ dir: scratch() });
    const result = await run({ cwd: work, writable: [work], runtime: runtime! }, "node --version && npm --version && npx --version && node -e 'console.log(require(\"os\").hostname().length > 0)'");
    expect(result.exitCode, result.output).toBe(0);
    expect(result.output).toContain(process.version);
    for (const name of Object.keys(runtime!.tools).filter((t) => !["node", "npm", "npx"].includes(t))) {
      const tool = await run({ cwd: work, writable: [work], runtime: runtime! }, `${name} --version`);
      expect(tool.exitCode, `${name}: ${tool.output}`).toBe(0);
    }
  });

  it("exposes nothing beside the runtime: the node binary's siblings and other packages next to npm stay invisible, and the runtime is read-only", async () => {
    const work = scratch();
    const { runtime } = await prepareNodeRuntime({ dir: scratch() });
    const npmDir = runtime!.dirs.find((d) => basename(d) === "npm")!;
    const result = await run({ cwd: work, writable: [work], runtime: runtime! },
      `ls -A ${JSON.stringify(dirname(nodeReal))}; echo ---; ls -A ${JSON.stringify(dirname(npmDir))}; echo ---; touch ${JSON.stringify(join(npmDir, "planted"))} 2>/dev/null; echo npm-write=$?; touch ${JSON.stringify(join(runtime!.bin, "planted"))} 2>/dev/null; echo bin-write=$?; ls -A /etc`);
    const [nodeSiblings, npmSiblings, rest] = result.output.split("---\n");
    expect(nodeSiblings!.trim().split("\n")).toEqual(["node"]);
    expect(npmSiblings!.trim().split("\n").sort()).toEqual(runtime!.dirs.filter((d) => dirname(d) === dirname(npmDir)).map((d) => basename(d)).sort());
    expect(rest).toContain("npm-write=1");
    expect(rest).toContain("bin-write=1");
    expect(rest!.trim().split("\n").at(-1)).toBe("hosts");
    expect(existsSync(join(npmDir, "planted"))).toBe(false);
  });

  it("keeps the runtime on PATH when a venv is active (the venv is prepended, not substituted)", async () => {
    const work = scratch();
    const venv = scratch("fusion-sbx-venv-");
    mkdirSync(join(venv, "bin"));
    writeFileSync(join(venv, "bin", "venv-tool"), "#!/bin/sh\necho from-venv\n");
    chmodSync(join(venv, "bin", "venv-tool"), 0o755);
    const { runtime } = await prepareNodeRuntime({ dir: scratch() });
    const result = await run({ cwd: work, writable: [work], readOnly: [venv], venv, runtime: runtime! }, "venv-tool && node --version");
    expect(result.exitCode, result.output).toBe(0);
    expect(result.output).toContain("from-venv");
    expect(result.output).toContain(process.version);
  });

  for (const network of ["none", "loopback"] as const) {
    it(`resolves localhost to 127.0.0.1 (network ${network}) while host files such as /etc/passwd stay unreadable`, async () => {
      const work = scratch();
      const result = await run({ cwd: work, writable: [work], network },
        `/usr/bin/python3 -I -S -c "import socket;print(sorted({a[4][0] for a in socket.getaddrinfo('localhost', 80, socket.AF_INET)}))"; test -r /etc/passwd && echo passwd-readable || echo passwd-absent`);
      expect(result.output, result.output).toContain("['127.0.0.1']");
      expect(result.output).toContain("passwd-absent");
    });
  }

  it("starts a Node app server in the app sandbox with the runtime, at a 127.0.0.1 or localhost URL; without the runtime the start command is not found", async () => {
    const app = scratch("fusion-sbx-app-");
    writeFileSync(join(app, "server.js"), "require('http').createServer((q, r) => r.end('<h1>node app</h1>')).listen(Number(process.env.PORT), '127.0.0.1');\n");
    const { runtime } = await prepareNodeRuntime({ dir: scratch() });
    for (const url of ["http://127.0.0.1:{port}/", "http://localhost:{port}/"]) {
      const session = await startBrowserSandbox({ spec: { start: "node server.js", url, criteria: [1] }, appDir: app, withoutBrowser: true, runtime: runtime!, capability: host });
      try {
        const started = await session.startApp(30_000);
        expect(started.url).toBe(url.replace("{port}", String(started.port)));
      } finally {
        await session.stop();
      }
    }
    if (!nodeIsSystem) {
      const bare = await startBrowserSandbox({ spec: { start: "node server.js", url: "http://127.0.0.1:{port}/", criteria: [1] }, appDir: app, withoutBrowser: true, capability: host });
      try {
        await expect(bare.startApp(10_000)).rejects.toThrow(/node: not found/);
      } finally {
        await bare.stop();
      }
    }
  });
});
