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
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { OFFLINE_DISABLED_FEATURES, RELAY_SOURCE, brokerRun, browserSmoke, checkBrowserEvidence, findChromium, parseFrontendSpec, refusedBrowserCommand, resolveAgentBrowser, startBrowserBroker, startBrowserSandbox, writeBrowserWrapper, writeChromiumLauncher, type BrowserLogEntry, type BrowserSandbox, type BrowserSmoke } from "../browser.js";
import { browserToolingProblem, enforceBrowserEvidence, frontendCriteriaGuide, frontendRefusal, mergeEvidenceRetry, runBrowserReview, setupFrontend, type FrontendState } from "../browser-review.js";
import { runProcess } from "../process.js";
import { FRONTEND_CRITERION, parsePlan, parseReview, STANDARD_CRITERIA, type ReviewVerdict } from "../prompts.js";

const entry = (args: string[], exit: number | null = 0): BrowserLogEntry => ({ at: "t", args, exit, output: "" });
const URL_ = "http://127.0.0.1:4555/index.html";

describe("frontend declaration", () => {
  // FNXC:AutonomousRunBrowser 2026-12-22-10:01: R-06 replaced the silent drop of invalid ids with whole-list rejection (callers fail closed).
  it("accepts a local start command and URL and a criterion id list only when every id is valid", () => {
    expect(parseFrontendSpec({ start: " npm run dev -- --port {port} ", url: "http://localhost:{port}/app", criteria: [1, 2, 2] }, 3))
      .toEqual({ start: "npm run dev -- --port {port}", url: "http://localhost:{port}/app", criteria: [1, 2] });
    expect(parseFrontendSpec({ start: "x", url: "http://localhost:{port}/", criteria: [1, 2, 2, 9, 0, "x"] }, 3))
      .toEqual({ start: "x", url: "http://localhost:{port}/", criteria: [], criteriaRejected: true });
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
    const active = setupFrontend(probe, {}, 1);
    expect(probe.acceptanceCriteria.at(-1)).toBe(FRONTEND_CRITERION);
    expect(active).toMatchObject({ criteria: [1, probe.acceptanceCriteria.length], standardCriterion: probe.acceptanceCriteria.length });
    for (const [options, reason] of [[{ browserReview: false }, "--no-browser-review"], [{ reviewMode: "static" as const }, "static review"], [{ skipReview: true }, "review is disabled"]] as const) {
      const p = plan();
      const state = setupFrontend(p, options, 1);
      expect(state?.disabledReason).toContain(reason);
      expect(p.acceptanceCriteria).not.toContain(FRONTEND_CRITERION);
    }
    const invalid = parsePlan("```json\n" + JSON.stringify({ title: "t", frontend: { start: "x", url: "https://example.com" } }) + "\n```", "task");
    expect(setupFrontend(invalid, {}, 1)?.disabledReason).toMatch(/invalid/);
    expect(setupFrontend(parsePlan("```json\n{\"title\":\"t\",\"frontend\":null}\n```", "task"), {}, 1)).toBeUndefined();
  });

  /*
  FNXC:AutonomousRunBrowser 2026-12-22-10:01:
  R-06 (release blocker, DealSpec #23 register): pipeline.plan() replaces the planner's acceptance criteria with the operator's behavioral criteria followed by STANDARD_CRITERIA, then applied the planner's frontend criterion ids to that replaced list.
  Out-of-range ids were silently dropped and in-range ids pointed at other criteria (e.g. a standard criterion), so the browser-evidence requirement for frontend operator criteria was lost or misattached.
  Invariant: frontend criteria are operator criteria or the standard frontend criterion, never a standard criterion, and an operator criterion is never silently dropped.
  */
  describe("R-06: frontend criteria after the operator criteria replace the planner's list", () => {
    const operator = ["index.html subtracts two numbers and shows the result", "non-numeric input shows an error message"];
    /** The plan exactly as pipeline.plan() builds it before setupFrontend. */
    const planned = (frontend: Record<string, unknown>, plannerCriteria = ["Shows the difference", "Shows an error", "The page renders"]) => {
      const plan = parsePlan("```json\n" + JSON.stringify({ title: "t", acceptanceCriteria: plannerCriteria, frontend: { start: "serve {port}", url: "http://127.0.0.1:{port}/", ...frontend } }) + "\n```", "task");
      plan.acceptanceCriteria = [...operator, ...STANDARD_CRITERIA];
      return plan;
    };
    const standardIds = STANDARD_CRITERIA.map((_, i) => operator.length + i + 1);

    it("never attaches browser evidence to a standard criterion and never drops an operator criterion for an id from the planner's own list", () => {
      // The planner's own criterion 3 ("The page renders") is the frontend one; after replacement id 3 is the Tests criterion.
      const plan = planned({ criteria: [3] });
      const state = setupFrontend(plan, {}, operator.length)!;
      expect(state.criteria.filter((id) => standardIds.includes(id))).toEqual([]);
      expect(state.criteria).toEqual([1, 2, plan.acceptanceCriteria.length]);
      expect(plan.acceptanceCriteria.at(-1)).toBe(FRONTEND_CRITERION);
      expect(state.criteriaFallback).toMatch(/not all valid operator criteria/);
    });

    it("keeps valid operator-criterion ids as declared against the numbered operator list the planner is shown", () => {
      const plan = planned({ criteria: [2] });
      const state = setupFrontend(plan, {}, operator.length)!;
      expect(state.criteria).toEqual([2, plan.acceptanceCriteria.length]);
      expect(state.spec?.criteria).toEqual([2]);
      expect(state.criteriaFallback).toBeUndefined();
      const guide = frontendCriteriaGuide(operator);
      expect(guide).toContain(`1. ${operator[0]}\n2. ${operator[1]}`);
      expect(guide).not.toContain(STANDARD_CRITERIA[0]);
    });

    it("fails closed to every operator criterion when the declared ids are missing, empty, out of range or malformed", () => {
      for (const frontend of [{}, { criteria: [] }, { criteria: [9] }, { criteria: [1, 0] }, { criteria: [1, "x"] }, { criteria: [1.5] }, { criteria: "1" }]) {
        const plan = planned(frontend);
        expect(setupFrontend(plan, {}, operator.length)!.criteria, JSON.stringify(frontend)).toEqual([1, 2, plan.acceptanceCriteria.length]);
      }
    });
  });

  /*
  FNXC:AutonomousRunBrowser 2026-12-22-03:55:
  Missing tooling no longer disables browser review (that reviewed frontend criteria on code reading); a frontend browser review would judge refuses the run, while --no-browser-review, static review and an invalid declaration stay the no-browser baseline.
  */
  it("fails closed for a reviewed frontend without the sandbox, agent-browser or Chromium, and never for the baseline", () => {
    const plan = () => parsePlan("```json\n" + JSON.stringify({ title: "t", acceptanceCriteria: ["form works"], frontend: { start: "serve {port}", url: "http://127.0.0.1:{port}/", criteria: [1] } }) + "\n```", "task");
    const active = setupFrontend(plan(), {}, 1);
    for (const problem of ["no verified OS sandbox (unshare: self-test failed)", "no Chromium found", "agent-browser is not available (x)"]) {
      expect(frontendRefusal(active, () => problem)).toMatch(new RegExp(`^frontend declared but browser review cannot run: ${problem.replace(/[()]/g, "\\$&")}\\..*never on the host.*--no-browser-review`));
    }
    expect(frontendRefusal(active, () => undefined)).toBeUndefined();
    let asked = 0;
    for (const options of [{ browserReview: false }, { reviewMode: "static" as const }, { skipReview: true }]) {
      expect(frontendRefusal(setupFrontend(plan(), options, 1), () => { asked += 1; return "no Chromium found"; })).toBeUndefined();
    }
    expect(frontendRefusal(undefined, () => "no Chromium found")).toBeUndefined();
    expect(asked).toBe(0);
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

/*
FNXC:AutonomousRunBrowser 2026-12-23-19:48:
Regression for the intermittent real-Chrome final-health failure ({"pipe": 1} after every reviewer command succeeded; CI 51416380195, 51419075518).
The production bridge_pipe is extracted verbatim from RELAY_SOURCE and driven over loopback TCP by fixtures/relay-pipe-harness.py; SO_LINGER 0 closes send real RSTs.
A browser-side close or reset is ordinary client behaviour and is not a bridge fault; an application reset before or during its response is, so final health still refuses evidence gathered over a broken forward.
The pre-fix relay (26f63aa9) counts both browser-reset scenarios as faults, so this test fails on it.
*/
describe("browser relay bridge faults", () => {
  const harness = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "relay-pipe-harness.py");
  const runPipe = (scenarios: string[]) => {
    const start = RELAY_SOURCE.indexOf("faults = {");
    const end = RELAY_SOURCE.indexOf("def serve(");
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const dir = mkdtempSync(join(tmpdir(), "fn-relay-pipe-"));
    try {
      writeFileSync(join(dir, "pipe.py"), RELAY_SOURCE.slice(start, end));
      const out = execFileSync("python3", ["-I", harness, join(dir, "pipe.py"), ...scenarios], { encoding: "utf8", timeout: 60_000 });
      return JSON.parse(out) as Array<{ scenario: string; finished: boolean; forwarded: boolean; received: string; faults: Record<string, number>; active: number }>;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it.skipIf(process.platform === "win32")("counts application failures as bridge faults and never the browser closing or resetting its own connection", () => {
    const results = runPipe(["complete", "browser-reset", "browser-reset-during-response", "app-disconnect-before-response", "interrupted-response"]);
    const pipeFaults = Object.fromEntries(results.map((r) => [r.scenario, r.faults.pipe]));
    expect(pipeFaults).toEqual({ "complete": 0, "browser-reset": 0, "browser-reset-during-response": 0, "app-disconnect-before-response": 1, "interrupted-response": 1 });
    for (const r of results) {
      expect(r, r.scenario).toMatchObject({ finished: true, forwarded: true, active: 0 });
      expect({ resolution: r.faults.resolution, connect: r.faults.connect, capacity: r.faults.capacity }, r.scenario).toEqual({ resolution: 0, connect: 0, capacity: 0 });
    }
    expect(results[0]!.received).toBe("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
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

  // FNXC:AutonomousRunBrowser 2026-12-23-18:36: Claude-3 P3: a symlinked distro Chrome is exec'd by its resolved path, the only one visible inside the sandbox mount.
  it.skipIf(process.platform === "win32")("execs the resolved Chromium when it is reached through a symlink chain", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-chromium-link-"));
    launcherDirs.push(dir);
    mkdirSync(join(dir, "opt")); mkdirSync(join(dir, "alternatives")); mkdirSync(join(dir, "bin"));
    const real = join(dir, "opt", "chrome");
    writeFileSync(real, "#!/bin/sh\nprintf 'ran\\n'\n", { mode: 0o755 });
    symlinkSync(real, join(dir, "alternatives", "google-chrome"));
    symlinkSync(join(dir, "alternatives", "google-chrome"), join(dir, "bin", "google-chrome"));
    const path = await writeChromiumLauncher(dir, join(dir, "bin", "google-chrome"));
    const source = readFileSync(path, "utf8");
    expect(source).toContain(`exec '${realpathSync(real)}'`);
    expect(source).not.toContain(join(dir, "bin", "google-chrome"));
    expect(await argv(path, [])).toEqual(["ran"]);
  });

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
    { id: 1, met: true, evidence: "Observed the required browser interaction and screenshot.", browser: ["click @e3", "screenshot s.png"] }, { id: 2, met: true, evidence: "Verified the unrelated criterion." }, { id: 3, met: true, evidence: "Observed the required browser interaction and screenshot.", browser: ["set viewport 375 812", "screenshot s.png"] },
  ] }) + "\n```", ["a", "b", "c"]);
  const goodLog = [entry(["open", URL_]), entry(["click", "@e3"]), entry(["set", "viewport", "375", "812"]), entry(["screenshot", "s.png"])];

  it("keeps a verified approval", () => {
    const result = enforceBrowserEvidence(approve(), frontend, { url: URL_, smoke: smoke(), log: goodLog });
    expect(result.downgraded).toEqual([]);
    expect(result.verdict.verdict).toBe("approve");
  });

  it("cannot approve the standard frontend criterion without controller smoke evidence", () => {
    const result = enforceBrowserEvidence(approve(), frontend, { url: URL_, log: goodLog });
    expect(result.downgraded).toEqual([3]);
    expect(result.verdict.verdict).toBe("revise");
    expect(result.issues.join(" ")).toMatch(/controller smoke evidence missing/);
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
  /*
  FNXC:AutonomousRunBrowser 2026-12-22-03:55:
  The broker executes only through a sandboxed session (browser.ts startBrowserSandbox); these tests use an in-memory session so they need no browser.
  Real-sandbox isolation, cleanup and fail-closed behavior are covered in browser-sandbox.slow.test.ts and the restored browser e2e.
  */
  const fakeSession = (exit = 0) => {
    const calls: string[][] = [];
    const session: BrowserSandbox = {
      async startApp() { return { url: URL_, port: 4555, output: "" }; },
      async appOutput() { return ""; },
      async health(url) { const faults: Record<string, number> = url === URL_ ? {} : { resolution: 1 }; return { ok: url === URL_, faults, ...(url === URL_ ? {} : { error: "unexpected URL" }) }; },
      async agentBrowser(args) { calls.push(args); return { exit, output: `ran ${args.join(" ")}` }; },
      async stop() {},
    };
    return { calls, session };
  };
  const fixture = () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-browser-broker-"));
    const shots = join(dir, "shots");
    mkdirSync(shots);
    return { dir, shots, base: { command: "/nonexistent/agent-browser", args: [], session: "review", socketDir: dir, writableRoots: [shots], recordPath: join(dir, "log.jsonl") } };
  };

  it("refuses commands and screenshot paths before anything reaches the sandbox, and records what it refused", async () => {
    const { dir, base } = fixture();
    const { calls, session } = fakeSession();
    const log: BrowserLogEntry[] = [];
    try {
      for (const args of [["install"], ["open", "x", "--session", "y"], ["screenshot", "a.txt"], ["screenshot", "/synthetic/outside.png"], ["screenshot"]]) {
        const result = await brokerRun({ ...base, sandbox: session }, log, args, dir);
        expect(result.exit).toBe(2);
      }
      expect(calls).toEqual([]);
      expect(log.map((e) => e.exit)).toEqual([2, 2, 2, 2, 2]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("pins the session, resolves screenshot paths inside the allowed roots and records only executed commands", async () => {
    const { dir, shots, base } = fixture();
    const { calls, session } = fakeSession();
    const log: BrowserLogEntry[] = [];
    try {
      expect((await brokerRun({ ...base, sandbox: session }, log, ["click", "@e1"], dir)).exit).toBe(0);
      expect((await brokerRun({ ...base, sandbox: session }, log, ["screenshot", "shots/a.png"], dir)).exit).toBe(0);
      expect(calls).toEqual([["--session", "review", "click", "@e1"], ["--session", "review", "screenshot", join(shots, "a.png")]]);
      expect(log.map((e) => [e.args, e.file])).toEqual([[["click", "@e1"], undefined], [["screenshot", "shots/a.png"], join(shots, "a.png")]]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("serves request files from the inbox, replies in the controller-owned outbox and ignores planted symlinks, oversized and malformed requests", async () => {
    const { dir, base } = fixture();
    const { calls, session } = fakeSession();
    const inbox = join(dir, "inbox");
    const outbox = join(dir, "outbox");
    const broker = await startBrowserBroker({ ...base, sandbox: session, inboxDir: inbox, outboxDir: outbox });
    const waitFor = async (path: string) => { for (let i = 0; i < 200 && !existsSync(path); i++) await new Promise((r) => setTimeout(r, 10)); return existsSync(path); };
    try {
      writeFileSync(join(dir, "elsewhere.json"), JSON.stringify({ args: ["click", "@planted"] }));
      symlinkSync(join(dir, "elsewhere.json"), join(inbox, `req-${"a".repeat(32)}.json`));
      writeFileSync(join(inbox, `req-${"b".repeat(32)}.json`), JSON.stringify({ args: ["click", "@big"], pad: "x".repeat(200_000) }));
      writeFileSync(join(inbox, `req-${"c".repeat(32)}.json`), "not json");
      writeFileSync(join(inbox, `req-${"d".repeat(32)}.json`), JSON.stringify({ args: ["click", "@e9"], cwd: dir }));
      expect(await waitFor(join(outbox, `res-${"d".repeat(32)}.json`))).toBe(true);
      expect(await waitFor(join(outbox, `res-${"c".repeat(32)}.json`))).toBe(true);
      expect(JSON.parse(readFileSync(join(outbox, `res-${"d".repeat(32)}.json`), "utf8"))).toEqual({ exit: 0, output: "ran --session review click @e9" });
      expect(JSON.parse(readFileSync(join(outbox, `res-${"c".repeat(32)}.json`), "utf8")).exit).toBe(2);
      expect(calls).toEqual([["--session", "review", "click", "@e9"]]);
      expect(existsSync(join(outbox, `res-${"a".repeat(32)}.json`)) || existsSync(join(outbox, `res-${"b".repeat(32)}.json`))).toBe(false);
      expect(broker.log.map((e) => [e.args.join(" "), e.exit])).toEqual([["", 2], ["click @e9", 0]]);
      await broker.close();
      writeFileSync(join(inbox, `req-${"e".repeat(32)}.json`), JSON.stringify({ args: ["click", "@late"] }));
      await new Promise((r) => setTimeout(r, 200));
      expect(calls.some((c) => c.includes("@late"))).toBe(false);
    } finally {
      await broker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caps queued commands at 8 and answers the rest at once", async () => {
    const { dir, base } = fixture();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const calls: string[][] = [];
    const session: BrowserSandbox = { async startApp() { return { url: URL_, port: 1, output: "" }; }, async appOutput() { return ""; }, async health(url) { const faults: Record<string, number> = url === URL_ ? {} : { resolution: 1 }; return { ok: url === URL_, faults, ...(url === URL_ ? {} : { error: "unexpected URL" }) }; }, async agentBrowser(args) { calls.push(args); await gate; return { exit: 0, output: "" }; }, async stop() {} };
    const inbox = join(dir, "inbox");
    const outbox = join(dir, "outbox");
    const broker = await startBrowserBroker({ ...base, sandbox: session, inboxDir: inbox, outboxDir: outbox });
    try {
      mkdirSync(inbox, { recursive: true });
      for (let i = 0; i < 10; i++) writeFileSync(join(inbox, `req-${String(i).padStart(32, "0")}.json`), JSON.stringify({ args: ["click", `@e${i}`] }));
      const busy = [8, 9].map((i) => join(outbox, `res-${String(i).padStart(32, "0")}.json`));
      for (let i = 0; i < 200 && !busy.every((p) => existsSync(p)); i++) await new Promise((r) => setTimeout(r, 10));
      for (const path of busy) expect(JSON.parse(readFileSync(path, "utf8")).output).toMatch(/too many browser commands/);
      release();
    } finally {
      release();
      await broker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a session without a verified OS sandbox before writing anything or starting a process", async () => {
    const { dir, base } = fixture();
    try {
      await assert.rejects(startBrowserSandbox({ capability: { kind: "none", reason: "synthetic" }, agentBrowser: { command: base.command, args: [] } }), /no verified OS sandbox \(synthetic\).*never runs on the host/);
      await assert.rejects(brokerRun({ ...base, capability: { kind: "none", reason: "synthetic" } }, [], ["click", "@e1"], dir), /no verified OS sandbox/);
      const frontend: FrontendState = { spec: { start: "python3 -m http.server {port}", url: "http://127.0.0.1:{port}/", criteria: [1] }, criteria: [1, 2], standardCriterion: 2 };
      const probeRoot = join(dir, "review");
      mkdirSync(join(probeRoot, "work"), { recursive: true });
      writeFileSync(join(probeRoot, "work", "shared.txt"), "original");
      const events: string[] = [];
      const review = await runBrowserReview({ frontend, probeRoot, probeDir: join(probeRoot, "work"), runDir: join(dir, "run"), runId: "r", round: 1, capability: { kind: "none", reason: "synthetic" }, emit: async (type) => { events.push(type); } });
      // A true snapshot cannot share writable hardlink inodes with the reviewer.
      writeFileSync(join(probeRoot, "work", "shared.txt"), "changed");
      expect(readFileSync(join(probeRoot, "app-run", "shared.txt"), "utf8")).toBe("original");
      expect(events).toEqual(["browser-review-error"]);
      expect(review.wrapper).toBeUndefined();
      const approved: ReviewVerdict = { verdict: "approve", summary: "", criteria: [{ id: 1, met: true, evidence: "" }, { id: 2, met: true, evidence: "" }], issues: [] } as unknown as ReviewVerdict;
      const { verdict, record } = await review.finish(approved);
      expect(verdict.verdict).toBe("revise");
      expect(record.downgraded).toEqual([1, 2]);
      await review.stop();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("writes a reviewer wrapper that runs on the sandbox's system Python and holds no log path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-browser-wrapper-"));
    try {
      const inbox = join(dir, "inbox");
      const outbox = join(dir, "outbox");
      mkdirSync(inbox);
      mkdirSync(outbox);
      const wrapper = await writeBrowserWrapper(join(dir, "bin"), { inbox, outbox });
      expect(readFileSync(wrapper, "utf8").split("\n")[0]).toBe("#!/usr/bin/python3 -IS");
      const pending = runProcess(wrapper, ["get", "text", "#out"], { cwd: dir, timeoutMs: 10_000 });
      let request: string | undefined;
      for (let i = 0; i < 200 && !request; i++) { request = readdirSync(inbox).find((n) => n.startsWith("req-")); if (!request) await new Promise((r) => setTimeout(r, 10)); }
      expect(JSON.parse(readFileSync(join(inbox, request!), "utf8"))).toEqual({ args: ["get", "text", "#out"], cwd: dir });
      writeFileSync(join(outbox, request!.replace("req-", "res-")), JSON.stringify({ exit: 3, output: "five" }));
      const result = await pending;
      expect(result.exitCode).toBe(3);
      expect(result.output).toBe("five");
    } finally { rmSync(dir, { recursive: true, force: true }); }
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

  it("fails closed on unreadable document identity and unparseable smoke checks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-browser-smoke-"));
    const calls: string[][] = [];
    try {
      const smoke = await browserSmoke(async (...args) => {
        calls.push(args);
        if (args[0] === "screenshot") writeFileSync(args[1]!, "synthetic image");
        return { exit: args[0] === "wait" ? 1 : 0, output: "not JSON" };
      }, URL_, dir);
      expect(smoke.ok).toBe(true);
      expect(smoke.incomplete).toContain("authorized initial URL, redirect or document identity");
      expect(smoke.incomplete).toContain("375px overflow check");
      expect(smoke.incomplete).toContain("console error check");
      expect(smoke.incomplete).toContain("page error check");
      expect(smoke.incomplete).toContain("final document identity");
      expect(calls.at(-1)).toEqual(["close"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("pins every smoke observation to the authorized document, catching redirects, replacement and pushState", async () => {
    for (const attack of ["none", "redirect", "replace", "pushState"] as const) {
      const dir = mkdtempSync(join(tmpdir(), "fn-browser-navigation-"));
      let reads = 0;
      const doc = (url: string, origin: number, history: number, redirect = 0) =>
        JSON.stringify({ success: true, data: { result: JSON.stringify({ url, origin, history, navigation: [{ name: url, start: 0, redirect, type: "navigate" }] }) } });
      try {
        const smoke = await browserSmoke(async (...args) => {
          if (args[0] === "screenshot") writeFileSync(args[1]!, "synthetic");
          if (args[0] === "eval" && args[1]?.startsWith("JSON.stringify(")) {
            reads += 1;
            if (attack === "redirect") return { exit: 0, output: doc(URL_, 100, 1, 1) };
            if (attack === "replace" && reads > 2) return { exit: 0, output: doc(URL_, 200, 1) };
            if (attack === "pushState" && reads > 2) return { exit: 0, output: doc(URL_, 100, 2) };
            return { exit: 0, output: doc(URL_, 100, 1) };
          }
          if (args[0] === "eval") return { exit: 0, output: JSON.stringify({ success: true, data: { result: false } }) };
          if (args[0] === "console") return { exit: 0, output: JSON.stringify({ success: true, data: { messages: [] } }) };
          if (args[0] === "errors") return { exit: 0, output: JSON.stringify({ success: true, data: { errors: [] } }) };
          return { exit: 0, output: "" };
        }, URL_, dir);
        expect(smoke.ok).toBe(true);
        if (attack === "none") expect(smoke.incomplete).toEqual([]);
        else expect(smoke.incomplete.length).toBeGreaterThan(0);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });
  it("reports a failed smoke open and still closes the helper session", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fn-browser-smoke-fail-"));
    const calls: string[][] = [];
    try {
      const smoke = await browserSmoke(async (...args) => {
        calls.push(args);
        return { exit: args[0] === "open" ? 3 : 0, output: "synthetic failure" };
      }, URL_, dir);
      expect(smoke.ok).toBe(false);
      expect(smoke.error).toMatch(/could not open/);
      expect(calls.at(-1)).toEqual(["close"]);
      expect(smoke.screenshots).toHaveLength(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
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

/*
FNXC:AutonomousRunBrowserReview 2026-12-23-19:57:
Operator directive "Spec-Only Frontend Verification": without an operator oracle, each planner frontend requirement must be connected to an interaction and a controller-verified observed state.
Covers a correct implementation, an incomplete one (never exercised), a superficially functional one (loads and screenshots, or a control that does nothing), reversed order and a multi-page workflow.
*/
describe("spec-only requirement-level browser evidence", () => {
  const out = (args: string[], output: string, exit: number | null = 0): BrowserLogEntry => ({ at: "t", args, exit, output });
  const met = (browser: string[], observed?: Array<{ command: string; text: string }>) => [{ id: 1, met: true, evidence: "", browser, ...(observed ? { observed } : {}) }];
  const check = (log: BrowserLogEntry[], criteria: ReturnType<typeof met>) => checkBrowserEvidence([1], criteria, log, URL_, undefined, { requireObserved: true });
  const working = [out(["open", URL_], "ok"), out(["get", "text", "#out"], "0"), out(["fill", "#a", "5"], "ok"), out(["fill", "#b", "3"], "ok"), out(["click", "#go"], "ok"), out(["get", "text", "#out"], "Difference: 2")];
  const cited = ["fill #a 5", "fill #b 3", "click #go", "get text #out"];

  it("accepts a correct implementation whose stated result appears in the observation after the interaction", () => {
    expect(check(working, met(cited, [{ command: "get text #out", text: "Difference:  2" }]))).toEqual({ downgraded: [], issues: [] });
  });

  it("rejects an unsupported assertion: a control that does nothing leaves the page state the reviewer claimed absent", () => {
    const dead = working.map((e, i) => (i === 5 ? out(["get", "text", "#out"], "0") : e));
    const result = check(dead, met(cited, [{ command: "get text #out", text: "Difference: 2" }]));
    expect(result.downgraded).toEqual([1]);
    expect(result.issues[0]).toMatch(/"Difference: 2" does not appear in the recorded output of "get text #out"/);
  });

  it("rejects a criterion with no stated observation, even with an ordered interaction and observation", () => {
    expect(check(working, met(cited)).issues[0]).toMatch(/no observed page state was stated/);
  });

  it("rejects a superficially functional page: load plus screenshot, or a screenshot as the observation", () => {
    const shallow = [out(["open", URL_], "ok"), out(["screenshot", "s/a.png"], "saved"), out(["snapshot"], "heading \"Calculator\"")];
    expect(check(shallow, met([`open ${URL_}`, "screenshot s/a.png", "snapshot"], [{ command: "snapshot", text: "Calculator" }])).downgraded).toEqual([1]);
    const shot = [...working, out(["screenshot", "s/b.png"], "Difference: 2")];
    expect(check(shot, met([...cited, "screenshot s/b.png"], [{ command: "screenshot s/b.png", text: "Difference: 2" }])).issues[0]).toMatch(/does not read page state/);
  });

  it("rejects an incomplete workflow: the observation ran before any interaction, or was not cited", () => {
    const before = [out(["open", URL_], "ok"), out(["get", "text", "#out"], "Difference: 2"), out(["click", "#go"], "ok"), out(["snapshot"], "x")];
    expect(check(before, met(["get text #out", "click #go", "snapshot"], [{ command: "get text #out", text: "Difference: 2" }])).issues[0]).toMatch(/not a cited command that ran after a cited interaction/);
    expect(check(working, met(["fill #a 5", "click #go", "get text #out"], [{ command: "get value #a", text: "5" }])).downgraded).toEqual([1]);
    const failed = [...working.slice(0, 5), out(["get", "text", "#out"], "Difference: 2", 1)];
    expect(check(failed, met(cited, [{ command: "get text #out", text: "Difference: 2" }])).downgraded).toEqual([1]);
  });

  it("supports multi-page and dependent workflows: navigation after the first open counts as acting", () => {
    const pages = [out(["open", URL_], "ok"), out(["fill", "#name", "Ada"], "ok"), out(["click", "#save"], "ok"), out(["open", "http://127.0.0.1:4555/list.html"], "ok"), out(["get", "text", "#items"], "Ada")];
    expect(check(pages, met(["fill #name Ada", "click #save", "open http://127.0.0.1:4555/list.html", "get text #items"], [{ command: "get text #items", text: "Ada" }]))).toEqual({ downgraded: [], issues: [] });
    const reload = [out(["open", URL_], "ok"), out(["click", "#add"], "ok"), out(["reload"], "ok"), out(["get", "text", "#count"], "1 item")];
    expect(check(reload, met(["click #add", "reload", "get text #count"], [{ command: "get text #count", text: "1 item" }])).downgraded).toEqual([]);
  });

  it("leaves oracle-mode evidence and the standard criterion unchanged", () => {
    expect(checkBrowserEvidence([1], met(cited), working, URL_)).toEqual({ downgraded: [], issues: [] });
    const phone = [out(["open", URL_], "ok"), out(["set", "viewport", "375", "812"], "ok"), out(["screenshot", "p.png"], "saved")];
    expect(checkBrowserEvidence([1], met(["set viewport 375 812", "screenshot p.png"]), phone, URL_, 1, { requireObserved: true }).downgraded).toEqual([]);
  });

  it("parses observed entries from the reviewer's verdict and drops malformed ones", () => {
    const verdict = parseReview("```json\n" + JSON.stringify({ verdict: "approve", criteria: [{ id: 1, met: true, evidence: "e", browser: cited, observed: [{ command: "get text #out", text: "2" }, { command: 3 }, "x"] }] }) + "\n```");
    expect(verdict.criteria[0]?.observed).toEqual([{ command: "get text #out", text: "2" }]);
  });
});

describe("spec-only frontend criteria mapping", () => {
  const declared = ["Subtracting 5 and 3 shows 2", "Non-numeric input shows an error", "The README documents usage"];
  const planned = (frontend: Record<string, unknown>, final = declared) => {
    const plan = parsePlan("```json\n" + JSON.stringify({ title: "t", acceptanceCriteria: declared, frontend: { start: "serve {port}", url: "http://127.0.0.1:{port}/", ...frontend } }) + "\n```", "task");
    plan.acceptanceCriteria = [...final, ...STANDARD_CRITERIA];
    return { plan, planner: { declared, final } };
  };

  it("maps the planner's own frontend entries to their review ids and requires observed state", () => {
    const { plan, planner } = planned({ criteria: [1, 2] });
    const state = setupFrontend(plan, {}, 0, planner)!;
    expect(state.criteria).toEqual([1, 2, plan.acceptanceCriteria.length]);
    expect(plan.acceptanceCriteria.at(-1)).toBe(FRONTEND_CRITERION);
    expect(state.requireObserved).toBe(true);
    expect(state.criteriaFallback).toBeUndefined();
  });

  it("follows entries moved by normalization and fails closed to every planner obligation when one no longer maps", () => {
    const moved = planned({ criteria: [2] }, [declared[1]!, declared[2]!]);
    expect(setupFrontend(moved.plan, {}, 0, moved.planner)!.criteria).toEqual([1, moved.plan.acceptanceCriteria.length]);
    const rewritten = planned({ criteria: [1] }, ["Subtracting shows the difference", declared[1]!]);
    const state = setupFrontend(rewritten.plan, {}, 0, rewritten.planner)!;
    expect(state.criteria).toEqual([1, 2, rewritten.plan.acceptanceCriteria.length]);
    expect(state.criteriaFallback).toMatch(/no longer match/);
  });

  it("never blocks execution on missing or invalid ids: every planner obligation needs browser evidence instead", () => {
    for (const frontend of [{}, { criteria: [] }, { criteria: [7] }, { criteria: [1, "x"] }]) {
      const { plan, planner } = planned(frontend);
      const state = setupFrontend(plan, {}, 0, planner)!;
      expect(state.disabledReason, JSON.stringify(frontend)).toBeUndefined();
      expect(state.criteria, JSON.stringify(frontend)).toEqual([1, 2, 3, plan.acceptanceCriteria.length]);
      expect(state.criteriaFallback).toMatch(/not all valid positions/);
    }
  });

  it("keeps the no-browser baseline when browser review is off, and tells the planner to cite its own entries", () => {
    const { plan, planner } = planned({ criteria: [1] });
    expect(setupFrontend(plan, { browserReview: false }, 0, planner)).toMatchObject({ criteria: [], disabledReason: "--no-browser-review" });
    expect(plan.acceptanceCriteria).not.toContain(FRONTEND_CRITERION);
    expect(frontendCriteriaGuide([])).toMatch(/YOUR OWN acceptanceCriteria/);
  });
});
