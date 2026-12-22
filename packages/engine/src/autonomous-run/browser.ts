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
import { accessSync, chmodSync, constants as fsConstants, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { appendFile, chmod, lstat, mkdir, mkdtemp, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createConnection, createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { tailText, type CommandResult } from "./process.js";
import { commandSandbox, runSandboxed, type SandboxCapability } from "./sandbox.js";
import type { SandboxRuntime } from "./runtimes.js";

/** Planner-declared frontend: how to start the app and which acceptance criteria need browser evidence. */
export interface FrontendSpec {
  /** Shell command started in the repository root; `{port}` (and $PORT) is the port to listen on. */
  start: string;
  /** App URL with `{port}`, e.g. http://127.0.0.1:{port}/ */
  url: string;
  /** 1-based acceptance-criterion ids that are frontend behavior (the controller adds the standard frontend criterion). */
  criteria: number[];
  /** The planner's id list was missing, empty or not entirely valid operator-criterion ids (see parseFrontendSpec). */
  criteriaRejected?: true;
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
  /** Why the document-identity check failed, with the operator/planner remedy (diagnostic only; the check stays fail-closed). */
  identityNote?: string;
}

export function parseFrontendSpec(raw: unknown, criteriaCount: number): FrontendSpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const start = typeof r.start === "string" ? r.start.trim() : "";
  const url = typeof r.url === "string" ? r.url.trim() : "";
  if (!start || !/^https?:\/\/(127\.0\.0\.1|localhost):\{port\}(\/|$)/.test(url)) return undefined;
  /*
  FNXC:AutonomousRunBrowserReview 2026-12-22-19:25:
  P-09 (FA-5): browsers normalize an origin-only URL to "<origin>/", so a declared http://127.0.0.1:{port} never matched location.href and every smoke observation failed the exact document-identity check.
  Normalize to the form the browser reports; the identity check itself stays exact.
  */
  const normalizedUrl = /:\{port\}$/.test(url) ? `${url}/` : url;
  /*
  FNXC:AutonomousRunBrowser 2026-12-22-10:01:
  R-06 (release blocker): invalid ids were silently dropped, so a frontend criterion could lose its browser-evidence requirement without notice.
  The id list is accepted only as a whole: a non-empty array of integers within 1..criteriaCount (the operator criteria); otherwise `criteria` is empty and `criteriaRejected` is set so the caller fails closed.
  */
  const declared = r.criteria;
  const valid = Array.isArray(declared) && declared.length > 0
    && declared.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= criteriaCount);
  return valid ? { start, url: normalizedUrl, criteria: [...new Set(declared as number[])] } : { start, url: normalizedUrl, criteria: [], criteriaRejected: true };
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

/**
 * FNXC:AutonomousRunBrowser 2026-12-22-03:44:
 * Start the app inside its own sandbox session (no browser) and wait until it answers HTTP (any status).
 * The URL is the sandbox's own loopback: only processes in that session can reach it.
 */
export async function startAppServer(spec: FrontendSpec, cwd: string, options: { timeoutMs?: number; env?: NodeJS.ProcessEnv; capability?: SandboxCapability } = {}): Promise<AppServer> {
  const session = await startBrowserSandbox({ spec, appDir: cwd, withoutBrowser: true, capability: options.capability });
  try {
    const started = await session.startApp(options.timeoutMs ?? 60_000);
    return { url: started.url, port: started.port, output: () => started.output, stop: () => session.stop() };
  } catch (error) {
    await session.stop().catch(() => {});
    throw error;
  }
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
  /** Directory the reviewer's wrapper drops request files into (inside the reviewer's writable review copy). */
  inboxDir: string;
  /** Controller-owned directory holding replies; mounted read-only for the reviewer. */
  outboxDir: string;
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
  /** Sandboxed session that executes the commands (browser review); without one, each command gets a one-command session. */
  sandbox?: BrowserSandbox;
  /** Test seam for one-command sessions (default commandSandbox()). */
  capability?: SandboxCapability;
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

/**
 * Run one agent-browser command for a caller: validate, pin the session, resolve the screenshot path, execute inside the browser sandbox, record.
 * FNXC:AutonomousRunBrowser 2026-12-22-03:44: execution is always sandboxed; without a session in `config.sandbox` a one-command session is started and stopped around it.
 */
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
  const argv = ["--session", config.session, ...args];
  let result: { exit: number | null; output: string };
  if (config.sandbox) result = await config.sandbox.agentBrowser(argv);
  else {
    const session = await startBrowserSandbox({ agentBrowser: { command: config.command, args: config.args }, chromium: config.executablePath, writable: config.writableRoots, capability: config.capability });
    try {
      result = await session.agentBrowser(argv);
    } finally {
      await session.stop();
    }
  }
  const output = result.output.slice(0, 4000);
  await record({ at, args: typed, ...(file ? { file } : {}), exit: result.exit, output: output.slice(0, 2000) });
  return { exit: result.exit, output };
}

const REQUEST_NAME = /^req-([0-9a-f]{16,64})\.json$/;

/*
FNXC:AutonomousRunBrowser 2026-12-22-03:44:
The reviewer's shell runs in its own sandbox without sockets, so it cannot reach a broker socket.
Its wrapper drops one request file per command into an inbox inside the reviewer's writable review copy; the broker reads them (regular files only, size-capped, never through a symlink), executes them in the browser sandbox and records them in memory, which stays the only evidence source.
Replies go to a controller-owned directory that is mounted read-only into the reviewer's sandbox: the controller never writes into a path the reviewer controls, and the app under test (which sees the review copy read-only) cannot submit commands.
FNXC:AutonomousRunBrowser 2026-12-22-06:11: the app now runs from a snapshot of the review copy without the inbox, in a sandbox apart from the browser, so it cannot read pending requests either (F1).
*/
/** Start the broker: one request file {args, cwd} per command in `inboxDir`, one reply file {exit, output} in `outboxDir`. Requests run one at a time. */
export async function startBrowserBroker(config: BrowserBrokerConfig & { inboxDir: string; outboxDir: string }): Promise<BrowserBroker> {
  await mkdir(config.inboxDir, { recursive: true });
  await mkdir(config.outboxDir, { recursive: true });
  const inbox = realpathSync(config.inboxDir);
  const log: BrowserLogEntry[] = [];
  const seen = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0;
  let closed = false;
  let scanning = false;
  const reply = async (id: string, value: { exit: number | null; output: string }) => {
    const tmp = join(config.outboxDir, `.tmp-${id}`);
    await writeFile(tmp, `${JSON.stringify(value)}\n`, { flag: "wx" });
    await rename(tmp, join(config.outboxDir, `res-${id}.json`));
  };
  const readRequest = async (name: string): Promise<{ args?: unknown; cwd?: unknown } | undefined> => {
    const path = join(inbox, name);
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isFile() || info.size > 100_000) return undefined;
    const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW).catch(() => undefined);
    if (!handle) return undefined;
    try {
      return JSON.parse((await handle.readFile({ encoding: "utf8" })).slice(0, 100_000)) as { args?: unknown; cwd?: unknown };
    } catch {
      return {};
    } finally {
      await handle.close();
    }
  };
  const scan = async () => {
    if (scanning || closed) return;
    scanning = true;
    try {
      // The inbox must still be the directory the broker created; a reviewer-planted symlink is ignored.
      const dir = await lstat(inbox).catch(() => undefined);
      if (!dir?.isDirectory()) return;
      for (const name of (await readdir(inbox).catch(() => [] as string[])).sort()) {
        const id = REQUEST_NAME.exec(name)?.[1];
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const request = await readRequest(name);
        if (!request) continue;
        // FNXC:AutonomousRunBrowserReview 2026-12-21-02:51: at most 8 queued commands, and nothing runs after close(), so a flood of background calls cannot stall the review's cleanup.
        if (closed || pending >= 8) { await reply(id, { exit: 2, output: closed ? "fn run: the browser review has ended" : "fn run: too many browser commands at once; run them one at a time" }).catch(() => {}); continue; }
        const args = Array.isArray(request.args) ? request.args.map(String) : [];
        const cwd = typeof request.cwd === "string" && request.cwd.startsWith("/") ? request.cwd : config.writableRoots[0]!;
        pending += 1;
        const job = queue.then(() => (closed ? { exit: 2, output: "fn run: the browser review has ended" } : brokerRun(config, log, args, cwd)));
        queue = job.catch(() => {}).finally(() => { pending -= 1; });
        void job.then((value) => reply(id, value), (error: unknown) => reply(id, { exit: 1, output: String(error) })).catch(() => {});
      }
    } finally {
      scanning = false;
    }
  };
  const timer = setInterval(() => void scan(), 50);
  return {
    inboxDir: inbox,
    outboxDir: config.outboxDir,
    log,
    async close() {
      closed = true;
      clearInterval(timer);
    },
  };
}

/**
 * The reviewer's `agent-browser`: a Python script (the reviewer sandbox has the system interpreter, not Node) that hands argv and cwd to the broker as a request file and relays the reply.
 * It holds no log path; the controller alone records what it executed.
 */
export async function writeBrowserWrapper(binDir: string, channel: { inbox: string; outbox: string }): Promise<string> {
  await mkdir(binDir, { recursive: true });
  const path = join(binDir, "agent-browser");
  const source = `#!/usr/bin/python3 -IS
# Generated by fn run (browser review): hands each command to the fn run controller, which executes and records it.
import json, os, sys, time
INBOX = ${JSON.stringify(channel.inbox)}
OUTBOX = ${JSON.stringify(channel.outbox)}
rid = os.urandom(16).hex()
tmp = os.path.join(INBOX, ".tmp-" + rid)
try:
    with open(tmp, "x") as f:
        json.dump({"args": sys.argv[1:], "cwd": os.getcwd()}, f)
    os.rename(tmp, os.path.join(INBOX, "req-" + rid + ".json"))
except OSError as e:
    sys.stderr.write("agent-browser (fn run): controller unavailable: %s\\n" % e)
    sys.exit(1)
reply = os.path.join(OUTBOX, "res-" + rid + ".json")
deadline = time.monotonic() + 150
while time.monotonic() < deadline:
    try:
        with open(reply) as f:
            r = json.load(f)
    except (OSError, ValueError):
        time.sleep(0.05)
        continue
    sys.stdout.write(str(r.get("output") or ""))
    sys.exit(1 if r.get("exit") is None else int(r["exit"]))
sys.stderr.write("agent-browser (fn run): no reply from the controller\\n")
sys.exit(1)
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
    // Keep every observation bound to the exact controller-authorized URL and
    // the original document. A navigation with the same final URL is not safe.
    const identity = async (): Promise<string | undefined> => {
      const result = await ab("eval", "JSON.stringify({url:location.href,origin:performance.timeOrigin,history:history.length,navigation:performance.getEntriesByType('navigation').map(n=>({name:n.name,start:n.startTime,redirect:n.redirectCount,type:n.type}))})", "--json");
      if (result.exit !== 0) return undefined;
      const raw = jsonData(result.output)?.result;
      if (typeof raw !== "string") return undefined;
      try {
        const value = JSON.parse(raw) as { url?: string; origin?: number; history?: number; navigation?: Array<{ name?: string; redirect?: number; type?: string }> };
        if (value.url !== url || typeof value.origin !== "number" || !Number.isFinite(value.origin)
          || !Array.isArray(value.navigation) || value.navigation.length !== 1
          || value.navigation[0]?.name !== url || (value.navigation[0]?.redirect ?? -1) !== 0
          || typeof value.history !== "number" || value.history < 1) {
          smoke.identityNote ??= identityDiagnosis(url, value);
          return undefined;
        }
        return JSON.stringify(value);
      } catch {
        return undefined;
      }
    };
    const initial = await identity();
    if (!initial) smoke.incomplete.push("authorized initial URL, redirect or document identity");
    const observe = async (label: string, ...args: string[]) => {
      const before = await identity();
      if (!initial || before !== initial) smoke.incomplete.push(`navigation or document changed before ${label}`);
      return ab(...args);
    };
    // Best effort: long-polling pages may never reach network idle.
    await observe("load wait", "wait", "--load", "networkidle");
    const desktop = join(evidenceDir, "smoke-desktop.png");
    if ((await observe("desktop screenshot", "screenshot", desktop)).exit === 0 && existsSync(desktop)) smoke.screenshots.push(desktop);
    else smoke.incomplete.push("desktop screenshot");
    await observe("mobile viewport", "set", "viewport", "375", "812");
    const phone = join(evidenceDir, "smoke-375px.png");
    if ((await observe("375px screenshot", "screenshot", phone)).exit === 0 && existsSync(phone)) smoke.screenshots.push(phone);
    else smoke.incomplete.push("375px screenshot");
    const query = async (label: string, ...args: string[]) => {
      let r = await observe(label, ...args);
      let value = jsonData(r.output);
      if (!value) {
        r = await observe(`${label} retry`, ...args);
        value = jsonData(r.output);
      }
      return value;
    };
    const overflow = (await query("overflow", "eval", "document.documentElement.scrollWidth > window.innerWidth + 1", "--json"))?.result;
    if (typeof overflow === "boolean") smoke.mobileOverflow = overflow;
    else smoke.incomplete.push("375px overflow check");
    const messages = (await query("console", "console", "--json"))?.messages;
    if (Array.isArray(messages)) {
      const errorsOnly = messages.filter((m: { type?: string; text?: string }) => m?.type === "error" && !/favicon\.ico/i.test(String(m.text ?? ""))).map((m: { text?: string }) => String(m.text ?? "").slice(0, 300));
      const blocked = (text: string) => /ERR_BLOCKED_BY_CLIENT|ERR_ACCESS_DENIED|blocked by (the )?(domain )?allow/i.test(text);
      smoke.blockedRequests = errorsOnly.filter(blocked).slice(0, 20);
      smoke.consoleErrors = errorsOnly.filter((t) => !blocked(t)).slice(0, 20);
    } else smoke.incomplete.push("console error check");
    const errors = (await query("errors", "errors", "--json"))?.errors;
    if (Array.isArray(errors)) smoke.pageErrors = errors.map((e: { text?: string }) => String(e?.text ?? "").split("\n")[0]!.slice(0, 300)).slice(0, 20);
    else smoke.incomplete.push("page error check");
    if (!initial || (await identity()) !== initial) smoke.incomplete.push("final document identity");
    smoke.ok = true;
  } catch (error) {
    smoke.error = error instanceof Error ? error.message : String(error);
  } finally {
    await ab("close");
  }
  return smoke;
}

/**
 * FNXC:AutonomousRunBrowserReview 2026-12-22-19:25:
 * P-09 (FA-6): a client-side router that rewrites the URL during load (history.replaceState/pushState) fails the exact identity check, and the operator only saw "authorized initial URL, redirect or document identity".
 * The reviewed R2 contract treats any in-document URL change during the smoke as a navigation, and a legitimate router cannot be told apart from an attack at that moment, so the check is NOT relaxed.
 * Instead the failure is diagnosed: same document (one navigation entry named the authorized URL, no redirect) but a different same-origin href means client-side routing, and the remedy is to declare the route the app settles on as frontend.url (opening it directly satisfies the exact check).
 */
export function identityDiagnosis(url: string, value: { url?: string; navigation?: Array<{ name?: string; redirect?: number }> }): string | undefined {
  const entry = Array.isArray(value.navigation) && value.navigation.length === 1 ? value.navigation[0] : undefined;
  let authorized: URL;
  let observed: URL;
  try {
    authorized = new URL(url);
    observed = new URL(String(value.url));
  } catch {
    return undefined;
  }
  if ((entry?.redirect ?? 0) > 0) return `the browser was redirected before the page loaded (${url} -> ${observed.href}); the review only observes a document opened at the authorized URL without redirects`;
  if (entry?.name === url && observed.origin === authorized.origin && observed.href !== authorized.href) {
    return `the app changed its own URL to ${observed.href} after loading (client-side routing); declare "url": "${authorized.protocol}//${authorized.hostname}:{port}${observed.pathname}${observed.search}${observed.hash}" in the plan's frontend so the review opens that route directly`;
  }
  if (entry && entry.name !== url) return `the document was replaced by a navigation to ${String(entry.name)}`;
  return undefined;
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

export function formatSmoke(smoke: BrowserSmoke): string {
  if (!smoke.ok) return `Controller browser smoke FAILED at ${smoke.url}: ${smoke.error}${smoke.identityNote ? `\n- document identity: ${smoke.identityNote}` : ""}`;
  return [
    `Controller browser smoke at ${smoke.url}:`,
    `- console errors: ${smoke.consoleErrors.length ? smoke.consoleErrors.join(" | ") : "none"}`,
    `- uncaught page errors: ${smoke.pageErrors.length ? smoke.pageErrors.join(" | ") : "none"}`,
    `- horizontal overflow at 375px: ${smoke.mobileOverflow === undefined ? "unknown" : smoke.mobileOverflow ? "YES (page scrolls sideways on phones)" : "no"}`,
    ...(smoke.incomplete.length ? [`- checks that could not be completed: ${smoke.incomplete.join(", ")}`] : []),
    ...(smoke.blockedRequests?.length ? [`- requests blocked by the review's localhost-only allowlist (not counted as errors): ${smoke.blockedRequests.join(" | ")}`] : []),
    ...(smoke.identityNote ? [`- document identity: ${smoke.identityNote}`] : []),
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

/*
FNXC:AutonomousRunBrowser 2026-12-22-03:44:
Release requirement (D-G): every candidate-controlled or page-controlled process of browser review runs inside the verified OS sandbox (sandbox.ts), never on the host.
PID 1 of each sandbox session is RELAY_SOURCE, a fixed controller script: it accepts exactly one control connection on a unix socket in a controller-owned, bind-mounted directory, then removes the socket path, so nothing started later can take over the channel.
When the connection closes or the relay exits, the PID namespace ends and the kernel kills every descendant, after which runSandboxed removes the cgroup.
Chromium runs with --no-sandbox because its own sandbox cannot nest inside the worker policy; neither that flag, the launch arguments nor the disposable profile are a security boundary — the OS sandbox (namespaces, mounts, seccomp, cgroup) is.
There is no fallback: no verified sandbox, no agent-browser binary or no Chromium refuses the session.

FNXC:AutonomousRunBrowser 2026-12-22-06:08:
Release blocker (RC3 adversarial assessment F1-F3): the candidate app shared the browser session (PID namespace, /tmp, loopback), so it could read the relay config, drive agent-browser's daemon or Chromium's DevTools port (--remote-debugging-port=0 listens on loopback) and forge what the reviewer observed; a false approval was demonstrated.
Each round therefore runs two sandbox sessions, both started by runSandboxed with the existing network: "loopback" option:
- the app session (role "app") holds only the planner's start command, in its own PID, mount and network namespaces and its own cgroup, with a snapshot of the review copy read-only and only a socket directory and the bridge directory writable (P-09: browser-review passes a disposable execution copy writable instead; its verified reference snapshot stays unmounted);
- the browser session (role "browser") holds the agent-browser daemon and Chromium, with the controller's config, the screenshot directories and nothing of the app.
The only connectivity is a single-purpose forward: the browser relay listens on one 127.0.0.1 port in the browser namespace and pipes each accepted connection to a filesystem unix socket in the bridge directory (mounted read-only there), where the app relay connects it to the same port on its own loopback.
Connections are only ever initiated from the browser side; the app side can reach nothing but its own namespace through the socket, and loopback ports and abstract sockets do not cross namespaces.
Isolation does not make the app's rendered content trustworthy: the candidate still controls every byte it serves.
*/
const RELAY_SOURCE = String.raw`
import json, os, socket, stat, struct, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request
cfg = json.load(open(sys.argv[1]))
if os.getpid() == 1:
    # PID 1 reaps orphans and ends the namespace when the relay ends.
    worker = os.fork()
    if worker:
        while True:
            try:
                pid, status = os.wait()
            except ChildProcessError:
                os._exit(0)
            if pid == worker:
                code = os.waitstatus_to_exitcode(status)
                os._exit(code if code >= 0 else 1)
listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
listener.bind(cfg["socket"])
listener.listen(1)
listener.settimeout(cfg["acceptTimeoutS"])
try:
    conn, _ = listener.accept()
except OSError:
    sys.exit(3)
listener.close()
os.unlink(cfg["socket"])
# A peer outside this PID namespace (the controller) reports pid 0; anything started in here does not.
if struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i")))[0] != 0:
    sys.exit(4)
conn.settimeout(None)
stream = conn.makefile("rwb")
for d in ("/tmp/fusion-home", "/tmp/fusion-ab", "/tmp/fusion-ab-cwd") if cfg.get("agentBrowser") else ("/tmp/fusion-home",):
    os.makedirs(d, exist_ok=True)
app = None
log_path = "/tmp/fusion-app.log"
class RefuseRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), RefuseRedirect())
def tail(limit=4000):
    try:
        with open(log_path, "rb") as f:
            return f.read()[-limit:].decode("utf-8", "replace")
    except OSError:
        return ""

faults = {"resolution": 0, "connect": 0, "capacity": 0, "pipe": 0}
fault_lock = threading.Lock()
active_lock = threading.Lock()
active = 0
MAX_ACTIVE = 64
IDLE_S = 15
bridge_identity = None
app_bridge_identity = None
def fault(kind):
    with fault_lock:
        faults[kind] += 1
def status():
    with fault_lock:
        counts = dict(faults)
    with active_lock:
        n = active
    return {"faults": counts, "active": n}
def pinned_bridge():
    # Never connect by a pathname controlled by the candidate.
    directory, name = os.path.split(cfg["bridge"])
    fd = None
    dirfd = None
    try:
        dirfd = os.open(directory, os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW)
        fd = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=dirfd)
        di, si = os.fstat(dirfd), os.fstat(fd)
        if name in ("", ".", "..") or not stat.S_ISSOCK(si.st_mode) or si.st_dev != di.st_dev:
            raise OSError("invalid bridge socket")
        if bridge_identity is None or (si.st_dev, si.st_ino) != bridge_identity:
            raise OSError("bridge socket identity differs from controller-pinned endpoint")
        peer = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        peer.settimeout(10)
        try:
            peer.connect("/proc/self/fd/%d" % fd)
        except OSError:
            peer.close()
            raise
        peer.settimeout(None)
        return peer
    except OSError:
        fault("resolution")
        raise
    finally:
        if fd is not None:
            os.close(fd)
        if dirfd is not None:
            os.close(dirfd)
def bridge_pipe(client, upstream):
    # Bidirectional bounded copy. A normal TCP half-close must not truncate
    # the response travelling in the opposite direction.
    last = [time.monotonic()]
    abort = threading.Event()
    def stop_pair():
        abort.set()
        for peer in (client, upstream):
            try:
                peer.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
    def move(source, target):
        try:
            source.settimeout(1)
            target.settimeout(1)
            while not abort.is_set():
                try:
                    data = source.recv(65536)
                except socket.timeout:
                    if time.monotonic() - last[0] > IDLE_S:
                        stop_pair()
                        return
                    continue
                if not data:
                    try:
                        target.shutdown(socket.SHUT_WR)
                    except OSError:
                        pass
                    return
                last[0] = time.monotonic()
                target.sendall(data)
                last[0] = time.monotonic()
        except OSError:
            if not abort.is_set():
                fault("pipe")
                stop_pair()
    worker = threading.Thread(target=move, args=(upstream, client), daemon=True)
    worker.start()
    try:
        move(client, upstream)
        worker.join(timeout=IDLE_S + 3)
        if worker.is_alive():
            stop_pair()
            worker.join(timeout=2)
    finally:
        stop_pair()
        for peer in (client, upstream):
            peer.close()
        global active
        with active_lock:
            active -= 1
def serve(server, connect):
    def loop():
        global active
        while True:
            try:
                client, _ = server.accept()
            except OSError:
                return
            with active_lock:
                admitted = active < MAX_ACTIVE
                if admitted:
                    active += 1
            if not admitted:
                fault("capacity")
                client.close()
                continue
            def handle(peer):
                global active
                try:
                    upstream = connect()
                except OSError:
                    fault("connect")
                    peer.close()
                    with active_lock:
                        active -= 1
                    return
                bridge_pipe(peer, upstream)
            # Admit or refuse in the accept loop. Connection establishment must
            # not stall subsequent admission or the 65th capacity refusal.
            threading.Thread(target=handle, args=(client,), daemon=True).start()
    worker = threading.Thread(target=loop, daemon=True)
    worker.start()
    return worker
def answers(url):
    try:
        with opener.open(urllib.request.Request(url, headers={"Cache-Control": "no-cache, no-store", "Pragma": "no-cache"}), timeout=2) as response:
            return response.geturl() == url
    except urllib.error.HTTPError as error:
        return error.geturl() == url and not (300 <= error.code < 400)
    except Exception:
        return False
def origin(u):
    parts = urllib.parse.urlsplit(u)
    return (parts.scheme, parts.hostname, parts.port)
def startup_probe(url):
    # Like answers(), but reports a redirect target instead of refusing it (start only; health probes keep refusing 3xx).
    try:
        with opener.open(urllib.request.Request(url, headers={"Cache-Control": "no-cache, no-store", "Pragma": "no-cache"}), timeout=2) as response:
            return ("answered", response.geturl() == url)
    except urllib.error.HTTPError as error:
        if 300 <= error.code < 400:
            return ("redirect", error.headers.get("Location") or "")
        return ("answered", error.geturl() == url)
    except Exception:
        return ("down", None)
def start(port, timeout_s):
    # App role: the planner's start command on the port the browser side chose, plus the bridge socket that connects to it.
    global app, app_bridge_thread, app_bridge_identity
    url = cfg["url"].replace("{port}", str(port))
    env = dict(cfg["appEnv"], PORT=str(port), BROWSER="none")
    if cfg.get("bridge"):
        bridge = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        bridge.bind(cfg["bridge"])
        bridge.listen(64)
        identity = os.stat(cfg["bridge"], follow_symlinks=False)
        app_bridge_identity = (identity.st_dev, identity.st_ino)
        app_bridge_thread = serve(bridge, lambda: socket.create_connection(("127.0.0.1", port), timeout=10))
    app = subprocess.Popen(["/bin/sh", "-c", cfg["start"].replace("{port}", str(port))], cwd=cfg["appDir"], env=env, stdin=subprocess.DEVNULL, stdout=open(log_path, "wb"), stderr=subprocess.STDOUT, start_new_session=True)
    deadline = time.monotonic() + timeout_s
    # P-09 (FA-4): an app whose entry URL redirects (e.g. / -> /app/ or /login) used to time out as "did not answer".
    # Follow at most 5 same-origin redirects and report the final URL; a cross-origin target fails at once, naming it.
    current, hops = url, 0
    while time.monotonic() < deadline:
        kind, value = startup_probe(current)
        if kind == "answered" and value:
            return {"ok": True, "url": current, "port": port, "output": tail(), "bridgeIdentity": list(app_bridge_identity) if app_bridge_identity else None}
        if kind == "redirect":
            target = urllib.parse.urljoin(current, value)
            if not value or origin(target) != origin(url):
                return {"ok": False, "url": url, "port": port, "exited": False, "redirect": value or "(no Location header)", "crossOrigin": True, "output": tail()}
            hops += 1
            if hops > 5 or target == current:
                return {"ok": False, "url": url, "port": port, "exited": False, "redirect": target, "redirectLoop": True, "output": tail()}
            current = target
            continue
        if app.poll() is not None:
            return {"ok": False, "url": url, "port": port, "exited": True, "output": tail()}
        time.sleep(0.3)
    return {"ok": False, "url": url, "port": port, "exited": False, "output": tail()}
def forward():
    # Browser role: one loopback port in this namespace, piped to the app's bridge socket.
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.bind(("127.0.0.1", 0))
    server.listen(64)
    global forward_server
    forward_server = server
    global forward_thread
    forward_thread = serve(server, pinned_bridge)
    return {"port": server.getsockname()[1]}
def agent_browser(args, timeout_s):
    try:
        r = subprocess.run([cfg["agentBrowser"], *args], cwd="/tmp/fusion-ab-cwd", env=cfg["abEnv"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout_s)
        return {"exit": r.returncode, "output": r.stdout[-8000:].decode("utf-8", "replace")}
    except subprocess.TimeoutExpired as e:
        return {"exit": None, "output": (e.output or b"")[-8000:].decode("utf-8", "replace") + "\n(timed out)"}
    except OSError as e:
        return {"exit": 127, "output": "cannot run agent-browser: %s" % e}
forwarded = False
forward_server = None
forward_thread = None
app_bridge_thread = None
while True:
    line = stream.readline(1 << 20)
    if not line:
        break
    try:
        req = json.loads(line)
        op = req.get("op")
        if op == "start" and app is None and cfg.get("start") and isinstance(req.get("port"), int):
            reply = start(req["port"], float(req.get("timeoutS", 90)))
        elif op == "forward" and not forwarded and cfg.get("bridge") and cfg.get("agentBrowser"):
            forwarded = True
            reply = forward()
        elif op == "pin" and cfg.get("agentBrowser") and bridge_identity is None and isinstance(req.get("identity"), list) and len(req["identity"]) == 2 and all(type(x) is int and x >= 0 for x in req["identity"]):
            bridge_identity = tuple(req["identity"])
            reply = {"ok": True}
        elif op == "probe" and cfg.get("agentBrowser") and isinstance(req.get("url"), str):
            reply = {"ok": answers(req["url"])}
        elif op == "health":
            healthy = (app is not None and app.poll() is None and (not cfg.get("bridge") or (app_bridge_thread is not None and app_bridge_thread.is_alive()))) if cfg.get("start") else (forwarded and forward_server is not None and forward_server.fileno() >= 0 and forward_thread is not None and forward_thread.is_alive())
            if healthy and cfg.get("start") and app_bridge_identity is not None:
                try:
                    identity = os.stat(cfg["bridge"], follow_symlinks=False)
                    healthy = (identity.st_dev, identity.st_ino) == app_bridge_identity and stat.S_ISSOCK(identity.st_mode)
                except OSError:
                    healthy = False
            if healthy and cfg.get("agentBrowser") and cfg.get("bridge"):
                try:
                    identity = os.stat(cfg["bridge"], follow_symlinks=False)
                    healthy = bridge_identity is not None and (identity.st_dev, identity.st_ino) == bridge_identity and stat.S_ISSOCK(identity.st_mode)
                except OSError:
                    healthy = False
            # FNXC:AutonomousRunBrowser 2026-12-22-09:17: The fresh end-to-end probe runs even when a liveness or identity check already failed, so a lost or substituted bridge endpoint is also refused by the pinned connector and counted as a bridge fault (qualified-host run at 5f28077fa recorded zero faults for a removed socket).
            if isinstance(req.get("url"), str):
                healthy = answers(req["url"]) and healthy
            reply = {"ok": bool(healthy), **status()}
        elif op == "ab" and cfg.get("agentBrowser") and isinstance(req.get("args"), list):
            reply = agent_browser([str(a) for a in req["args"]], float(req.get("timeoutS", 120)))
        elif op == "output" and cfg.get("start"):
            reply = {"output": tail()}
        elif op == "stop":
            break
        else:
            reply = {"error": "unsupported request"}
    except Exception as e:
        reply = {"error": "relay: %s" % e}
    reply["id"] = req.get("id") if isinstance(req, dict) else None
    stream.write((json.dumps(reply) + "\n").encode())
    stream.flush()
`;

/** Directories every sandboxed command already sees read-only (sandbox.ts); mounting a path below them again is neither needed nor allowed. */
const SYSTEM_VISIBLE = /^\/(usr\/bin|usr\/lib|usr\/lib64|bin|lib|lib64)(\/|$)/;

/**
 * The agent-browser native executable the sandbox runs (the npm launcher is a Node script, and Node is not part of the sandbox).
 * Mirrors agent-browser's own launcher: `bin/agent-browser-<os>-<arch>` next to `bin/agent-browser.js`, made executable as that launcher does.
 */
export function nativeAgentBrowser(ab: { command: string; args: string[] }): string {
  const launcher = ab.args[0] ?? ab.command;
  let binary = ab.args.length && /agent-browser\.js$/.test(launcher) ? undefined : ab.command;
  if (!binary) {
    const os = process.platform === "linux" ? (existsSync("/lib/ld-musl-x86_64.so.1") || existsSync("/lib/ld-musl-aarch64.so.1") ? "linux-musl" : "linux") : process.platform;
    const cpu = process.arch === "x64" ? "x64" : process.arch === "arm64" ? "arm64" : process.arch;
    binary = join(dirname(launcher), `agent-browser-${os}-${cpu}${process.platform === "win32" ? ".exe" : ""}`);
  }
  if (!binary.includes("/")) {
    const found = (process.env.PATH ?? "").split(":").map((dir) => join(dir, binary!)).find((p) => existsSync(p));
    if (!found) throw new Error(`agent-browser is not available (${binary})`);
    binary = found;
  }
  if (!existsSync(binary)) throw new Error(`agent-browser is not available (${binary})`);
  const real = realpathSync(binary);
  try {
    accessSync(real, fsConstants.X_OK);
  } catch {
    try {
      chmodSync(real, 0o755);
    } catch (error) {
      throw new Error(`agent-browser at ${real} is not executable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return real;
}

/** Read-only mount that makes `chromium` (and a Playwright launcher's sibling files) visible inside the sandbox; undefined when the system mounts already cover it. */
export function chromiumMount(chromium: string): string | undefined {
  const real = realpathSync(chromium);
  const playwright = /^(.+?)\/(chromium(?:_headless_shell)?-\d+)\//.exec(real);
  const dir = playwright ? playwright[1]! : dirname(real);
  return SYSTEM_VISIBLE.test(dir) ? undefined : dir;
}

export interface BrowserSandboxOptions {
  /** Planner frontend; without it the session can only run agent-browser commands. */
  spec?: FrontendSpec;
  /** Directory the app starts in (a snapshot of the review copy); mounted read-only into the app sandbox only, unless `appWritable`. */
  appDir?: string;
  /**
   * FNXC:AutonomousRunBrowser 2026-12-22-19:45:
   * P-09 (FA-3): dev servers write inside their project at startup (Vite node_modules/.vite, Next .next, Svelte .svelte-kit), so a read-only app directory made them exit before answering.
   * When true, `appDir` is mounted writable in the app sandbox only. Callers pass a disposable execution copy, never the review copy or the verified reference snapshot; the browser sandbox never sees it.
   */
  appWritable?: boolean;
  /** How agent-browser is invoked on the host; only its native executable is mounted. Omitted with `withoutBrowser`. */
  agentBrowser?: { command: string; args: string[] };
  withoutBrowser?: boolean;
  /** Chromium to use (default findChromium()); null stands for a host without Chromium (test seam). */
  chromium?: string | null;
  /** Directories the browser may write (screenshots); mounted into the browser sandbox only. Nothing else is writable. */
  writable?: string[];
  /** Directories replaced by an empty tmpfs in both sandboxes (the controller's run directory). */
  hide?: string[];
  /** Test seam: the verified sandbox (default commandSandbox()). */
  capability?: SandboxCapability;
  /** Hard lifetime of each sandbox session (default 60 minutes). */
  maxLifetimeMs?: number;
  /** Test seam: the controller directory holding the app forward socket (default: a fresh private directory, removed on stop). */
  bridgeDir?: string;
  /**
   * FNXC:AutonomousRunBrowser 2026-12-22-18:56:
   * P-07 approved Node/package-manager runtime (runtimes.ts prepareNodeRuntime), ported onto the restricted-release two-sandbox design when the RC was merged into the production line.
   * It binds only in the app sandbox (its PATH and env reach the start command); the browser sandbox never receives it.
   */
  runtime?: SandboxRuntime;
}

export interface BrowserSandbox {
  /** Start the planner's app in its own sandbox, open the forward from the browser sandbox and wait until the app answers HTTP (any status) through it. Rejects with the app's output on failure. */
  startApp(timeoutMs?: number): Promise<{ url: string; port: number; output: string }>;
  /** The app's combined output so far (candidate-controlled text). */
  appOutput(): Promise<string>;
  health(url: string): Promise<{ ok: boolean; faults: Record<string, number>; error?: string }>;
  /** Run one agent-browser command (arguments after the program) inside the browser sandbox. */
  agentBrowser(args: string[], timeoutMs?: number): Promise<{ exit: number | null; output: string }>;
  /** End both sessions and confirm that their processes and cgroups are gone; rejects when that cannot be confirmed. */
  stop(): Promise<void>;
}

interface RelaySession {
  request(body: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>;
  stop(): Promise<void>;
}

/** One runSandboxed launch whose PID 1 is RELAY_SOURCE, connected over a single-accept unix socket (see the FNXC block above RELAY_SOURCE). */
async function startRelaySession(capability: SandboxCapability, configure: (ro: string) => Promise<Record<string, unknown>>,
  mounts: { writable: string[]; readOnly: string[]; hide: string[] }, maxLifetimeMs: number, runtime?: SandboxRuntime): Promise<RelaySession> {
  const control = await shortSocketDir();
  const ro = join(control, "ro");
  const sock = join(control, "sock");
  let connection: Socket | undefined;
  let exited: Promise<CommandResult> | undefined;
  let settled: { result?: CommandResult; error?: unknown } | undefined;
  const cleanup = async (): Promise<void> => {
    connection?.destroy();
    try {
      if (exited) {
        const outcome = await Promise.race([exited.then(() => "exited", (error: unknown) => error), new Promise((resolve) => setTimeout(resolve, 20_000, "timeout"))]);
        if (outcome === "timeout") throw new Error("the browser sandbox did not exit within 20s of being stopped");
        if (outcome !== "exited") throw outcome instanceof Error ? outcome : new Error(String(outcome));
      }
    } finally {
      await rm(control, { recursive: true, force: true }).catch(() => {});
    }
  };
  try {
    await mkdir(ro);
    await mkdir(sock);
    const socketPath = join(sock, "relay.sock");
    const config = { ...await configure(ro), socket: socketPath, acceptTimeoutS: 30 };
    const configPath = join(ro, "relay.json");
    await writeFile(configPath, `${JSON.stringify(config)}\n`);
    await writeFile(join(ro, "relay.py"), RELAY_SOURCE);
    exited = runSandboxed(capability, `exec /usr/bin/python3 -I -S ${shellQuote(join(ro, "relay.py"))} ${shellQuote(configPath)}`, {
      cwd: sock, writable: [sock, ...mounts.writable], readOnly: [ro, ...mounts.readOnly], hide: mounts.hide, network: "loopback",
      ...(runtime ? { runtime } : {}),
    }, { timeoutMs: maxLifetimeMs, maxOutputChars: 8000 });
    void exited.then((result) => { settled = { result }; }, (error: unknown) => { settled = { error }; });
    const deadline = Date.now() + 30_000;
    while (!existsSync(socketPath)) {
      if (settled) throw new Error(`the browser sandbox exited before it was ready: ${settled.error ? String(settled.error) : tailText(settled.result!.output, 1500)}`);
      if (Date.now() > deadline) throw new Error("the browser sandbox did not become ready within 30s");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    connection = await new Promise<Socket>((resolve, reject) => {
      const socket = createConnection(socketPath, () => resolve(socket));
      socket.once("error", reject);
    });
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }
  const socket = connection;
  let buffer = "";
  let nextId = 0;
  const waiting = new Map<number, (reply: Record<string, unknown>) => void>();
  const fail = () => { for (const resolve of waiting.values()) resolve({ error: "the browser sandbox closed the connection" }); waiting.clear(); };
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      try {
        const reply = JSON.parse(line) as Record<string, unknown>;
        const resolve = waiting.get(reply.id as number);
        waiting.delete(reply.id as number);
        resolve?.(reply);
      } catch {
        // A malformed line answers nothing; its caller times out.
      }
    }
  });
  socket.on("close", fail);
  socket.on("error", fail);
  let stopping: Promise<void> | undefined;
  return {
    request: (body, timeoutMs) => new Promise<Record<string, unknown>>((resolve) => {
      const id = ++nextId;
      const timer = setTimeout(() => { waiting.delete(id); resolve({ error: `no reply from the browser sandbox within ${Math.round(timeoutMs / 1000)}s` }); }, timeoutMs);
      waiting.set(id, (reply) => { clearTimeout(timer); resolve(reply); });
      if (socket.destroyed) return waiting.get(id)!({ error: "the browser sandbox is not running" });
      socket.write(`${JSON.stringify({ ...body, id })}\n`);
    }),
    stop: () => stopping ??= cleanup(),
  };
}

/** Start one browser-review round: an app sandbox and a browser sandbox joined only by the app forward (see the FNXC block above RELAY_SOURCE). */
export async function startBrowserSandbox(options: BrowserSandboxOptions): Promise<BrowserSandbox> {
  const capability = options.capability ?? await commandSandbox();
  if (capability.kind === "none") throw new Error(`browser review refused: no verified OS sandbox (${capability.reason ?? "unavailable"}); browser review never runs on the host`);
  const binary = options.withoutBrowser ? undefined : nativeAgentBrowser(options.agentBrowser ?? resolveAgentBrowser());
  const chromium = options.withoutBrowser ? undefined : options.chromium === null ? undefined : options.chromium ?? findChromium();
  if (!options.withoutBrowser && !chromium) throw new Error("browser review refused: no Chromium found (set AGENT_BROWSER_EXECUTABLE_PATH or install Playwright's Chromium)");
  const lifetime = options.maxLifetimeMs ?? 60 * 60_000;
  const hide = (options.hide ?? []).filter((p) => existsSync(p)).map((p) => realpathSync(p));
  const appDir = options.appDir ? realpathSync(options.appDir) : undefined;
  const appEnv = { PATH: "/usr/bin:/bin", HOME: "/tmp/fusion-home", TMPDIR: "/tmp", LANG: "C.UTF-8", CI: "1" };
  // P-07: only the app sandbox sees the approved runtime; the browser sandbox keeps the base environment.
  const appRunEnv = options.runtime
    ? { PATH: `${options.runtime.bin}:/usr/bin:/bin`, ...options.runtime.env, HOME: "/tmp/fusion-home", TMPDIR: "/tmp", LANG: "C.UTF-8", CI: "1" }
    : appEnv;
  // The bridge directory holds only the app side's socket: writable in the app sandbox, read-only in the browser sandbox.
  const bridge = options.spec && binary ? (options.bridgeDir ? realpathSync(options.bridgeDir) : await shortSocketDir()) : undefined;
  const bridgeSocket = bridge ? join(bridge, "app.sock") : undefined;
  const starts: Array<Promise<RelaySession> | undefined> = [
    options.spec ? startRelaySession(capability, async () => ({ start: options.spec!.start, url: options.spec!.url, appDir: appDir ?? "/tmp", appEnv: appRunEnv, bridge: bridgeSocket }),
      { writable: [...(bridge ? [bridge] : []), ...(appDir && options.appWritable ? [appDir] : [])], readOnly: appDir && !options.appWritable ? [appDir] : [], hide }, lifetime, options.runtime) : undefined,
    binary && chromium ? startRelaySession(capability, async (ro) => {
      await writeFile(join(ro, "agent-browser.config.json"), "{}\n");
      await writeFile(join(ro, "fonts.conf"), `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig><dir>/usr/share/fonts</dir><cachedir>/tmp/fusion-home/.cache/fontconfig</cachedir></fontconfig>\n`);
      const env = agentBrowserEnv({ socketDir: "/tmp/fusion-ab", executablePath: await writeChromiumLauncher(ro, chromium) });
      return {
        agentBrowser: binary, bridge: bridgeSocket,
        abEnv: {
          ...appEnv, ...env, AGENT_BROWSER_CONFIG: join(ro, "agent-browser.config.json"), FONTCONFIG_FILE: join(ro, "fonts.conf"),
          // Chromium's own sandbox cannot start inside the worker policy (no new namespaces); the OS sandbox around it is the boundary.
          AGENT_BROWSER_ARGS: `--no-sandbox,${env.AGENT_BROWSER_ARGS}`,
          XDG_CONFIG_HOME: "/tmp/fusion-home/.config", XDG_CACHE_HOME: "/tmp/fusion-home/.cache",
        },
      };
    }, {
      writable: [...new Set((options.writable ?? []).map((p) => realpathSync(p)))],
      readOnly: [...(SYSTEM_VISIBLE.test(dirname(binary)) ? [] : [dirname(binary)]), ...[chromiumMount(chromium)].filter((m): m is string => !!m), ...(bridge ? [bridge] : [])],
      hide,
    }, lifetime) : undefined,
  ];
  const results = await Promise.allSettled(starts.map((s) => s ?? Promise.resolve(undefined)));
  const sessions = results.flatMap((r) => r.status === "fulfilled" && r.value ? [r.value] : []);
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= (async () => {
    const outcomes = await Promise.allSettled(sessions.map((s) => s.stop()));
    if (bridge && !options.bridgeDir) await rm(bridge, { recursive: true, force: true }).catch(() => {});
    const failed = outcomes.find((o): o is PromiseRejectedResult => o.status === "rejected");
    if (failed) throw failed.reason;
  })();
  const refused = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (refused) {
    await stop().catch(() => {});
    throw refused.reason;
  }
  const app = results[0]!.status === "fulfilled" ? results[0].value : undefined;
  const browser = results[1]!.status === "fulfilled" ? results[1].value : undefined;
  return {
    async startApp(timeoutMs = 90_000) {
      if (!options.spec || !app) throw new Error("no frontend to start");
      let port: number;
      if (browser) {
        const opened = await browser.request({ op: "forward" }, 10_000);
        if (opened.error || typeof opened.port !== "number") throw new Error(`the browser sandbox could not open the app forward: ${String(opened.error ?? "no port")}`);
        port = opened.port;
      } else port = await freePort();
      const reply = await app.request({ op: "start", port, timeoutS: timeoutMs / 1000 }, timeoutMs + 10_000);
      if (reply.error) throw new Error(String(reply.error));
      if (!reply.ok && reply.crossOrigin) throw new Error(`the app redirected ${String(reply.url)} to ${String(reply.redirect)}, outside its own origin; the browser review only opens the app's loopback origin, so declare the frontend URL with the host and port the app redirects to, or serve the page without the redirect:\n${tailText(String(reply.output ?? ""), 2000)}`);
      if (!reply.ok && reply.redirectLoop) throw new Error(`the app at ${String(reply.url)} redirected more than 5 times or in a loop (last target ${String(reply.redirect)}):\n${tailText(String(reply.output ?? ""), 2000)}`);
      if (!reply.ok) throw new Error(`the app did not answer at ${String(reply.url)} within ${Math.round(timeoutMs / 1000)}s${reply.exited ? " (the start command exited)" : ""}:\n${tailText(String(reply.output ?? ""), 2000)}`);
      const url = String(reply.url);
      // P-09: the app relay runs beside candidate code, so the URL it reports after following startup redirects is accepted only within the authorized origin; the browser relay then re-probes it directly (3xx refused).
      const authorized = options.spec.url.replace("{port}", String(port));
      if (!sameOrigin(url, authorized)) throw new Error(`the app relay reported ${url}, outside the authorized origin of ${authorized}`);
      if (browser) {
        const identity = reply.bridgeIdentity;
        if (!Array.isArray(identity) || identity.length !== 2 || identity.some((v) => !Number.isSafeInteger(v) || v < 0)) {
          throw new Error("the app relay did not attest its bound bridge socket identity");
        }
        const pinned = await browser.request({ op: "pin", identity }, 10_000);
        if (pinned.ok !== true) throw new Error(`the browser relay refused the app endpoint identity: ${String(pinned.error ?? "no acknowledgement")}`);
        const probe = await browser.request({ op: "probe", url }, 15_000);
        if (!probe.ok) throw new Error(`the app answered inside its sandbox but not through the forward to the browser sandbox (${url}): ${String(probe.error ?? "no answer")}`);
      }
      return { url, port, output: String(reply.output ?? "") };
    },
    async health(url) {
      if (!app) return { ok: false, faults: {}, error: "app sandbox absent" };
      try {
        const a = await app.request({ op: "health", url }, 10_000);
        const b = browser ? await browser.request({ op: "health", url }, 10_000) : { ok: true, faults: {} };
        // The B probe itself traverses the A forward; sample A again afterward
        // so any fault raised by that request is not missed.
        const finalA = await app.request({ op: "health" }, 10_000);
        const faults: Record<string, number> = {};
        for (const side of [finalA, b]) {
          const counts = side.faults;
          if (counts && typeof counts === "object") for (const [key, value] of Object.entries(counts)) faults[key] = (faults[key] ?? 0) + Number(value);
        }
        return { ok: a.ok === true && b.ok === true && finalA.ok === true && Object.values(faults).every((n) => n === 0), faults,
          ...((a.error || b.error) ? { error: String(a.error ?? b.error) } : {}) };
      } catch (error) {
        return { ok: false, faults: {}, error: String(error) };
      }
    },
    async appOutput() {
      if (!app) return "";
      const reply = await app.request({ op: "output" }, 10_000);
      return String(reply.output ?? reply.error ?? "");
    },
    async agentBrowser(args, timeoutMs = 120_000) {
      if (!browser) return { exit: 1, output: "fn run: this session has no browser" };
      const reply = await browser.request({ op: "ab", args, timeoutS: timeoutMs / 1000 }, timeoutMs + 10_000);
      if (reply.error) return { exit: 1, output: `fn run: ${String(reply.error)}` };
      return { exit: reply.exit === null || reply.exit === undefined ? null : Number(reply.exit), output: String(reply.output ?? "") };
    },
    stop,
  };
}
