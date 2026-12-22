/**
 * FNXC:AutonomousRunBrowserReview 2026-12-21-02:33:
 * Fast coverage for browser-enabled review: frontend declaration validation, criterion setup per mode (baseline off, static, probe),
 * the evidence rule (cited commands must appear in the browser log with exit 0, and the app must have been opened), and controller downgrades.
 *
 * FNXC:AutonomousRunBrowserReview 2026-12-21-02:39:
 * Review fixes covered without a browser: navigation-only citations rejected, phone viewport required for the standard criterion,
 * pure enforcement (start failure, smoke problems, incomplete checks, console errors, approve -> revise), the controller broker
 * (only it writes the log; refused session/allowlist flags; screenshot paths confined), smoke failing closed, URL must carry {port}.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { OFFLINE_DISABLED_FEATURES, brokerRun, browserSmoke, checkBrowserEvidence, findChromium, parseFrontendSpec, refusedBrowserCommand, resolveAgentBrowser, startBrowserBroker, writeBrowserWrapper, writeChromiumLauncher, type BrowserLogEntry, type BrowserSmoke } from "../browser.js";
import { browserToolingProblem, enforceBrowserEvidence, mergeEvidenceRetry, setupFrontend, type FrontendState } from "../browser-review.js";
import { runProcess } from "../process.js";
import { FRONTEND_CRITERION, parsePlan, parseReview, type ReviewVerdict } from "../prompts.js";

const entry = (args: string[], exit: number | null = 0): BrowserLogEntry => ({ at: "t", args, exit, output: "" });
const URL_ = "http://127.0.0.1:4555/index.html";

describe("frontend declaration", () => {
  it("accepts a local start command and URL and keeps only valid criterion ids", () => {
    expect(parseFrontendSpec({ start: " npm run dev -- --port {port} ", url: "http://localhost:{port}/app", criteria: [1, 2, 2, 9, 0, "x"] }, 3))
      .toEqual({ start: "npm run dev -- --port {port}", url: "http://localhost:{port}/app", criteria: [1, 2] });
  });

  it("rejects remote URLs, missing start commands and non-objects", () => {
    expect(parseFrontendSpec({ start: "x", url: "https://example.com/" }, 3)).toBeUndefined();
    expect(parseFrontendSpec({ start: "x", url: "http://127.0.0.1.evil.com:{port}/" }, 3)).toBeUndefined();
    expect(parseFrontendSpec({ url: "http://127.0.0.1:{port}/" }, 3)).toBeUndefined();
    expect(parseFrontendSpec(["x"], 3)).toBeUndefined();
    expect(parseFrontendSpec(null, 3)).toBeUndefined();
    // Without {port} the app would start on $PORT while the controller polls port 80.
    expect(parseFrontendSpec({ start: "x", url: "http://localhost/" }, 3)).toBeUndefined();
    expect(parseFrontendSpec({ start: "x", url: "http://127.0.0.1/x" }, 3)).toBeUndefined();
  });

  it("adds the frontend criterion only when a browser review will actually run", () => {
    const plan = () => parsePlan("```json\n" + JSON.stringify({ title: "t", acceptanceCriteria: ["form works"], frontend: { start: "serve {port}", url: "http://127.0.0.1:{port}/", criteria: [1] } }) + "\n```", "task");
    const probe = plan();
    const active = setupFrontend(probe, {});
    expect(probe.acceptanceCriteria.at(-1)).toBe(FRONTEND_CRITERION);
    expect(active).toMatchObject({ criteria: [1, probe.acceptanceCriteria.length], standardCriterion: probe.acceptanceCriteria.length });
    for (const [options, reason] of [[{ browserReview: false }, "--no-browser-review"], [{ reviewMode: "static" as const }, "static review"], [{ skipReview: true }, "review is disabled"]] as const) {
      const p = plan();
      const state = setupFrontend(p, options);
      expect(state?.disabledReason).toContain(reason);
      expect(p.acceptanceCriteria).not.toContain(FRONTEND_CRITERION);
    }
    const invalid = parsePlan("```json\n" + JSON.stringify({ title: "t", frontend: { start: "x", url: "https://example.com" } }) + "\n```", "task");
    expect(setupFrontend(invalid, {})?.disabledReason).toMatch(/invalid/);
    expect(setupFrontend(parsePlan("```json\n{\"title\":\"t\",\"frontend\":null}\n```", "task"), {})).toBeUndefined();
    const noTools = plan();
    expect(setupFrontend(noTools, { toolingProblem: () => "no Chromium found" })?.disabledReason).toBe("no Chromium found");
    expect(noTools.acceptanceCriteria).not.toContain(FRONTEND_CRITERION);
  });

  it("reports missing browser tooling", () => {
    expect(browserToolingProblem({ command: process.execPath, args: ["/nonexistent/agent-browser.js"] }, { PATH: "" })).toMatch(/agent-browser is not available/);
    expect(browserToolingProblem({ command: "no-such-agent-browser", args: [] }, { PATH: "/nonexistent" })).toMatch(/agent-browser is not available/);
    expect(browserToolingProblem({ command: process.execPath, args: [] }, { PATH: "" }, () => undefined)).toMatch(/no Chromium/);
  });
});

describe("browser evidence rule", () => {
  const criteria = (browser?: string[]) => [{ id: 1, met: true, evidence: "", ...(browser ? { browser } : {}) }, { id: 2, met: true, evidence: "" }];
  const log = [entry(["open", URL_]), entry(["fill", "@e2", "5"]), entry(["click", "@e3"]), entry(["get", "text", "#out"]), entry(["screenshot", "shots/a.png"], 1)];

  it("accepts a cited interaction followed by a cited observation, after the app was opened", () => {
    expect(checkBrowserEvidence([1], criteria(["fill @e2 \"5\"", "/x/bin/agent-browser click @e3", "get text #out"]), log, URL_)).toEqual({ downgraded: [], issues: [] });
  });

  it("rejects missing citations, commands that never ran or failed, and prefix-only citations", () => {
    expect(checkBrowserEvidence([1], criteria(), log, URL_).downgraded).toEqual([1]);
    expect(checkBrowserEvidence([1], criteria(["click @e9", "get text #zz"]), log, URL_).issues[0]).toMatch(/none of the cited browser commands appear/);
    expect(checkBrowserEvidence([1], criteria(["click @e3", "screenshot shots/a.png"]), log, URL_).downgraded).toEqual([1]);
    expect(checkBrowserEvidence([1], criteria(["fill", "get"]), log, URL_).downgraded).toEqual([1]);
  });

  it("requires the reviewer to have opened the app itself and ignores unmet or non-frontend criteria", () => {
    const noOpen = log.filter((e) => e.args[0] !== "open");
    expect(checkBrowserEvidence([1], criteria(["click @e3", "get text #out"]), noOpen, URL_).issues[0]).toMatch(/never opened the app/);
    expect(checkBrowserEvidence([1], criteria(["click @e3", "get text #out"]), [entry(["open", "http://127.0.0.1:9999/"]), ...noOpen], URL_).downgraded).toEqual([1]);
    expect(checkBrowserEvidence([1], [{ id: 1, met: false }], [], URL_).downgraded).toEqual([]);
    expect(checkBrowserEvidence([2], criteria(["click @e3"]), log, URL_).downgraded).toEqual([2]);
  });

  it("rejects navigation-only or observation-only citations (one cited open URL plus errors is not evidence)", () => {
    const withErrors = [...log, entry(["errors"]), entry(["set", "viewport", "375", "812"])];
    expect(checkBrowserEvidence([1], criteria([`open ${URL_}`]), withErrors, URL_).issues[0]).toMatch(/no cited interaction/);
    expect(checkBrowserEvidence([1], criteria([`open ${URL_}`, "errors", "get text #out"]), withErrors, URL_).downgraded).toEqual([1]);
  });

  it("uses log order: an observation before the interaction, or commands before the app was opened, do not count", () => {
    const early = [entry(["snapshot", "-i"]), entry(["click", "@e3"]), entry(["open", URL_]), entry(["get", "text", "#out"])];
    expect(checkBrowserEvidence([1], criteria(["snapshot -i", "click @e3", "get text #out"]), early, URL_).downgraded).toEqual([1]);
    const reversed = [entry(["open", URL_]), entry(["get", "text", "#out"]), entry(["click", "@e3"])];
    expect(checkBrowserEvidence([1], criteria(["get text #out", "click @e3"]), reversed, URL_).downgraded).toEqual([1]);
  });

  it("requires a cited phone-width viewport followed by an observation for the standard frontend criterion", () => {
    const phoneLog = [entry(["open", URL_]), entry(["snapshot"]), entry(["set", "viewport", "1280", "800"]), entry(["screenshot", "d.png"]), entry(["set", "viewport", "375", "812"]), entry(["screenshot", "p.png"])];
    expect(checkBrowserEvidence([1], criteria(["set viewport 375 812"]), phoneLog, URL_, 1).issues[0]).toMatch(/phone-width viewport/);
    expect(checkBrowserEvidence([1], criteria(["set viewport 1280 800", "screenshot d.png"]), phoneLog, URL_, 1).downgraded).toEqual([1]);
    expect(checkBrowserEvidence([1], criteria(["snapshot", "set viewport 375 812"]), phoneLog, URL_, 1).downgraded).toEqual([1]);
    expect(checkBrowserEvidence([1], criteria(["set viewport 375 812", "screenshot p.png"]), phoneLog, URL_, 1).downgraded).toEqual([]);
  });

  it("parses the reviewer's browser citations per criterion", () => {
    const review = parseReview("```json\n" + JSON.stringify({ verdict: "approve", criteria: [{ id: 1, met: true, evidence: "e", browser: ["open x", " snapshot -i "] }] }) + "\n```", ["c1"]);
    expect(review.criteria[0]).toEqual({ id: 1, met: true, evidence: "e", browser: ["open x", "snapshot -i"] });
  });
});

describe("browser discovery", () => {
  it("prefers an explicit executable, then Playwright cache layouts", () => {
    const root = mkdtempSync(join(tmpdir(), "fn-chromium-"));
    const exe = join(root, "chromium-1300", "chrome-linux64", "chrome");
    mkdirSync(join(root, "chromium-1300", "chrome-linux64"), { recursive: true });
    writeFileSync(exe, "");
    expect(findChromium({ AGENT_BROWSER_EXECUTABLE_PATH: exe })).toBe(exe);
    expect(findChromium({ PLAYWRIGHT_BROWSERS_PATH: root, HOME: root })).toBe(exe);
    const launcherRoot = mkdtempSync(join(tmpdir(), "fn-chromium-"));
    symlinkSync(exe, join(launcherRoot, "chromium"));
    expect(findChromium({ PLAYWRIGHT_BROWSERS_PATH: launcherRoot })).toBe(join(launcherRoot, "chromium"));
  });

  it("resolves agent-browser from $FUSION_AGENT_BROWSER", () => {
    expect(resolveAgentBrowser({ FUSION_AGENT_BROWSER: "/opt/ab/bin/agent-browser.js" })).toEqual({ command: process.execPath, args: ["/opt/ab/bin/agent-browser.js"] });
    expect(resolveAgentBrowser({ FUSION_AGENT_BROWSER: "/usr/local/bin/agent-browser" })).toEqual({ command: "/usr/local/bin/agent-browser", args: [] });
  });
});

describe("offline Chromium launcher", () => {
  const launcherDirs: string[] = [];
  afterAll(() => launcherDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  // A fake Chromium (in a directory whose name needs shell quoting) that prints each argument it receives on its own line.
  const launcher = async () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-chromium-"));
    launcherDirs.push(dir);
    const realDir = join(dir, "it's real");
    mkdirSync(realDir);
    const real = join(realDir, "chrome");
    writeFileSync(real, "#!/bin/sh\nfor a do printf '%s\\n' \"$a\"; done\n", { mode: 0o755 });
    return writeChromiumLauncher(dir, real);
  };
  const argv = async (path: string, args: string[]) => (await runProcess(path, args, { cwd: tmpdir(), timeoutMs: 10_000 })).output.trim().split("\n");

  it.skipIf(process.platform === "win32")("merges every --disable-features into one switch with the offline features and keeps the other arguments in order", async () => {
    const path = await launcher();
    const out = await argv(path, ["--headless=new", "--disable-features=Translate", "--proxy-server=http://127.0.0.1:1", "--disable-features=Foo,Bar", "about:blank"]);
    const disabled = out.filter((a) => a.startsWith("--disable-features"));
    expect(disabled).toHaveLength(1);
    expect(disabled[0]!.slice("--disable-features=".length).split(",").sort()).toEqual(["Bar", "Foo", "Translate", ...OFFLINE_DISABLED_FEATURES].sort());
    expect(out).toContain("--component-updater=url-source=https://127.0.0.1:9/");
    expect(out).toContain("--gcm-mcs-endpoint=https://127.0.0.1:9");
    expect(out.filter((a) => !a.startsWith("--disable-features") && !a.startsWith("--component-updater") && !a.startsWith("--gcm-mcs-endpoint"))).toEqual(["--headless=new", "--proxy-server=http://127.0.0.1:1", "about:blank"]);
  });

  it.skipIf(process.platform === "win32")("disables the offline features even when the caller disables none", async () => {
    const out = await argv(await launcher(), ["about:blank"]);
    expect(out.filter((a) => a.startsWith("--disable-features"))).toEqual([`--disable-features=${OFFLINE_DISABLED_FEATURES.join(",")}`]);
    expect(out.at(-1)).toBe("about:blank");
  });
});

describe("browser evidence enforcement", () => {
  const frontend: FrontendState = { criteria: [1, 3], standardCriterion: 3 };
  const smoke = (over: Partial<BrowserSmoke> = {}): BrowserSmoke => ({ url: URL_, ok: true, consoleErrors: [], pageErrors: [], incomplete: [], mobileOverflow: false, screenshots: [], ...over });
  const approve = () => parseReview("```json\n" + JSON.stringify({ verdict: "approve", criteria: [
    { id: 1, met: true, evidence: "", browser: ["click @e3", "screenshot s.png"] }, { id: 2, met: true, evidence: "" }, { id: 3, met: true, evidence: "", browser: ["set viewport 375 812", "screenshot s.png"] },
  ] }) + "\n```", ["a", "b", "c"]);
  const goodLog = [entry(["open", URL_]), entry(["click", "@e3"]), entry(["set", "viewport", "375", "812"]), entry(["screenshot", "s.png"])];

  it("keeps a verified approval", () => {
    const result = enforceBrowserEvidence(approve(), frontend, { url: URL_, smoke: smoke(), log: goodLog });
    expect(result.downgraded).toEqual([]);
    expect(result.verdict.verdict).toBe("approve");
  });

  it("turns every frontend criterion unmet when the app could not be exercised, and approval into revision", () => {
    const result = enforceBrowserEvidence(approve(), frontend, { error: "the app did not answer", log: goodLog });
    expect(result.downgraded).toEqual([1, 3]);
    expect(result.verdict.verdict).toBe("revise");
    expect(result.verdict.criteria.find((c) => c.id === 2)?.met).toBe(true);
  });

  it("enforces smoke findings on the standard criterion: page errors, console errors, overflow, incomplete checks", () => {
    for (const over of [{ pageErrors: ["boom"] }, { consoleErrors: ["TypeError"] }, { mobileOverflow: true }, { incomplete: ["375px overflow check"] }]) {
      const result = enforceBrowserEvidence(approve(), frontend, { url: URL_, smoke: smoke(over), log: goodLog });
      expect(result.downgraded).toEqual([3]);
      expect(result.verdict.verdict).toBe("revise");
    }
  });
});

describe("browser broker", () => {
  // A fake agent-browser: records argv, cwd and pinned env; fails "fail"; writes the screenshot path it is given; sleeps on "wait".
  const fake = () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-ab-"));
    const sock = join(dir, "sock");
    const shots = join(dir, "work", "screenshots");
    mkdirSync(sock);
    mkdirSync(shots, { recursive: true });
    const script = join(dir, "fake-ab.cjs");
    writeFileSync(script, `const fs = require("fs"); const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "calls.jsonl"))}, JSON.stringify({ a, cwd: process.cwd(), allowed: process.env.AGENT_BROWSER_ALLOWED_DOMAINS, sock: process.env.AGENT_BROWSER_SOCKET_DIR, config: process.env.AGENT_BROWSER_CONFIG, proxy: process.env.HTTPS_PROXY, key: process.env.FN_AB_TEST_API_KEY, home: process.env.HOME }) + "\\n");
if (a.includes("fail")) process.exit(3);
if (a[2] === "wait") { setTimeout(() => console.log("waited"), 1500); return; }
if (a[2] === "screenshot") fs.writeFileSync(a[a.length - 1], "png");
if (a.includes("--json")) console.log(process.env.FAKE_JSON || "not json");
console.log("ok " + a.join(" "));`);
    const calls = () => (existsSync(join(dir, "calls.jsonl")) ? readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { a: string[]; cwd: string; allowed: string; sock: string; config: string; proxy?: string; key?: string; home?: string }) : []);
    return { dir, shots, config: { command: process.execPath, args: [script], session: "review", socketDir: sock, writableRoots: [shots], recordPath: join(dir, "record.jsonl") }, calls };
  };

  it("executes and records each command itself from a controller-owned directory with a pinned empty config", async () => {
    const { dir, config, calls } = fake();
    // A planted project config in the caller's directory must not be read.
    writeFileSync(join(dir, "work", "agent-browser.json"), JSON.stringify({ cdp: "9222", provider: "browserbase" }));
    const log: BrowserLogEntry[] = [];
    expect((await brokerRun(config, log, ["click", "@e1"], join(dir, "work"))).exit).toBe(0);
    expect((await brokerRun(config, log, ["click", "fail"], dir)).exit).toBe(3);
    const call = calls()[0]!;
    expect(call).toMatchObject({ a: ["--session", "review", "click", "@e1"], cwd: realpathSync(config.socketDir), allowed: "localhost,127.0.0.1", sock: config.socketDir });
    expect(JSON.parse(readFileSync(call.config, "utf8"))).toEqual({});
    expect(log.map((e) => [e.args, e.exit])).toEqual([[["click", "@e1"], 0], [["click", "fail"], 3]]);
  });

  // FNXC:AutonomousRunIsolation 2026-12-21-12:26: independent review (R4): agent-browser (and the Chromium it starts) runs with the run's restricted child environment underneath its own pinned settings.
  it("runs agent-browser with the restricted child environment, keeping its own pinned settings on top", async () => {
    const { dir, config, calls } = fake();
    process.env.FN_AB_TEST_API_KEY = "sk-test-do-not-record";
    try {
      const env = { HTTPS_PROXY: "http://127.0.0.1:9", FN_AB_TEST_API_KEY: "", HOME: join(dir, "child-home"), AGENT_BROWSER_ALLOWED_DOMAINS: "*" };
      expect((await brokerRun({ ...config, env }, [], ["click", "@e1"], dir)).exit).toBe(0);
    } finally {
      delete process.env.FN_AB_TEST_API_KEY;
    }
    expect(calls()[0]).toMatchObject({ proxy: "http://127.0.0.1:9", key: "", home: join(dir, "child-home"), allowed: "localhost,127.0.0.1" });
  });

  it("allows only documented commands and flags", () => {
    for (const args of [["connect", "9222"], ["install"], ["chat", "hi"], ["stream", "enable"], ["state", "clear", "--all"], ["pdf", "/tmp/x.pdf"], ["set", "headers", "{}"],
      ["open", "x", "--session", "y"], ["open", "x", "-p", "browserbase"], ["open", "x", "--allowed-domains=*"], ["screenshot", "--screenshot-dir", "/tmp", "a.png"], ["wait", "--download", "/tmp/x"], ["eval", "--stdin"]]) {
      expect(refusedBrowserCommand(args)).toBeDefined();
    }
    for (const args of [["open", "http://127.0.0.1:1/"], ["snapshot", "-i", "--json"], ["set", "viewport", "375", "812"], ["scroll", "down", "-100"], ["wait", "--load", "networkidle"], ["find", "role", "button", "--name", "Go"], ["screenshot", "--full", "a.png"]]) {
      expect(refusedBrowserCommand(args)).toBeUndefined();
    }
  });

  it("confines screenshots to the screenshots directory: no other paths, no symlink escapes, no non-image paths", async () => {
    const { dir, shots, config, calls } = fake();
    const log: BrowserLogEntry[] = [];
    symlinkSync(dir, join(shots, "escape"));
    for (const path of ["/etc/x.png", join(dir, "evidence", "smoke-375px.png"), "escape/x.png", "a.webp"]) expect((await brokerRun(config, log, ["screenshot", path], shots)).exit).toBe(2);
    expect((await brokerRun(config, log, ["screenshot"], shots)).exit).toBe(2);
    expect(calls()).toEqual([]);
    const ok = await brokerRun(config, log, ["screenshot", "--full", "#main", "../screenshots/a.png"], join(dir, "work", "sub"));
    expect(ok.exit).toBe(0);
    expect(log.at(-1)?.file).toBe(join(realpathSync(shots), "a.png"));
  });

  it("serves the reviewer's wrapper over its socket; lines forged into the record file never reach the log", async () => {
    const { dir, config } = fake();
    const broker = await startBrowserBroker(config);
    try {
      const wrapper = await writeBrowserWrapper(join(dir, "bin"), broker.socketPath);
      const result = await runProcess(wrapper, ["get", "text", "@e2"], { cwd: dir, timeoutMs: 20_000 });
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("ok --session review get text @e2");
      expect((await runProcess(wrapper, ["click", "fail"], { cwd: dir, timeoutMs: 20_000 })).exitCode).toBe(3);
      appendFileSync(config.recordPath, `${JSON.stringify({ at: "t", args: ["open", URL_], exit: 0, output: "" })}\n`);
      expect(broker.log.map((e) => e.args.join(" "))).toEqual(["get text @e2", "click fail"]);
    } finally {
      await broker.close();
    }
  });

  it("does not run queued commands after close, and refuses floods", async () => {
    const { dir, config, calls } = fake();
    const broker = await startBrowserBroker(config);
    const wrapper = await writeBrowserWrapper(join(dir, "bin"), broker.socketPath);
    const runs = Array.from({ length: 12 }, () => runProcess(wrapper, ["wait", "--load", "networkidle"], { cwd: dir, timeoutMs: 20_000 }));
    await new Promise((r) => setTimeout(r, 400));
    const started = Date.now();
    await broker.close();
    expect(Date.now() - started).toBeLessThan(1000);
    const results = await Promise.all(runs);
    expect(results.filter((r) => r.exitCode === 0).length).toBeLessThanOrEqual(1);
    expect(results.some((r) => /too many browser commands|has ended|controller unavailable/.test(r.output))).toBe(true);
    await new Promise((r) => setTimeout(r, 1700));
    expect(calls().length).toBeLessThanOrEqual(1);
  });

  it("smoke pass records unparseable checks as incomplete (after a retry) and treats network idle as best-effort", async () => {
    const { dir, config } = fake();
    const log: BrowserLogEntry[] = [];
    const smoke = await browserSmoke((...args) => brokerRun({ ...config, session: "smoke", writableRoots: [join(dir, "ev")] }, log, args, dir), URL_, join(dir, "ev"));
    expect(smoke.ok).toBe(true);
    expect(smoke.mobileOverflow).toBeUndefined();
    expect(smoke.incomplete).toEqual(["375px overflow check", "console error check", "page error check"]);
    expect(log.filter((e) => e.args[0] === "eval")).toHaveLength(2);
    expect(log.at(-1)?.args).toEqual(["close"]);
  });

  it("reports a failed open as a smoke error", async () => {
    const { dir, config } = fake();
    const log: BrowserLogEntry[] = [];
    const smoke = await browserSmoke((...args) => brokerRun({ ...config, session: "smoke", writableRoots: [dir] }, log, args.map((a) => (a === URL_ ? "fail" : a)), dir), URL_, join(dir, "ev"));
    expect(smoke.ok).toBe(false);
    expect(smoke.error).toMatch(/could not open/);
  });
});

describe("evidence follow-up", () => {
  const verdict = (criteria: Array<{ id: number; met: boolean; browser?: string[] }>, extra: Record<string, unknown> = {}) =>
    parseReview("```json\n" + JSON.stringify({ verdict: "approve", criteria: criteria.map((c) => ({ evidence: "e", ...c })), issues: [], ...extra }) + "\n```", ["a", "b", "c"]);

  it("takes only the asked-about frontend criteria from the reply and keeps everything else", () => {
    const original = { ...verdict([{ id: 1, met: true }, { id: 2, met: true }, { id: 3, met: true }]), conflictGenuine: true } as ReviewVerdict & { conflictGenuine: boolean };
    const retry = verdict([{ id: 1, met: true, browser: ["click @e1"] }, { id: 2, met: false }, { id: 3, met: true, browser: ["set viewport 375 812"] }], { verdict: "revise" });
    const merged = mergeEvidenceRetry(original, retry, [1, 3]) as typeof original;
    expect(merged.criteria.map((c) => [c.id, c.met, c.browser])).toEqual([[1, true, ["click @e1"]], [2, true, undefined], [3, true, ["set viewport 375 812"]]]);
    expect(merged.verdict).toBe("approve");
    expect(merged.conflictGenuine).toBe(true);
  });

  it("keeps the original when the reply cannot be parsed, and revises when a criterion is conceded", () => {
    const original = verdict([{ id: 1, met: true }, { id: 3, met: true }]);
    expect(mergeEvidenceRetry(original, undefined, [1, 3])).toBe(original);
    expect(mergeEvidenceRetry(original, verdict([{ id: 1, met: false }, { id: 3, met: true }]), [1, 3]).verdict).toBe("revise");
  });
});
