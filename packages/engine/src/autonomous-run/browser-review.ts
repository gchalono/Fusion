/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:26:
Review-round orchestration for frontend changes (building blocks in browser.ts).
A planner-declared frontend adds the standard frontend criterion; the planner's frontend criteria (operator criterion ids, see setupFrontend) plus that one need browser evidence.
Each probe review round starts the app in the reviewer's disposable copy, runs the controller smoke pass, gives the reviewer a logged agent-browser wrapper, and afterwards enforces evidence:
- the app failing to start, or the smoke pass failing to load it, makes every frontend criterion unmet;
- uncaught page errors or horizontal overflow at 375px seen by the smoke pass make the standard frontend criterion unmet (controller evidence is authoritative, like the behavioral differential);
- a frontend criterion judged met without cited, logged, successful browser commands is unmet.
Screenshots (smoke and reviewer) and the command log are kept under <runDir>/review-<round>/browser.

FNXC:AutonomousRunBrowserReview 2026-12-21-02:39:
Independent review fixes:
- the reviewer's commands run through a controller broker (browser.ts) whose in-memory log is the only evidence source; the evidence directory is cleared at the start of each attempt so a resumed round never reuses an earlier attempt's log;
- missing citations are first sent back to the same reviewer session once (`evidenceRequest`) instead of costing the coder a revision round; only what is still unverified afterwards is enforced;
- smoke failures, incomplete smoke checks and console errors are enforced on the standard criterion;
- browser review is disabled up front with a reason when agent-browser or Chromium is unavailable, instead of failing every round;
- every resource (broker, both browser sessions, app server, socket directory) is released by stop(), which pipeline calls in a finally block that also covers reviewer start-up failures.
`--no-browser-review` (browserReview: false) is the baseline: no frontend criterion, no browser; static review cannot run a browser, so it is recorded as disabled too.
*/
import { createReadStream, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { basename, join } from "node:path";
import { brokerRun, browserSmoke, checkBrowserEvidence, findChromium, formatSmoke, nativeAgentBrowser, parseFrontendSpec, resolveAgentBrowser, startBrowserBroker, startBrowserSandbox, writeBrowserWrapper, type BrowserBroker, type BrowserLogEntry, type BrowserSandbox, type BrowserSmoke, type FrontendSpec } from "./browser.js";
import type { SandboxCapability } from "./sandbox.js";
import type { SandboxRuntime } from "./runtimes.js";
import { browserReviewAddendum, FRONTEND_CRITERION, type Plan, type ReviewVerdict } from "./prompts.js";

export interface FrontendState {
  spec?: FrontendSpec;
  /** 1-based criteria that need browser evidence (planner's frontend criteria plus the standard frontend criterion). */
  criteria: number[];
  /** Id of the standard frontend criterion. */
  standardCriterion?: number;
  disabledReason?: string;
  /** Why the planner's frontend ids were replaced by every operator criterion (fail closed, R-06). */
  criteriaFallback?: string;
  /** Spec-only run (no operator oracle): each browser criterion other than the standard one needs a stated, controller-verified observed state (checkBrowserEvidence). */
  requireObserved?: boolean;
}

export interface BrowserReviewRecord {
  round: number;
  url?: string;
  error?: string;
  smoke?: BrowserSmoke;
  /** Reviewer browser commands executed by the broker, and how many succeeded. */
  commands: number;
  succeeded: number;
  /** Sum of relay-side fault counters at final health (zero required for approval). */
  bridgeFaults?: Record<string, number>;
  /** Criteria the reviewer was asked to back with evidence before the verdict was enforced. */
  evidenceRequested?: number[];
  /** Criteria the controller turned unmet, and why. */
  downgraded: number[];
  issues: string[];
  evidenceDir: string;
  screenshots: string[];
}

/** Whether this host can run browser review; a reason when it cannot. */
export function browserToolingProblem(agentBrowser: { command: string; args: string[] } | undefined, env: NodeJS.ProcessEnv = process.env, chromium: (env: NodeJS.ProcessEnv) => string | undefined = findChromium): string | undefined {
  const ab = agentBrowser ?? resolveAgentBrowser(env);
  const launcher = ab.args[0] ?? ab.command;
  if (launcher.includes("/") ? !existsSync(launcher) : !(env.PATH ?? "").split(":").some((dir) => dir && existsSync(join(dir, launcher)))) return `agent-browser is not available (${launcher})`;
  // FNXC:AutonomousRunBrowser 2026-12-22-03:44: the sandbox runs agent-browser's native executable, so it must exist next to the launcher.
  try {
    nativeAgentBrowser(ab);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  if (!chromium(env)) return "no Chromium found (set AGENT_BROWSER_EXECUTABLE_PATH or install Playwright's Chromium)";
  return undefined;
}

/**
 * Validate the planner's frontend declaration and add the standard frontend criterion when browser review will run.
 * FNXC:AutonomousRunBrowser 2026-12-22-03:44: missing tooling no longer disables browser review here (that silently fell back to code reading); the caller refuses the run with frontendRefusal.
 */
/*
FNXC:AutonomousRunBrowser 2026-12-22-10:01:
R-06 (release blocker, DealSpec #23 register): pipeline.plan() replaces the planner's acceptance criteria with the operator's behavioral criteria followed by STANDARD_CRITERIA, so the planner's frontend ids no longer named the criteria it meant; out-of-range ids were dropped and in-range ids were misattached (e.g. to a standard criterion).
Frontend ids now refer only to the operator criteria, which occupy ids 1..operatorCriteria and are shown to the planner numbered (frontendCriteriaGuide); ids are never retargeted by number from another list.
Fail closed: a missing, empty, out-of-range or malformed id list makes every operator criterion a frontend criterion (more browser evidence, never less) and is reported in `criteriaFallback`.
*/
/*
FNXC:AutonomousRunBrowser 2026-12-23-19:53:
Operator directive "Spec-Only Frontend Verification": without an operator oracle (operatorCriteria 0), only the generic frontend criterion was browser-gated, so a page's own requirements could be approved without being exercised.
In a spec-only run the planner's frontend ids name its OWN acceptanceCriteria entries (frontendCriteriaGuide says so); they are mapped by text to the normalized obligations, which occupy review ids 1..n because there are no operator rows.
Fail closed for honesty, never for execution: ids that are missing, invalid or no longer map after normalization make every planner obligation a browser criterion, reported in criteriaFallback; the run still executes.
Each such criterion then needs a controller-verified observed state (requireObserved), so a page that only loads, or whose controls do nothing, cannot be approved on a screenshot.
*/
export function setupFrontend(plan: Plan, options: { browserReview?: boolean; reviewMode?: "probe" | "static"; skipReview?: boolean }, operatorCriteria: number, planner?: { declared: readonly string[]; final: readonly string[] }): FrontendState | undefined {
  if (!plan.frontend) return undefined;
  const specOnly = operatorCriteria === 0 && planner !== undefined && planner.final.length > 0;
  if (specOnly) return setupSpecOnlyFrontend(plan, options, planner!);
  const parsed = parseFrontendSpec(plan.frontend, operatorCriteria);
  const criteriaFallback = parsed?.criteriaRejected
    ? `the planner's frontend criteria ids are not all valid operator criteria (1-${operatorCriteria}); every operator criterion needs browser evidence`
    : undefined;
  const spec = parsed && (parsed.criteriaRejected
    ? { start: parsed.start, url: parsed.url, criteria: Array.from({ length: operatorCriteria }, (_, i) => i + 1) }
    : parsed);
  if (!spec) return { criteria: [], disabledReason: "the planner's frontend declaration is invalid (needs a start command and an http://127.0.0.1:{port}/ or http://localhost:{port}/ URL)" };
  const disabledReason = options.browserReview === false ? "--no-browser-review"
    : options.skipReview ? "review is disabled"
    : options.reviewMode === "static" ? "static review has no shell to drive a browser"
    : undefined;
  if (disabledReason) return { spec, criteria: [], disabledReason };
  plan.acceptanceCriteria.push(FRONTEND_CRITERION);
  const standardCriterion = plan.acceptanceCriteria.length;
  return { spec, criteria: [...spec.criteria, standardCriterion], standardCriterion, ...(criteriaFallback ? { criteriaFallback } : {}) };
}

function frontendDisabledReason(options: { browserReview?: boolean; reviewMode?: "probe" | "static"; skipReview?: boolean }): string | undefined {
  return options.browserReview === false ? "--no-browser-review"
    : options.skipReview ? "review is disabled"
    : options.reviewMode === "static" ? "static review has no shell to drive a browser"
    : undefined;
}

function setupSpecOnlyFrontend(plan: Plan, options: { browserReview?: boolean; reviewMode?: "probe" | "static"; skipReview?: boolean }, planner: { declared: readonly string[]; final: readonly string[] }): FrontendState {
  const parsed = parseFrontendSpec(plan.frontend, planner.declared.length);
  if (!parsed) return { criteria: [], disabledReason: "the planner's frontend declaration is invalid (needs a start command and an http://127.0.0.1:{port}/ or http://localhost:{port}/ URL)" };
  const all = planner.final.map((_, i) => i + 1);
  const mapped = parsed.criteriaRejected ? undefined : parsed.criteria.map((id) => planner.final.indexOf(planner.declared[id - 1]!) + 1);
  const valid = mapped !== undefined && mapped.every((id) => id > 0);
  const criteria = valid ? [...new Set(mapped!)].sort((a, b) => a - b) : all;
  const criteriaFallback = valid ? undefined
    : parsed.criteriaRejected ? `the planner's frontend criteria ids are not all valid positions in its acceptanceCriteria (1-${planner.declared.length}); every planner obligation needs browser evidence`
    : "the planner's frontend criteria no longer match its normalized obligations; every planner obligation needs browser evidence";
  const spec = { start: parsed.start, url: parsed.url, criteria };
  const disabledReason = frontendDisabledReason(options);
  if (disabledReason) return { spec, criteria: [], disabledReason };
  plan.acceptanceCriteria.push(FRONTEND_CRITERION);
  const standardCriterion = plan.acceptanceCriteria.length;
  return { spec, criteria: [...criteria, standardCriterion], standardCriterion, requireObserved: true, ...(criteriaFallback ? { criteriaFallback } : {}) };
}

/** Planning-prompt addition (only when the frontend guide is given): the authoritative numbered operator criteria that "frontend".criteria ids must reference. */
export function frontendCriteriaGuide(operatorCriteria: readonly string[]): string {
  // FNXC:AutonomousRunBrowser 2026-12-23-19:53: spec-only runs have no operator criteria, so the ids name the planner's own acceptanceCriteria entries (setupFrontend maps them).
  if (!operatorCriteria.length) return `\n\nThere are no operator-supplied acceptance criteria. In "frontend".criteria list the 1-based positions of YOUR OWN acceptanceCriteria entries that are user-visible frontend behavior (pages, forms, navigation, displayed results). Each listed entry must be exercised in a real browser and its resulting page state read back; entries you omit are judged without the browser.`;
  return `\n\nThe acceptance criteria the reviewer will judge are fixed by the operator and numbered as follows; in "frontend".criteria use ONLY these numbers (the ids of the ones that are frontend behavior), never numbers from your own acceptanceCriteria list:\n${operatorCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`;
}

/**
 * FNXC:AutonomousRunBrowser 2026-12-22-03:44:
 * Fail closed: a frontend that browser review will judge, on a host without the verified OS sandbox, agent-browser or Chromium, refuses the run with this message.
 * Browser review never falls back to host execution or to code reading; `--no-browser-review` is the explicit baseline.
 */
export function frontendRefusal(frontend: FrontendState | undefined, problem: () => string | undefined): string | undefined {
  if (!frontend?.spec || frontend.disabledReason) return undefined;
  const reason = problem();
  return reason ? `frontend declared but browser review cannot run: ${reason}. Browser review runs only inside the OS sandbox and never on the host; rerun with --no-browser-review to review without a browser.` : undefined;
}

export interface BrowserReviewSession {
  url?: string;
  wrapper?: string;
  /** Directories the reviewer's sandbox needs read-only: the wrapper with its reply directory, and the screenshot directory. */
  reviewerMounts: string[];
  screenshotDir: string;
  smokeText: string;
  /** Frontend criteria judged met without verified evidence, with the reasons; used to ask the reviewer once before enforcement. */
  missingEvidence(verdict: ReviewVerdict): { ids: number[]; issues: string[] };
  /** Record which criteria the reviewer was asked to back up. */
  noteEvidenceRequest(ids: number[]): void;
  finish(verdict: ReviewVerdict): Promise<{ verdict: ReviewVerdict; record: BrowserReviewRecord }>;
  stop(): Promise<void>;
}

/** Turn criteria unmet with the given issues; an approval becomes a revision. */
function downgrade(verdict: ReviewVerdict, ids: number[], issues: string[]): ReviewVerdict {
  if (!ids.length) return verdict;
  const criteria = verdict.criteria.map((c) => (ids.includes(c.id) ? { ...c, met: false } : c));
  for (const id of ids) if (!criteria.some((c) => c.id === id)) criteria.push({ id, met: false, evidence: "" });
  return { ...verdict, criteria, verdict: verdict.verdict === "approve" ? "revise" : verdict.verdict, issues: [...verdict.issues, ...issues.filter((i) => !verdict.issues.includes(i))] };
}

/** Smoke findings that contradict the standard frontend criterion. */
export function smokeProblems(smoke: BrowserSmoke): string[] {
  return [
    smoke.pageErrors.length ? `uncaught page errors: ${smoke.pageErrors.join(" | ")}` : "",
    smoke.consoleErrors.length ? `console errors: ${smoke.consoleErrors.join(" | ")}` : "",
    smoke.mobileOverflow ? "the page scrolls horizontally at a 375px-wide viewport" : "",
    smoke.incomplete.length ? `checks that could not be completed: ${smoke.incomplete.join(", ")}` : "",
  ].filter(Boolean);
}

/**
 * Enforce browser evidence on a review verdict (pure; see the module comment for the rules).
 * `error` means the app could not be exercised at all.
 */
export function enforceBrowserEvidence(verdict: ReviewVerdict, frontend: FrontendState, input: { error?: string; url?: string; smoke?: BrowserSmoke; log: readonly BrowserLogEntry[] }): { verdict: ReviewVerdict; downgraded: number[]; issues: string[] } {
  const issues: string[] = [];
  const downgraded = new Set<number>();
  if (input.error || !input.url) {
    for (const id of frontend.criteria) downgraded.add(id);
    issues.push(`The app could not be exercised in a browser, so the frontend criteria (${frontend.criteria.join(", ")}) are unmet: ${(input.error ?? "no server").slice(0, 400)}`);
  } else {
    const evidence = checkBrowserEvidence(frontend.criteria, verdict.criteria, input.log, input.url, frontend.standardCriterion, { requireObserved: frontend.requireObserved });
    evidence.downgraded.forEach((id) => downgraded.add(id));
    issues.push(...evidence.issues);
    const std = frontend.standardCriterion;
    const problems = input.smoke ? smokeProblems(input.smoke) : ["controller smoke evidence missing"];
    if (std && problems.length) {
      downgraded.add(std);
      issues.push(`The controller's browser smoke check found ${problems.join("; ")} (criterion ${std}).`);
    }
  }
  const ids = [...downgraded].sort((a, b) => a - b);
  return { verdict: downgrade(verdict, ids, issues), downgraded: ids, issues };
}

/*
FNXC:AutonomousRunBrowser 2026-12-22-03:44:
Restored with the app server, the agent-browser daemon and Chromium inside one sandboxed session (browser.ts startBrowserSandbox); nothing of it runs on the host.
Layout under the review root: work/ (the review copy, read-only to the app; its .fusion-browser/ is the reviewer's request inbox), bin/ (wrapper, app-url and replies; read-only to the reviewer), screenshots/ (written by the browser, read-only to the reviewer), smoke/ (the controller's smoke screenshots, copied as regular files into the run record).
The run directory is hidden from the session, so the app cannot write the evidence; stop() ends the session and rejects unless its processes and cgroup are confirmed gone.

FNXC:AutonomousRunBrowser 2026-12-22-06:11:
Evidence-integrity remediation (F1-F3): the app now runs in its own sandbox from app-run/ (a snapshot of the review copy without the inbox), separate from the browser sandbox that holds agent-browser, Chromium, screenshots/ and smoke/.
The two share only the controller's one-way app forward, so candidate processes cannot reach the browser's CDP port, daemon sockets, reviewer requests or evidence directories.
This protects the evidence channel only: the app still controls what it renders, so frontend correctness rests on the operator's behavioral checks, not on browser observations.
*/
export async function runBrowserReview(options: {
  frontend: FrontendState; probeRoot: string; probeDir: string; runDir: string; runId: string; round: number;
  agentBrowser?: { command: string; args: string[] }; emit: (type: string, message: string) => Promise<void>;
  /** Kept for callers; the sandboxed session never inherits the controller environment. */
  serverEnv?: NodeJS.ProcessEnv;
  /** Test seam: the verified sandbox (default commandSandbox()). */
  capability?: SandboxCapability;
  runtime?: SandboxRuntime;
}): Promise<BrowserReviewSession> {
  const { frontend, probeRoot, probeDir, round } = options;
  if (!frontend?.spec) throw new Error("browser review needs the planner's frontend declaration");
  const evidenceDir = join(options.runDir, `review-${round}`, "browser");
  const screenshotDir = join(probeRoot, "screenshots");
  const smokeDir = join(probeRoot, "smoke");
  const binDir = join(probeRoot, "bin");
  const outbox = join(binDir, "replies");
  const inbox = join(probeDir, ".fusion-browser");
  // A resumed run can repeat a round number: never mix in an earlier attempt's evidence.
  await rm(evidenceDir, { recursive: true, force: true });
  for (const dir of [evidenceDir, screenshotDir, smokeDir, outbox, inbox]) await mkdir(dir, { recursive: true });
  const appRun = join(probeRoot, "app-run");
  const ab = options.agentBrowser ?? resolveAgentBrowser();
  let session: BrowserSandbox | undefined;
  let broker: BrowserBroker | undefined;
  let wrapper: string | undefined;
  let url: string | undefined;
  let error: string | undefined;
  let smoke: BrowserSmoke | undefined;
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= (async () => {
    // Even if the broker fails to close, always tear down both PID namespaces.
    const completed = await Promise.allSettled([broker?.close(), session?.stop()]);
    const failures = completed.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failures.length) throw new AggregateError(failures.map((r) => r.reason), "browser review cleanup was not confirmed");
  })();
  try {
    await snapshotForApp(probeDir, appRun);
    if (!(await snapshotMatches(probeDir, appRun))) throw new Error("the application snapshot does not match the review copy");
    session = await startBrowserSandbox({ spec: frontend.spec, appDir: appRun, agentBrowser: ab, writable: [screenshotDir, smokeDir], hide: [options.runDir], capability: options.capability, ...(options.runtime ? { runtime: options.runtime } : {}) });
    url = (await session.startApp(90_000)).url;
    // Also as ../bin/app-url next to the review copy, for scripts the reviewer writes.
    await writeFile(join(binDir, "app-url"), `${url}\n`);
    const smokeConfig = { ...ab, session: "smoke", socketDir: smokeDir, sandbox: session, writableRoots: [smokeDir], recordPath: join(evidenceDir, "smoke-log.jsonl") };
    const smokeLog: BrowserLogEntry[] = [];
    smoke = await browserSmoke((...args) => brokerRun(smokeConfig, smokeLog, args, probeRoot), url, smokeDir);
    smoke.screenshots = await keepRegularFiles(smoke.screenshots, evidenceDir, (name) => name);
    if (!smoke.ok) error = smoke.error;
    broker = await startBrowserBroker({ ...ab, session: "review", socketDir: smokeDir, sandbox: session, writableRoots: [screenshotDir], recordPath: join(evidenceDir, "browser-log.jsonl"), inboxDir: inbox, outboxDir: outbox });
    wrapper = await writeBrowserWrapper(binDir, { inbox, outbox });
    await options.emit("browser-smoke", formatSmoke(smoke).split("\n").slice(1).join("; ") || formatSmoke(smoke));
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    await options.emit("browser-review-error", error.slice(0, 500)).catch(() => {});
  }
  const smokeText = error ? `The controller could not exercise the app: ${error.slice(0, 1500)}\nEvery frontend criterion is unmet until the app starts and loads.` : formatSmoke(smoke!);
  let evidenceRequested: number[] | undefined;

  /*
  FNXC:AutonomousRunBrowser 2026-12-22-06:11:
  F3 (planted screenshot): only files named by a successful command in the controller's broker log are evidence; the screenshot directory is no longer swept.
  */
  const collectScreenshots = async (log: readonly BrowserLogEntry[]): Promise<string[]> => {
    const sources = new Set<string>(log.filter((e) => e.exit === 0 && e.file && !e.file.startsWith(`${evidenceDir}/`)).map((e) => e.file!));
    let n = 0;
    return [...(smoke?.screenshots ?? []), ...await keepRegularFiles([...sources], evidenceDir, (name) => `reviewer-${++n}-${name}`)];
  };

  return {
    url,
    wrapper,
    reviewerMounts: [binDir, screenshotDir],
    screenshotDir,
    smokeText,
    missingEvidence(verdict) {
      if (error || !url) return { ids: [], issues: [] };
      const evidence = checkBrowserEvidence(frontend.criteria, verdict.criteria, broker?.log ?? [], url, frontend.standardCriterion);
      return { ids: evidence.downgraded, issues: evidence.issues };
    },
    noteEvidenceRequest(ids) {
      evidenceRequested = ids;
    },
    async finish(verdict) {
      const log = [...(broker?.log ?? [])];
      // Approval requires fresh app + forwarder liveness, an uncached end-to-end
      // request through the bridge, and zero fault counters on both relays.
      const health = url && session ? await session.health(url) : { ok: false, faults: {}, error: "no running browser session" };
      const unchanged = await snapshotMatches(probeDir, appRun);
      /*
      FNXC:AutonomousRunBrowser 2026-12-22-09:26:
      Qualified-host validation of PR #45: an earlier setup or smoke error used to replace the final-health and snapshot results, so an endpoint substitution surfaced only as "could not open ... ERR_EMPTY_RESPONSE" without the bridge fault that caused it.
      Every failed condition is reported; any one of them still makes every frontend criterion unmet.
      */
      const causes = [
        error,
        url && session && !health.ok ? `browser final health failed: ${health.error ?? JSON.stringify(health.faults)}` : undefined,
        !unchanged ? "the application snapshot differs from the reviewed files" : undefined,
      ].filter((cause): cause is string => Boolean(cause));
      const finalError = causes.length ? causes.join("; ") : (!url || !session ? "no running browser session" : undefined);
      const enforced = enforceBrowserEvidence(verdict, frontend, { error: finalError, url, smoke, log });
      const record: BrowserReviewRecord = {
        round, url, ...(finalError ? { error: finalError.slice(0, 1000) } : {}), ...(smoke ? { smoke } : {}),
        commands: log.length, succeeded: log.filter((e) => e.exit === 0).length, bridgeFaults: health.faults,
        ...(evidenceRequested ? { evidenceRequested } : {}),
        downgraded: enforced.downgraded, issues: enforced.issues, evidenceDir, screenshots: await collectScreenshots(log),
      };
      return { verdict: enforced.verdict, record };
    },
    stop,
  };
}

/**
 * FNXC:AutonomousRunBrowser 2026-12-22-06:11:
 * The app runs from an independent snapshot of the review copy taken at round start (never hard links), without the reviewer's .fusion-browser inbox.
 * The reviewer keeps working in its own copy; the app sandbox never mounts it, so the inbox and reviewer requests are not visible to candidate processes.
 */
async function snapshotForApp(source: string, target: string): Promise<void> {
  await rm(target, { recursive: true, force: true });
  const run = promisify(execFile);
  // Never hardlink: the reviewer must not be able to mutate bytes served by A.
  await run("cp", ["-a", "--reflink=auto", "--", source, target], { timeout: 120_000, maxBuffer: 1 << 20 });
  await rm(join(target, ".fusion-browser"), { recursive: true, force: true });
}

/** Compare a file's bytes without reading an unbounded review snapshot into memory. */
async function fileSha256(path: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex");
}

/** The reviewer tree must still match the independently served app snapshot.
 * diff -rq is insufficient: it returns success for chmod/permission changes.
 * Compare file type, mode, symlink target, names and regular-file contents.
 */
async function snapshotMatches(source: string, target: string): Promise<boolean> {
  const visit = async (left: string, right: string, root = false): Promise<boolean> => {
    const [a, b] = await Promise.all([lstat(left), lstat(right)]);
    if ((a.mode & 0o7777) !== (b.mode & 0o7777)) return false;
    if (a.isSymbolicLink()) return b.isSymbolicLink() && (await readlink(left)) === (await readlink(right));
    if (a.isFile()) return b.isFile() && a.size === b.size && (await fileSha256(left)) === (await fileSha256(right));
    if (!a.isDirectory() || !b.isDirectory()) return false;
    const names = (dir: string) => readdir(dir).then((entries) => entries.filter((name) => !(root && name === ".fusion-browser")).sort());
    const [from, to] = await Promise.all([names(left), names(right)]);
    if (from.length !== to.length || from.some((name, index) => name !== to[index])) return false;
    for (const name of from) {
      if (!await visit(join(left, name), join(right, name))) return false;
    }
    return true;
  };
  try {
    return await visit(source, target, true);
  } catch {
    return false;
  }
}

/** Copy regular files (never a planted symlink or device) into `dir` under `rename(basename)`; returns the copies. */
async function keepRegularFiles(sources: readonly string[], dir: string, rename: (name: string) => string): Promise<string[]> {
  const kept: string[] = [];
  for (const source of sources) {
    const info = await lstat(source).catch(() => undefined);
    if (!info?.isFile() || info.size > 20 * 1024 * 1024) continue;
    const target = join(dir, rename(basename(source)));
    await copyFile(source, target).catch(() => {});
    if (existsSync(target)) kept.push(target);
  }
  return kept;
}

export function browserReviewAddendumFor(session: BrowserReviewSession, frontend: FrontendState): string {
  if (!session.wrapper || !session.url) return `\n\nFRONTEND REVIEW: ${session.smokeText}`;
  return browserReviewAddendum({ wrapper: session.wrapper, url: session.url, screenshotDir: session.screenshotDir, smoke: session.smokeText, criteria: frontend.criteria, requireObserved: frontend.requireObserved });
}

/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:51:
Second review: the evidence follow-up must not rewrite the rest of the verdict (conflict assessment, other criteria, overall verdict).
Only the asked-about frontend criteria (met and browser) are taken from the reply; an unparseable reply keeps the original verdict, whose unverified criteria are then enforced.
*/
export function mergeEvidenceRetry(original: ReviewVerdict, retry: ReviewVerdict | undefined, ids: readonly number[]): ReviewVerdict {
  if (!retry) return original;
  const criteria = original.criteria.map((c) => {
    if (!ids.includes(c.id)) return c;
    const updated = retry.criteria.find((r) => r.id === c.id);
    return updated ? { ...c, met: updated.met, ...(updated.browser ? { browser: updated.browser } : {}), ...(updated.evidence ? { evidence: updated.evidence } : {}) } : c;
  });
  const stillUnmet = criteria.some((c) => !c.met);
  return { ...original, criteria, verdict: original.verdict === "approve" && stillUnmet ? "revise" : original.verdict };
}

/** Same-session follow-up when frontend criteria were judged met without verified evidence. */
export function evidenceRequest(issues: string[]): string {
  return `The controller could not verify browser evidence for some frontend criteria:\n${issues.map((i) => `- ${i}`).join("\n")}\nExercise those criteria now with the agent-browser command you were given (an interaction followed by an observation of its result; for the standard frontend criterion a phone-width \`set viewport\` followed by an observation), then reply with your complete review JSON again, citing the exact commands in each criterion's "browser" list. If you cannot verify a criterion, mark it unmet.`;
}
