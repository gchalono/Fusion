/**
 * FNXC:AutonomousRunSandbox 2026-12-21-23:47:
 * Master mandate priority 4: every model-selected command needs bounded CPU, memory and processes, plus descendant cleanup, and must fail closed.
 * Namespaces and rlimits alone do not bound aggregate memory or CPU, so each sandboxed command runs in its own cgroup below an operator-delegated subtree named `fusion-workers`.
 * - cgroup v2: /sys/fs/cgroup/fusion-workers, writable by the Fusion user, with +memory +pids +cpu in its cgroup.subtree_control (the controller process must live inside the delegated subtree, which v2 requires for moving processes).
 * - cgroup v1: /sys/fs/cgroup/{memory,pids,cpu}/fusion-workers, each writable by the Fusion user (verified on a v1 VM: limited and unlimited sibling groups behave as positive and negative controls for all three controllers).
 * A per-command child group gets the limits (read back before use), the launcher joins it before exec'ing the sandbox, and on exit every remaining member is killed and the group removed.
 * Once a delegation exists, any failure to create, limit, join or clean a group refuses the command; nothing silently runs unbounded.
 */
import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, mkdir, readFile, rmdir, stat, writeFile } from "node:fs/promises";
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

/** Creates one limited group for one command. */
export async function createWorkerGroup(delegation: CgroupDelegation, limits: WorkerLimits = WORKER_LIMITS): Promise<WorkerGroup> {
  const name = `w-${process.pid}-${randomBytes(6).toString("hex")}`;
  const dirs: string[] = [];
  const dispose = async () => {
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
    } else {
      const { memory, pids, cpu } = delegation.roots;
      for (const root of [memory, pids, cpu]) {
        const dir = join(root, name);
        await mkdir(dir);
        dirs.push(dir);
      }
      const [m, p, c] = dirs as [string, string, string];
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
