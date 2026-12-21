/**
 * FNXC:AutonomousRunBrowserReview 2026-12-21-02:33:
 * Fast coverage for browser-enabled review: frontend declaration validation, criterion setup per mode (baseline off, static, probe),
 * the evidence rule (cited commands must appear in the browser log with exit 0, and the app must have been opened), and controller downgrades.
 */
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkBrowserEvidence, findChromium, parseFrontendSpec, resolveAgentBrowser, type BrowserLogEntry } from "../browser.js";
import { setupFrontend } from "../browser-review.js";
import { FRONTEND_CRITERION, parsePlan, parseReview } from "../prompts.js";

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
  });
});

describe("browser evidence rule", () => {
  const criteria = (browser?: string[]) => [{ id: 1, met: true, evidence: "", ...(browser ? { browser } : {}) }, { id: 2, met: true, evidence: "" }];
  const log = [entry(["open", URL_]), entry(["fill", "@e2", "5"]), entry(["click", "@e3"]), entry(["screenshot", "shots/a.png"], 1)];

  it("accepts exactly cited commands that ran successfully after opening the app", () => {
    expect(checkBrowserEvidence([1], criteria(["fill @e2 \"5\"", "/x/bin/agent-browser click @e3"]), log, URL_)).toEqual({ downgraded: [], issues: [] });
  });

  it("rejects missing citations, commands that never ran or failed, and prefix-only citations", () => {
    expect(checkBrowserEvidence([1], criteria(), log, URL_).downgraded).toEqual([1]);
    expect(checkBrowserEvidence([1], criteria(["click @e9"]), log, URL_).issues[0]).toMatch(/none of the cited browser commands appear/);
    expect(checkBrowserEvidence([1], criteria(["screenshot shots/a.png"]), log, URL_).downgraded).toEqual([1]);
    expect(checkBrowserEvidence([1], criteria(["fill"]), log, URL_).downgraded).toEqual([1]);
  });

  it("requires the reviewer to have opened the app itself and ignores unmet or non-frontend criteria", () => {
    const noOpen = log.filter((e) => e.args[0] !== "open");
    expect(checkBrowserEvidence([1], criteria(["click @e3"]), noOpen, URL_).issues[0]).toMatch(/never opened the app/);
    expect(checkBrowserEvidence([1], criteria(["click @e3"]), [entry(["open", "http://127.0.0.1:9999/"]), ...noOpen], URL_).downgraded).toEqual([1]);
    expect(checkBrowserEvidence([1], [{ id: 1, met: false }], [], URL_).downgraded).toEqual([]);
    expect(checkBrowserEvidence([2], criteria(["click @e3"]), log, URL_).downgraded).toEqual([2]);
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
