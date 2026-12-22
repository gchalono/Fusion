/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:26:
Review-round orchestration for frontend changes (building blocks in browser.ts).
A planner-declared frontend adds the standard frontend criterion; the planner's frontend criteria plus that one need browser evidence.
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
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir, rm, writeFile } from "node:fs/promises";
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
  /** Claude-3 R-06: rejected planner id list requires all operator criteria in browser. */
  criteriaFallback?: string;
}

export interface BrowserReviewRecord {
  round: number;
  url?: string;
  error?: string;
  smoke?: BrowserSmoke;
  /** Reviewer browser commands executed by the broker, and how many succeeded. */
  commands: number;
  succeeded: number;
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
export function setupFrontend(plan: Plan, options: { browserReview?: boolean; reviewMode?: "probe" | "static"; skipReview?: boolean }, operatorCriteria: number): FrontendState | undefined {
  if (!plan.frontend) return undefined;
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

/** Claude-3 R-06: the planner sees the authoritative numbered operator list. */
export function frontendCriteriaGuide(operatorCriteria: readonly string[]): string {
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
    const evidence = checkBrowserEvidence(frontend.criteria, verdict.criteria, input.log, input.url, frontend.standardCriterion);
    evidence.downgraded.forEach((id) => downgraded.add(id));
    issues.push(...evidence.issues);
    const std = frontend.standardCriterion;
    const problems = input.smoke ? smokeProblems(input.smoke) : [];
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
  const ab = options.agentBrowser ?? resolveAgentBrowser();
  let session: BrowserSandbox | undefined;
  let broker: BrowserBroker | undefined;
  let wrapper: string | undefined;
  let url: string | undefined;
  let error: string | undefined;
  let smoke: BrowserSmoke | undefined;
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= (async () => {
    await broker?.close();
    await session?.stop();
  })();
  try {
    session = await startBrowserSandbox({ spec: frontend.spec, appDir: probeDir, agentBrowser: ab, writable: [screenshotDir, smokeDir], hide: [options.runDir], capability: options.capability, ...(options.runtime ? { runtime: options.runtime } : {}) });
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

  const collectScreenshots = async (log: readonly BrowserLogEntry[]): Promise<string[]> => {
    const sources = new Set<string>(log.filter((e) => e.exit === 0 && e.file && !e.file.startsWith(`${evidenceDir}/`)).map((e) => e.file!));
    for (const name of await readdir(screenshotDir).catch(() => [] as string[])) if (/\.(png|jpe?g)$/i.test(name)) sources.add(join(screenshotDir, name));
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
      const enforced = enforceBrowserEvidence(verdict, frontend, { error, url, smoke, log });
      const record: BrowserReviewRecord = {
        round, url, ...(error ? { error: error.slice(0, 1000) } : {}), ...(smoke ? { smoke } : {}),
        commands: log.length, succeeded: log.filter((e) => e.exit === 0).length,
        ...(evidenceRequested ? { evidenceRequested } : {}),
        downgraded: enforced.downgraded, issues: enforced.issues, evidenceDir, screenshots: await collectScreenshots(log),
      };
      return { verdict: enforced.verdict, record };
    },
    stop,
  };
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
  return browserReviewAddendum({ wrapper: session.wrapper, url: session.url, screenshotDir: session.screenshotDir, smoke: session.smokeText, criteria: frontend.criteria });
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
