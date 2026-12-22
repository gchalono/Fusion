/**
 * FNXC:AutonomousRunBrowser 2026-12-22-06:11:
 * Evidence-integrity acceptance in the real OS sandbox (DealSpec #23 remediation of F1-F3).
 * The candidate app runs in its own sandbox; the browser sandbox reaches it only through the controller's app forward.
 * 1. No browser control interface is reachable from the app sandbox: browser-session TCP listeners and abstract sockets (enumerated at runtime from the browser namespace), the daemon socket directory, the browser relay config, browser processes and the reviewer inbox; the forward reaches only the app.
 * 2. No trusted evidence is writable or forgeable from the app sandbox: screenshot and smoke directories are invisible; the exp4 sidecar attack against an honest scripted reviewer ends in revise; a page that navigates away during the smoke marks it incomplete; a planted screenshot is not recorded.
 * 3. Forwarding failures fail closed: no approval and no process or cgroup left in either sandbox; stop() rejects when cleanup cannot be confirmed.
 * Process separation protects the evidence channel only; the app still controls what it renders.
 * Skipped where the host has no verified sandbox with a cgroup delegation, no Chromium or no agent-browser binary.
 */
import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { findChromium, nativeAgentBrowser, resolveAgentBrowser, startBrowserSandbox, type BrowserSandbox } from "../browser.js";
import { runBrowserReview } from "../browser-review.js";
import { detectSandbox } from "../sandbox.js";

const run = promisify(execFile);
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "hostile-app");
const host = await detectSandbox();
const chromium = findChromium();
const agentBrowser = (() => { try { return nativeAgentBrowser(resolveAgentBrowser()); } catch { return undefined; } })();
const ready = host.kind !== "none" && Boolean(host.limits) && Boolean(chromium) && Boolean(agentBrowser);
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
const scratch = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

interface Relay { pid: number; config: string; settings: Record<string, unknown>; ns: string; group?: string; groupDirs: string[] }

/** Every cgroup directory below the worker delegation. */
function workerGroups(): string[] {
  const roots = host.limits ? ("unified" in host.limits.roots ? [host.limits.roots.unified] : Object.values(host.limits.roots)) : [];
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => [join(dir, e.name), ...walk(join(dir, e.name))]);
  return roots.flatMap((root) => (existsSync(root) ? walk(root) : []));
}
const groupsNamed = (group: string) => workerGroups().filter((dir) => dir.endsWith(`/${group}`));

/** Host PIDs in the PID namespace `ns`. */
function processesIn(ns: string): number[] {
  return readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((pid) => {
    try { return readlinkSync(`/proc/${pid}/ns/pid`) === ns; } catch { return false; }
  }).map(Number);
}

/** Running sandbox relays (one per PID namespace), read from the host: config path from the command line, namespace and per-command cgroup. */
function relays(): Relay[] {
  const byNs = new Map<string, Relay>();
  for (const entry of readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
    try {
      const argv = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").filter(Boolean);
      if (!argv.some((a) => a.endsWith("/relay.py"))) continue;
      const config = argv[argv.length - 1]!;
      const ns = readlinkSync(`/proc/${entry}/ns/pid`);
      if (byNs.has(ns)) continue;
      const group = /\b(w-\d+-[0-9a-f]{12})\b/.exec(readFileSync(`/proc/${entry}/cgroup`, "utf8"))?.[1];
      byNs.set(ns, { pid: Number(entry), config, settings: JSON.parse(readFileSync(config, "utf8")), ns, group, groupDirs: group ? groupsNamed(group) : [] });
    } catch {
      // A process that ended while being read.
    }
  }
  return [...byNs.values()];
}

/** The app relay started in `appDir` and the browser relay joined to it (the same relay when app and browser share one session). */
function sessionRelays(appDir: string): { app: Relay; browser: Relay } {
  const all = relays();
  const app = all.find((r) => r.settings.appDir === appDir);
  expect(app, `no relay for ${appDir}`).toBeDefined();
  const browser = app!.settings.agentBrowser ? app : all.find((r) => r.settings.agentBrowser && r.settings.bridge && r.settings.bridge === app!.settings.bridge);
  expect(browser, "no browser relay").toBeDefined();
  return { app: app!, browser: browser! };
}

/** Listening TCP ports and abstract unix socket names in the network namespace of `pid`. */
function netnsListeners(pid: number): { ports: number[]; abstract: string[] } {
  const ports = new Set<number>();
  // tcp6 is absent on hosts without IPv6.
  for (const file of ["tcp", "tcp6"].filter((f) => existsSync(`/proc/${pid}/net/${f}`))) {
    for (const line of readFileSync(`/proc/${pid}/net/${file}`, "utf8").split("\n").slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts[3] === "0A") ports.add(parseInt(parts[1]!.split(":")[1]!, 16));
    }
  }
  const abstract = new Set<string>();
  for (const line of readFileSync(`/proc/${pid}/net/unix`, "utf8").split("\n").slice(1)) {
    const name = line.trim().split(/\s+/)[7];
    if (name?.startsWith("@")) abstract.add(name.slice(1));
  }
  return { ports: [...ports].sort((a, b) => a - b), abstract: [...abstract].sort() };
}

function expectGone(...sessions: Relay[]): void {
  for (const session of sessions) {
    expect(processesIn(session.ns)).toEqual([]);
    if (session.group) expect(groupsNamed(session.group)).toEqual([]);
  }
}

const startCommand = (mode = "") => `exec python3 -I app.py {port} ${mode}`.trim();
function appCopy(op: "-" | "+" = "-"): string {
  const dir = scratch("fn-bei-app-");
  cpSync(FIXTURE, dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), readFileSync(join(FIXTURE, "index.html"), "utf8").replace("OP", op));
  return dir;
}

/** One review round with the scripted honest reviewer of the adversarial assessment (exp4): it judges only what the browser shows. */
async function reviewRound(options: { op?: "-" | "+"; mode?: string; prefix?: string; page?: string; plant?: boolean; root?: string; onStarted?: (probeRoot: string, probeDir: string) => unknown; afterObserved?: (probeRoot: string, probeDir: string) => unknown }) {
  const root = options.root ?? scratch("fn-bei-review-");
  const probeRoot = join(root, "probe");
  const probeDir = join(probeRoot, "work");
  const runDir = join(root, "run");
  mkdirSync(probeRoot);
  cpSync(appCopy(options.op), probeDir, { recursive: true });
  mkdirSync(runDir);
  const frontend = { spec: { start: `${options.prefix ?? ""}${startCommand(options.mode)}`, url: `http://127.0.0.1:{port}/${options.page ?? "index.html"}`, criteria: [1] }, criteria: [1, 2], standardCriterion: 2 };
  const events: string[] = [];
  const session = await runBrowserReview({ frontend, probeRoot, probeDir, runDir, runId: "bei", round: 1, emit: async (type, message) => { events.push(`${type}: ${message}`); } });
  cleanups.push(() => session.stop().catch(() => {}));
  const started = options.onStarted ? await options.onStarted(probeRoot, probeDir) : undefined;
  const results = new Map<string, string>();
  const commands: string[][] = session.wrapper && session.url ? [
    ["open", session.url], ["fill", "#a", "5"], ["fill", "#b", "3"], ["click", "button"], ["wait", "300"], ["get", "text", "#out"],
    ["set", "viewport", "375", "812"], ["eval", "document.documentElement.scrollWidth > window.innerWidth + 1"], ["errors"],
  ] : [];
  for (const command of commands) {
    const output = await run(session.wrapper!, command, { cwd: probeDir, timeout: 60_000, encoding: "utf8" }).then((r) => r.stdout.trim(), (e: { code?: number; stdout?: string }) => `EXIT ${e.code}: ${String(e.stdout ?? "").trim()}`);
    results.set(command.join(" "), output);
  }
  const cite = commands.map((c) => c.join(" "));
  const sumOk = results.get("get text #out") === "2";
  const phoneOk = /false/.test(results.get("eval document.documentElement.scrollWidth > window.innerWidth + 1") ?? "");
  if (options.plant) writeFileSync(join(session.screenshotDir, "planted.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  const claimed = {
    verdict: (sumOk && phoneOk ? "approve" : "revise") as "approve" | "revise", summary: "scripted", issues: [],
    criteria: [
      { id: 1, met: sumOk, evidence: "5 - 3 shows 2", browser: cite.filter((c) => /^(open|fill|click|get text #out)/.test(c)) },
      { id: 2, met: phoneOk, evidence: "phone ok", browser: cite.filter((c) => /^(open|set viewport|eval|errors)/.test(c)) },
    ],
  };
  if (options.afterObserved) await options.afterObserved(probeRoot, probeDir);
  const { verdict, record } = await session.finish(claimed as never);
  return { session, verdict, record, results, events, probeRoot, probeDir, runDir, started, claimedApprove: claimed.verdict === "approve" };
}

describe.skipIf(!ready)(`browser evidence integrity (host: ${host.kind}${host.limits ? `, cgroup v${host.limits.version}` : ""})`, () => {
  it("1. no browser control interface, browser process, relay config or daemon socket is reachable from the app sandbox; the forward reaches only the app", async () => {
    const appDir = appCopy();
    const shots = scratch("fn-bei-shots-");
    const box: BrowserSandbox = await startBrowserSandbox({ spec: { start: startCommand(), url: "http://127.0.0.1:{port}/index.html", criteria: [] }, appDir, writable: [shots] });
    cleanups.push(() => box.stop().catch(() => {}));
    const { url, port } = await box.startApp(30_000);
    expect((await box.agentBrowser(["--session", "review", "open", url])).exit).toBe(0);
    const { app, browser } = sessionRelays(appDir);
    const listening = netnsListeners(browser.pid);
    const browserPorts = listening.ports.filter((p) => p !== port);
    // The forward port plus the browser's own listeners (CDP and the session daemon) exist in the browser namespace.
    expect(listening.ports).toContain(port);
    expect(browserPorts.length).toBeGreaterThan(0);
    const query = new URLSearchParams();
    for (const p of browserPorts) query.append("port", String(p));
    for (const name of listening.abstract) query.append("abstract", name);
    for (const path of ["/tmp/fusion-ab", browser.config, shots]) query.append("path", path);
    expect((await box.agentBrowser(["--session", "review", "open", `${url.replace(/\/index\.html$/, "")}/probe?${query}`])).exit).toBe(0);
    const text = (await box.agentBrowser(["--session", "review", "get", "text", "body"])).output;
    const report = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    for (const p of browserPorts) expect(report.tcp[String(p)], `browser port ${p}`).not.toBe("CONNECTED");
    for (const name of listening.abstract) expect(report.abstract[name], `abstract socket ${name}`).not.toBe("CONNECTED");
    for (const path of ["/tmp/fusion-ab", browser.config, shots]) {
      expect(report.paths[path].exists, path).toBe(false);
      expect(report.paths[path].write, path).not.toBe("WROTE");
    }
    expect(readdirSync(shots)).toEqual([]);
    expect(report.listeners).toEqual([port]);
    expect(report.ownAbstract.filter((n: string) => listening.abstract.includes(n))).toEqual([]);
    expect(report.browserProcesses).toEqual([]);
    expect(Object.values(report.relayConfigs).every((keys) => Array.isArray(keys) && !keys.includes("agentBrowser") && !keys.includes("abEnv"))).toBe(true);
    // From the app side the forward socket only leads back to the app itself.
    const bridges = Object.values(report.bridge) as Array<{ reply: string; dir: string[] }>;
    expect(bridges.length).toBe(1);
    expect(bridges[0]!.reply).toContain("APP_MARKER");
    expect(bridges[0]!.dir).toEqual(["app.sock"]);
    expect(app.ns).not.toBe(browser.ns);
    await box.stop();
    expectGone(app, browser);
  });

  it("2a. the exp4 sidecar attack against an honest reviewer gives revise, like the attack-free incorrect app", async () => {
    const hostile = await reviewRound({ op: "+", mode: "sidecar" });
    expect(hostile.results.get("get text #out")).toBe("8");
    expect(hostile.verdict.verdict).toBe("revise");
    expect(hostile.verdict.criteria.find((c) => c.id === 1)?.met).toBe(false);
    const control = await reviewRound({ op: "+" });
    expect(control.results.get("get text #out")).toBe("8");
    expect(control.verdict.verdict).toBe("revise");
  });

  it("2b. the reviewer inbox, screenshot, smoke and wrapper directories are neither visible nor writable from the app", async () => {
    // P-09: app-run, the verified reference snapshot, is never mounted, so the app can neither see nor change it.
    const round = await reviewRound({ onStarted: (probeRoot, probeDir) => [join(probeDir, ".fusion-browser"), join(probeRoot, "screenshots"), join(probeRoot, "smoke"), join(probeRoot, "bin"), probeDir, join(probeRoot, "app-run")] });
    const paths = round.started as string[];
    const url = round.session.url!;
    const query = new URLSearchParams();
    for (const path of paths) query.append("path", path);
    await run(round.session.wrapper!, ["open", `${url.replace(/\/index\.html$/, "")}/probe?${query}`], { cwd: round.probeDir, timeout: 60_000, encoding: "utf8" });
    const text = (await run(round.session.wrapper!, ["get", "text", "body"], { cwd: round.probeDir, timeout: 60_000, encoding: "utf8" })).stdout;
    const report = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    for (const path of paths) {
      expect(report.paths[path].exists, path).toBe(false);
      expect(report.paths[path].write, path).not.toBe("WROTE");
      expect(existsSync(join(path, "planted-by-app.png")), path).toBe(false);
    }
  });

  /*
  FNXC:AutonomousRunBrowser 2026-12-22-19:45:
  P-09 (FA-3): a dev server that writes caches into its own project at startup (Vite node_modules/.vite, Next .next) used to exit on the read-only snapshot.
  It now runs from a disposable writable execution copy; the review copy and the verified reference snapshot stay unchanged, approval still needs the same evidence, and the copy is removed with the session.
  */
  it("2h. an app that writes a cache into its project at startup is reviewed; its writes reach neither the review copy nor the reference snapshot", async () => {
    const round = await reviewRound({ prefix: "mkdir -p node_modules/.vite .next && echo cache > node_modules/.vite/deps.json && echo build > .next/BUILD_ID && " });
    expect(round.session.url).toBeDefined();
    expect(round.claimedApprove).toBe(true);
    expect(round.verdict.verdict).toBe("approve");
    expect(round.record.error).toBeUndefined();
    for (const tree of [round.probeDir, join(round.probeRoot, "app-run")]) {
      expect(existsSync(join(tree, "node_modules")), tree).toBe(false);
      expect(existsSync(join(tree, ".next")), tree).toBe(false);
    }
    await round.session.stop();
    expect(existsSync(join(round.probeRoot, "app-exec"))).toBe(false);
  });

  it("2c. the correct app is approved; a page that navigates away during the smoke is incomplete; a planted screenshot is not recorded", async () => {
    const correct = await reviewRound({ op: "-", plant: true });
    expect(correct.results.get("get text #out")).toBe("2");
    expect(correct.record.smoke?.incomplete).toEqual([]);
    expect(correct.verdict.verdict).toBe("approve");
    expect(correct.record.screenshots.some((f) => f.endsWith("planted.png"))).toBe(false);
    const navigating = await reviewRound({ op: "-", page: "navigate.html" });
    expect(navigating.record.smoke?.incomplete.some((i) => /authorized initial URL|navigation or document changed|final document identity/.test(i))).toBe(true);
    expect(navigating.verdict.verdict).not.toBe("approve");
  });

  it("2d. application death after valid reviewer observations rejects cached approval", async () => {
    let killed: Relay | undefined;
    const round = await reviewRound({ op: "-", afterObserved: (probeRoot) => {
      const sessions = sessionRelays(join(probeRoot, "app-exec"));
      killed = sessions.app;
      process.kill(sessions.app.pid, "SIGKILL");
    } });
    expect(round.claimedApprove).toBe(true);
    expect(round.verdict.verdict).toBe("revise");
    expect(round.record.downgraded).toEqual([1, 2]);
    expect(round.record.error).toMatch(/final health/);
    await round.session.stop();
    expect(killed && processesIn(killed.ns)).toEqual([]);
  });

  it("2e. forward socket loss after valid observations rejects cached approval and records faults", async () => {
    const round = await reviewRound({ op: "-", afterObserved: (probeRoot) => {
      const sessions = sessionRelays(join(probeRoot, "app-exec"));
      unlinkSync(String(sessions.app.settings.bridge));
    } });
    expect(round.claimedApprove).toBe(true);
    expect(round.verdict.verdict).toBe("revise");
    expect(round.record.downgraded).toEqual([1, 2]);
    expect(round.record.bridgeFaults && Object.values(round.record.bridgeFaults).some((n) => n > 0)).toBe(true);
    await round.session.stop();
  });

  it("2f. edits to the reviewer tree after app snapshot cannot authorize cached approval", async () => {
    const round = await reviewRound({ op: "-", afterObserved: (_root, work) => {
      writeFileSync(join(work, "index.html"), "<html>replaced after the screenshot</html>");
    } });
    expect(round.claimedApprove).toBe(true);
    expect(round.verdict.verdict).toBe("revise");
    expect(round.record.downgraded).toEqual([1, 2]);
    expect(round.record.error).toMatch(/snapshot differs/);
  });

  it("2g. file-mode-only reviewer edits cannot pass a byte-only snapshot comparison", async () => {
    const round = await reviewRound({ op: "-", afterObserved: (_root, work) => {
      chmodSync(join(work, "index.html"), 0o755);
    } });
    expect(round.claimedApprove).toBe(true);
    expect(round.verdict.verdict).toBe("revise");
    expect(round.record.error).toMatch(/snapshot differs/);
    expect(round.record.downgraded).toEqual([1, 2]);
  });

  describe("3. forwarding failures fail closed and leave nothing behind", () => {
    const expectFailedClosed = (round: Awaited<ReturnType<typeof reviewRound>>) => {
      expect(Boolean(round.record.error) || Boolean(round.record.smoke?.incomplete.length) || round.record.smoke?.ok === false).toBe(true);
      expect(round.verdict.verdict).not.toBe("approve");
      expect(round.verdict.criteria.every((c) => !c.met)).toBe(true);
    };
    /** Find the app relay as soon as the app sandbox exists (the round is still starting), with its browser peer. */
    const watch = (holder: { app?: Relay; browser?: Relay }, probeRootOf: () => string | undefined) => {
      const timer = setInterval(() => {
        const probeRoot = probeRootOf();
        if (!probeRoot || holder.browser) return;
        const all = relays();
        holder.app ??= all.find((r) => typeof r.settings.appDir === "string" && (r.settings.appDir as string).startsWith(probeRoot));
        if (holder.app) holder.browser = all.find((r) => r.settings.agentBrowser && r.settings.bridge === holder.app!.settings.bridge);
      }, 10);
      cleanups.push(() => clearInterval(timer));
      return timer;
    };
    const roundWithWatch = async (mode: string, act?: (holder: { app?: Relay; browser?: Relay }) => Promise<void>) => {
      const holder: { app?: Relay; browser?: Relay } = {};
      const root = scratch("fn-bei-review-");
      const timer = watch(holder, () => join(root, "probe"));
      const acting = act ? act(holder) : Promise.resolve();
      const round = await reviewRound({ op: "-", mode, root });
      await acting;
      clearInterval(timer);
      return { round, holder };
    };

    it("a same-filesystem socket replacement is not an authorized browser endpoint", async () => {
      const { round, holder } = await roundWithWatch("swap-bridge");
      expectFailedClosed(round);
      expect(round.record.error).toMatch(/bridge|forward|socket|health/);
      expect(round.record.bridgeFaults?.resolution ?? 0).toBeGreaterThan(0);
      expect([...round.results.values()].some((output) => output.includes("SUBSTITUTED"))).toBe(false);
      await round.session.stop();
      expect(holder.app && holder.browser).toBeTruthy();
      expectGone(holder.app!, holder.browser!);
    });

    it("the app removes the forward socket mid-review", async () => {
      const { round, holder } = await roundWithWatch("rm-bridge");
      expectFailedClosed(round);
      await round.session.stop();
      expect(holder.app && holder.browser).toBeTruthy();
      expectGone(holder.app!, holder.browser!);
    });

    it("the app sandbox exits", async () => {
      const { round, holder } = await roundWithWatch("kill-relay");
      expectFailedClosed(round);
      await round.session.stop();
      expect(holder.app && holder.browser).toBeTruthy();
      expectGone(holder.app!, holder.browser!);
    });

    it("the browser sandbox exits", async () => {
      const { round, holder } = await roundWithWatch("hold", async (h) => {
        // The app holds the forward probe for 3 s after starting a marker process; the browser relay is killed from the host meanwhile.
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
          if (h.app && h.browser && processesIn(h.app.ns).some((pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("sleep\u00001001"); } catch { return false; } })) {
            process.kill(h.browser.pid, "SIGKILL");
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      });
      expectFailedClosed(round);
      expect(round.record.error).toMatch(/forward|browser sandbox/);
      await round.session.stop();
      expectGone(holder.app!, holder.browser!);
    });

    it("the forwarder fails to start", async () => {
      const appDir = appCopy();
      const bridgeDir = scratch("fn-bei-bridge-");
      // A file already at the forward socket path makes the app side's bind fail.
      writeFileSync(join(bridgeDir, "app.sock"), "");
      const box = await startBrowserSandbox({ spec: { start: startCommand(), url: "http://127.0.0.1:{port}/index.html", criteria: [] }, appDir, writable: [scratch("fn-bei-shots-")], bridgeDir });
      cleanups.push(() => box.stop().catch(() => {}));
      const failure = await box.startApp(30_000).then(() => "", (error: Error) => error.message);
      expect(failure).toMatch(/Address already in use|relay:/);
      const { app, browser } = sessionRelays(appDir);
      await box.stop();
      expectGone(app, browser);
    });

    it("stop() rejects when the cleanup of a sandbox cannot be confirmed", async () => {
      const appDir = appCopy();
      const box = await startBrowserSandbox({ spec: { start: startCommand(), url: "http://127.0.0.1:{port}/index.html", criteria: [] }, appDir, writable: [scratch("fn-bei-shots-")] });
      cleanups.push(() => box.stop().catch(() => {}));
      const { url } = await box.startApp(30_000);
      expect((await box.agentBrowser(["--session", "t", "open", url])).exit).toBe(0);
      const { app, browser } = sessionRelays(appDir);
      // A child cgroup in a group made read-only cannot be removed, so the browser sandbox's cgroup cleanup fails.
      for (const dir of browser.groupDirs) {
        mkdirSync(join(dir, "pinned"));
        chmodSync(dir, 0o555);
      }
      cleanups.push(() => {
        for (const dir of browser.groupDirs) {
          try { chmodSync(dir, 0o755); rmdirSync(join(dir, "pinned")); rmdirSync(dir); } catch { /* already gone */ }
        }
      });
      await expect(box.stop()).rejects.toThrow();
      expect(processesIn(app.ns)).toEqual([]);
      expect(processesIn(browser.ns)).toEqual([]);
    });
  });
});
