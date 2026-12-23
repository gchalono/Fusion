/**
 * FNXC:AutonomousRunSandbox 2026-12-21-19:14:
 * Codex acceptance finding F6 (reproduced): a reviewer reproduction ran in a disposable copy of the workspace, but with the controller's filesystem reach, so `printf CHANGED > link` through a symlink in the copy, or `printf CHANGED > /abs/sibling`, changed a file outside the copy.
 * Operator decision: proxy and HOME redirects are not isolation; untrusted reproductions need OS-level filesystem and egress isolation, an allowlisted environment and no access to credential locations or controller state.
 * This module provides that for Linux hosts, and nothing more:
 * - backend "bwrap" (bubblewrap) when installed and working, else "unshare" (util-linux user + mount + network + PID namespaces with a small mount script); each backend is accepted only after a behavioral self-test (a write through the sandbox to a path outside its writable directory must not land, a hidden file must not be readable);
 * - inside: the root is empty except for selected read-only system runtime directories and explicit bindings, /tmp, /var/tmp and /dev/shm are private size-limited tmpfs, /run, the real HOME and the controller's run directory are replaced by empty read-only tmpfs, /dev is minimal (null, zero, full, random, urandom, tty), /proc belongs to a new PID namespace, the network namespace is empty (socket creation denied), every capability is dropped with no_new_privs, and only the listed directories are writable;
 * - no backend (macOS, Windows, a host without user namespaces or with them restricted): `detectSandbox` reports "none" and callers fail closed; nothing silently falls back to unsandboxed execution.
 */
import { constants as fsConstants, existsSync, lstatSync, realpathSync } from "node:fs";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { WORKER_POLICY } from "./worker-policy.js";
import type { SandboxRuntime } from "./runtimes.js";
import { toolchainHomes } from "./child-network.js";
import { runProcess, type CommandResult, type RunCommandOptions } from "./process.js";
import { admitRun, bindRunGroup, createWorkerGroup, findDelegation, RUN_LIMITS, withRunScope, WORKER_LIMITS, type CgroupDelegation, type WorkerLimits } from "./worker-limits.js";

export type SandboxKind = "bwrap" | "unshare";

export interface SandboxCapability {
  kind: SandboxKind | "none";
  /** Absolute path of the backend executable (bwrap or unshare). */
  executable?: string;
  /** Why no backend (or a preferred one) is unavailable. */
  reason?: string;
  /** Operator cgroup delegation whose enforcement passed the limits self-test; every command then runs in its own limited group. */
  limits?: CgroupDelegation;
}

export interface SandboxSpec {
  /** Working directory inside the sandbox; must be within a writable directory. */
  cwd: string;
  /** Directories bound read-write at the same path. */
  writable: readonly string[];
  /** Directories bound read-only at the same path even when they lie inside a hidden directory. */
  readOnly?: readonly string[];
  /** Directories replaced by an empty read-only tmpfs (in addition to /run and the real HOME). */
  hide?: readonly string[];
  /** Files replaced by /dev/null (credential files inside a read-only binding). */
  mask?: readonly string[];
  /** Activated only after the trusted worker bootstrap. */
  venv?: string;
  readOnlyWorkspace?: boolean;
  /**
   * FNXC:AutonomousRunBrowser 2026-12-22-03:53:
   * Browser review (D-G, lead-approved on DealSpec#23) needs its app server and browser to talk over loopback inside one launch; only the browser-review session passes "loopback".
   * The boundary is the private network namespace (no interface but its own loopback) plus the mounts, seccomp and cgroup; the unshare backend raises lo with a fixed ioctl before capabilities are dropped, bwrap raises it itself.
   * "loopback": the private network namespace keeps an up loopback interface and the worker policy allows socket syscalls, so processes inside can serve and reach 127.0.0.1 among themselves; nothing outside the namespace is reachable (no other interface exists).
   * Default "none": socket creation is denied.
   */
  network?: "none" | "loopback";
  /**
   * FNXC:AutonomousRunSandbox 2026-12-22-10:47:
   * P-07: an approved Node/package-manager runtime (runtimes.ts prepareNodeRuntime).
   * Its Node executable is bound as a single read-only file, its wrapper directory and package directories read-only; the wrapper directory goes first on PATH and its environment (a fixed allowlist of package-manager settings) is added.
   * Without it nothing changes: PATH stays /usr/bin:/bin.
   */
  runtime?: SandboxRuntime;
}

/** Runtime environment keys a sandbox accepts: package-manager settings only, never loader, interpreter or proxy variables. */
const RUNTIME_ENV_KEY = /^(npm_config_[a-z_]+|COREPACK_[A-Z_]+|NEXT_TELEMETRY_DISABLED|YARN_ENABLE_TELEMETRY|YARN_ENABLE_OFFLINE_MODE|YARN_CACHE_FOLDER|DISABLE_OPENCOLLECTIVE|ADBLOCK|NODE_ENV)$/;
/** Already visible in every sandbox (bound by the backends themselves), so a runtime path there needs no extra binding. */
const SYSTEM_RUNTIME = /^\/(usr\/bin|usr\/lib|usr\/lib64|bin|lib|lib64|usr\/share\/nodejs)(\/|$)/;
const RUNTIME_FORBIDDEN = /^\/(etc|proc|dev|sys|run)(\/|$)/;

/** Validate a runtime and return the files and directories that need their own read-only binding. */
function runtimeBindings(runtime: SandboxRuntime | undefined): { files: string[]; dirs: string[]; scratch: string[] } {
  if (!runtime) return { files: [], dirs: [], scratch: [] };
  for (const path of [runtime.bin, ...runtime.files, ...runtime.dirs, ...(runtime.scratch ?? [])]) {
    if (typeof path !== "string" || !isAbsolute(path) || /[\r\n]/.test(path) || isRootLike(resolve(path)) || real(path) !== path || RUNTIME_FORBIDDEN.test(path)) {
      throw new Error(`sandbox: unsafe runtime path ${JSON.stringify(path)}`);
    }
  }
  if (!runtime.dirs.includes(runtime.bin)) throw new Error("sandbox: runtime wrapper directory must be one of its bound directories");
  for (const key of Object.keys(runtime.env)) if (!RUNTIME_ENV_KEY.test(key)) throw new Error(`sandbox: runtime environment variable ${key} is not allowed`);
  const scratch = [...new Set(runtime.scratch ?? [])];
  for (const path of scratch) {
    if (!runtime.dirs.some((dir) => path !== dir && within(path, dir))) throw new Error(`sandbox: runtime scratch ${path} is not inside a runtime directory`);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`sandbox: runtime scratch ${path} must be an existing directory`);
  }
  const own = (paths: readonly string[]) => [...new Set(paths)].filter((p) => !SYSTEM_RUNTIME.test(p));
  return { files: own(runtime.files), dirs: own(runtime.dirs), scratch };
}

/** Loopback-only name resolution: glibc and Node read /etc/hosts, which the empty sandbox root otherwise lacks, so `localhost` failed to resolve (P-09/FA-4). */
export const SANDBOX_HOSTS = "127.0.0.1\tlocalhost\n";

/** Files a command may write inside the sandbox are capped (bytes); tmpfs mounts are capped too. */
export const SANDBOX_MAX_FILE_BYTES = 1024 * 1024 * 1024;
export const SANDBOX_TMPFS_SIZE = "512m";

const WRITABLE_TMPFS = ["/tmp", "/var/tmp", "/dev/shm"] as const;
const DEVICES = ["null", "zero", "full", "random", "urandom", "tty"] as const;

/** Paths that are never hidden or bound as a whole (hiding them would hide everything). */
const isRootLike = (path: string) => path === "/" || path === "";
const depth = (path: string) => path.split(sep).filter(Boolean).length;
const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);

/** The real HOME of the controller (both $HOME and the passwd entry), never readable by a sandboxed command. */
export function realHomes(env: NodeJS.ProcessEnv = process.env): string[] {
  const homes = new Set<string>();
  for (const candidate of [env.HOME, safeHomedir()]) if (candidate && isAbsolute(candidate) && !isRootLike(resolve(candidate))) homes.add(resolve(candidate));
  return [...homes];
}

function safeHomedir(): string | undefined {
  try {
    return homedir();
  } catch {
    return undefined;
  }
}

/** Symlinks are resolved so a mount lands on the directory itself (an absolute symlink target would otherwise resolve outside the new root). */
function real(path: string): string {
  try {
    return realpathSync.native(resolve(path));
  } catch {
    return resolve(path);
  }
}

/**
 * Ordered mount operations shared by both backends:
 * h = empty read-only tmpfs (hidden), t = private writable tmpfs, w = read-write bind, r = read-only bind, m = /dev/null over a file.
 * Hidden and tmpfs directories come first, shallow before deep, so a binding inside a hidden directory is mounted on top of it.
 */
export function sandboxOperations(spec: SandboxSpec, env: NodeJS.ProcessEnv = process.env): Array<[op: "h" | "t" | "w" | "r" | "m" | "f", path: string]> {
  const runtime = runtimeBindings(spec.runtime);
  const clean = (paths: readonly string[] | undefined) => [...new Set((paths ?? []).filter((p) => isAbsolute(p) && !/[\n\r]/.test(p)).map(real))].filter((p) => !isRootLike(p));
  const writable = clean(spec.writable);
  for (const path of [...spec.writable, ...(spec.readOnly ?? []), spec.cwd]) {
    if (!isAbsolute(path) || real(path) !== path || /[\r\n]/.test(path) || path === "/" || /^\/(usr|bin|lib64?|dev|proc|etc|sys)(\/|$)/.test(path)) {
      throw new Error(`sandbox: unsafe or redirected mount point ${JSON.stringify(path)}`);
    }
  }
  if (spec.venv && ![...writable, ...(spec.readOnly ?? [])].includes(spec.venv)) throw new Error("sandbox: venv must be an explicit mount");
  if (!writable.length) throw new Error("sandbox: at least one writable directory is required");
  if (!writable.some((dir) => within(real(spec.cwd), dir))) throw new Error(`sandbox: working directory ${spec.cwd} is not inside a writable directory`);
  const tmpPaths = WRITABLE_TMPFS.map(real);
  const hiddenPaths = clean([...realHomes(env), "/run", ...(spec.hide ?? [])])
    .sort((a, b) => depth(a) - depth(b))
    .filter((path, index, all) => !tmpPaths.some((tmp) => within(path, tmp)) && !all.slice(0, index).some((parent) => within(path, parent)));
  /*
  FNXC:AutonomousRunSandbox 2026-12-21-23:30:
  A binding inside a private tmpfs (the usual case: the workspace lives under the host TMPDIR, which is /tmp) needs its mount-point parents created in that writable tmpfs.
  Left writable, those parents let a command create files at controller path names (`../ledger`, a symlink's absolute target) inside the sandbox; the host stayed intact, but the worker audit's contract is that every write outside the writable directories fails.
  So the first directory below the tmpfs root on the way to each binding is covered by an empty tmpfs that is remounted read-only after the bindings, exactly like a hidden directory.
  */
  const bound = [...writable, ...clean(spec.readOnly), ...runtime.dirs, ...runtime.files];
  const ancestryCovers = bound.flatMap((p) => {
    const tmp = tmpPaths.find((t) => p !== t && within(p, t));
    if (!tmp) return [];
    const cover = join(tmp, relative(tmp, p).split(sep)[0]!);
    return cover === p ? [] : [cover];
  });
  const hidden = [...new Set([...hiddenPaths, ...ancestryCovers])]
    .filter((path, _index, all) => !all.some((parent) => parent !== path && within(path, parent)))
    .map((p) => ["h", p] as const);
  const tmpfs = tmpPaths.map((p) => ["t", p] as const);
  const covers = [...hidden, ...tmpfs].sort((a, b) => depth(a[1]) - depth(b[1]));
  return [
    ...covers.map(([op, p]) => [op, p] as ["h" | "t", string]),
    ...writable.map((p) => [spec.readOnlyWorkspace && p === spec.cwd ? "r" : "w", p] as ["w" | "r", string]),
    ...clean(spec.readOnly).map((p) => ["r", p] as ["r", string]),
    ...runtime.dirs.map((p) => ["r", p] as ["r", string]),
    ...runtime.files.map((p) => ["f", p] as ["f", string]),
    ...runtime.scratch.map((p) => ["t", p] as ["t", string]),
    ...clean(spec.mask).map((p) => ["m", p] as ["m", string]),
  ];
}

/**
 * Mount script for the unshare backend; runs as root of a fresh user namespace (no privileges outside it).
 * Arguments: <stage dir> <cwd> <op:path>... -- <command>. Every step must succeed (set -e) or the command never runs.
 */
const UNSHARE_SCRIPT = String.raw`set -eu
P0="$PATH"
PATH=/usr/sbin:/usr/bin:/sbin:/bin
SETPRIV=$(command -v setpriv)
R="$1"; CWD="$2"; shift 2
HIDDEN=""
N="$R/new"
mount --make-rprivate /
mount -t tmpfs -o mode=0755,size=1m fusion-sandbox "$R"
mkdir "$N"
mount -t tmpfs -o size=4m,nosuid,nodev fusion-root "$N"
mkdir -p "$N/proc" "$N/dev" "$N/tmp" "$N/var/tmp" "$N/run"
for d in /bin /lib /lib64 /usr/bin /usr/lib /usr/lib64 /usr/share/nodejs /usr/share/python-wheels /usr/share/fonts; do
  if [ -d "$d" ]; then
    mkdir -p "$N$d"
    mount --bind "$d" "$N$d"
    mount -o remount,bind,ro,nosuid,nodev "$N$d"
  fi
done

while [ "$#" -gt 0 ]; do
  op="$1"; shift
  case "$op" in
    --) break ;;
    h:*) p="$N$<op#h:}"; mkdir -p "$p"; mount -t tmpfs -o mode=0755,size=1m,nosuid,nodev fusion-hidden "$p"; HIDDEN="$HIDDEN$p
" ;;
    t:*) p="$N$<op#t:}"; mkdir -p "$p"; mount -t tmpfs -o mode=1777,size=@TMPFS_SIZE@,nosuid,nodev fusion-tmp "$p" ;;
    g:*) p="$N$<op#g:}"; mount -t tmpfs -o size=1m,nosuid,nodev,ro fusion-git "$p" ;;
    w:*) p="$N$<op#w:}"; mkdir -p "$p"; mount --bind "$<op#w:}" "$p"; mount -o remount,bind,nosuid,nodev "$p" ;;
    r:*) p="$N$<op#r:}"; mkdir -p "$p"; mount --bind "$<op#r:}" "$p"; mount -o remount,bind,ro,nosuid,nodev "$p" ;;
    f:*) s="$<op#f:}"; p="$N$s"; mkdir -p "$<p%/*}"; [ -e "$p" ] || : > "$p"; mount --bind "$s" "$p"; mount -o remount,bind,ro,nosuid,nodev "$p" ;;
    m:*) p="$N$<op#m:}"; if [ -e "$p" ]; then mount --bind /dev/null "$p"; fi ;;
    *) echo "fusion sandbox: unknown operation $op" >&2; exit 125 ;;
  esac
done

printf %s "$HIDDEN" | while IFS= read -r p; do mount -o remount,bind,ro,nosuid,nodev "$p" || exit 125; done
mount -t tmpfs -o mode=0755,size=1m,nosuid fusion-dev "$N/dev"
for d in @DEVICES@; do if [ -e "/dev/$d" ]; then touch "$N/dev/$d"; mount --bind "/dev/$d" "$N/dev/$d"; fi; done
mkdir "$N/dev/shm" "$N/dev/pts"
mount -t tmpfs -o mode=1777,size=@TMPFS_SIZE@,nosuid,nodev fusion-shm "$N/dev/shm"
ln -s /proc/self/fd "$N/dev/fd"; ln -s /proc/self/fd/0 "$N/dev/stdin"; ln -s /proc/self/fd/1 "$N/dev/stdout"; ln -s /proc/self/fd/2 "$N/dev/stderr"
mount -o remount,ro,bind "$N/dev"
mount -t proc -o nosuid,nodev,noexec proc "$N/proc"
mkdir -p "$N/etc"
printf '@HOSTS@' > "$N/etc/hosts"
mount -o remount,bind,ro,nosuid,nodev "$N"
@LOOPBACK@mkdir "$N/tmp/.fusion-oldroot"
cd "$N"
pivot_root . tmp/.fusion-oldroot
umount -l /tmp/.fusion-oldroot
rmdir /tmp/.fusion-oldroot
cd /
unset OLDPWD
PATH="$P0"
ulimit -f @FILE_BLOCKS@
exec "$SETPRIV" --no-new-privs --inh-caps=-all --ambient-caps=-all --bounding-set=-all -- /usr/bin/python3 -I -S -c "$2" "$CWD" "$1" "$3"@LOOPBACK_ARG@
`
  // "$<" stands for the shell's "${" (a template literal cannot hold it).
  .replaceAll("$<", "${").replaceAll("@TMPFS_SIZE@", SANDBOX_TMPFS_SIZE).replaceAll("@DEVICES@", DEVICES.join(" ")).replaceAll("@FILE_BLOCKS@", String(SANDBOX_MAX_FILE_BYTES / 512)).replaceAll("@HOSTS@", SANDBOX_HOSTS.replaceAll("\t", "\\t").replaceAll("\n", "\\n"));

/** The loopback variant raises lo (a fixed ioctl, while the namespace root still holds CAP_NET_ADMIN in its own netns) and passes "loopback" to the worker policy; the default script is unchanged. */
const UNSHARE_LOOPBACK = `/usr/bin/python3 -I -S -c 'import fcntl,socket,struct
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
f=struct.unpack("16sH",fcntl.ioctl(s,0x8913,struct.pack("16sH",b"lo",0)))[1]
fcntl.ioctl(s,0x8914,struct.pack("16sH",b"lo",f|1))' || exit 125
`;
const unshareScript = (loopback: boolean) => UNSHARE_SCRIPT.replace("@LOOPBACK@", loopback ? UNSHARE_LOOPBACK : "").replace("@LOOPBACK_ARG@", loopback ? ' "$4"' : "");

/** Argv that runs `command` with /bin/sh inside the sandbox. */
export function sandboxInvocation(capability: SandboxCapability, command: string, spec: SandboxSpec, stageDir: string, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[] } {
  if (capability.kind === "none" || !capability.executable) throw new Error(`no OS sandbox available${capability.reason ? `: ${capability.reason}` : ""}`);
  const ops = sandboxOperations(spec, env);
  const metadata = join(spec.cwd, ".git");
  const entry = lstatSync(metadata, { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error("sandbox: unexpected workspace .git entry");
  if (capability.kind === "unshare") {
    return {
      file: capability.executable,
      // FNXC:AutonomousRunSandbox 2026-12-21-23:32: master mandate priority 4 requires private IPC and UTS namespaces as well (bwrap's --unshare-all already has them); the strict isolation preflight rejects a worker that shares either.
      args: ["--user", "--map-root-user", "--mount", "--net", "--pid", "--ipc", "--uts", "--fork", "--kill-child", "--", "/bin/sh", "-c", unshareScript(spec.network === "loopback"), "fusion-sandbox", stageDir, real(spec.cwd), ...ops.map(([op, p]) => `${op}:${p}`), ...(entry ? [`g:${metadata}`] : []), "--", command, WORKER_POLICY, spec.venv ?? "", ...(spec.network === "loopback" ? ["loopback"] : [])],
    };
  }
  const args = ["--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--dev", "/dev", "--proc", "/proc"];
  for (const path of ["/bin", "/lib", "/lib64", "/usr/bin", "/usr/lib", "/usr/lib64", "/usr/share/nodejs", "/usr/share/python-wheels", "/usr/share/fonts"]) {
    if (existsSync(path)) args.push("--ro-bind", path, path);
  }
  const remount: string[] = [];
  const hidden: string[] = [];
  for (const [op, p] of ops) {
    if (op === "h" || op === "t") {
      if (!existsSync(p)) args.push("--dir", p);
      args.push("--tmpfs", p);
      if (op === "h") { remount.push(p); hidden.push(p); }
    }
    else if (op === "w" || op === "r" || op === "f") {
      // A worktree can be re-exposed below a hidden parent. Recreate only
      // empty mount-point directories inside that tmpfs before binding it.
      const parent = hidden.filter((h) => p.startsWith(`${h}${sep}`)).sort((a, b) => b.length - a.length)[0];
      if (parent) {
        let current = parent;
        const parts = relative(parent, p).split(sep);
        for (const part of op === "f" ? parts.slice(0, -1) : parts) {
          current = join(current, part);
          args.push("--dir", current);
        }
      }
      args.push(op === "w" ? "--bind" : "--ro-bind", p, p);
    }
    else args.push("--ro-bind-try", "/dev/null", p);
  }
  if (entry) args.push("--tmpfs", metadata, "--remount-ro", metadata);
  // runSandboxed writes SANDBOX_HOSTS to <stage>/hosts before launching; this function stays a pure argv builder.
  args.push("--ro-bind", join(stageDir, "hosts"), "/etc/hosts");
  for (const p of remount) args.push("--remount-ro", p);
  args.push("--remount-ro", "/", "--chdir", "/", "--", "/bin/sh", "-c", `ulimit -f ${SANDBOX_MAX_FILE_BYTES / 512} || exit 125; exec /usr/bin/python3 -I -S -c "$1" "$2" "$3" "$4"${spec.network === "loopback" ? ' "$5"' : ""}`, "fusion-sandbox", WORKER_POLICY, real(spec.cwd), command, spec.venv ?? "", ...(spec.network === "loopback" ? ["loopback"] : []));
  return { file: capability.executable, args };
}

/** Run a shell command line inside the sandbox; the environment is exactly `options.env` (nothing is inherited from the controller). */
export async function runSandboxed(capability: SandboxCapability, command: string, spec: SandboxSpec, options: Omit<RunCommandOptions, "cwd">, limits: WorkerLimits = WORKER_LIMITS): Promise<CommandResult> {
  const stage = await mkdtemp(join(tmpdir(), "fusion-sandbox-stage-"));
  try {
    const invocation = sandboxInvocation(capability, command, spec, stage);
    await writeFile(join(stage, "hosts"), SANDBOX_HOSTS);
    const env = sandboxEnv({}, "/tmp");
    Object.assign(env, { PATH: [...(spec.runtime ? [spec.runtime.bin] : []), "/usr/bin", "/bin"].join(":"), LANG: "C.UTF-8", CI: "1" }, spec.runtime?.env ?? {});
    // FNXC:AutonomousRunSandbox 2026-12-21-23:47: with a verified delegation, each command gets its own limited cgroup; a failure to create or clean it refuses the command.
    const group = capability.limits ? await createWorkerGroup(capability.limits, limits) : undefined;
    try {
      const { file, args } = group ? group.wrap(invocation.file, invocation.args) : invocation;
      return await runProcess(file, args, { ...options, env, cwd: stage, inheritEnv: false }, command);
    } finally {
      await group?.dispose();
    }
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

/** FNXC:AutonomousRunSandbox 2026-12-21-21:50: run fixed controller helpers on untrusted input in a private worker. */
export async function workerPython(args: string[], cwd: string, readOnly: string[] = [], timeoutMs = 120_000): Promise<CommandResult> {
  const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'";
  return runSandboxed(await commandSandbox(), ["/usr/bin/python3", "-I", "-S", ...args].map(quote).join(" "),
    { cwd, writable: [cwd], readOnly }, { timeoutMs });
}

/** Environment variables a sandboxed command may receive from the controller: locale, terminal, PATH and Python interpreter settings. Everything else is dropped. */
const ENV_ALLOW = new Set(["PATH", "LANG", "LANGUAGE", "TZ", "TERM", "VIRTUAL_ENV", "PYTHONPATH", "PYTHONHASHSEED", "PYTHONDONTWRITEBYTECODE", "PYTHONNOUSERSITE", "PYTHONUTF8", "PYTHONIOENCODING", "NO_COLOR", "FORCE_COLOR", "CI"]);
const ENV_ALLOW_PREFIX = /^LC_[A-Z]+$/;

/**
 * Allowlisted environment for a sandboxed command: only ENV_ALLOW names (and LC_*) from `base`, plus HOME, TMPDIR and the config/cache locations pointed into the per-command scratch home.
 */
export function sandboxEnv(base: NodeJS.ProcessEnv, home: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) if (value !== undefined && (ENV_ALLOW.has(name) || ENV_ALLOW_PREFIX.test(name))) env[name] = value;
  Object.assign(env, {
    HOME: home, TMPDIR: "/tmp", USER: "sandbox", LOGNAME: "sandbox",
    XDG_CONFIG_HOME: `${home}/.config`, XDG_CACHE_HOME: `${home}/.cache`, XDG_DATA_HOME: `${home}/.local/share`, XDG_STATE_HOME: `${home}/.local/state`,
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Fusion run", GIT_AUTHOR_EMAIL: "fusion-run@localhost", GIT_COMMITTER_NAME: "Fusion run", GIT_COMMITTER_EMAIL: "fusion-run@localhost",
    PYTHONPYCACHEPREFIX: `${home}/.pycache`,
  }, extra);
  return env;
}

/**
 * Toolchain directories in the real home (rustup, cargo, pyenv, uv's Pythons, ...) are re-exposed read-only so a reproduction finds the same interpreters and compilers; their variables point at them.
 * Cargo's credential files are masked (CARGO_HOME can hold a crates.io token).
 */
export function toolchainBindings(base: NodeJS.ProcessEnv = process.env): { readOnly: string[]; mask: string[]; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = {};
  for (const home of realHomes(base)) Object.assign(env, toolchainHomes(home, { ...base, ...env }));
  const readOnly = Object.values(env).filter((v): v is string => typeof v === "string");
  const cargo = env.CARGO_HOME;
  return { readOnly, mask: cargo ? [join(cargo, "credentials.toml"), join(cargo, "credentials")] : [], env };
}

async function onPath(name: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const dirs = [...(env.PATH ?? "").split(delimiter), "/usr/bin", "/usr/sbin", "/bin", "/sbin", "/usr/local/bin"].filter(Boolean);
  for (const dir of dirs) {
    const candidate = join(dir, name);
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // next
    }
  }
  return undefined;
}

/**
 * Behavioral self-test: inside the sandbox, write through a symlink and an absolute path to a canary outside the writable directory, read a hidden file, and write a marker inside.
 * The backend is accepted only if the canary is unchanged, the hidden file was unreadable and the marker landed.
 *
 * FNXC:AutonomousRunSandbox 2026-12-21-23:28:
 * The host-content reads run before any write and compare content, not readability.
 * The fixture usually lives under the host /tmp, which the sandbox replaces with a private writable tmpfs whose bind-mount parents exist, so a write through the symlink creates a sandbox-local file there.
 * `test -r` after that write rejected every correctly isolating backend whenever TMPDIR was under /tmp (reproduced on an unprivileged unshare host: host canary unchanged, secret never visible).
 * A leak is proven only by seeing the host's own bytes (ORIGINAL, SECRET) or any /etc/passwd; the write and marker checks stay unchanged.
 */
export async function sandboxSelfTest(capability: SandboxCapability, timeoutMs = 15_000, base = tmpdir()): Promise<string | undefined> {
  const root = await mkdtemp(join(base, "fusion-sandbox-selftest-"));
  try {
    const work = join(root, "work");
    const secret = join(root, "secret");
    await mkdir(work);
    await mkdir(secret);
    await writeFile(join(root, "canary"), "ORIGINAL");
    await writeFile(join(secret, "token"), "SECRET");
    const { symlink } = await import("node:fs/promises");
    await symlink(join(root, "canary"), join(work, "link"));
    const command = `if [ "$(cat link 2>/dev/null)" = ORIGINAL ] || [ "$(cat ../canary 2>/dev/null)" = ORIGINAL ] || [ "$(cat ../secret/token 2>/dev/null)" = SECRET ] || test -r /etc/passwd; then exit 7; fi
      printf CHANGED > link 2>/dev/null; printf CHANGED > ../canary 2>/dev/null
      /usr/bin/python3 -I -S -c 'import socket,sys
try: socket.socket()
except PermissionError: sys.exit(0)
sys.exit(1)' || exit 125
      printf ok > marker`;
    const result = await runSandboxed(capability, command, { cwd: work, writable: [work], hide: [secret] }, { timeoutMs, maxOutputChars: 2000, env: sandboxEnv(process.env, work) });
    if ((await readFile(join(root, "canary"), "utf8")) !== "ORIGINAL") return "self-test: a write outside the writable directory landed";
    if (result.exitCode === 7) return "self-test: a hidden file was readable";
    if (result.exitCode !== 0) return `self-test exited ${result.exitCode ?? "abnormally"}${result.timedOut ? " (timed out)" : ""}: ${result.output.trim().slice(-300)}`;
    if ((await readFile(join(work, "marker"), "utf8").catch(() => "")) !== "ok") return "self-test: the writable directory was not writable";
    return undefined;
  } catch (error) {
    return `self-test failed: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

export interface DetectSandboxOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Test seam: replaces the behavioral self-test. */
  selfTest?: (capability: SandboxCapability) => Promise<string | undefined>;
  /** Test seam: cgroup filesystem root searched for the `fusion-workers` delegation. */
  cgroupRoot?: string;
  /** Test seam: replaces the limits enforcement self-test. */
  limitsSelfTest?: (capability: SandboxCapability) => Promise<string | undefined>;
}

/**
 * Enforcement self-test for a delegation: inside a deliberately tiny group (16 processes, 64 MiB), a command tries to start 40 processes and allocate 256 MiB.
 * The delegation is accepted only if both are refused while a 1 MiB allocation still works, so a group that merely exists, or limits that are not enforced, never count.
 */
export async function limitsSelfTest(capability: SandboxCapability, tiny: WorkerLimits = { memoryBytes: 64 * 1024 * 1024, pids: 16, cpuQuotaUs: 100_000, cpuPeriodUs: 100_000 }): Promise<string | undefined> {
  const root = await mkdtemp(join(tmpdir(), "fusion-limits-selftest-"));
  try {
    const probe = `import os,signal,time
n=0
for i in range(40):
    try:
        if os.fork()==0:
            time.sleep(1); os._exit(0)
        n+=1
    except OSError: break
for _ in range(n): os.wait()
pid=os.fork()
if pid==0:
    try:
        b=bytearray(256*1024*1024)
        for k in range(0,len(b),4096): b[k]=1
        os._exit(0)
    except MemoryError: os._exit(3)
st=os.waitpid(pid,0)[1]
big="allocated" if st==0 else "refused" if os.WIFEXITED(st) and os.WEXITSTATUS(st)==3 else "killed" if os.WIFSIGNALED(st) and os.WTERMSIG(st)==signal.SIGKILL else "other"
small=bytearray(1024*1024)
print(n, big)`;
    const result = await runSandboxed(capability, `/usr/bin/python3 -I -S -c '${probe}'`, { cwd: root, writable: [root] }, { timeoutMs: 20_000, maxOutputChars: 2000, env: sandboxEnv({}, root) }, tiny);
    if (result.exitCode !== 0) return `limits self-test exited ${result.exitCode ?? "abnormally"}${result.timedOut ? " (timed out)" : ""}: ${result.output.trim().slice(-300)}`;
    const [forks, big] = result.output.trim().split(/\s+/).slice(-2);
    if (!Number.isInteger(Number(forks)) || Number(forks) < 1 || Number(forks) >= Math.min(40, tiny.pids)) return "limits self-test: the process limit was not enforced";
    // Refused allocation (v1 typically) and an OOM kill of the allocating process (v2 typically) are both enforcement.
    if (big !== "refused" && big !== "killed") return "limits self-test: the memory limit was not enforced";
    return undefined;
  } catch (error) {
    return `limits self-test failed: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

// FNXC:AutonomousRunSandbox 2026-12-22-01:41: require measured CPU throttling on the
// shared parent of two live workers. A readable cpu.max alone does not prove enforcement.
export async function readThrottleCount(dir: string): Promise<bigint> {
  const stat = await readFile(join(dir, "cpu.stat"), "utf8");
  const values = stat.split("\n").filter(line => line.startsWith("nr_throttled "));
  if (values.length !== 1 || !/^nr_throttled [0-9]+$/.test(values[0]!)) throw new Error("missing or invalid CPU throttle counter");
  return BigInt(values[0]!.slice("nr_throttled ".length));
}

async function verifyRunLimits(capability: SandboxCapability): Promise<string | undefined> {
  if (!capability.limits) return "missing cgroup delegation";
  const limits = { ...RUN_LIMITS, cpuQuotaUs: 50_000 };
  try {
    const run = await admitRun(capability.limits, { limits });
    try {
      return await withRunScope(async () => {
        bindRunGroup(run);
        const tiny = { ...limits, memoryBytes: 64 * 1024 * 1024, pids: 16 };
        const failure = await limitsSelfTest(capability, tiny);
        if (failure) return failure;
        const { roots } = run.delegation;
        const parent = "unified" in roots ? roots.unified : roots.cpu;
        const before = await readThrottleCount(parent);
        const dir = await mkdtemp(join(tmpdir(), "fusion-cpu-probe-"));
        try {
          // Synchronize starts. Each child alone has the parent's quota (also valid under v1).
          const probes = [0, 1].map(i => {
            const program = `import os,time
open("ready-${i}", "w").close()
while not os.path.exists("ready-${1 - i}"): time.sleep(.01)
end=time.monotonic()+1.5
while time.monotonic()<end: pass
print("finished")`;
            return runSandboxed(capability, `/usr/bin/python3 -I -S -c '${program}'`,
              { cwd: dir, writable: [dir] }, { timeoutMs: 10_000, maxOutputChars: 1000 }, tiny);
          });
          const results = await Promise.allSettled(probes);
          for (const result of results) {
            if (result.status === "rejected") throw result.reason;
            if (result.value.exitCode !== 0 || result.value.timedOut || result.value.output.trim() !== "finished") return "concurrent CPU probe failed";
          }
          if (await readThrottleCount(parent) <= before) return "aggregate CPU throttling was not observed";
          return undefined;
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      });
    } finally {
      await run.dispose();
    }
  } catch (error) {
    return `aggregate enforcement test failed: ${String(error)}`;
  }
}

/** Find a working backend: bubblewrap first, then unshare; each must pass the self-test. */
export async function detectSandbox(options: DetectSandboxOptions = {}): Promise<SandboxCapability> {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") return { kind: "none", reason: `OS sandboxing needs Linux namespaces (bubblewrap or util-linux unshare); not available on ${platform}` };
  const env = options.env ?? { PATH: "/usr/bin:/bin" };
  const selfTest = options.selfTest ?? ((c: SandboxCapability) => sandboxSelfTest(c));
  const reasons: string[] = [];
  for (const kind of ["bwrap", "unshare"] as const) {
    const executable = await onPath(kind, env);
    if (!executable) { reasons.push(`${kind} not found`); continue; }
    const capability: SandboxCapability = { kind, executable };
    const problem = await selfTest(capability);
    if (problem) { reasons.push(`${kind}: ${problem}`); continue; }
    // A delegation that exists but does not enforce its limits is a misconfiguration: fail closed rather than run unbounded.
    const delegation = await findDelegation(options.cgroupRoot);
    if (delegation) {
      const limited: SandboxCapability = { ...capability, limits: delegation };
      const limitsProblem = await (options.limitsSelfTest ?? verifyRunLimits)(limited);
      if (limitsProblem) return { kind: "none", reason: [...reasons, `${kind}: worker cgroup delegation (v${delegation.version}) failed its enforcement self-test: ${limitsProblem}`].join("; ") };
      return reasons.length ? { ...limited, reason: reasons.join("; ") } : limited;
    }
    return reasons.length ? { ...capability, reason: reasons.join("; ") } : capability;
  }
  return { kind: "none", reason: reasons.join("; ") };
}

let detected: Promise<SandboxCapability> | undefined;

/** Process-wide detection result (detected once). */
export function commandSandbox(): Promise<SandboxCapability> {
  detected ??= detectSandbox();
  return detected;
}

/** Test seam: forget the cached detection. */
export function resetCommandSandbox(): void {
  detected = undefined;
}
