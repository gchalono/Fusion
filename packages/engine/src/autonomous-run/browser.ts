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
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { appendFile, chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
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
  /** Checks that could not be completed (after one retry); an incomplete check is not a pass. */
  incomplete: string[];
  /** Console errors for requests the localhost-only allowlist blocked (reported, not enforced). */
  blockedRequests?: string[];
  screenshots: string[];
}

export function parseFrontendSpec(raw: unknown, criteriaCount: number): FrontendSpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const start = typeof r.start === "string" ? r.start.trim() : "";
  const url = typeof r.url === "string" ? r.url.trim() : "";
  if (!start || !/^https?:\/\/(127\.0\.0\.1|localhost):\{port\}(\/|$)/.test(url)) return undefined;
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
  // FNXC:AutonomousRunBrowserReview 2026-12-21-02:39: signal the whole process group even after the shell exited, so a backgrounded server (`node server.js &`) is not orphaned holding the port.
  const stop = async () => {
    child.kill("SIGTERM");
    await Promise.race([child.waitExit(), new Promise((r) => setTimeout(r, 3000))]);
    // Always: a backgrounded server can outlive the shell and ignore SIGTERM (ESRCH from an empty group is ignored).
    child.kill("SIGKILL");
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

/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:39:
Independent review found the first design's log forgeable: the wrapper embedded the log path and the reviewer (a shell user) could append fake entries.
Now the controller is the only writer: a broker on a Unix socket (in the per-round socket directory) runs each requested agent-browser command itself and records it in memory.
The reviewer's wrapper only forwards argv and cwd to the broker, so every logged entry is a command the controller actually executed; reaching the socket directly gains nothing.
Commands calling agent-browser directly (bypassing the wrapper) are simply not logged and cannot count as evidence.
Global flags that would escape the pinned session, Chromium, allowlist or proxy (--session, --allowed-domains, --cdp, ...) are refused.
*/
/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:51:
Second independent review: a denylist of flags was not enough (short flags, subcommands such as connect, install, chat, stream, state, pdf), and agent-browser also reads ./agent-browser.json from its working directory and ~/.agent-browser/config.json, which a repository, the coder or the reviewer could use to point it at another browser, a cloud provider, a real profile or extensions.
The broker therefore allows only the subcommands and flags the reviewer prompt documents, runs agent-browser from a controller-owned directory, and pins AGENT_BROWSER_CONFIG to an empty controller-written config (which replaces both automatically discovered files).
Reviewer screenshots may be written only inside the review copy's screenshots directory (symlinks resolved), never over the controller's smoke evidence.
*/
const ALLOWED: Record<string, readonly string[]> = {
  open: [], goto: [], navigate: [], back: [], forward: [], reload: [], close: [],
  snapshot: ["-i", "--interactive", "-u", "--urls", "-c", "--compact", "-d", "--depth", "-s", "--selector"],
  click: [], dblclick: [], fill: [], type: [], press: [], select: [], check: [], uncheck: [], hover: [], focus: [], scroll: [],
  get: [], is: [], find: ["--name", "--exact"],
  wait: ["--url", "--load", "--fn", "--text", "--timeout"],
  screenshot: ["--full", "-f", "--annotate"],
  set: [], console: ["--clear"], errors: ["--clear"], eval: ["-b", "--base64"],
};

export interface BrowserBroker {
  socketPath: string;
  /** Entries in execution order; only the broker appends. */
  log: BrowserLogEntry[];
  close(): Promise<void>;
}

export interface BrowserBrokerConfig {
  command: string;
  args: string[];
  session: string;
  /** Controller-owned directory: agent-browser sockets, its working directory and the pinned empty config. */
  socketDir: string;
  executablePath?: string;
  allowedDomains?: string;
  /** Where screenshot files may be written (relative paths resolve against the caller's cwd). */
  writableRoots: string[];
  /** Also persisted here for the run record (never read back for enforcement). */
  recordPath?: string;
  /**
   * FNXC:AutonomousRunIsolation 2026-12-21-12:26: independent review (R4): agent-browser and Chromium inherited the controller's full environment, so the untrusted app's page scripts could reach the provider-billing upstream proxy and the controller's credentials.
   * The run's restricted child environment (blank credentials, scratch HOME, provider-refusing egress filter) goes underneath agent-browser's own settings.
   */
  env?: NodeJS.ProcessEnv;
}

/** Environment for agent-browser: pinned empty config, Chromium, per-round socket dir, localhost-only allowlist, no background networking. */
export function agentBrowserEnv(config: Pick<BrowserBrokerConfig, "executablePath" | "socketDir" | "allowedDomains" | "env">): NodeJS.ProcessEnv {
  return {
    ...config.env,
    AGENT_BROWSER_CONFIG: join(config.socketDir, "agent-browser.config.json"),
    AGENT_BROWSER_IDLE_TIMEOUT_MS: "600000",
    AGENT_BROWSER_ALLOWED_DOMAINS: config.allowedDomains || "localhost,127.0.0.1",
    AGENT_BROWSER_SOCKET_DIR: config.socketDir,
    ...(config.executablePath ? { AGENT_BROWSER_EXECUTABLE_PATH: config.executablePath } : {}),
    // Suppress Chromium background networking (component updates, safe-browsing, sync); best effort through launch arguments, not a security boundary.
    // FNXC:AutonomousRun 2026-12-21-08:29:
    // agent-browser launches Chromium with no start URL, so Chromium opens its default start page, which connects to www.google.com:443 even with background networking disabled.
    // The trailing about:blank is a positional start URL that replaces that page; the review then navigates to the local app as before.
    // Entries are comma-split by agent-browser (newlines do not help), so every flag must stay a single value; a multi-value --disable-features goes in the Chromium launcher instead (writeChromiumLauncher).
    // about:blank must stay the only positional entry: a second one makes headless Chromium exit ("Multiple targets are not supported in headless mode").
    AGENT_BROWSER_ARGS: "--disable-background-networking,--disable-component-update,--disable-sync,--disable-default-apps,--no-first-run,about:blank",
  };
}

/*
FNXC:AutonomousRun 2026-12-21-08:46:
Review Chromium should contact nothing but the app under test.
FNXC:AutonomousRun 2026-12-21-09:27: this is best-effort traffic suppression through Chromium launch arguments, not containment or a security boundary: it depends on agent-browser passing the arguments through and on Chromium honouring them, and does not cover direct UDP (STUN, mDNS).
Stock Chromium still reaches Google with background networking disabled and an about:blank start page: a network-time query (clients2.google.com) and search/omnibox preconnects (www.google.com:443).
Those are switched off only by features in --disable-features, which AGENT_BROWSER_ARGS cannot carry (comma-split) and which Chromium honours only once (the last occurrence wins, so a second switch would drop agent-browser's own list).
So each review round runs Chromium through a launcher script that merges every --disable-features it is given with OFFLINE_DISABLED_FEATURES into one switch, and points the component updater and the Google push service at a closed local port.
The launcher is a POSIX shell script; on Windows the real Chromium is used directly and those connections are not suppressed.
The measurement and the feature list follow the sandbox image's own Chromium wrapper (disabled with CHROMIUM_FULL_AS_SHIPPED=1 to observe stock behaviour).
*/
export const OFFLINE_DISABLED_FEATURES = ["WebUIOmniboxPopup", "WebUIOmniboxAimPopup", "WebUIReloadButton", "AimEnabled", "AutofillServerCommunication", "NetworkTimeServiceQuerying", "PreconnectToSearch", "SessionRestoreInfobar"];

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** Write the per-round Chromium launcher into `dir`; returns its path, or the real Chromium unchanged where a shell launcher cannot run (Windows). */
export async function writeChromiumLauncher(dir: string, chromium: string): Promise<string> {
  if (process.platform === "win32") return chromium;
  const path = join(dir, "chromium");
  const source = `#!/bin/sh
# fn run browser review: Chromium without unsolicited Google traffic (see writeChromiumLauncher).
features=${OFFLINE_DISABLED_FEATURES.join(",")}
for arg do
  shift
  case $arg in
    --disable-features=*) features="\${arg#*=},$features" ;;
    *) set -- "$@" "$arg" ;;
  esac
done
exec ${shellQuote(chromium)} "--component-updater=url-source=https://127.0.0.1:9/" "--gcm-mcs-endpoint=https://127.0.0.1:9" "--disable-features=$features" "$@"
`;
  await writeFile(path, source);
  await chmod(path, 0o755);
  return path;
}

/** Why a command is not allowed in browser review, or undefined when it is. */
export function refusedBrowserCommand(args: readonly string[]): string | undefined {
  const [command, ...rest] = args;
  const flags = command ? ALLOWED[command] : undefined;
  if (!command || !flags) return `"${command ?? ""}" is not an allowed browser review command (allowed: ${Object.keys(ALLOWED).join(", ")})`;
  if (command === "set" && rest[0] !== "viewport") return "only `set viewport <width> <height>` is allowed";
  const flag = rest.find((a) => /^-/.test(a) && !/^-\d/.test(a) && a !== "--json" && !flags.includes(a.split("=")[0]!));
  if (flag) return `${flag} is not allowed with ${command} in browser review`;
  return undefined;
}

/** Real path of `path`, or of its nearest existing ancestor joined with the rest. */
function realish(path: string): string {
  let head = path;
  const tail: string[] = [];
  while (!existsSync(head) && dirname(head) !== head) {
    tail.unshift(basename(head));
    head = dirname(head);
  }
  try {
    return join(realpathSync(head), ...tail);
  } catch {
    return path;
  }
}

/** Run one agent-browser command for a caller: validate, pin the session, resolve the screenshot path, execute, record. */
export async function brokerRun(config: BrowserBrokerConfig, log: BrowserLogEntry[], typed: string[], cwd: string): Promise<{ exit: number | null; output: string }> {
  const at = new Date().toISOString();
  const record = async (entry: BrowserLogEntry) => {
    log.push(entry);
    if (config.recordPath) await appendFile(config.recordPath, `${JSON.stringify(entry)}\n`).catch(() => {});
  };
  const refuse = async (reason: string) => {
    const output = `fn run: ${reason}`;
    await record({ at, args: typed, exit: 2, output });
    return { exit: 2, output };
  };
  const refused = refusedBrowserCommand(typed);
  if (refused) return refuse(refused);
  const args = [...typed];
  let file: string | undefined;
  if (args[0] === "screenshot") {
    // Usage: screenshot [selector] [path]. A path is required (agent-browser's default is its own temp directory) and must be an image inside the allowed roots.
    const index = args.map((a, n) => ({ a, n })).filter(({ a, n }) => n > 0 && !a.startsWith("-")).at(-1)?.n;
    const candidate = index === undefined ? undefined : resolvePath(cwd, args[index]!);
    if (!candidate || !/\.(png|jpe?g)$/i.test(candidate)) return refuse("screenshot needs a .png or .jpg path");
    const real = realish(candidate);
    if (!config.writableRoots.some((root) => { const r = realish(root); return real.startsWith(`${r}/`); })) return refuse(`screenshots must be saved under ${config.writableRoots.join(" or ")}`);
    file = args[index!] = real;
  }
  if (!existsSync(join(config.socketDir, "agent-browser.config.json"))) await writeFile(join(config.socketDir, "agent-browser.config.json"), "{}\n");
  const result = await runProcess(config.command, [...config.args, "--session", config.session, ...args], { cwd: config.socketDir, timeoutMs: 120_000, env: agentBrowserEnv(config) });
  const output = result.output.slice(0, 4000);
  await record({ at, args: typed, ...(file ? { file } : {}), exit: result.exitCode, output: output.slice(0, 2000) });
  return { exit: result.exitCode, output };
}

/** Start the broker: one JSON request line {args, cwd} per connection, one JSON reply line {exit, output}. Requests run one at a time. */
export async function startBrowserBroker(config: BrowserBrokerConfig): Promise<BrowserBroker> {
  const socketPath = join(config.socketDir, `broker-${config.session}.sock`);
  const log: BrowserLogEntry[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0;
  let closed = false;
  const sockets = new Set<import("node:net").Socket>();
  const reply = (socket: import("node:net").Socket, value: { exit: number | null; output: string }) => { if (!socket.destroyed) socket.end(`${JSON.stringify(value)}\n`); };
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buffer = "";
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString();
      if (buffer.length > 100_000) return socket.destroy();
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      // One request per connection.
      socket.off("data", onData);
      let request: { args?: unknown; cwd?: unknown };
      try {
        request = JSON.parse(buffer.slice(0, newline)) as { args?: unknown; cwd?: unknown };
      } catch {
        return reply(socket, { exit: 2, output: "fn run: bad request" });
      }
      // FNXC:AutonomousRunBrowserReview 2026-12-21-02:51: at most 8 queued commands, and nothing runs after close(), so a flood of background calls cannot stall the review's cleanup.
      if (closed || pending >= 8) return reply(socket, { exit: 2, output: closed ? "fn run: the browser review has ended" : "fn run: too many browser commands at once; run them one at a time" });
      const args = Array.isArray(request.args) ? request.args.map(String) : [];
      const cwd = typeof request.cwd === "string" && request.cwd.startsWith("/") ? request.cwd : config.writableRoots[0]!;
      pending += 1;
      const job = queue.then(() => (closed ? { exit: 2, output: "fn run: the browser review has ended" } : brokerRun(config, log, args, cwd)));
      queue = job.catch(() => {}).finally(() => { pending -= 1; });
      void job.then((value) => reply(socket, value), (error) => reply(socket, { exit: 1, output: String(error) }));
    };
    socket.on("data", onData);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  return {
    socketPath,
    log,
    async close() {
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** The reviewer's `agent-browser`: a CommonJS Node script that forwards argv and cwd to the broker and relays its reply. It holds no log path. */
export async function writeBrowserWrapper(binDir: string, socketPath: string): Promise<string> {
  await mkdir(binDir, { recursive: true });
  const path = join(binDir, "agent-browser");
  const source = `#!/usr/bin/env node
// Generated by fn run (browser review): forwards each command to the fn run controller, which executes and records it.
const net = require("node:net");
const socket = net.connect(${JSON.stringify(socketPath)});
let reply = "";
socket.on("connect", () => socket.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n"));
socket.on("data", (d) => { reply += d; });
socket.on("error", (e) => { process.stderr.write("agent-browser (fn run): controller unavailable: " + e.message + "\\n"); process.exit(1); });
socket.on("end", () => {
  try {
    const r = JSON.parse(reply);
    process.stdout.write(String(r.output || ""));
    process.exit(r.exit === null || r.exit === undefined ? 1 : r.exit);
  } catch { process.stderr.write("agent-browser (fn run): bad reply\\n"); process.exit(1); }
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

export type BrowserCommand = (...args: string[]) => Promise<{ exit: number | null; output: string }>;

/** Parse an agent-browser `--json` reply; undefined when the command failed or printed something else. */
function jsonData(output: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(output.trim().split("\n").filter((l) => l.startsWith("{")).at(-1) ?? "") as { success?: boolean; data?: Record<string, unknown> };
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:39:
Controller smoke pass (its own browser session): load, desktop and 375px screenshots, horizontal overflow at 375px, console errors and uncaught page errors.
A check that fails or returns unparseable output is recorded as incomplete instead of passing (review finding: the first version failed open).
*/
export async function browserSmoke(ab: BrowserCommand, url: string, evidenceDir: string): Promise<BrowserSmoke> {
  const smoke: BrowserSmoke = { url, ok: false, consoleErrors: [], pageErrors: [], incomplete: [], screenshots: [] };
  try {
    await mkdir(evidenceDir, { recursive: true });
    await ab("set", "viewport", "1280", "800");
    const open = await ab("open", url);
    if (open.exit !== 0) throw new Error(`could not open ${url}: ${tailText(open.output, 500)}`);
    // Best-effort: long-polling or streaming pages never reach network idle.
    await ab("wait", "--load", "networkidle");
    const desktop = join(evidenceDir, "smoke-desktop.png");
    if ((await ab("screenshot", desktop)).exit === 0 && existsSync(desktop)) smoke.screenshots.push(desktop);
    else smoke.incomplete.push("desktop screenshot");
    await ab("set", "viewport", "375", "812");
    const phone = join(evidenceDir, "smoke-375px.png");
    if ((await ab("screenshot", phone)).exit === 0 && existsSync(phone)) smoke.screenshots.push(phone);
    else smoke.incomplete.push("375px screenshot");
    // A check that fails is retried once before it is recorded as incomplete.
    const query = async (...args: string[]) => jsonData((await ab(...args)).output) ?? jsonData((await ab(...args)).output);
    const overflow = (await query("eval", "document.documentElement.scrollWidth > window.innerWidth + 1", "--json"))?.result;
    if (typeof overflow === "boolean") smoke.mobileOverflow = overflow;
    else smoke.incomplete.push("375px overflow check");
    const messages = (await query("console", "--json"))?.messages;
    if (Array.isArray(messages)) {
      const errorsOnly = messages.filter((m: { type?: string; text?: string }) => m?.type === "error" && !/favicon\.ico/i.test(String(m.text ?? ""))).map((m: { text?: string }) => String(m.text ?? "").slice(0, 300));
      // Requests the localhost-only allowlist blocked (CDNs, fonts) are the review sandbox's doing, not the coder's: reported, not enforced.
      const blocked = (text: string) => /ERR_BLOCKED_BY_CLIENT|ERR_ACCESS_DENIED|blocked by (the )?(domain )?allow/i.test(text);
      smoke.blockedRequests = errorsOnly.filter(blocked).slice(0, 20);
      smoke.consoleErrors = errorsOnly.filter((t) => !blocked(t)).slice(0, 20);
    } else smoke.incomplete.push("console error check");
    const errors = (await query("errors", "--json"))?.errors;
    if (Array.isArray(errors)) smoke.pageErrors = errors.map((e: { text?: string }) => String(e?.text ?? "").split("\n")[0]!.slice(0, 300)).slice(0, 20);
    else smoke.incomplete.push("page error check");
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
    ...(smoke.incomplete.length ? [`- checks that could not be completed: ${smoke.incomplete.join(", ")}`] : []),
    ...(smoke.blockedRequests?.length ? [`- requests blocked by the review's localhost-only allowlist (not counted as errors): ${smoke.blockedRequests.join(" | ")}`] : []),
    `- screenshots: ${smoke.screenshots.join(", ") || "none"}`,
  ].join("\n");
}

/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:12:
Evidence rule: each frontend criterion judged met must cite browser commands (its "browser" list) that the controller's broker executed with exit 0, and the reviewer must have opened the app URL in its own session.
Citations are matched exactly (whitespace and quotes normalized, program path stripped) against the logged arguments as typed, so a reviewer cannot cite commands it did not run.

FNXC:AutonomousRunBrowserReview 2026-12-21-02:39:
Review finding: one `open URL` cited everywhere satisfied the first rule.
Each met frontend criterion now needs at least one cited interaction or observation command (click, fill, press, snapshot, screenshot, get, eval, ...), not just navigation or viewport changes.
The standard frontend criterion also needs a cited phone-width viewport (`set viewport W H` with W <= 480).
*/
const INTERACTIONS = new Set(["click", "dblclick", "fill", "type", "press", "select", "check", "uncheck", "hover", "focus", "scroll"]);
const OBSERVATIONS = new Set(["get", "is", "find", "snapshot", "screenshot", "eval"]);

/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:51:
Second review: citing `open URL` plus `errors` (or a snapshot taken before opening the app) still passed.
Evidence is now ordered in the controller's record, after the reviewer first opened the app:
- a planner frontend criterion needs a cited interaction followed later by a cited observation of the result (get, is, find, snapshot, screenshot, eval);
- the standard criterion needs a cited phone-width `set viewport` followed later by a cited observation.
This still cannot prove the observation checked the right thing; the reviewer's judgement of what it saw remains, and the reviewer and the docs say so.
*/
export function checkBrowserEvidence(
  frontendCriteria: readonly number[],
  criteria: ReadonlyArray<{ id: number; met: boolean; browser?: string[] }>,
  log: readonly BrowserLogEntry[],
  appUrl: string,
  standardCriterion?: number,
): { downgraded: number[]; issues: string[] } {
  const norm = (command: string) => command.replace(/["']/g, "").replace(/^\S*agent-browser\s+/, "").replace(/\s+/g, " ").trim();
  const origin = new URL(appUrl).origin;
  const firstOpen = log.findIndex((e) => e.exit === 0 && ["open", "goto", "navigate"].includes(e.args[0] ?? "") && (e.args[1] ?? "").startsWith(origin));
  // Successful commands after the reviewer opened the app, in order.
  const after = firstOpen < 0 ? [] : log.map((e, index) => ({ index, exit: e.exit, command: norm(e.args.join(" ")) })).filter((e) => e.index >= firstOpen && e.exit === 0);
  const downgraded: number[] = [];
  const issues: string[] = [];
  for (const id of frontendCriteria) {
    const result = criteria.find((c) => c.id === id);
    if (!result?.met) continue;
    const cited = new Set((result.browser ?? []).map(norm).filter(Boolean));
    const runs = after.filter((e) => cited.has(e.command));
    const verb = (c: string) => c.split(" ")[0]!;
    const isPhone = (c: string) => { const m = /^set viewport (\d+) \d+/.exec(c); return Boolean(m && Number(m[1]) <= 480); };
    const observedAfter = (predicate: (c: string) => boolean) => {
      const start = runs.find((e) => predicate(e.command));
      return Boolean(start && runs.some((e) => e.index > start.index && OBSERVATIONS.has(verb(e.command))));
    };
    const standard = id === standardCriterion;
    const reason = firstOpen < 0 ? "the reviewer never opened the app in the browser"
      : !cited.size ? "no browser commands were cited"
      : !runs.length ? "none of the cited browser commands appear in the controller's browser log after the app was opened"
      : standard && !observedAfter(isPhone) ? "no cited phone-width viewport (set viewport W H with W <= 480) followed by a cited observation (snapshot, screenshot, get, eval, ...)"
      : !standard && !observedAfter((c) => INTERACTIONS.has(verb(c))) ? "no cited interaction (click, fill, press, select, ...) followed by a cited observation of its result (get, snapshot, screenshot, eval, ...)"
      : undefined;
    if (reason) {
      downgraded.push(id);
      issues.push(`Acceptance criterion ${id} is frontend behavior but was judged met without verified browser evidence (${reason}).`);
    }
  }
  return { downgraded, issues };
}
