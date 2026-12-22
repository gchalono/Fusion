/**
 * FNXC:AutonomousRunSandbox 2026-12-21-23:47:
 * Master mandate priority 4: every model-selected command needs bounded CPU, memory and processes, plus descendant cleanup, and must fail closed.
 * Namespaces and rlimits alone do not bound aggregate memory or CPU, so each sandboxed command runs in its own cgroup below an operator-delegated subtree named `fusion-workers`.
 * - cgroup v2: /sys/fs/cgroup/fusion-workers, writable by the Fusion user, with +memory +pids +cpu in its cgroup.subtree_control (the controller process must live inside the delegated subtree, which v2 requires for moving processes).
 * - cgroup v1: /sys/fs/cgroup/{memory,pids,cpu}/fusion-workers, each writable by the Fusion user (verified on a v1 VM: limited and unlimited sibling groups behave as positive and negative controls for all three controllers).
 * A per-command child group gets the limits (read back before use), the launcher joins it before exec'ing the sandbox, and on exit every remaining member is killed and the group removed.
 * Once a delegation exists, any failure to create, limit, join or clean a group refuses the command; nothing silently runs unbounded.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, lstat, mkdir, open, readdir, readFile, rmdir, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";

export const WORKER_CGROUP_NAME = "fusion-workers";

export interface WorkerLimits {
  memoryBytes: number;
  pids: number;
  /** CPU time per period, in microseconds (quota/period = CPUs). */
  cpuQuotaUs: number;
  cpuPeriodUs: number;
}

/** Defaults for one sandboxed command: 2 GiB, 256 processes, 2 CPUs. */
export const WORKER_LIMITS: WorkerLimits = Object.freeze({ memoryBytes: 2 * 1024 * 1024 * 1024, pids: 256, cpuQuotaUs: 200_000, cpuPeriodUs: 100_000 });

export interface CgroupDelegation {
  version: 1 | 2;
  /** v1: one delegated directory per controller; v2: the single delegated directory. */
  roots: { memory: string; pids: string; cpu: string } | { unified: string };
}

export interface WorkerGroup {
  dirs: string[];
  /** Argv that joins every group directory before exec'ing `file args`. */
  wrap(file: string, args: string[]): { file: string; args: string[] };
  /** Kills every remaining member and removes the group; throws if a member survives or a directory cannot be removed. */
  dispose(): Promise<void>;
}

const writable = async (path: string) => access(path, fsConstants.W_OK).then(() => true, () => false);
const isDir = async (path: string) => (await stat(path).catch(() => undefined))?.isDirectory() ?? false;

/** Finds the operator delegation; undefined when there is none (the caller decides whether that is acceptable). */
export async function findDelegation(cgroupRoot = "/sys/fs/cgroup"): Promise<CgroupDelegation | undefined> {
  const unified = join(cgroupRoot, WORKER_CGROUP_NAME);
  // A unified (v2) hierarchy has cgroup.controllers at its root; v1 has one mount per controller instead.
  if (await stat(join(cgroupRoot, "cgroup.controllers")).catch(() => undefined)) {
    if (!await isDir(unified) || !await writable(join(unified, "cgroup.procs"))) return undefined;
    const enabled = (await readFile(join(unified, "cgroup.subtree_control"), "utf8").catch(() => "")).split(/\s+/);
    return ["memory", "pids", "cpu"].every((c) => enabled.includes(c)) ? { version: 2, roots: { unified } } : undefined;
  }
  const roots = { memory: join(cgroupRoot, "memory", WORKER_CGROUP_NAME), pids: join(cgroupRoot, "pids", WORKER_CGROUP_NAME), cpu: join(cgroupRoot, "cpu", WORKER_CGROUP_NAME) };
  for (const dir of Object.values(roots)) if (!await isDir(dir) || !await writable(join(dir, "cgroup.procs"))) return undefined;
  return { version: 1, roots };
}

// FNXC:AutonomousRunSandbox 2026-12-22-01:41: never synthesize a missing kernel interface.
// cgroup.kill is write-only. Opening it O_RDWR fails for a delegated unprivileged controller.
async function writeControl(file: string, value: string): Promise<void> {
  const fd = await open(file, fsConstants.O_WRONLY | fsConstants.O_NOFOLLOW);
  try {
    const { bytesWritten } = await fd.write(value);
    if (bytesWritten !== Buffer.byteLength(value)) throw new AdmissionError("short cgroup write to " + file);
  } finally {
    await fd.close();
  }
}

async function writeChecked(file: string, value: string): Promise<void> {
  await writeControl(file, value);
  const expected = value;
  const actual = (await readFile(file, "utf8")).trim();
  if (actual !== expected) throw new Error(`worker cgroup limit not applied: ${file} reads ${actual}, expected ${expected}`);
}

// FNXC:AutonomousRunSandbox 2026-12-22-01:33: Failed enumeration is not evidence that a cgroup is empty.
async function members(dir: string): Promise<number[]> {
  const text = await readFile(join(dir, "cgroup.procs"), "utf8");
  return text.split("\n").filter(Boolean).map(line => {
    const pid = Number(line);
    if (!/^[1-9][0-9]*$/.test(line) || !Number.isSafeInteger(pid) || pid <= 1 || pid > 2147483647 || pid === process.pid) {
      throw new AdmissionError("unsafe cgroup membership in " + dir);
    }
    return pid;
  });
}

async function removeGroup(dir: string, version: 1 | 2): Promise<void> {
  const info = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info) return;
  if (!info.isDirectory()) throw new AdmissionError("unsafe cgroup directory " + dir);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await removeGroup(join(dir, entry.name), version);
  }
  for (let attempt = 0; attempt < 50; attempt++) {
    const pids = await members(dir);
    if (!pids.length) {
      await rmdir(dir);
      return;
    }
    if (version === 2) {
      // Kill the group in-kernel, avoiding per-PID races. Refuse reuse on unsupported kernels.
      await writeControl(join(dir, "cgroup.kill"), "1");
    } else {
      for (const pid of pids) {
        if (!(await members(dir)).includes(pid)) continue;
        try { process.kill(pid, "SIGKILL"); } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      }
    }
    await new Promise(r => setTimeout(r, 20));
  }
  throw new AdmissionError("worker cgroup cleanup timed out for " + dir);
}

async function disposeGroups(dirs: string[], version: 1 | 2): Promise<void> {
  const failures: unknown[] = [];
  for (const dir of [...dirs].reverse()) {
    try { await removeGroup(dir, version); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, "worker cgroup cleanup failed: " + failures.map(String).join(", "));
}

/** Creates one limited group for one command, inside the current run's group when the caller runs within one (see admitRun). */
export async function createWorkerGroup(delegation: CgroupDelegation, limits: WorkerLimits = WORKER_LIMITS): Promise<WorkerGroup> {
  const scope = runScope.getStore();
  if (scope?.closed) throw new AdmissionError("run no longer accepts commands");
  return createGroup(scope?.delegation ?? delegation, `w-${process.pid}-${randomBytes(6).toString("hex")}`, limits);
}

async function createGroup(delegation: CgroupDelegation, name: string, limits: WorkerLimits, nested = false): Promise<WorkerGroup> {
  const dirs: string[] = [];
  const dispose = () => disposeGroups(dirs, delegation.version);
  try {
    if ("unified" in delegation.roots) {
      const dir = join(delegation.roots.unified, name);
      await mkdir(dir);
      dirs.push(dir);
      await writeChecked(join(dir, "memory.max"), String(limits.memoryBytes));
      await writeChecked(join(dir, "memory.swap.max"), "0");
      await writeChecked(join(dir, "pids.max"), String(limits.pids));
      await writeChecked(join(dir, "cpu.max"), `${limits.cpuQuotaUs} ${limits.cpuPeriodUs}`);
      // A run group hands memory, pids and cpu down to its per-command groups.
      if (nested) {
        const control = join(dir, "cgroup.subtree_control");
        await writeControl(control, "+memory +pids +cpu");
        const enabled = (await readFile(control, "utf8")).trim().split(/\s+/);
        if (!["memory", "pids", "cpu"].every(c => enabled.includes(c))) throw new AdmissionError("missing nested cgroup controller");
      }
    } else {
      const { memory, pids, cpu } = delegation.roots;
      for (const root of [memory, pids, cpu]) {
        const dir = join(root, name);
        await mkdir(dir);
        dirs.push(dir);
      }
      const [m, p, c] = dirs as [string, string, string];
      // v1 memory limits bind children only in hierarchical mode (always on since Linux 5.x; refuse if a kernel reports otherwise).
      if (nested && (await readFile(join(m, "memory.use_hierarchy"), "utf8")).trim() !== "1") throw new Error("cgroup v1 memory controller is not hierarchical; a run limit would not bind its commands");
      await writeChecked(join(m, "memory.limit_in_bytes"), String(limits.memoryBytes));
      // With swap accounting, memory+swap gets the same bound so swapping cannot extend it.
      if (await stat(join(m, "memory.memsw.limit_in_bytes")).catch(() => undefined)) await writeChecked(join(m, "memory.memsw.limit_in_bytes"), String(limits.memoryBytes));
      await writeChecked(join(p, "pids.max"), String(limits.pids));
      await writeChecked(join(c, "cpu.cfs_period_us"), String(limits.cpuPeriodUs));
      await writeChecked(join(c, "cpu.cfs_quota_us"), String(limits.cpuQuotaUs));
    }
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    dirs: [...dirs],
    // The launcher joins every directory or exits 125 before anything untrusted runs.
    wrap: (file, args) => ({ file: "/bin/sh", args: ["-c", 'while [ "$1" != -- ]; do echo $$ > "$1/cgroup.procs" || exit 125; shift; done; shift; exec "$@"', "fusion-cgroup", ...dirs, "--", file, ...args] }),
    dispose,
  };
}

/**
 * FNXC:AutonomousRunSandbox 2026-12-22-01:22:
 * Independent acceptance v2 finding 3: per-command limits alone allowed the 4-wide observation pool 8 GiB, 1024 processes and 8 CPUs per check, plus any number of concurrent runs.
 * Each run is now admitted into one aggregate run group below the delegation, and every per-command group the run creates nests inside it (AsyncLocalStorage carries the run group to agents, verification and observation), so the run's commands together stay within RUN_LIMITS.
 * Admission is host-wide: at most MAX_CONCURRENT_RUNS run groups exist at once, counted under an exclusive lock; a run group whose controller process is gone is reclaimed (members killed, groups removed) before counting.
 * A run waits for a slot up to ADMISSION_WAIT_MS and then fails closed. The run group is emptied and removed when the run ends.
 */
export const RUN_LIMITS: WorkerLimits = Object.freeze({ memoryBytes: 3 * 1024 * 1024 * 1024, pids: 512, cpuQuotaUs: 400_000, cpuPeriodUs: 100_000 });
export const MAX_CONCURRENT_RUNS = 4;
export const ADMISSION_WAIT_MS = 10 * 60_000;


const runScope = new AsyncLocalStorage<{ delegation?: CgroupDelegation; closed?: boolean }>();

/** Runs `fn` in a scope whose sandboxed commands nest inside the run group bound later with bindRunGroup. */
export function withRunScope<T>(fn: () => Promise<T>): Promise<T> {
  return runScope.run({}, fn);
}

/** Binds an admitted run group to the current run scope; throws outside one, so no run group is silently ignored. */
export function bindRunGroup(run: RunGroup): void {
  const scope = runScope.getStore();
  if (!scope) throw new Error("bindRunGroup called outside a run scope");
  if (scope.closed || scope.delegation) throw new AdmissionError("run already admitted");
  scope.delegation = run.delegation;
}

// FNXC:AutonomousRunSandbox 2026-12-22-01:42: seal the scope before asynchronous cleanup.
// Late callbacks must never fall back to placing a command directly under the host delegation.
export async function retireRunGroup(run: RunGroup): Promise<void> {
  const scope = runScope.getStore();
  if (!scope || scope.delegation !== run.delegation) throw new AdmissionError("wrong run group");
  scope.closed = true;
  await run.dispose();
}

export interface RunGroup {
  /** The run group as a delegation: per-command groups are created inside it. */
  delegation: CgroupDelegation;
  dirs: string[];
  dispose(): Promise<void>;
}

export class AdmissionError extends Error {}

const groupDirs = (d: CgroupDelegation) => ("unified" in d.roots ? [d.roots.unified] : [d.roots.memory, d.roots.pids, d.roots.cpu]);

const alive = (pid: number) => {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 2147483647) throw new AdmissionError("invalid admission owner");
  try { process.kill(pid, 0); return true; } catch (error) {
    // Only ESRCH proves death. EPERM, PID reuse and ambiguous owners consume capacity.
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
    throw error;
  }
};

// FNXC:AutonomousRunSandbox 2026-12-22-01:33: flock locks the shared open file description.
// The controller holds the directory FD across the callback. A crash releases it without age-based theft.
async function acquireDirectoryLock(root: string, wait: boolean) {
  const handle = await open(root, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW);
  try {
    const locked = await new Promise<boolean>((resolve, reject) => {
      const mode = wait ? ["--timeout", "20"] : ["--nonblock"];
      const child = spawn("/usr/bin/flock", ["--exclusive", "--conflict-exit-code", "75", ...mode, "3"], {
        cwd: "/", env: {}, stdio: ["ignore", "ignore", "ignore", handle.fd],
      });
      child.once("error", reject);
      child.once("exit", code => {
        if (code === 0) resolve(true);
        else if (code === 75) resolve(false);
        else reject(new AdmissionError("cannot lock cgroup directory " + root));
      });
    });
    if (locked) return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
  await handle.close();
  return undefined;
}

export async function withAdmissionLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const handle = await acquireDirectoryLock(root, true);
  if (!handle) throw new AdmissionError("cannot acquire delegation admission lock");
  try {
    return await fn();
  } finally {
    await handle.close();
  }
}

// FNXC:AutonomousRunSandbox 2026-12-22-01:45: a controller outside our PID namespace
// can look dead. Require an uncontested run lock as well as ESRCH before reclaiming.
async function reclaimOrCountLive(delegation: CgroupDelegation, name: string): Promise<boolean> {
  if (alive(Number(name.split("-")[1]))) return true;
  const dirs = groupDirs(delegation).map(root => join(root, name));
  for (const path of dirs) {
    let lock;
    try {
      lock = await acquireDirectoryLock(path, false);
    } catch (error) {
      // A v1 crash during creation or disposal may leave only some controllers.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!lock) return true;
    try {
      await disposeGroups(dirs, delegation.version);
      return false;
    } finally {
      await lock.close();
    }
  }
  return false;
}

/**
 * Admits this run: reclaims run groups left by dead controllers, waits while MAX_CONCURRENT_RUNS live run groups exist, then creates this run's group with `limits`.
 * `onWait` is called once if the run has to wait.
 */
export async function admitRun(delegation: CgroupDelegation, options: { limits?: WorkerLimits; maxRuns?: number; waitMs?: number; lockDir?: string; onWait?: (live: number) => void } = {}): Promise<RunGroup> {
  // Snapshot before waiting. Overrides are for smaller tests and cannot expand the host envelope.
  const limits = { ...(options.limits ?? RUN_LIMITS) };
  if (![limits.memoryBytes, limits.pids, limits.cpuQuotaUs, limits.cpuPeriodUs].every(n => Number.isSafeInteger(n) && n > 0)
    || limits.pids > RUN_LIMITS.pids || limits.memoryBytes > RUN_LIMITS.memoryBytes
    || BigInt(limits.cpuQuotaUs) * BigInt(RUN_LIMITS.cpuPeriodUs) > BigInt(RUN_LIMITS.cpuQuotaUs) * BigInt(limits.cpuPeriodUs)) {
    throw new AdmissionError("invalid aggregate worker limits");
  }
  const maxRuns = options.maxRuns ?? MAX_CONCURRENT_RUNS;
  if (!Number.isSafeInteger(maxRuns) || maxRuns < 1 || maxRuns > MAX_CONCURRENT_RUNS) throw new AdmissionError("invalid run capacity");
  const deadline = Date.now() + (options.waitMs ?? ADMISSION_WAIT_MS);
  let waited = false;
  for (;;) {
    const admitted = await withAdmissionLock(groupDirs(delegation)[0]!, async () => {
      const names = new Set<string>();
      for (const root of groupDirs(delegation)) {
        for (const name of await readdir(root)) {
          if (!name.startsWith("r-")) continue;
          if (!/^r-[1-9][0-9]*-[0-9a-f]{12}$/.test(name)) throw new AdmissionError("malformed run group");
          names.add(name);
        }
      }
      let live = 0;
      for (const name of names) if (await reclaimOrCountLive(delegation, name)) live++;
      if (live >= maxRuns) return live;
      const name = `r-${process.pid}-${randomBytes(6).toString("hex")}`;
      const group = await createGroup(delegation, name, limits, true);
      const dirs = group.dirs;
      const nested: CgroupDelegation = delegation.version === 2
        ? { version: 2, roots: { unified: dirs[0]! } }
        : { version: 1, roots: { memory: dirs[0]!, pids: dirs[1]!, cpu: dirs[2]! } };
      try {
        const lease = await acquireDirectoryLock(dirs[0]!, false);
        if (!lease) throw new AdmissionError("cannot retain run directory lock");
        return {
          delegation: nested,
          dirs,
          async dispose() {
            try { await group.dispose(); } finally { await lease.close(); }
          },
        } satisfies RunGroup;
      } catch (error) {
        await group.dispose();
        throw error;
      }
    });
    if (typeof admitted !== "number") return admitted;
    if (Date.now() >= deadline) throw new AdmissionError(`refusing to start: ${admitted} Fusion runs already hold worker capacity on this host (limit ${maxRuns})`);
    if (!waited) { waited = true; options.onWait?.(admitted); }
    await new Promise((r) => setTimeout(r, 250));
  }
}
