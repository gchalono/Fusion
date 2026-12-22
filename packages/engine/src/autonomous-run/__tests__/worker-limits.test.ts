/**
 * FNXC:AutonomousRunSandbox 2026-12-21-23:50:
 * Master mandate priority 4: bounded CPU, memory and processes for every sandboxed command, with real positive and negative controls and descendant cleanup, failing closed.
 * Discovery and the fail-closed detection paths run on every host through seams; the enforcement cases need an operator delegation (`fusion-workers`) and are skipped, with the reason in the title, only when the host has none.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectSandbox, limitsSelfTest, runSandboxed, sandboxEnv, type SandboxCapability } from "../sandbox.js";
import { findDelegation, WORKER_CGROUP_NAME, type CgroupDelegation, type WorkerLimits } from "../worker-limits.js";

function fakeV1() {
  const root = mkdtempSync(join(tmpdir(), "fusion-cg-v1-"));
  for (const c of ["memory", "pids", "cpu"]) {
    mkdirSync(join(root, c, WORKER_CGROUP_NAME), { recursive: true });
    writeFileSync(join(root, c, WORKER_CGROUP_NAME, "cgroup.procs"), "");
  }
  return root;
}

describe("cgroup delegation discovery", () => {
  it("finds a v1 delegation only when all three controllers are delegated", async () => {
    const root = fakeV1();
    expect(await findDelegation(root)).toEqual({ version: 1, roots: { memory: join(root, "memory", WORKER_CGROUP_NAME), pids: join(root, "pids", WORKER_CGROUP_NAME), cpu: join(root, "cpu", WORKER_CGROUP_NAME) } });
    const partial = mkdtempSync(join(tmpdir(), "fusion-cg-v1p-"));
    for (const c of ["memory", "pids"]) {
      mkdirSync(join(partial, c, WORKER_CGROUP_NAME), { recursive: true });
      writeFileSync(join(partial, c, WORKER_CGROUP_NAME, "cgroup.procs"), "");
    }
    expect(await findDelegation(partial)).toBeUndefined();
  });

  it("finds a v2 delegation only when memory, pids and cpu are enabled for its children", async () => {
    const root = mkdtempSync(join(tmpdir(), "fusion-cg-v2-"));
    writeFileSync(join(root, "cgroup.controllers"), "cpu memory pids io");
    const dir = join(root, WORKER_CGROUP_NAME);
    mkdirSync(dir);
    writeFileSync(join(dir, "cgroup.procs"), "");
    writeFileSync(join(dir, "cgroup.subtree_control"), "memory pids");
    expect(await findDelegation(root)).toBeUndefined();
    writeFileSync(join(dir, "cgroup.subtree_control"), "cpu memory pids");
    expect(await findDelegation(root)).toEqual({ version: 2, roots: { unified: dir } });
  });

  it("detection adds limits only after the enforcement self-test, and refuses every backend when a delegation does not enforce", async () => {
    const accept = async () => undefined;
    expect((await detectSandbox({ platform: "linux", selfTest: accept, cgroupRoot: mkdtempSync(join(tmpdir(), "fusion-cg-none-")) })).limits).toBeUndefined();
    const root = fakeV1();
    const ok = await detectSandbox({ platform: "linux", selfTest: accept, cgroupRoot: root, limitsSelfTest: accept });
    expect(ok.kind).not.toBe("none");
    expect(ok.limits?.version).toBe(1);
    const broken = await detectSandbox({ platform: "linux", selfTest: accept, cgroupRoot: root, limitsSelfTest: async () => "the memory limit was not enforced" });
    expect(broken.kind).toBe("none");
    expect(broken.reason).toMatch(/delegation \(v1\) failed its enforcement self-test: the memory limit was not enforced/);
  });
});

/*
 * FNXC:AutonomousRunSandbox 2026-12-21-23:52:
 * The gate is the operator's delegation, never the detection verdict: a launcher that stops joining the group makes detection drop the limits, and gating on that would turn the regression into a skip.
 */
const backend = await detectSandbox({ limitsSelfTest: async () => undefined, cgroupRoot: "/nonexistent" });
const delegation = await findDelegation();
const host: SandboxCapability = { ...backend, limits: delegation };

describe.skipIf(!delegation || backend.kind === "none")(`worker cgroup enforcement (host: ${backend.kind}, limits: ${delegation ? `v${delegation.version}` : "no fusion-workers delegation"})`, () => {
  /*
  FNXC:SandboxQualifiedCI 2026-12-22-23:54:
  Engine lanes run test files on worker threads, so concurrently running files share process.pid and their commands create w-<pid>-* groups under the same delegation.
  A host-wide w-<pid> check therefore failed on other files' live commands (Claude-2's #89 baseline). The enforcement cases now run below a private sub-delegation, like run-admission, and the leak check covers exactly that subtree.
  */
  const name = `wl-${process.pid}-${Math.random().toString(16).slice(2, 10)}`;
  const parentRoots = (d: CgroupDelegation) => ("unified" in d.roots ? [d.roots.unified] : [d.roots.memory, d.roots.pids, d.roots.cpu]);
  const ownDirs = delegation ? parentRoots(delegation).map((r) => join(r, name)) : [];
  const own: CgroupDelegation | undefined = !delegation ? undefined
    : delegation.version === 2 ? { version: 2, roots: { unified: ownDirs[0]! } }
    : { version: 1, roots: { memory: ownDirs[0]!, pids: ownDirs[1]!, cpu: ownDirs[2]! } };
  beforeAll(() => {
    for (const dir of ownDirs) mkdirSync(dir);
    if (delegation!.version === 2) writeFileSync(join(ownDirs[0]!, "cgroup.subtree_control"), "+memory +pids +cpu");
  });
  const limited: SandboxCapability = { ...host, limits: own };
  const unlimited: SandboxCapability = { ...host, limits: undefined };

  it("detection on this host includes the delegation after its self-test", async () => {
    expect((await detectSandbox()).limits).toEqual(delegation);
  });
  const small: WorkerLimits = { memoryBytes: 64 * 1024 * 1024, pids: 24, cpuQuotaUs: 20_000, cpuPeriodUs: 100_000 };
  const run = (capability: SandboxCapability, python: string, limits?: WorkerLimits) => {
    const dir = mkdtempSync(join(tmpdir(), "fusion-limits-"));
    return runSandboxed(capability, `/usr/bin/python3 -I -S -c '${python}'`, { cwd: dir, writable: [dir] }, { timeoutMs: 20_000, env: sandboxEnv({}, dir) }, limits);
  };
  /** Every group below this suite's private sub-delegation; nothing else creates groups there. */
  const groups = () => ownDirs.flatMap((r) => (existsSync(r) ? readdirSync(r, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []));

  // This suite must leave no worker cgroup behind. Checking its own subtree at
  // suite teardown also catches leaks from limit probes, not just this case.
  afterAll(() => {
    const left = groups();
    for (const dir of [...ownDirs].reverse()) if (existsSync(dir) && !left.length) rmdirSync(dir);
    expect(left).toEqual([]);
  });

  it("runs each command in its own group below the delegation and removes the group afterwards, including leftover descendants", async () => {
    // A cgroup namespace may present its root as 0::/. Read the host's actual
    // cgroup membership, and attribute cleanup to THIS test's worker rather
    // than an unrelated concurrently running worker with the same test PID.
    const existing = new Set(groups());
    const pending = run(limited, `import subprocess,time
subprocess.Popen(["/bin/sleep", "30"], start_new_session=True)
print(open("/proc/self/cgroup").read(), flush=True)
time.sleep(1)`);
    let observedGroup: string | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      const active = groups().filter(group => !existing.has(group));
      if (active.length) {
        const root = "unified" in own!.roots ? own!.roots.unified : own!.roots.pids;
        let members = "";
        try { members = readFileSync(join(root, active[0]!, "cgroup.procs"), "utf8").trim(); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (members.split(/\s+/).some(pid => /^[1-9][0-9]*$/.test(pid))) {
          observedGroup = active[0];
          break;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const r = await pending;
    expect(r.exitCode).toBe(0);
    expect(observedGroup).toBeDefined();
    if (host.limits!.version === 2) {
      expect(r.output).toContain("0::/");
    } else {
      expect(r.output).toMatch(new RegExp(`/${WORKER_CGROUP_NAME}/${name}/w-${process.pid}-[0-9a-f]{12}`));
    }
    expect(groups()).not.toContain(observedGroup);
  });

  it("memory: an allocation above the limit is stopped and one below it works; without the group the same allocation succeeds", async () => {
    const hog = `b = bytearray(256 * 1024 * 1024)
for k in range(0, len(b), 4096): b[k] = 1
print("allocated")`;
    const stopped = await run(limited, hog, small);
    expect(stopped.output).not.toContain("allocated");
    expect((await run(limited, `b = bytearray(8 * 1024 * 1024); print("small ok")`, small)).output).toContain("small ok");
    expect((await run(unlimited, hog)).output).toContain("allocated");
  });

  it("processes: forks stop at the limit; without the group all succeed", async () => {
    const forks = `import os, time
n = 0
for i in range(60):
    try:
        if os.fork() == 0:
            time.sleep(1); os._exit(0)
        n += 1
    except OSError: break
print("forked", n)`;
    const capped = Number((await run(limited, forks, small)).output.match(/forked (\d+)/)?.[1]);
    expect(capped).toBeGreaterThan(0);
    expect(capped).toBeLessThan(small.pids);
    expect((await run(unlimited, forks)).output).toContain("forked 60");
  });

  it("cpu: a busy loop gets about its quota; without the group it gets a full CPU", async () => {
    const spin = `import time
t = time.time()
while time.time() - t < 1.5: pass
print("cpu", time.process_time())`;
    const cpu = async (capability: SandboxCapability, limits?: WorkerLimits) => Number((await run(capability, spin, limits)).output.match(/cpu ([\d.]+)/)?.[1]);
    expect(await cpu(limited, small)).toBeLessThan(0.75);
    expect(await cpu(unlimited)).toBeGreaterThan(1.0);
  });

  it("the enforcement self-test passes for the real delegation and rejects a group whose limits do not constrain", async () => {
    expect(await limitsSelfTest(limited)).toBeUndefined();
    const generous: WorkerLimits = { memoryBytes: 8 * 1024 * 1024 * 1024, pids: 4096, cpuQuotaUs: 400_000, cpuPeriodUs: 100_000 };
    expect(await limitsSelfTest(limited, generous)).toMatch(/process limit was not enforced/);
  });
});
