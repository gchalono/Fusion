/**
 * FNXC:AutonomousRunSandbox 2026-12-22-01:22:
 * Independent acceptance v2 finding 3: aggregate limits across a run's concurrent commands, host-wide admission, and cleanup of run groups left by dead controllers.
 * Enforcement cases need the operator delegation and run in a private sub-delegation per test, so runs of other test workers cannot change the counts; they are skipped, with the reason in the title, only on a host without one.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectSandbox, runSandboxed, sandboxEnv, type SandboxCapability } from "../sandbox.js";
import { AdmissionError, RUN_LIMITS, WORKER_LIMITS, admitRun, bindRunGroup, findDelegation, withRunScope, type CgroupDelegation, type RunGroup, type WorkerLimits } from "../worker-limits.js";

describe("run limits", () => {
  // cgroup v1 CFS refuses a child quota above its parent's, so a run must allow at least one command's CPU share.
  it("leave room for one command's limits", () => {
    expect(RUN_LIMITS.cpuQuotaUs / RUN_LIMITS.cpuPeriodUs).toBeGreaterThanOrEqual(WORKER_LIMITS.cpuQuotaUs / WORKER_LIMITS.cpuPeriodUs);
    expect(RUN_LIMITS.memoryBytes).toBeGreaterThanOrEqual(WORKER_LIMITS.memoryBytes);
    expect(RUN_LIMITS.pids).toBeGreaterThanOrEqual(WORKER_LIMITS.pids);
  });
});

describe("run scope", () => {
  it("refuses to bind a run group outside a run scope", () => {
    expect(() => bindRunGroup({ delegation: { version: 2, roots: { unified: "/x" } }, dirs: [], dispose: async () => {} })).toThrow(/outside a run scope/);
  });
});

const backend = await detectSandbox({ limitsSelfTest: async () => undefined, cgroupRoot: "/nonexistent" });
const delegation = await findDelegation();

describe.skipIf(!delegation || backend.kind === "none")(`run admission and aggregate limits (host: ${backend.kind}, limits: ${delegation ? `v${delegation.version}` : "no fusion-workers delegation"})`, () => {
  const roots = (d: CgroupDelegation) => ("unified" in d.roots ? [d.roots.unified] : [d.roots.memory, d.roots.pids, d.roots.cpu]);
  const created: string[] = [];
  afterEach(() => {
    for (const dir of created.splice(0).reverse()) if (existsSync(dir)) rmdirSync(dir);
  });
  /** A private sub-delegation (a real cgroup below fusion-workers in every controller). */
  const isolated = (): CgroupDelegation => {
    const name = `t-${process.pid}-${Math.random().toString(16).slice(2, 10)}`;
    const dirs = roots(delegation!).map((r) => join(r, name));
    for (const dir of dirs) { mkdirSync(dir); created.push(dir); }
    if (delegation!.version === 2) writeFileSync(join(dirs[0]!, "cgroup.subtree_control"), "+memory +pids +cpu");
    return delegation!.version === 2 ? { version: 2, roots: { unified: dirs[0]! } } : { version: 1, roots: { memory: dirs[0]!, pids: dirs[1]!, cpu: dirs[2]! } };
  };
  const lockDir = () => mkdtempSync(join(tmpdir(), "fusion-admission-"));
  const capability: SandboxCapability = { ...backend, limits: delegation };
  const run = (python: string, limits?: WorkerLimits) => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-run-group-"));
    return runSandboxed(capability, `/usr/bin/python3 -I -S -c '${python}'`, { cwd: dir, writable: [dir] }, { timeoutMs: 20_000, env: sandboxEnv({}, dir) }, limits);
  };
  /** Runs `fn` inside an admitted run group with `limits`, then disposes it. */
  const inRun = async <T>(limits: WorkerLimits, fn: (group: RunGroup) => Promise<T>) => {
    const group = await admitRun(isolated(), { limits, lockDir: lockDir() });
    try {
      return await withRunScope(async () => { bindRunGroup(group); return fn(group); });
    } finally {
      await group.dispose();
    }
  };
  const perCommand: WorkerLimits = { memoryBytes: 96 * 1024 * 1024, pids: 32, cpuQuotaUs: 100_000, cpuPeriodUs: 100_000 };

  it("nests each command's group inside the run group and removes both afterwards", async () => {
    /*
    FNXC:AutonomousRunSandbox 2026-12-23-23:15:
    bwrap's --unshare-all includes --unshare-cgroup, so inside the sandbox /proc/self/cgroup names the cgroup-namespace root ("0::/") and cannot show the nesting (hosted run 51459194260, host bwrap + v2).
    The placement is observed from the host instead: the command blocks on a release file, the host finds its w- group below the run group and reads its member pids, then releases it.
    */
    let groupDirs: string[] = [];
    let commandGroup = "";
    let members = "";
    await inRun({ memoryBytes: 512 * 1024 * 1024, pids: 128, cpuQuotaUs: 200_000, cpuPeriodUs: 100_000 }, async (group) => {
      groupDirs = group.dirs;
      const dir = mkdtempSync(join(tmpdir(), "fusion-run-group-"));
      const running = runSandboxed(capability, `/usr/bin/python3 -I -S -c 'import os, time\nwhile not os.path.exists("go"): time.sleep(0.02)\nprint("released")'`, { cwd: dir, writable: [dir] }, { timeoutMs: 20_000, env: sandboxEnv({}, dir) });
      const runRoot = group.dirs[0]!;
      const deadline = Date.now() + 15_000;
      // The wrapper creates the w- group before it moves itself in, so wait for a member as well as the directory.
      while (!members && Date.now() < deadline) {
        const child = readdirSync(runRoot).find(name => name.startsWith("w-"));
        if (child) { commandGroup = join(runRoot, child); members = readFileSync(join(commandGroup, "cgroup.procs"), "utf8").trim(); }
        if (!members) await new Promise(resolve => setTimeout(resolve, 20));
      }
      writeFileSync(join(dir, "go"), "");
      expect((await running).output).toContain("released");
    });
    expect(commandGroup).toMatch(new RegExp(`/t-${process.pid}-[0-9a-f]+/r-${process.pid}-[0-9a-f]{12}/w-${process.pid}-[0-9a-f]{12}$`));
    expect(members).toMatch(/^\d+/);
    expect(groupDirs.length).toBeGreaterThan(0);
    for (const dir of groupDirs) expect(existsSync(dir)).toBe(false);
  });

  it("memory: two commands that each fit their own limit cannot exceed the run's total together; each alone succeeds", async () => {
    const hold = `import time
b = bytearray(60 * 1024 * 1024)
for k in range(0, len(b), 4096): b[k] = 1
time.sleep(2)
print("held")`;
    const runLimits: WorkerLimits = { memoryBytes: 100 * 1024 * 1024, pids: 128, cpuQuotaUs: 200_000, cpuPeriodUs: 100_000 };
    const alone = await inRun(runLimits, async () => (await run(hold, perCommand)).output);
    expect(alone).toContain("held");
    const together = await inRun(runLimits, async () => Promise.all([run(hold, perCommand), run(hold, perCommand)]));
    expect(together.filter((r) => r.output.includes("held")).length).toBeLessThan(2);
  });

  it("processes: the run's total caps forks across concurrent commands; each alone forks more than its share", async () => {
    const forks = `import os, time
n = 0
for i in range(40):
    try:
        if os.fork() == 0:
            time.sleep(2); os._exit(0)
        n += 1
    except OSError: break
time.sleep(1)
print("forked", n)`;
    const count = (output: string) => Number(output.match(/forked (\d+)/)?.[1] ?? 0);
    const runLimits: WorkerLimits = { memoryBytes: 512 * 1024 * 1024, pids: 24, cpuQuotaUs: 200_000, cpuPeriodUs: 100_000 };
    const alone = await inRun(runLimits, async () => count((await run(forks, perCommand)).output));
    expect(alone).toBeGreaterThan(12);
    const together = await inRun(runLimits, async () => Promise.all([run(forks, perCommand), run(forks, perCommand)]));
    expect(count(together[0]!.output) + count(together[1]!.output)).toBeLessThan(runLimits.pids);
  });

  it("admits at most maxRuns live runs, waits, then refuses; a slot freed by dispose is reused", async () => {
    const d = isolated();
    const locks = lockDir();
    const first = await admitRun(d, { maxRuns: 1, lockDir: locks });
    let waited = 0;
    await expect(admitRun(d, { maxRuns: 1, lockDir: locks, waitMs: 300, onWait: () => waited++ })).rejects.toBeInstanceOf(AdmissionError);
    expect(waited).toBe(1);
    await first.dispose();
    const second = await admitRun(d, { maxRuns: 1, lockDir: locks, waitMs: 300 });
    await second.dispose();
  });

  it("reclaims a run group whose controller died, killing what it left running", async () => {
    const d = isolated();
    const dead = spawnSync("/bin/true").pid!;
    const name = `r-${dead}-${"ab".repeat(6)}`;
    const orphan = roots(d).map((r) => join(r, name));
    for (const dir of orphan) mkdirSync(dir);
    const sleeper = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
    const exited = new Promise((r) => sleeper.once("exit", r));
    for (const dir of orphan) writeFileSync(join(dir, "cgroup.procs"), String(sleeper.pid));
    const group = await admitRun(d, { maxRuns: 1, lockDir: lockDir(), waitMs: 300 });
    await exited;
    for (const dir of orphan) expect(existsSync(dir)).toBe(false);
    expect(readdirSync(roots(d)[0]!).filter((n) => n.startsWith("r-"))).toHaveLength(1);
    await group.dispose();
  });
});
