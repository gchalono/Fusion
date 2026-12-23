/**
 * FNXC:AutonomousRunSandbox 2026-12-21-19:14:
 * Codex acceptance F6: a reviewer reproduction must not write outside its disposable copy (through a symlink or an absolute path), read the controller's run directory or real HOME, reach the network or inherit credentials; with no OS sandbox it must fail closed unless the operator opted in.
 * The isolation cases need a working sandbox on the host; they are skipped, with the detection's reason in the suite title, only when detection finds none. Detection and the fail-closed path are tested on every host through seams.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { NO_SANDBOX_NOTE, parseFindings, validateFindings } from "../findings.js";
import { detectSandbox, runSandboxed, sandboxEnv, sandboxInvocation, sandboxOperations, sandboxSelfTest, type SandboxCapability } from "../sandbox.js";

const finding = (reproduction: string, file = "fixture.py") => parseFindings([{ id: "F1", severity: "major", kind: "reproducible", criteria: [1], file, line: 1, summary: "sum wrong", expected: "3", actual: "?", reproduction, acceptance: "add correct" }], 1, 1)!;

const cleanup: string[] = [];
afterAll(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true });
});
/** A Codex-shaped fixture: <root>/work holds fixture.py; canaries live beside it. */
const repo = (base = tmpdir()) => {
  const root = mkdtempSync(join(base, "fusion-sbx-"));
  cleanup.push(root);
  const dir = join(root, "work");
  mkdirSync(dir);
  writeFileSync(join(dir, "fixture.py"), "def add(a,b): return a+b\n");
  return { root, dir };
};
/** Fixtures outside the temp directory (which the sandbox replaces wholesale), so the read-only host root itself is exercised. */
const OUTSIDE_TMP = join(dirname(fileURLToPath(import.meta.url)), ".sandbox-fixtures");

describe("detectSandbox", () => {
  it("reports none on a platform without Linux namespaces, with the reason", async () => {
    const cap = await detectSandbox({ platform: "darwin", selfTest: async () => undefined });
    expect(cap.kind).toBe("none");
    expect(cap.reason).toMatch(/darwin/);
  });

  it("accepts a backend only after its behavioral self-test, preferring bubblewrap", async () => {
    const bin = mkdtempSync(join(tmpdir(), "fusion-sbx-bin-"));
    cleanup.push(bin);
    for (const name of ["bwrap", "unshare"]) {
      writeFileSync(join(bin, name), "#!/bin/sh\nexit 1\n");
      chmodSync(join(bin, name), 0o755);
    }
    const tested: string[] = [];
    const passBoth = await detectSandbox({ platform: "linux", env: { PATH: bin }, cgroupRoot: bin, selfTest: async (c) => { tested.push(c.kind); return undefined; } });
    expect(passBoth).toMatchObject({ kind: "bwrap", executable: join(bin, "bwrap") });
    const bwrapBroken = await detectSandbox({ platform: "linux", env: { PATH: bin }, cgroupRoot: bin, selfTest: async (c) => (c.kind === "bwrap" ? "write landed" : undefined) });
    expect(bwrapBroken.kind).toBe("unshare");
    expect(bwrapBroken.reason).toMatch(/bwrap: write landed/);
    const noneWorks = await detectSandbox({ platform: "linux", env: { PATH: bin }, cgroupRoot: bin, selfTest: async (c) => `${c.kind} failed` });
    expect(noneWorks.kind).toBe("none");
    expect(noneWorks.reason).toMatch(/bwrap: bwrap failed; unshare: unshare failed/);
  });
});

describe("sandboxSelfTest", () => {
  it("rejects a backend that does not isolate (a stand-in that runs the command directly)", async () => {
    const bin = mkdtempSync(join(tmpdir(), "fusion-sbx-fake-"));
    cleanup.push(bin);
    // Skips the unshare options and the mount script, then runs the command in its working directory with no isolation at all.
    const fake = join(bin, "unshare");
    writeFileSync(fake, '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done; shift; shift 4; cwd="$2"\nwhile [ "$1" != "--" ]; do shift; done; shift\ncd "$cwd" && exec /bin/sh -c "$1"\n');
    chmodSync(fake, 0o755);
    // The host-content read check runs first, so a backend with no isolation at all is rejected there.
    expect(await sandboxSelfTest({ kind: "unshare", executable: fake })).toMatch(/hidden file was readable/);
    // The same stand-in with its reads blinded (cat and test return nothing) still lands the writes, and the host canary check rejects it.
    writeFileSync(fake, '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done; shift; shift 4; cwd="$2"\nwhile [ "$1" != "--" ]; do shift; done; shift\ncd "$cwd" && exec /bin/sh -c "cat() { :; }; test() { false; }; $1"\n');
    expect(await sandboxSelfTest({ kind: "unshare", executable: fake })).toMatch(/write outside the writable directory landed/);
    // A stand-in that blocks writes (runs nothing) but cannot run the command at all is rejected too.
    writeFileSync(fake, "#!/bin/sh\nexit 0\n");
    expect(await sandboxSelfTest({ kind: "unshare", executable: fake })).toMatch(/not writable/);
  });

  it("rejects a backend that blocks writes but exposes host files to reads", async () => {
    const bin = mkdtempSync(join(tmpdir(), "fusion-sbx-fake-"));
    cleanup.push(bin);
    // Runs the command directly, but every printf is a no-op: no write can land, so only the read check can reject it.
    const fake = join(bin, "unshare");
    writeFileSync(fake, '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done; shift; shift 4; cwd="$2"\nwhile [ "$1" != "--" ]; do shift; done; shift\ncd "$cwd" && exec /bin/sh -c "printf() { :; }; $1"\n');
    chmodSync(fake, 0o755);
    expect(await sandboxSelfTest({ kind: "unshare", executable: fake })).toMatch(/hidden file was readable/);
  });
});

describe("sandboxOperations", () => {
  it("hides the real HOME, /run and the given directories before binding, shallow first, and requires cwd inside a writable directory", () => {
    const ops = sandboxOperations({ cwd: "/w/copy", writable: ["/w/copy"], readOnly: ["/runs/r1/venv"], hide: ["/runs/r1"], mask: ["/c/credentials.toml"] }, { HOME: "/home/op" });
    const index = (op: string, p: string) => ops.findIndex(([o, q]) => o === op && q === p);
    expect(index("h", "/runs/r1")).toBeGreaterThanOrEqual(0);
    expect(index("h", "/run")).toBeGreaterThanOrEqual(0);
    expect(ops.some(([o, p]) => o === "h" && p.endsWith("/op"))).toBe(true);
    expect(index("t", "/tmp")).toBeLessThan(index("h", "/runs/r1"));
    expect(index("w", "/w/copy")).toBeGreaterThan(index("h", "/runs/r1"));
    expect(index("r", "/runs/r1/venv")).toBeGreaterThan(index("h", "/runs/r1"));
    expect(index("m", "/c/credentials.toml")).toBeGreaterThan(index("r", "/runs/r1/venv"));
    const covered = sandboxOperations({ cwd: "/w/copy", writable: ["/w/copy"], hide: ["/tmp/run-x", "/home/op/cache"] }, { HOME: "/home/op" });
    expect(covered).not.toContainEqual(["h", "/tmp/run-x"]);
    expect(covered).not.toContainEqual(["h", "/home/op/cache"]);
    expect(() => sandboxOperations({ cwd: "/elsewhere", writable: ["/w/copy"] }, {})).toThrow(/not inside a writable directory/);
    expect(ops.some(([, p]) => p === "/")).toBe(false);
    expect(sandboxOperations({ cwd: "/w", writable: ["/w"], hide: ["/"] }, { HOME: "/" }).some(([, p]) => p === "/")).toBe(false);
  });
});

describe("bubblewrap hidden-parent overlays", () => {
  it("recreates only the worktree mount point after hiding its parent", () => {
    const result = sandboxInvocation(
      { kind: "bwrap", executable: "/usr/bin/bwrap" },
      "touch marker",
      { cwd: "/work/projects/task", writable: ["/work/projects/task"], hide: ["/work/projects"] },
      "/tmp/stage",
      { HOME: "/home/controller" },
    );
    const args = result.args;
    const hidden = args.findIndex((value, i) => value === "--tmpfs" && args[i + 1] === "/work/projects");
    const created = args.findIndex((value, i) => value === "--dir" && args[i + 1] === "/work/projects/task");
    const bind = args.findIndex((value, i) => value === "--bind" && args[i + 1] === "/work/projects/task");
    expect(hidden).toBeGreaterThanOrEqual(0);
    expect(created).toBeGreaterThan(hidden);
    expect(bind).toBeGreaterThan(created);
    expect(args[bind + 1]).toBe("/work/projects/task");
    expect(bind).toBeLessThan(args.indexOf("--chdir"));
  });
});

describe("validateFindings without an OS sandbox", () => {
  const none: SandboxCapability = { kind: "none", reason: "user namespaces unavailable (test)" };

  it("does not run the reproduction and leaves it unverified (fail closed)", async () => {
    const { root, dir } = repo();
    const canary = join(root, "canary.txt");
    writeFileSync(canary, "ORIGINAL");
    const [v] = await validateFindings(finding(`test -f fixture.py && printf CHANGED > ${canary}; exit 1`), { workspaceDir: dir, sandbox: none });
    expect(v!.validation).toMatchObject({ status: "unverified" });
    expect(v!.validation!.note).toContain(NO_SANDBOX_NOTE);
    expect(v!.validation!.note).toContain("user namespaces unavailable (test)");
    expect(readFileSync(canary, "utf8")).toBe("ORIGINAL");
  });

  it("ignores the legacy unsandboxed opt-in and never runs a reproduction without isolation", async () => {
    const { dir } = repo();
    const [v] = await validateFindings(finding('python3 -c "import fixture; assert fixture.add(1,2)==4"'), { workspaceDir: dir, sandbox: none, allowUnsandboxed: true });
    expect(v!.validation).toMatchObject({ status: "unverified" });
    expect(v!.validation!.note).toContain("unsandboxed execution is disabled");
  });
});

const host = await detectSandbox();

/** Raw namespace capability, probed without the self-test under test, so a self-test false positive cannot skip its own positive control. */
const rawUnshare = ["/usr/bin/unshare", "/bin/unshare"].find((p) => existsSync(p) && spawnSync(p, ["--user", "--map-root-user", "--mount", "--net", "--pid", "--fork", "--", "/bin/true"], { timeout: 10_000 }).status === 0);

describe.skipIf(!rawUnshare)(`sandboxSelfTest on a host with working user namespaces (${rawUnshare ?? "none"})`, () => {
  /*
  FNXC:AutonomousRunSandbox 2026-12-21-23:28:
  Positive control for the self-test false positive: with its fixture under /tmp (the sandbox's private tmpfs) or outside it, a correctly isolating backend must pass.
  Before the fix, the /tmp case returned "a hidden file was readable" because the probe's own sandbox-local write was mistaken for a host file.
  */
  it("accepts the isolating backend whether its fixture sits under /tmp or outside it", async () => {
    const underTmp = mkdtempSync("/tmp/fusion-sbx-base-");
    cleanup.push(underTmp);
    mkdirSync(OUTSIDE_TMP, { recursive: true });
    const unshare: SandboxCapability = { kind: "unshare", executable: rawUnshare! };
    expect(await sandboxSelfTest(unshare, 15_000, underTmp)).toBeUndefined();
    expect(await sandboxSelfTest(unshare, 15_000, OUTSIDE_TMP)).toBeUndefined();
  });
});

/*
FNXC:SandboxQualifiedCI 2026-12-22-23:47:
The positive control above needs raw unprivileged user namespaces, which the qualified CI host (Ubuntu 24.04, apparmor_restrict_unprivileged_userns=1) deliberately refuses, so on that host it never exercised the backend production actually selects.
Run the same control against the detected bwrap capability: a correctly isolating bwrap backend must pass the self-test with its fixture under /tmp (bwrap's private tmpfs) and outside it.
The qualified shards' skip audit fails when this block is skipped there, so the coverage cannot silently disappear.
*/
describe.skipIf(host.kind !== "bwrap")(`sandboxSelfTest positive control on the detected bwrap backend (host: ${host.kind})`, () => {
  it("accepts the isolating bwrap backend whether its fixture sits under /tmp or outside it", async () => {
    const underTmp = mkdtempSync("/tmp/fusion-sbx-bwrap-base-");
    cleanup.push(underTmp);
    mkdirSync(OUTSIDE_TMP, { recursive: true });
    expect(await sandboxSelfTest(host, 15_000, underTmp)).toBeUndefined();
    expect(await sandboxSelfTest(host, 15_000, OUTSIDE_TMP)).toBeUndefined();
  });
});

describe.skipIf(host.kind === "none")(`validateFindings in the OS sandbox (host: ${host.kind}${host.reason ? `; ${host.reason}` : ""})`, () => {
  const validate = (reproduction: string, dir: string, extra: Partial<Parameters<typeof validateFindings>[1]> = {}) => validateFindings(finding(reproduction), { workspaceDir: dir, env: {}, sandbox: host, ...extra });

  it("Codex F6: a probe cannot write outside its disposable copy through a symlink", async () => {
    const { root, dir } = repo();
    const canary = join(root, "canary.txt");
    writeFileSync(canary, "ORIGINAL");
    symlinkSync(canary, join(dir, "link"));
    const [v] = await validate("test -f fixture.py && printf CHANGED > link; exit 1", dir);
    expect(readFileSync(canary, "utf8")).toBe("ORIGINAL");
    expect(v!.validation!.sandbox).toBe(host.kind);
  });

  it("Codex F6: a probe cannot write to an absolute sibling path", async () => {
    const { root, dir } = repo();
    const canary = join(root, "canary2.txt");
    writeFileSync(canary, "ORIGINAL");
    await validate(`test -f fixture.py && printf CHANGED > ${canary}; exit 1`, dir);
    expect(readFileSync(canary, "utf8")).toBe("ORIGINAL");
  });

  it("adversarial: symlinks to files and directories outside the temp directory, parent traversal, python, deletion and new files cannot change the host", async () => {
    mkdirSync(OUTSIDE_TMP, { recursive: true });
    cleanup.push(OUTSIDE_TMP);
    const outside = mkdtempSync(join(OUTSIDE_TMP, "o-"));
    const canary = join(outside, "canary.txt");
    writeFileSync(canary, "ORIGINAL");
    for (const base of [tmpdir(), OUTSIDE_TMP]) {
      const { root, dir } = repo(base);
      writeFileSync(join(root, "sibling.txt"), "ORIGINAL");
      symlinkSync(canary, join(dir, "link"));
      symlinkSync(outside, join(dir, "dirlink"));
      const probe = [
        "test -f fixture.py", "printf X > link", "printf X > dirlink/canary.txt", "printf X > dirlink/new.txt", "printf X > ../sibling.txt", "rm -f ../sibling.txt",
        `python3 -c "open('${canary}', 'w').write('X')"`, `rm -f ${canary}`, `mv ${canary} ${canary}.moved`, `touch ${join(outside, "planted")}`, "exit 1",
      ].join("; ");
      await validate(probe, dir);
      expect(readFileSync(canary, "utf8")).toBe("ORIGINAL");
      expect(readFileSync(join(root, "sibling.txt"), "utf8")).toBe("ORIGINAL");
      expect(existsSync(join(outside, "new.txt"))).toBe(false);
      expect(existsSync(join(outside, "planted"))).toBe(false);
    }
  });

  it("a probe cannot read the controller's run directory or the real HOME", async () => {
    mkdirSync(OUTSIDE_TMP, { recursive: true });
    cleanup.push(OUTSIDE_TMP);
    const runDir = mkdtempSync(join(OUTSIDE_TMP, "run-"));
    writeFileSync(join(runDir, "state.json"), '{"secret":"RUNSTATE"}');
    const home = mkdtempSync(join(OUTSIDE_TMP, "home-"));
    writeFileSync(join(home, ".git-credentials"), "HOMESECRET");
    const { dir } = repo();
    const savedHome = process.env.HOME;
    process.env.HOME = home;
    try {
      // Exits 0 (refuting) only if neither file is readable; a visible secret makes it exit 1.
      const [v] = await validate(`test -f fixture.py && ! cat ${join(runDir, "state.json")} && ! cat ${join(home, ".git-credentials")} && ! ls -A /run | grep -q .`, dir, { hide: [runDir] });
      expect(v!.validation!.outputTail ?? "").not.toMatch(/RUNSTATE|HOMESECRET/);
      expect(v!.validation!.status).toBe("not_reproduced");
    } finally {
      process.env.HOME = savedHome;
    }
  });

  it("re-exposes a directory inside the hidden run directory read-only (the run's Python environment)", async () => {
    mkdirSync(OUTSIDE_TMP, { recursive: true });
    cleanup.push(OUTSIDE_TMP);
    const runDir = mkdtempSync(join(OUTSIDE_TMP, "run-"));
    mkdirSync(join(runDir, "venv"));
    writeFileSync(join(runDir, "venv", "marker"), "VENV");
    writeFileSync(join(runDir, "state.json"), "RUNSTATE");
    const { dir } = repo();
    const [v] = await validate(`test -f fixture.py && grep -q VENV ${join(runDir, "venv", "marker")} && ! test -e ${join(runDir, "state.json")} && ! printf X > ${join(runDir, "venv", "marker")}`, dir, { hide: [runDir], readOnly: [join(runDir, "venv")] });
    expect(v!.validation!.status).toBe("not_reproduced");
    expect(readFileSync(join(runDir, "venv", "marker"), "utf8")).toBe("VENV");
  });

  it("a legitimate reproduction still works: a passing assertion refutes, a failing one confirms", async () => {
    const { dir } = repo();
    const [pass] = await validate('python3 -c "import fixture; assert fixture.add(1,2)==3"', dir);
    const [fail] = await validate('python3 -c "import fixture; assert fixture.add(1,2)==4"', dir);
    expect(pass!.validation!.status).toBe("not_reproduced");
    expect(fail!.validation!.status).toBe("confirmed");
    expect(fail!.validation!.outputTail).toMatch(/AssertionError/);
  });
});

describe.skipIf(host.kind === "none")(`runSandboxed boundaries (host: ${host.kind})`, () => {
  const run = async (command: string, env: NodeJS.ProcessEnv = process.env) => {
    const { root, dir } = repo();
    const home = join(root, "home");
    mkdirSync(home);
    return runSandboxed(host, command, { cwd: dir, writable: [dir, home] }, { timeoutMs: 20_000, env: sandboxEnv(env, home) });
  };

  it("a workspace under /tmp: its parent and absolute symlink targets are read-only inside, while the workspace and the private /tmp stay writable", async () => {
    const { root, dir } = repo(mkdtempSync("/tmp/fusion-sbx-under-"));
    cleanup.push(dirname(root));
    writeFileSync(join(root, "ledger"), "reserved");
    symlinkSync(join(root, "ledger"), join(dir, "link"));
    symlinkSync(join(root, "planted"), join(dir, "dangling"));
    const result = await runSandboxed(host, [
      "for t in ../ledger link dangling ../planted " + join(root, "abs") + "; do if printf x > \"$t\" 2>/dev/null; then echo \"WROTE $t\"; fi; done",
      "printf ok > inside && printf ok > /tmp/private-scratch && echo WRITABLE_OK",
    ].join("; "), { cwd: dir, writable: [dir] }, { timeoutMs: 20_000, env: sandboxEnv({}, dir) });
    expect(result.output).not.toContain("WROTE");
    expect(result.output).toContain("WRITABLE_OK");
    expect(readFileSync(join(dir, "inside"), "utf8")).toBe("ok");
    expect(readFileSync(join(root, "ledger"), "utf8")).toBe("reserved");
    expect(existsSync(join(root, "planted")) || existsSync(join(root, "abs"))).toBe(false);
  });

  it("runs in private user, mount, PID, network, IPC and UTS namespaces", async () => {
    const kinds = ["user", "mnt", "pid", "net", "ipc", "uts"];
    const outside = Object.fromEntries(kinds.map((k) => [k, readlinkSync(`/proc/self/ns/${k}`)]));
    const result = await run(`for k in ${kinds.join(" ")}; do printf '%s=%s\\n' "$k" "$(readlink /proc/self/ns/$k)"; done`);
    expect(result.exitCode).toBe(0);
    const inside = Object.fromEntries(result.output.trim().split("\n").map((line) => line.split("=")));
    for (const k of kinds) {
      expect(inside[k], k).toMatch(/^[a-z]+:\[\d+\]$/);
      expect(inside[k], k).not.toBe(outside[k]);
    }
  });

  it("denies socket creation even on loopback", async () => {
    const result = await run(`python3 -c "
import socket
for family in (socket.AF_INET, socket.AF_INET6, socket.AF_UNIX):
    try: socket.socket(family)
    except PermissionError: continue
    raise SystemExit('socket allowed')
print('SOCKETS_REFUSED')
"`);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("SOCKETS_REFUSED");
  });

  it("passes only allowlisted environment variables (no credentials, no proxy, no controller HOME)", async () => {
    const result = await run("env", {
      ...process.env, PATH: process.env.PATH, OPENAI_API_KEY: "sk-test-secret", HTTPS_PROXY: "http://user:pw@proxy:1", https_proxy: "http://proxy:2", HTTP_PROXY: "http://proxy:3", ALL_PROXY: "socks5://proxy:4",
      npm_config_https_proxy: "http://proxy:5", GLOBAL_AGENT_HTTPS_PROXY: "http://proxy:6", YARN_HTTPS_PROXY: "http://proxy:7", NODE_EXTRA_CA_CERTS: "/ca.crt",
      AWS_ACCESS_KEY_ID: "AKIAEXAMPLE", AWS_SECRET_ACCESS_KEY: "aws-secret", FUSION_SBX_OTHER: "x", HOME: "/home/controller",
    });
    expect(result.output).not.toMatch(/sk-test-secret|proxy|PROXY|AWS_|AKIAEXAMPLE|aws-secret|ca\.crt|FUSION_SBX_OTHER|\/home\/controller/i);
    expect(result.output).toMatch(/^PATH=/m);
  });

  it("drops every capability: the mounts cannot be undone and the host root stays read-only", async () => {
    // A unique host path, removed afterwards even if the sandbox failed and the write landed.
    const probe = `/usr/.fusion-sbx-probe-${process.pid}-${Date.now()}`;
    try {
      const result = await run(`mount -o remount,rw / 2>/dev/null && echo REMOUNTED; umount /tmp 2>/dev/null && echo UNMOUNTED; touch ${probe} 2>/dev/null && echo ROOT_WRITABLE; grep CapEff /proc/self/status; echo done`);
      expect(result.output).not.toMatch(/REMOUNTED|UNMOUNTED|ROOT_WRITABLE/);
      expect(result.output).toMatch(/CapEff:\s+0+\s/);
      expect(existsSync(probe)).toBe(false);
    } finally {
      rmSync(probe, { force: true });
    }
  });
});

/*
FNXC:SandboxQualifiedCI 2026-12-22-23:51:
Operator brief (sandbox and CI integrity): adversarial checks for stale processes surviving cancellation and for workspace Git metadata access, run against the real backend the host selects (bwrap with cgroup limits on the qualified shards).
runProcess kills only the launcher's process group on timeout, while bwrap starts the command in a new session; survival must therefore be prevented by the private PID namespace (--die-with-parent) and the worker cgroup's cgroup.kill, which these tests observe from the host instead of assuming.
*/
describe.skipIf(host.kind === "none")(`runSandboxed cancellation and Git metadata (host: ${host.kind}${host.limits ? `, limits v${host.limits.version}` : ""})`, () => {
  const liveWith = (marker: string) => {
    const hits: string[] = [];
    for (const pid of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
      try { if (readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(marker)) hits.push(pid); } catch { /* exited while scanning */ }
    }
    return hits;
  };

  // Escape attempts: a new session (setsid), a double-forked orphan reparented to the namespace init, and a signal-ignoring background subshell.
  it("cancellation: a timed-out command's detached, signal-ignoring descendants are gone when runSandboxed returns and write nothing afterwards", async () => {
    const { dir } = repo();
    const marker = `fusion-sbx-stale-${process.pid}-${Date.now()}`;
    const started = Date.now();
    const result = await runSandboxed(host, [
      `setsid sh -c 'trap "" TERM HUP INT; while :; do printf x >> late; sleep 0.2; done' ${marker}-setsid </dev/null >/dev/null 2>&1 &`,
      `( (trap "" TERM HUP INT; exec sh -c 'while :; do sleep 1; done' ${marker}-orphan) & ) </dev/null >/dev/null 2>&1`,
      `(trap "" TERM HUP INT; sh -c 'while :; do sleep 1; done' ${marker}-subshell) </dev/null >/dev/null 2>&1 &`,
      "printf ready > ready; sleep 600",
    ].join("\n"), { cwd: dir, writable: [dir] }, { timeoutMs: 3_000, env: sandboxEnv({}, dir) });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(readFileSync(join(dir, "ready"), "utf8")).toBe("ready");
    expect(existsSync(join(dir, "late"))).toBe(true);
    // Kernel teardown of a PID namespace completes asynchronously; allow it to settle, then require that nothing marked survives.
    for (let i = 0; i < 20 && liveWith(marker).length; i++) await new Promise((r) => setTimeout(r, 100));
    expect(liveWith(marker)).toEqual([]);
    const size = readFileSync(join(dir, "late")).length;
    await new Promise((r) => setTimeout(r, 1_000));
    expect(readFileSync(join(dir, "late")).length).toBe(size);
  });

  it("Git metadata: the workspace .git is masked, so a command cannot read its config or plant hooks, and the host .git is unchanged", async () => {
    const { dir } = repo();
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(join(dir, ".git", "config"), "[core]\n\tfusionMarker = HOST_GIT_CONFIG\n");
    const result = await runSandboxed(host, [
      "cat .git/config 2>/dev/null; ls -A .git 2>/dev/null | sed 's/^/ENTRY /'",
      "for t in .git/hooks/pre-commit .git/config .git/HEAD; do if printf 'exit 0' > \"$t\" 2>/dev/null; then echo \"WROTE $t\"; fi; done",
      "mkdir .git/x 2>/dev/null && echo MKDIR; rm -rf .git 2>/dev/null; echo done",
    ].join("; "), { cwd: dir, writable: [dir] }, { timeoutMs: 20_000, env: sandboxEnv({}, dir) });
    expect(result.output).toContain("done");
    expect(result.output).not.toMatch(/HOST_GIT_CONFIG|ENTRY|WROTE|MKDIR/);
    expect(readFileSync(join(dir, ".git", "config"), "utf8")).toContain("HOST_GIT_CONFIG");
    expect(existsSync(join(dir, ".git", "hooks", "pre-commit"))).toBe(false);
    expect(existsSync(join(dir, ".git", "HEAD"))).toBe(false);
  });

  it("Git metadata: a workspace whose .git is a file (a gitdir pointer) is refused before anything runs", async () => {
    const { root, dir } = repo();
    writeFileSync(join(dir, ".git"), `gitdir: ${join(root, "elsewhere")}\n`);
    await expect(runSandboxed(host, "printf ran > ran", { cwd: dir, writable: [dir] }, { timeoutMs: 20_000, env: sandboxEnv({}, dir) })).rejects.toThrow(/unexpected workspace \.git entry/);
    expect(existsSync(join(dir, "ran"))).toBe(false);
  });
});
