import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SANDBOX_VISIBLE_ROOTS, checkSandboxInterpreter, walkInterpreter } from "../check-sandbox-interpreter.mjs";

/*
FNXC:AutonomousRunSandbox 2026-12-22-06:20:
RC3 remediation (DealSpec#23): an interpreter whose final target is visible but whose intermediate hop is not (the Debian alternatives chain) must be rejected; `readlink -f` alone accepted it.
*/
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** In-memory filesystem: string values are symlinks, `{ mode }` values are files. */
function fakeFs(tree) {
  const get = (path) => tree[path];
  return {
    lstatSync: (path) => {
      const node = get(path);
      if (node === undefined) return undefined;
      return { isSymbolicLink: () => typeof node === "string" };
    },
    readlinkSync: (path) => get(path),
    statSync: (path) => ({ isFile: () => true, mode: get(path).mode }),
  };
}
const ok312 = () => ({ status: 0, stdout: "3.12\n" });

test("rejects the alternatives chain even though the final target is in /usr/bin", () => {
  const fs = fakeFs({
    "/usr/bin/python3": "/etc/alternatives/python3",
    "/etc/alternatives/python3": "/usr/bin/python3.13",
    "/usr/bin/python3.13": { mode: 0o755 },
  });
  const walk = walkInterpreter("/usr/bin/python3", fs);
  assert.equal(walk.ok, false);
  assert.match(walk.reason, /resolves through \/etc\/alternatives\/python3, outside the Fusion sandbox mounts/);
  assert.equal(checkSandboxInterpreter("/usr/bin/python3", { fs, run: ok312 }).ok, false);
});

test("accepts a relative link to python3.12 within /usr/bin and reports every hop", () => {
  const fs = fakeFs({ "/usr/bin/python3": "python3.12", "/usr/bin/python3.12": { mode: 0o755 } });
  const result = checkSandboxInterpreter("/usr/bin/python3", { fs, run: ok312 });
  assert.deepEqual(result, { ok: true, message: "OK: /usr/bin/python3 -> /usr/bin/python3.12 (Python 3.12)" });
});

test("rejects a dangling link, a non-executable file, a wrong version and a link loop", () => {
  assert.match(walkInterpreter("/usr/bin/python3", fakeFs({ "/usr/bin/python3": "python3.12" })).reason, /does not exist/);
  assert.match(walkInterpreter("/usr/bin/python3", fakeFs({ "/usr/bin/python3": { mode: 0o644 } })).reason, /not an executable file/);
  const fs = fakeFs({ "/usr/bin/python3": { mode: 0o755 } });
  assert.match(checkSandboxInterpreter("/usr/bin/python3", { fs, run: () => ({ status: 0, stdout: "3.13\n" }) }).message, /Python 3.13, expected 3.12/);
  assert.match(walkInterpreter("/usr/bin/a", fakeFs({ "/usr/bin/a": "b", "/usr/bin/b": "a" })).reason, /more than 40 symlink hops/);
});

test("the visible roots match the roots both sandbox backends mount", () => {
  const source = readFileSync(resolve(repoRoot, "packages/engine/src/autonomous-run/sandbox.ts"), "utf8");
  const unshare = /for d in ((?:\/[\w/-]+ ?)+); do/.exec(source);
  const bwrap = /for \(const path of (\["\/bin"[^\]]+\])\)/.exec(source);
  assert.ok(unshare && bwrap, "sandbox mount lists not found");
  assert.deepEqual(unshare[1].trim().split(" "), SANDBOX_VISIBLE_ROOTS);
  assert.deepEqual(JSON.parse(bwrap[1]), SANDBOX_VISIBLE_ROOTS);
});
