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
import { access, mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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
export const WORKER_LIMITS: WorkerLimits = { memoryBytes: 2 * 1024 * 1024 * 1024, pids: 256, cpuQuotaUs: 200_000, cpuPeriodUs: 100_000 };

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

async function writeChecked(file: string, value: string, expected = value): Promise<void> {
  await writeFile(file, value);
  const actual = (await readFile(file, "utf8")).trim();
  if (actual !== expected) throw new Error(`worker cgroup limit not applied: ${file} reads ${actual}, expected ${expected}`);
}

async function members(dir: string): Promise<number[]> {
  const text = await readFile(join(dir, "cgroup.procs"), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map(Number);
}

/** Creates one limited group for one command, inside the current run's group when the caller runs within one (see admitRun). */
export async function createWorkerGroup(delegation: CgroupDelegation, limits: WorkerLimits = WORKER_LIMITS): Promise<WorkerGroup> {
  return createGroup(runScope.getStore()?.delegation ?? delegation, `w-${process.pid}-${randomBytes(6).toString("hex")}`, limits);
}

async function createGroup(delegation: CgroupDelegation, name: string, limits: WorkerLimits, nested = false): Promise<WorkerGroup> {
  const dirs: string[] = [];
  const dispose = async () => {
    // Child groups first (a run group's per-command groups), so every directory can be removed.
    for (const dir of dirs) await removeSubgroups(dir);
    const unifiedKill = delegation.version === 2 ? join(dirs[0] ?? "", "cgroup.kill") : undefined;
    for (let attempt = 0; attempt < 50; attempt++) {
      let alive = 0;
      if (unifiedKill && dirs.length) await writeFile(unifiedKill, "1").catch(() => {});
      for (const dir of dirs) {
        for (const pid of await members(dir)) {
          alive++;
          try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
        }
      }
      if (!alive) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const errors: string[] = [];
    for (const dir of [...dirs].reverse()) {
      if ((await members(dir)).length) errors.push(`${dir} still has members`);
      await rmdir(dir).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") errors.push(`${dir}: ${error.message}`); });
    }
    if (errors.length) throw new Error(`worker cgroup cleanup failed: ${errors.join("; ")}`);
  };
  try {
    if ("unified" in delegation.roots) {
      const dir = join(delegation.roots.unified, name);
      await mkdir(dir);
      dirs.push(dir);
      await writeChecked(join(dir, "memory.max"), String(limits.memoryBytes));
      await writeFile(join(dir, "memory.swap.max"), "0").catch(() => {});
      await writeChecked(join(dir, "pids.max"), String(limits.pids));
      await writeChecked(join(dir, "cpu.max"), `${limits.cpuQuotaUs} ${limits.cpuPeriodUs}`);
      // A run group hands memory, pids and cpu down to its per-command groups.
      if (nested) await writeChecked(join(dir, "cgroup.subtree_control"), "+memory +pids +cpu", "cpu memory pids");
    } else {
      const { memory, pids, cpu } = delegation.roots;
      for (const root of [memory, pids, cpu]) {
        const dir = join(root, name);
        await mkdir(dir);
        dirs.push(dir);
      }
      const [m, p, c] = dirs as [string, string, string];
      // v1 memory limits bind children only in hierarchical mode (always on since Linux 5.x; refuse if a kernel reports otherwise).
      if (nested && (await readFile(join(m, "memory.use_hierarchy"), "utf8").catch(() => "1")).trim() !== "1") throw new Error("cgroup v1 memory controller is not hierarchical; a run limit would not bind its commands");
      await writeChecked(join(m, "memory.limit_in_bytes"), String(limits.memoryBytes));
      // With swap accounting, memory+swap gets the same bound so swapping cannot extend it.
      if (await stat(join(m, "memory.memsw.limit_in_bytes")).catch(() => undefined)) await writeChecked(join(m, "memory.memsw.limit_in_bytes"), String(limits.memoryBytes));
      await writeChecked(join(p, "pids.max"), String(limits.pids));
      await writeChecked(join(c, "cpu.cfs_period_us"), String(limits.cpuPeriodUs));
      await writeChecked(join(c, "cpu.cfs_quota_us"), String(limits.cpuQuotaUs));
    }
  } catch (error) {
    await dispose().catch(() => {});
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
export const RUN_LIMITS: WorkerLimits = { memoryBytes: 3 * 1024 * 1024 * 1024, pids: 512, cpuQuotaUs: 400_000, cpuPeriodUs: 100_000 };
export const MAX_CONCURRENT_RUNS = 4;
export const ADMISSION_WAIT_MS = 10 * 60_000;
const LOCK_STALE_MS = 60_000;

const runScope = new AsyncLocalStorage<{ delegation?: CgroupDelegation }>();

/** Runs `fn` in a scope whose sandboxed commands nest inside the run group bound later with bindRunGroup. */
export function withRunScope<T>(fn: () => Promise<T>): Promise<T> {
  return runScope.run({}, fn);
}

/** Binds an admitted run group to the current run scope; throws outside one, so no run group is silently ignored. */
export function bindRunGroup(run: RunGroup): void {
  const scope = runScope.getStore();
  if (!scope) throw new Error("bindRunGroup called outside a run scope");
  scope.delegation = run.delegation;
}

export interface RunGroup {
  /** The run group as a delegation: per-command groups are created inside it. */
  delegation: CgroupDelegation;
  dirs: string[];
  dispose(): Promise<void>;
}

export class AdmissionError extends Error {}

const groupDirs = (d: CgroupDelegation) => ("unified" in d.roots ? [d.roots.unified] : [d.roots.memory, d.roots.pids, d.roots.cpu]);

async function removeSubgroups(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = join(dir, entry.name);
    await removeSubgroups(child);
    for (let attempt = 0; attempt < 50 && (await members(child)).length; attempt++) {
      for (const pid of await members(child)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
      await new Promise((r) => setTimeout(r, 20));
    }
    await rmdir(child).catch(() => {});
  }
}

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
};

async function withAdmissionLock<T>(lockDir: string, fn: () => Promise<T>): Promise<T> {
  const lock = join(lockDir, `fusion-run-admission-${process.getuid?.() ?? "u"}.lock`);
  for (let attempt = 0; ; attempt++) {
    try { await mkdir(lock, { mode: 0o700 }); break; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > LOCK_STALE_MS) await rm(lock, { recursive: true, force: true });
      else if (attempt > 2000) throw new AdmissionError("run admission lock is held");
      else await new Promise((r) => setTimeout(r, 10));
    }
  }
  try { return await fn(); } finally { await rm(lock, { recursive: true, force: true }); }
}

/**
 * Admits this run: reclaims run groups left by dead controllers, waits while MAX_CONCURRENT_RUNS live run groups exist, then creates this run's group with `limits`.
 * `onWait` is called once if the run has to wait.
 */
export async function admitRun(delegation: CgroupDelegation, options: { limits?: WorkerLimits; maxRuns?: number; waitMs?: number; lockDir?: string; onWait?: (live: number) => void } = {}): Promise<RunGroup> {
  const limits = options.limits ?? RUN_LIMITS;
  const maxRuns = options.maxRuns ?? MAX_CONCURRENT_RUNS;
  const deadline = Date.now() + (options.waitMs ?? ADMISSION_WAIT_MS);
  let waited = false;
  for (;;) {
    const admitted = await withAdmissionLock(options.lockDir ?? tmpdir(), async () => {
      const names = new Set<string>();
      for (const root of groupDirs(delegation)) {
        for (const name of await readdir(root).catch(() => [] as string[])) if (/^r-\d+-[0-9a-f]{12}$/.test(name)) names.add(name);
      }
      let live = 0;
      for (const name of names) {
        if (alive(Number(name.split("-")[1]))) { live++; continue; }
        for (const root of groupDirs(delegation)) {
          const dir = join(root, name);
          await removeSubgroups(dir);
          for (const pid of await members(dir)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
          await rmdir(dir).catch(() => {});
        }
      }
      if (live >= maxRuns) return live;
      const name = `r-${process.pid}-${randomBytes(6).toString("hex")}`;
      const group = await createGroup(delegation, name, limits, true);
      const dirs = group.dirs;
      const nested: CgroupDelegation = delegation.version === 2
        ? { version: 2, roots: { unified: dirs[0]! } }
        : { version: 1, roots: { memory: dirs[0]!, pids: dirs[1]!, cpu: dirs[2]! } };
      return { delegation: nested, dirs, dispose: group.dispose } satisfies RunGroup;
    });
    if (typeof admitted !== "number") return admitted;
    if (Date.now() >= deadline) throw new AdmissionError(`refusing to start: ${admitted} Fusion runs already hold worker capacity on this host (limit ${maxRuns})`);
    if (!waited) { waited = true; options.onWait?.(admitted); }
    await new Promise((r) => setTimeout(r, 250));
  }
}
