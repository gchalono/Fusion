// FNXC:AutonomousRunSandbox 2026-12-22-01:42: run only on an idle dedicated v2 delegation.
// Real kernel counters and real isolated commands. Absence is a distinct, nonzero exit.
import { src } from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const { findDelegation, admitRun, bindRunGroup, retireRunGroup, withRunScope } =
  await import(new URL("worker-limits.ts", src));
const { commandSandbox, runSandboxed } = await import(new URL("sandbox.ts", src));
const d = await findDelegation();
if (d?.version !== 2) {
  console.error("BLOCKED requires a delegated unified fusion-workers hierarchy with memory, cpu and pids");
  process.exit(77);
}
const host = d.roots.unified;
const groups = dir => readdirSync(dir).filter(n => n.startsWith("r-"));
const holder = process.argv[2] === "holder";
if (!holder) assert.deepEqual(groups(host), [], "requires idle dedicated delegation");
const cap = await commandSandbox();
assert.notEqual(cap.kind, "none", cap.reason);
assert.deepEqual(cap.limits, d);
const perWorker = { memoryBytes: 96 * 2**20, pids: 32, cpuQuotaUs: 100000, cpuPeriodUs: 100000 };
const limits = { ...perWorker, memoryBytes: 104 * 2**20, pids: 28, cpuQuotaUs: 200000 };
const run = async (cwd, code) => runSandboxed(cap, "/usr/bin/python3 -I -S -c '" + code + "'",
  { cwd, writable: [cwd] }, { timeoutMs: 15000, maxOutputChars: 2000 }, perWorker);
const admit = () => admitRun(d, { maxRuns: 1, waitMs: 0, limits });
async function scoped(test) {
  const group = await admit();
  try {
    await withRunScope(async () => {
      bindRunGroup(group);
      try { await test(group.dirs[0]); }
      finally { await retireRunGroup(group); }
    });
  } finally {
    assert(!existsSync(group.dirs[0]), "run group remained after retirement");
  }
}

if (holder) {
  await scoped(async dir => {
    process.send(dir);
    await run(process.argv[3], 'import time; open("live","w").close(); time.sleep(12)');
    throw Error("holder not interrupted");
  });
} else {
  console.log("PASS real delegated startup including memory, fork limits and aggregate CPU throttling");
  const root = mkdtempSync(join(tmpdir(), "fusion-kernel-"));
  try {
    const pressure = async (name, counter, program) => {
      const code = program.replace("READY", "pass");
      await scoped(async dir => {
        const count = () => {
          const entry = readFileSync(join(dir, name), "utf8").split("\n").find(s => s.startsWith(counter + " "));
          assert.match(entry ?? "", /^[a-z_]+ \d+$/);
          return BigInt(entry.split(" ")[1]);
        };
        const before = count();
        const control = await run(root, code);
        assert.equal(control.exitCode, 0, control.output);
        assert.equal(control.output.trim(), "held");
        assert.equal(count(), before, "control hit the limit");
        // Let one worker finish allocating before the second starts. Simultaneous
        // fork loops can both fail part-way, obscuring which ceiling fired.
        const first = program.replace("READY", 'open("holding","w").close()');
        const pair = await Promise.allSettled([run(root, first), (async () => {
          for (let i=0; i<100 && !existsSync(join(root, "holding")); i++) await delay(20);
          assert(existsSync(join(root, "holding")), "first worker could not allocate");
          return run(root, code);
        })()]);
        rmSync(join(root, "holding"), { force: true });
        const workers = pair.map(r => {
          if (r.status === "rejected") throw r.reason;
          assert.equal(r.value.timedOut, false);
          return r.value;
        });
        assert(count() > before, "missing parent " + name + " event " + counter);
        assert(workers.some(w => w.exitCode === 0 && w.output.trim() === "held"));
        assert(workers.some(w => w.exitCode !== 0));
        console.log("PASS", name, counter, before, count(), workers.map(w => w.exitCode));
      });
    };
    await pressure("memory.events.local", "oom",
      'import time; b=bytearray(60*1024*1024); READY; time.sleep(2); print("held")');
    await pressure("pids.events", "max", [
      "import os,time",
      "for i in range(16):",
      "    if os.fork()==0: time.sleep(2); os._exit(0)",
      "READY",
      "for i in range(16): os.wait()",
      'print("held")'
    ].join("\n"));
    const child = fork(process.argv[1], ["holder", root], {
      env: { TMPDIR: root, PATH: "/usr/bin:/bin" }, timeout: 60000, killSignal: "SIGKILL",
    });
    const exit = once(child, "exit");
    let dir;
    try {
      const message = await Promise.race([once(child, "message"), exit.then(() => null)]);
      assert(message, "holder exited before admission");
      [dir] = message;
      for (let i=0; i<200 && !existsSync(join(root, "live")); i++) await delay(25);
      assert(existsSync(join(root, "live")));
      assert.match(readFileSync(join(dir, "cgroup.events"), "utf8"), /^populated 1$/m);
      await assert.rejects(admit(), /already hold worker capacity/);
    } finally {
      child.kill("SIGKILL");
      await exit;
    }
    await scoped(async current => {
      assert(!existsSync(dir), "dead controller's populated subtree survived");
      assert.notEqual(dir, current);
      assert.equal(groups(host).length, 1);
    });
    assert.deepEqual(groups(host), []);
    console.log("PASS independent admission denial, controller SIGKILL, descendant reclamation and slot reuse");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
