/**
 * FNXC:AutonomousRunVerification 2026-12-22-03:36:
 * Delegated D-E: the operator behavioral check launched base and candidate with `/usr/bin/python3 -I -S -B`, so any project that imports an installed dependency (DealSpec is a Python 3.11 project with dependencies) was inconclusive and every run abstained.
 * When the run has an install command, the controller builds one dependency environment per observed revision (the base commit and the frozen candidate tree), after the tree is frozen:
 * - location `<runDir>/operator-env/<revision>/`, which coder and reviewer commands never see (the run directory is hidden from them); the coder's run venv is never reused or mounted;
 * - a fresh venv (`createPythonEnv`) plus a fresh `snapshotBase` checkout of exactly that revision, verified with `treeMatchesBase`, then the install command in the OS sandbox with `VIRTUAL_ENV` at the new venv, writable paths limited to that checkout and that venv, the untrusted child environment the existing install step uses, and the run directory hidden;
 * - keyed by revision and install command; reuse (approval, commit, delivery and resume of the same tree) is allowed only after the recorded file-manifest digest of the venv and checkout re-verifies, otherwise the environment is rebuilt from scratch;
 * - a failed or timed-out build throws OperatorEnvError, which the pipeline turns into an abstention; it is never a candidate failure (BehaviorFailure).
 * Evidence carries only non-secret identifiers: the install command digest and the manifest digest, never the path or the challenge secret.
 */
import { createHash } from "node:crypto";
import { constants as fsConstants, realpathSync } from "node:fs";
import { lstat, mkdir, open, opendir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SandboxRuntime } from "./runtimes.js";
import { createPythonEnv } from "./python-env.js";
import { commandSandbox, runSandboxed, sandboxEnv, type SandboxCapability } from "./sandbox.js";
import { snapshotBase, treeMatchesBase } from "./workspace.js";

/** A dependency environment build failure: the run abstains, and the candidate is never judged on it. */
export class OperatorEnvError extends Error {}

/** Non-secret identifiers of one revision's dependency environment, recorded in BehaviorEvidence. */
export interface OperatorEnvRecord {
  /** sha256 of the install command. */
  installDigest: string;
  /** sha256 over the venv's and the build checkout's file manifest (paths, types, modes, contents, link targets). */
  manifestDigest: string;
}

export interface OperatorEnv {
  /** The venv directory; launches run `<venv>/bin/python` with it mounted read-only. */
  venv: string;
  /** Separate revision checkout with dependencies, never exposed to coder or reviewer. */
  checkout: string;
  /** Every directory an observation must mount read-only (the venv and the build checkout, which an editable install points at). */
  mounts: string[];
  record: OperatorEnvRecord;
}

export interface OperatorEnvironments {
  /** Build, or re-verify and reuse, the environment for `revision` (a commit or tree id) from objects in `objectsDir`. */
  prepare(objectsDir: string, revision: string): Promise<OperatorEnv>;
}

export interface OperatorEnvOptions {
  /** Controller-owned root, inside the run directory. */
  root: string;
  installCommand: string;
  /** Only Node checks need the controller Node binary during dependency installation. */
  nodeRuntime?: boolean;
  /** P-07: same controller-approved, minimally mounted runtime used for app and worker commands. */
  runtime?: SandboxRuntime;
  /** Untrusted child environment (the same one the workspace install step gets); `VIRTUAL_ENV` is replaced with the new venv. */
  env: NodeJS.ProcessEnv;
  /** Directories hidden from the install command, at least the run directory. */
  hide: string[];
  timeoutMs: () => number;
  sandbox?: SandboxCapability;
  /** Called after each fresh build (not on a verified reuse). */
  onBuild?: (revision: string, record: OperatorEnvRecord) => void | Promise<void>;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const MAX_MANIFEST_ENTRIES = 500_000;

/**
 * Deterministic digest of every entry below `dirs`, read without following links or opening anything but regular files (the install wrote them, so they are untrusted).
 * Timestamps are excluded, so an untouched environment always re-verifies.
 */
export async function manifestDigest(dirs: string[]): Promise<string> {
  const hash = createHash("sha256");
  let entries = 0;
  const walk = async (dir: string, rel: string): Promise<void> => {
    const names: string[] = [];
    for await (const entry of await opendir(dir)) names.push(entry.name);
    names.sort();
    for (const name of names) {
      if (++entries > MAX_MANIFEST_ENTRIES) throw new OperatorEnvError("dependency environment is too large to verify");
      const path = join(dir, name);
      const relPath = `${rel}/${name}`;
      const st = await lstat(path);
      const mode = (st.mode & 0o7777).toString(8);
      if (st.isSymbolicLink()) hash.update(`l\0${relPath}\0${await readlink(path)}\0`);
      else if (st.isDirectory()) { hash.update(`d\0${relPath}\0${mode}\0`); await walk(path, relPath); }
      else if (st.isFile()) {
        const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
        try {
          if (!(await handle.stat()).isFile()) throw new OperatorEnvError("dependency environment changed while it was verified");
          hash.update(`f\0${relPath}\0${mode}\0${sha256(await handle.readFile())}\0`);
        } finally {
          await handle.close();
        }
      } else throw new OperatorEnvError(`dependency environment contains an unsupported file type at ${relPath}`);
    }
  };
  for (const [i, dir] of dirs.entries()) await walk(dir, String(i));
  return hash.digest("hex");
}

export function operatorEnvironments(options: OperatorEnvOptions): OperatorEnvironments {
  if (options.nodeRuntime && !options.runtime) throw new OperatorEnvError("Node behavioral dependencies require an approved sandbox runtime");
  const runtimeIdentity = options.runtime ? JSON.stringify({ tools: options.runtime.tools, files: options.runtime.files, dirs: options.runtime.dirs }) : "";
  const installDigest = sha256(options.nodeRuntime ? "node-runtime\\0" + runtimeIdentity + "\\0" + options.installCommand : options.installCommand);
  return {
    async prepare(objectsDir, revision) {
      if (!/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(revision)) throw new OperatorEnvError("invalid revision for a dependency environment");
      await mkdir(options.root, { recursive: true, mode: 0o700 });
      // Mount points must be canonical paths (sandboxOperations refuses redirected ones).
      const dir = join(realpathSync.native(options.root), revision);
      const venv = join(dir, "venv");
      const checkout = join(dir, "checkout");
      const recordPath = join(dir, "record.json");
      const env: OperatorEnv = { venv, checkout, mounts: [venv, checkout], record: { installDigest, manifestDigest: "" } };

      const recorded = await readFile(recordPath, "utf8").then((t) => JSON.parse(t) as Partial<OperatorEnvRecord>, () => undefined);
      if (recorded?.installDigest === installDigest && typeof recorded.manifestDigest === "string") {
        const current = await manifestDigest([venv, checkout]).catch(() => undefined);
        if (current === recorded.manifestDigest) return { ...env, record: { installDigest, manifestDigest: current } };
      }

      // Fresh build: nothing from an earlier, unverifiable environment survives.
      await rm(dir, { recursive: true, force: true });
      await mkdir(checkout, { recursive: true, mode: 0o700 });
      await snapshotBase(objectsDir, revision, checkout);
      if (!await treeMatchesBase(objectsDir, checkout, revision)) throw new OperatorEnvError("dependency environment checkout differs from Git");
      try {
        if (!await createPythonEnv(venv)) throw new Error("no interpreter in the new venv");
      } catch (error) {
        throw new OperatorEnvError(`dependency environment could not be created: ${error instanceof Error ? error.message : String(error)}`);
      }
      const sandbox = options.sandbox ?? await commandSandbox();
      if (sandbox.kind === "none") throw new OperatorEnvError("dependency environment needs the verified OS sandbox");
      // Preserve the legacy Python install path byte-for-byte. Only a Node
      // behavioral check needs the controller-pinned Node directory mounted.
      // A Python venv stays before Node, so mixed-project installers still
      // execute python3 inside the independent venv.
      const install = options.nodeRuntime
        ? `export PATH=${JSON.stringify(venv + "/bin:" + options.runtime!.bin + ":/usr/bin:/bin")}; ${options.installCommand}`
        : options.installCommand;
      const result = await runSandboxed(sandbox, install,
        { cwd: checkout, writable: [checkout, venv], venv, hide: options.hide, ...(options.nodeRuntime ? { runtime: options.runtime! } : {}) },
        { timeoutMs: options.timeoutMs(), maxOutputChars: 4000, env: sandboxEnv({ ...options.env, VIRTUAL_ENV: venv }, "/tmp") });
      if (result.timedOut) throw new OperatorEnvError(`dependency environment install timed out: ${options.installCommand}`);
      if (result.exitCode !== 0) throw new OperatorEnvError(`dependency environment install exited ${result.exitCode ?? "abnormally"}: ${result.output.slice(-400)}`);
      const record: OperatorEnvRecord = { installDigest, manifestDigest: await manifestDigest([venv, checkout]) };
      await writeFile(recordPath, JSON.stringify(record), { mode: 0o600 });
      await options.onBuild?.(revision, record);
      return { ...env, record };
    },
  };
}
