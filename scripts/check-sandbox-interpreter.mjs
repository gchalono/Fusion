#!/usr/bin/env node
/*
FNXC:AutonomousRunSandbox 2026-12-22-06:20:
RC3 remediation (DealSpec#23): the autonomous-run sandbox executes `/usr/bin/python3` with only the read-only roots below mounted (bwrap and unshare backends alike).
A Debian alternatives chain (`/usr/bin/python3 -> /etc/alternatives/python3 -> ...`) dangles inside the sandbox, so every sandboxed run fails closed.
The RC3 host preflight checked only `readlink -f`, whose final target was inside /usr/bin, and passed a host whose intermediate hop was in /etc; this check follows every hop instead.
Fix the host when it fails; never widen the sandbox mounts to fit the host.
Exit 0 prints `OK: ...`; exit 1 prints `INCOMPATIBLE: ...`.
*/
import { lstatSync, readlinkSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Read-only roots the sandbox mounts; drift-guarded against packages/engine/src/autonomous-run/sandbox.ts. */
export const SANDBOX_VISIBLE_ROOTS = ["/bin", "/lib", "/lib64", "/usr/bin", "/usr/lib", "/usr/lib64", "/usr/share/nodejs", "/usr/share/python-wheels", "/usr/share/fonts"];
/** Interpreter version the established clean-host configuration requires (fusion/rc3/STATUS.md). */
export const REQUIRED_PYTHON = "3.12";
const MAX_HOPS = 40;

const visible = (path) => SANDBOX_VISIBLE_ROOTS.some((root) => path === root || path.startsWith(root + "/"));

/**
 * Walks every symlink hop from `start`. Each hop, and the final file, must sit under a sandbox-visible root.
 * @returns {{ ok: true, path: string, hops: string[] } | { ok: false, reason: string, hops: string[] }}
 */
export function walkInterpreter(start = "/usr/bin/python3", fs = { lstatSync, readlinkSync, statSync }) {
  const hops = [start];
  let path = start;
  if (!visible(path)) return { ok: false, hops, reason: `${path} is outside the Fusion sandbox mounts` };
  for (let i = 0; i < MAX_HOPS; i++) {
    const entry = fs.lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return { ok: false, hops, reason: `${path} does not exist` };
    if (!entry.isSymbolicLink()) {
      const target = fs.statSync(path);
      if (!target.isFile() || (target.mode & 0o111) === 0) return { ok: false, hops, reason: `${path} is not an executable file` };
      return { ok: true, path, hops };
    }
    const link = fs.readlinkSync(path);
    path = link.startsWith("/") ? resolve(link) : resolve(dirname(path), link);
    hops.push(path);
    if (!visible(path)) return { ok: false, hops, reason: `${start} resolves through ${path}, outside the Fusion sandbox mounts` };
  }
  return { ok: false, hops, reason: `${start} has more than ${MAX_HOPS} symlink hops` };
}

/** Full preflight: hop walk, then the interpreter's own reported version. */
export function checkSandboxInterpreter(start = "/usr/bin/python3", { fs, run = spawnSync } = {}) {
  const walk = walkInterpreter(start, fs);
  if (!walk.ok) return { ok: false, message: `INCOMPATIBLE: ${walk.reason} (hops: ${walk.hops.join(" -> ")})` };
  const probe = run(walk.path, ["-I", "-S", "-c", "import sys; print('%d.%d' % sys.version_info[:2])"], { encoding: "utf8" });
  const version = (probe.stdout ?? "").trim();
  if (probe.status !== 0 || version !== REQUIRED_PYTHON) {
    return { ok: false, message: `INCOMPATIBLE: ${walk.path} is Python ${version || "unknown"}, expected ${REQUIRED_PYTHON}` };
  }
  return { ok: true, message: `OK: ${walk.hops.join(" -> ")} (Python ${version})` };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkSandboxInterpreter(process.argv[2] ?? "/usr/bin/python3");
  console.log(result.message);
  process.exitCode = result.ok ? 0 : 1;
}
