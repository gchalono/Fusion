/**
 * FNXC:AutonomousRunBrowser 2026-12-22-03:56:
 * D-G acceptance in the real OS sandbox: the planner's app server and the review browser run inside one sandboxed session.
 * - the server cannot read a host marker outside its mounts and cannot write to the review copy or the run directory;
 * - the browser cannot reach an HTTP server the test starts on the host's loopback, but reaches the app inside the session;
 * - after a round, and after an early failure, no process of the session and no cgroup it created remain;
 * - without a verified sandbox, or without Chromium, the session is refused before anything starts.
 * Skipped where the host has no verified sandbox with a cgroup delegation, no Chromium or no agent-browser binary.
 */
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findChromium, nativeAgentBrowser, resolveAgentBrowser, startBrowserSandbox, type BrowserSandbox } from "../browser.js";
import { detectSandbox } from "../sandbox.js";

const host = await detectSandbox();
const chromium = findChromium();
const agentBrowser = (() => { try { return nativeAgentBrowser(resolveAgentBrowser()); } catch { return undefined; } })();
const ready = host.kind !== "none" && Boolean(host.limits) && Boolean(chromium) && Boolean(agentBrowser);
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
const scratch = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Every cgroup directory below the worker delegation, so a leftover per-command group is visible. */
function workerGroups(): string[] {
  const roots = host.limits ? ("unified" in host.limits.roots ? [host.limits.roots.unified] : Object.values(host.limits.roots)) : [];
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => [join(dir, e.name), ...walk(join(dir, e.name))]);
  return roots.flatMap((root) => (existsSync(root) ? walk(root) : []));
}

/** Host PIDs living in the PID namespace `ns` (as printed by readlink /proc/self/ns/pid inside the sandbox). */
function processesIn(ns: string): number[] {
  return readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((pid) => {
    try { return readlinkSync(`/proc/${pid}/ns/pid`) === ns; } catch { return false; }
  }).map(Number);
}

/** Start-command prefix that prints the session's own cgroup and PID namespace, so leftovers are attributed to this session only. */
const IDENTIFY = "cat /proc/self/cgroup; readlink /proc/self/ns/pid";
function identity(output: string): { group?: string; ns: string } {
  // cgroup v2 namespaces present 0::/ to the worker, not the host's worker
  // group. Correlate host PIDs in the actual PID namespace to live host-side
  // cgroup.procs entries. The isolated process cannot forge this observation.
  const ns = /pid:\[\d+\]/.exec(output)?.[0];
  expect(ns, output).toBeDefined();
  const pids = new Set(processesIn(ns!));
  const groups = workerGroups().filter(dir => /\/w-\d+-[0-9a-f]{12}$/.test(dir));
  const group = groups.map(dir => {
    let members = "";
    try { members = readFileSync(join(dir, "cgroup.procs"), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return { dir, matches: members.split(/\s+/).some(pid => pids.has(Number(pid))) };
  }).find(item => item.matches)?.dir.split("/").at(-1);
  return { group, ns: ns! };
}
const groupsNamed = (group: string) => workerGroups().filter((dir) => dir.endsWith(`/${group}`));

/** A sandboxed PID 1 has exited, but Chrome children may briefly remain
 * visible as host zombies while the kernel's ancestor reaps them. Require
 * every namespace PID to disappear within a strict bounded teardown window;
 * do not classify zombies as a passing exception or suppress cgroup checks.
 */
async function requireNamespaceReaped(ns: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (processesIn(ns).length && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  expect(processesIn(ns)).toEqual([]);
}

describe.skipIf(!ready)(`sandboxed browser-review session (host: ${host.kind}${host.limits ? `, cgroup v${host.limits.version}` : ""})`, () => {
  const session = async (start: string, extra: { appDir?: string; runDir?: string } = {}): Promise<{ box: BrowserSandbox; appDir: string; runDir: string }> => {
    const appDir = extra.appDir ?? scratch("fn-bsb-app-");
    const runDir = extra.runDir ?? scratch("fn-bsb-run-");
    writeFileSync(join(appDir, "index.html"), "<!doctype html><title>inside</title><p id=t>INSIDE_APP</p>");
    const box = await startBrowserSandbox({ spec: { start, url: "http://127.0.0.1:{port}/index.html", criteria: [] }, appDir, hide: [runDir], writable: [scratch("fn-bsb-shots-")] });
    cleanups.push(() => box.stop().catch(() => {}));
    return { box, appDir, runDir };
  };

  it("the app server cannot read a host marker or write to the review copy or the run directory", async () => {
    const secretDir = scratch("fn-bsb-secret-");
    const marker = join(secretDir, "marker");
    writeFileSync(marker, "HOST_SECRET");
    const appDir = scratch("fn-bsb-app-");
    const runDir = scratch("fn-bsb-run-");
    writeFileSync(join(runDir, "state.json"), "RUN_STATE");
    const probes = [
      `cat ${marker} 2>/dev/null && echo READ_MARKER`,
      `cat ${join(runDir, "state.json")} 2>/dev/null && echo READ_RUN`,
      `(echo x > ${join(appDir, "planted")}) 2>/dev/null && echo WROTE_APP`,
      `(echo x > ${join(runDir, "planted")}) 2>/dev/null && echo WROTE_RUN`,
      "echo PROBES_DONE",
    ].join("; ");
    const { box } = await session(`${probes}; exec python3 -m http.server {port} --bind 127.0.0.1`, { appDir, runDir });
    const started = await box.startApp(30_000);
    expect(started.output).toContain("PROBES_DONE");
    expect(started.output).not.toMatch(/HOST_SECRET|READ_MARKER|RUN_STATE|READ_RUN|WROTE_APP|WROTE_RUN/);
    expect(existsSync(join(appDir, "planted")) || existsSync(join(runDir, "planted"))).toBe(false);
    expect(readFileSync(marker, "utf8")).toBe("HOST_SECRET");
  });

  it("the browser cannot reach a server on the host's loopback but reaches the app inside the session", async () => {
    const requests: string[] = [];
    const hostServer: Server = createServer((req, res) => { requests.push(req.url ?? ""); res.end("<p>HOST_LOOPBACK</p>"); });
    await new Promise<void>((resolve) => hostServer.listen(0, "127.0.0.1", () => resolve()));
    cleanups.push(() => new Promise((resolve) => { hostServer.closeAllConnections(); hostServer.close(resolve); }));
    const hostUrl = `http://127.0.0.1:${(hostServer.address() as { port: number }).port}/`;
    const { box } = await session("exec python3 -m http.server {port} --bind 127.0.0.1");
    const { url } = await box.startApp(30_000);
    const outside = await box.agentBrowser(["--session", "t", "open", hostUrl]);
    const outsideText = await box.agentBrowser(["--session", "t", "get", "text", "body"]);
    expect(outsideText.output).not.toContain("HOST_LOOPBACK");
    expect(outside.exit === 0 && outside.output.includes("HOST_LOOPBACK")).toBe(false);
    expect(requests).toEqual([]);
    expect((await box.agentBrowser(["--session", "t", "open", url])).exit).toBe(0);
    expect((await box.agentBrowser(["--session", "t", "get", "text", "#t"])).output).toContain("INSIDE_APP");
  });

  it("leaves no process and no cgroup behind after a round", async () => {
    const { box } = await session(`${IDENTIFY}; python3 -m http.server {port} --bind 127.0.0.1 & sleep 1000 & wait`);
    const started = await box.startApp(30_000);
    expect((await box.agentBrowser(["--session", "t", "open", started.url])).exit).toBe(0);
    const { group, ns } = identity(started.output);
    expect(group, started.output).toBeDefined();
    expect(groupsNamed(group!).length).toBeGreaterThan(0);
    expect(processesIn(ns).length).toBeGreaterThan(2);
    await box.stop();
    await requireNamespaceReaped(ns);
    expect(groupsNamed(group!)).toEqual([]);
  });

  it("leaves no process and no cgroup behind after an early failure", async () => {
    const { box } = await session(`${IDENTIFY}; sleep 1000 & echo STARTING; exit 3`);
    const failure = await box.startApp(30_000).then(() => "", (error: Error) => error.message);
    expect(failure).toMatch(/the start command exited[\s\S]*STARTING/);
    const { ns } = identity(failure);
    await box.stop();
    await requireNamespaceReaped(ns);
    // The early-exiting sandbox may already have removed its cgroup before
    // its error is observed. Demand no orphaned worker group on the host.
    expect(workerGroups().filter(dir => /\/w-\d+-[0-9a-f]{12}$/.test(dir))).toEqual([]);
  });

  it("refuses without a verified sandbox and without Chromium before starting anything", async () => {
    await expect(startBrowserSandbox({ capability: { kind: "none", reason: "synthetic" } })).rejects.toThrow(/no verified OS sandbox \(synthetic\)/);
    await expect(startBrowserSandbox({ chromium: null })).rejects.toThrow(/no Chromium found/);
  });
});
