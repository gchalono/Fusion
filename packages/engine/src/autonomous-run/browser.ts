/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:12:
Operator requirement: give the independent reviewer the ability to exercise frontend workflows, inspect screenshots, check responsive layouts, detect console errors and verify error handling, and require behavioral evidence for applicable frontend acceptance criteria.
Reuses components Fusion already ships instead of a new browser stack: the `agent-browser` CLI (vercel-labs/agent-browser, Apache-2.0, a dependency of @runfusion/fusion) driving Chromium, and superviseSpawn for the app server.
Patterns adapted from OpenHands' browser_use tool (MIT, software-agent-sdk openhands-tools/openhands/tools/browser_use): locate an installed Chromium including Playwright's browser caches, and hand screenshots back to the model as images (the reviewer reads the PNGs with its read tool).
Design:
- The controller starts the app (planner-declared start command) in the reviewer's disposable copy on a free local port and runs its own smoke pass (desktop and 375px screenshots, console errors, uncaught page errors, horizontal overflow) so there is evidence even if the reviewer does little.
- The reviewer gets an `agent-browser` wrapper on PATH, bound to its own browser session and to localhost only; every invocation is logged by the wrapper, outside the reviewer's control.
- A frontend criterion the reviewer marks met must cite browser commands that appear in that log with exit 0; otherwise the controller downgrades it to unmet. Claims without behavior are not evidence.
*/
import { existsSync, readdirSync, statSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { superviseSpawn, type SupervisedChild } from "@fusion/core";
import { runProcess, tailText } from "./process.js";

/** Planner-declared frontend: how to start the app and which acceptance criteria need browser evidence. */
export interface FrontendSpec {
  /** Shell command started in the repository root; `{port}` (and $PORT) is the port to listen on. */
  start: string;
  /** App URL with `{port}`, e.g. http://127.0.0.1:{port}/ */
  url: string;
  /** 1-based acceptance-criterion ids that are frontend behavior (the controller adds the standard frontend criterion). */
  criteria: number[];
}

export interface BrowserLogEntry {
  at: string;
  /** Arguments as the caller typed them (citations are matched against these). */
  args: string[];
  /** Absolute screenshot path, when the command saved one. */
  file?: string;
  exit: number | null;
  output: string;
}

export interface BrowserSmoke {
  url: string;
  ok: boolean;
  error?: string;
  consoleErrors: string[];
  pageErrors: string[];
  /** Document wider than a 375px viewport (horizontal scrolling on phones). */
  mobileOverflow?: boolean;
  screenshots: string[];
}

export function parseFrontendSpec(raw: unknown, criteriaCount: number): FrontendSpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const start = typeof r.start === "string" ? r.start.trim() : "";
  const url = typeof r.url === "string" ? r.url.trim() : "";
  if (!start || !/^https?:\/\/(127\.0\.0\.1|localhost)(:\{port\})?(\/|$)/.test(url)) return undefined;
  const criteria = Array.isArray(r.criteria) ? [...new Set(r.criteria.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= criteriaCount))] : [];
  return { start, url, criteria };
}

/** Chromium for agent-browser: explicit env first, then Playwright's browser caches (as OpenHands' browser tool does), else agent-browser's own default. */
export function findChromium(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.AGENT_BROWSER_EXECUTABLE_PATH && existsSync(env.AGENT_BROWSER_EXECUTABLE_PATH)) return env.AGENT_BROWSER_EXECUTABLE_PATH;
  const roots = [env.PLAYWRIGHT_BROWSERS_PATH, "/opt/pw-browsers", join(homedir(), ".cache", "ms-playwright")].filter((p): p is string => Boolean(p));
  for (const root of roots) {
    try {
      if (statSync(join(root, "chromium")).isFile()) return join(root, "chromium");
    } catch {
      // not a launcher file; look for versioned directories
    }
    let entries: string[] = [];
    try {
      entries = readdirSync(root).filter((d) => d.startsWith("chromium")).sort().reverse();
    } catch {
      continue;
    }
    for (const dir of entries) {
      for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome", "chrome-mac/Chromium.app/Contents/MacOS/Chromium", "chrome-win/chrome.exe"]) {
        if (existsSync(join(root, dir, sub))) return join(root, dir, sub);
      }
    }
  }
  return undefined;
}

/** How to invoke agent-browser: $FUSION_AGENT_BROWSER, else the bundled dependency's launcher when resolvable, else `agent-browser` on PATH. */
export function resolveAgentBrowser(env: NodeJS.ProcessEnv = process.env): { command: string; args: string[] } {
  const explicit = env.FUSION_AGENT_BROWSER;
  if (explicit) return /\.[cm]?js$/.test(explicit) ? { command: process.execPath, args: [explicit] } : { command: explicit, args: [] };
  try {
    const script = createRequire(import.meta.url).resolve("agent-browser/bin/agent-browser.js");
    return { command: process.execPath, args: [script] };
  } catch {
    return { command: "agent-browser", args: [] };
  }
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

export interface AppServer {
  url: string;
  port: number;
  output(): string;
  stop(): Promise<void>;
}

/** Start the app under parent-death supervision and wait until it answers HTTP (any status). */
export async function startAppServer(spec: FrontendSpec, cwd: string, options: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<AppServer> {
  const port = await freePort();
  const command = spec.start.replaceAll("{port}", String(port));
  const url = spec.url.replaceAll("{port}", String(port));
  const child: SupervisedChild = superviseSpawn("bash", ["-c", command], { cwd, env: { ...process.env, ...options.env, PORT: String(port), BROWSER: "none" }, stdio: ["ignore", "pipe", "pipe"], maxLifetimeMs: 60 * 60_000 });
  let output = "";
  const append = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-20_000); };
  child.child.stdout?.on("data", append);
  child.child.stderr?.on("data", append);
  let exited = false;
  void child.waitExit().then(() => { exited = true; });
  const stop = async () => {
    if (!exited) {
      child.kill("SIGTERM");
      await Promise.race([child.waitExit(), new Promise((r) => setTimeout(r, 3000))]);
      if (!exited) child.kill("SIGKILL");
    }
  };
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  while (Date.now() < deadline) {
    if (exited) break;
    try {
      await fetch(url, { signal: AbortSignal.timeout(2000) });
      return { url, port, output: () => output, stop };
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  await stop();
  throw new Error(`the app did not answer at ${url} within ${Math.round((options.timeoutMs ?? 60_000) / 1000)}s${exited ? " (the start command exited)" : ""}:\n${tailText(output, 2000)}`);
}

/**
 * The reviewer's `agent-browser`: a Node wrapper (CommonJS, no package.json nearby) that pins the session, Chromium and a localhost-only allowlist,
 * resolves relative screenshot paths against the caller's directory (the agent-browser daemon has its own cwd), and appends every call to the log.
 */
export async function writeBrowserWrapper(binDir: string, config: { command: string; args: string[]; session: string; executablePath?: string; logPath: string; allowedDomains?: string; socketDir?: string }): Promise<string> {
  await mkdir(binDir, { recursive: true });
  const path = join(binDir, "agent-browser");
  const source = `#!/usr/bin/env node
// Generated by fn run (browser review). Logs every call for the controller.
const { spawn } = require("node:child_process");
const { appendFileSync } = require("node:fs");
const { resolve } = require("node:path");
const cfg = ${JSON.stringify(config)};
const typed = process.argv.slice(2);
const args = [...typed];
let file;
if (args[0] === "screenshot") {
  const i = args.findIndex((a, n) => n > 0 && !a.startsWith("-"));
  if (i > 0) file = args[i] = resolve(process.cwd(), args[i]);
}
const env = { ...process.env, AGENT_BROWSER_IDLE_TIMEOUT_MS: "600000", AGENT_BROWSER_ALLOWED_DOMAINS: cfg.allowedDomains || "localhost,127.0.0.1" };
if (cfg.executablePath) env.AGENT_BROWSER_EXECUTABLE_PATH = cfg.executablePath;
if (cfg.socketDir) env.AGENT_BROWSER_SOCKET_DIR = cfg.socketDir;
// Review traffic stays local: no Chromium background networking (component updates, safe-browsing, sync).
if (!env.AGENT_BROWSER_ARGS) env.AGENT_BROWSER_ARGS = "--disable-background-networking,--disable-component-update,--disable-sync,--disable-default-apps,--no-first-run";
const child = spawn(cfg.command, [...cfg.args, "--session", cfg.session, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
let out = "";
child.stdout.on("data", (d) => { out += d; process.stdout.write(d); });
child.stderr.on("data", (d) => { out += d; process.stderr.write(d); });
const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
child.on("close", (code) => {
  clearTimeout(timer);
  appendFileSync(cfg.logPath, JSON.stringify({ at: new Date().toISOString(), args: typed, ...(file ? { file } : {}), exit: code, output: out.slice(0, 2000) }) + "\\n");
  process.exit(code === null ? 1 : code);
});
`;
  await writeFile(path, source);
  await chmod(path, 0o755);
  return path;
}

/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:31:
agent-browser keeps its daemon socket under $HOME by default and refuses session socket paths over 103 bytes (Unix socket limit), which deep run/HOME directories exceed; each review round gets its own short socket directory under /tmp (or the system temp dir when that is short), removed afterwards.
*/
export async function shortSocketDir(): Promise<string> {
  const root = process.platform !== "win32" && tmpdir().length > 40 && existsSync("/tmp") ? "/tmp" : tmpdir();
  return mkdtemp(join(root, "fnab-"));
}

export async function readBrowserLog(logPath: string): Promise<BrowserLogEntry[]> {
  if (!existsSync(logPath)) return [];
  return (await readFile(logPath, "utf8")).split("\n").filter(Boolean).flatMap((line) => {
    try {
      return [JSON.parse(line) as BrowserLogEntry];
    } catch {
      return [];
    }
  });
}

/** Controller smoke pass through a wrapper (its own session): load, console and page errors, desktop and phone screenshots, horizontal overflow at 375px. */
export async function browserSmoke(wrapper: string, url: string, evidenceDir: string, cwd: string): Promise<BrowserSmoke> {
  const ab = (...args: string[]) => runProcess(wrapper, args, { cwd, timeoutMs: 130_000 });
  const smoke: BrowserSmoke = { url, ok: false, consoleErrors: [], pageErrors: [], screenshots: [] };
  try {
    await mkdir(evidenceDir, { recursive: true });
    await ab("set", "viewport", "1280", "800");
    const open = await ab("open", url);
    if (open.exitCode !== 0) throw new Error(`could not open ${url}: ${tailText(open.output, 500)}`);
    await ab("wait", "--load", "networkidle");
    const desktop = join(evidenceDir, "smoke-desktop.png");
    if ((await ab("screenshot", desktop)).exitCode === 0 && existsSync(desktop)) smoke.screenshots.push(desktop);
    await ab("set", "viewport", "375", "812");
    const phone = join(evidenceDir, "smoke-375px.png");
    if ((await ab("screenshot", phone)).exitCode === 0 && existsSync(phone)) smoke.screenshots.push(phone);
    const data = (output: string): Record<string, unknown> | undefined => {
      try {
        const parsed = JSON.parse(output.trim().split("\n").filter((l) => l.startsWith("{")).at(-1) ?? "") as { success?: boolean; data?: Record<string, unknown> };
        return parsed.success ? parsed.data : undefined;
      } catch {
        return undefined;
      }
    };
    const overflow = data((await ab("eval", "document.documentElement.scrollWidth > window.innerWidth + 1", "--json")).output)?.result;
    smoke.mobileOverflow = typeof overflow === "boolean" ? overflow : undefined;
    const messages = data((await ab("console", "--json")).output)?.messages;
    smoke.consoleErrors = (Array.isArray(messages) ? messages : [])
      .filter((m: { type?: string; text?: string }) => m?.type === "error" && !/favicon\.ico/i.test(String(m.text ?? "")))
      .map((m: { text?: string }) => String(m.text ?? "").slice(0, 300)).slice(0, 20);
    const errors = data((await ab("errors", "--json")).output)?.errors;
    smoke.pageErrors = (Array.isArray(errors) ? errors : []).map((e: { text?: string }) => String(e?.text ?? "").split("\n")[0]!.slice(0, 300)).slice(0, 20);
    smoke.ok = true;
  } catch (error) {
    smoke.error = error instanceof Error ? error.message : String(error);
  } finally {
    await ab("close");
  }
  return smoke;
}

export function formatSmoke(smoke: BrowserSmoke): string {
  if (!smoke.ok) return `Controller browser smoke FAILED at ${smoke.url}: ${smoke.error}`;
  return [
    `Controller browser smoke at ${smoke.url}:`,
    `- console errors: ${smoke.consoleErrors.length ? smoke.consoleErrors.join(" | ") : "none"}`,
    `- uncaught page errors: ${smoke.pageErrors.length ? smoke.pageErrors.join(" | ") : "none"}`,
    `- horizontal overflow at 375px: ${smoke.mobileOverflow === undefined ? "unknown" : smoke.mobileOverflow ? "YES (page scrolls sideways on phones)" : "no"}`,
    `- screenshots: ${smoke.screenshots.join(", ") || "none"}`,
  ].join("\n");
}

/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:12:
Evidence rule: each frontend criterion judged met must cite at least one browser command (its "browser" list) that the wrapper logged with exit 0, and the reviewer must have opened the app URL in its own session.
Citations are matched exactly (whitespace and quotes normalized, program path stripped) against the logged arguments as typed, so a reviewer cannot cite commands it did not run.
The log lives in the run directory, outside the reviewer's copy, and its path is not given to the reviewer; the reviewer has shell access, so this is integrity by isolation of knowledge, not a sandbox.
*/
export function checkBrowserEvidence(
  frontendCriteria: readonly number[],
  criteria: ReadonlyArray<{ id: number; met: boolean; browser?: string[] }>,
  log: readonly BrowserLogEntry[],
  appUrl: string,
): { downgraded: number[]; issues: string[] } {
  const norm = (command: string) => command.replace(/["']/g, "").replace(/^\S*agent-browser\s+/, "").replace(/\s+/g, " ").trim();
  const succeeded = new Set(log.filter((e) => e.exit === 0).map((e) => norm(e.args.join(" "))));
  const origin = new URL(appUrl).origin;
  const openedApp = log.some((e) => e.exit === 0 && ["open", "goto", "navigate"].includes(e.args[0] ?? "") && (e.args[1] ?? "").startsWith(origin));
  const downgraded: number[] = [];
  const issues: string[] = [];
  for (const id of frontendCriteria) {
    const result = criteria.find((c) => c.id === id);
    if (!result?.met) continue;
    const cited = (result.browser ?? []).map(norm).filter(Boolean);
    const verified = cited.filter((c) => succeeded.has(c));
    if (!openedApp || verified.length === 0) {
      downgraded.push(id);
      issues.push(`Acceptance criterion ${id} is frontend behavior but was judged met without verified browser evidence (${!openedApp ? "the reviewer never opened the app in the browser" : cited.length ? "none of the cited browser commands appear in the browser log" : "no browser commands were cited"}); exercise it with agent-browser and cite the commands.`);
    }
  }
  return { downgraded, issues };
}
