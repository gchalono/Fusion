/*
FNXC:AutonomousRunBrowserReview 2026-12-21-02:26:
Review-round orchestration for frontend changes (building blocks in browser.ts).
A planner-declared frontend adds the standard frontend criterion; the planner's frontend criteria plus that one need browser evidence.
Each probe review round starts the app in the reviewer's disposable copy, runs the controller smoke pass, gives the reviewer a logged agent-browser wrapper, and afterwards enforces evidence:
- the app failing to start, or the smoke pass failing to load it, makes every frontend criterion unmet;
- uncaught page errors or horizontal overflow at 375px seen by the smoke pass make the standard frontend criterion unmet (controller evidence is authoritative, like the behavioral differential);
- a frontend criterion judged met without cited, logged, successful browser commands is unmet.
Screenshots (smoke and reviewer) and the command log are kept under <runDir>/review-<round>/browser.
`--no-browser-review` (browserReview: false) is the baseline: no frontend criterion, no browser; static review cannot run a browser, so it is recorded as disabled too.
*/
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { browserSmoke, shortSocketDir, findChromium, formatSmoke, parseFrontendSpec, readBrowserLog, resolveAgentBrowser, startAppServer, writeBrowserWrapper, checkBrowserEvidence, type AppServer, type BrowserSmoke, type FrontendSpec } from "./browser.js";
import { browserReviewAddendum, FRONTEND_CRITERION, type Plan, type ReviewVerdict } from "./prompts.js";
import { runProcess } from "./process.js";

export interface FrontendState {
  spec?: FrontendSpec;
  /** 1-based criteria that need browser evidence (planner's frontend criteria plus the standard frontend criterion). */
  criteria: number[];
  /** Id of the standard frontend criterion. */
  standardCriterion?: number;
  disabledReason?: string;
}

export interface BrowserReviewRecord {
  round: number;
  url?: string;
  error?: string;
  smoke?: BrowserSmoke;
  /** Reviewer browser commands logged, and how many succeeded. */
  commands: number;
  succeeded: number;
  /** Criteria the controller turned unmet, and why. */
  downgraded: number[];
  issues: string[];
  evidenceDir: string;
  screenshots: string[];
}

/** Validate the planner's frontend declaration and add the standard frontend criterion when browser review will run. */
export function setupFrontend(plan: Plan, options: { browserReview?: boolean; reviewMode?: "probe" | "static"; skipReview?: boolean }): FrontendState | undefined {
  if (!plan.frontend) return undefined;
  const spec = parseFrontendSpec(plan.frontend, plan.acceptanceCriteria.length);
  if (!spec) return { criteria: [], disabledReason: "the planner's frontend declaration is invalid (needs a start command and an http://127.0.0.1:{port}/ or localhost URL)" };
  const disabledReason = options.browserReview === false ? "--no-browser-review"
    : options.skipReview ? "review is disabled"
    : options.reviewMode === "static" ? "static review has no shell to drive a browser" : undefined;
  if (disabledReason) return { spec, criteria: [], disabledReason };
  plan.acceptanceCriteria.push(FRONTEND_CRITERION);
  const standardCriterion = plan.acceptanceCriteria.length;
  return { spec, criteria: [...spec.criteria, standardCriterion], standardCriterion };
}

export interface BrowserReviewSession {
  url?: string;
  wrapper?: string;
  screenshotDir: string;
  smokeText: string;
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

export async function runBrowserReview(options: {
  frontend: FrontendState; probeRoot: string; probeDir: string; runDir: string; runId: string; round: number;
  agentBrowser?: { command: string; args: string[] }; emit: (type: string, message: string) => Promise<void>;
}): Promise<BrowserReviewSession> {
  const { frontend, probeRoot, round } = options;
  const evidenceDir = join(options.runDir, `review-${round}`, "browser");
  const screenshotDir = join(probeRoot, "screenshots");
  await mkdir(evidenceDir, { recursive: true });
  await mkdir(screenshotDir, { recursive: true });
  // Outside the probe copy, and never shown to the reviewer.
  const logPath = join(options.runDir, `review-${round}`, "browser-log.jsonl");
  const ab = options.agentBrowser ?? resolveAgentBrowser();
  const executablePath = findChromium();
  // Sessions are isolated by the per-round socket directory, so short names suffice.
  const socketDir = await shortSocketDir();
  let server: AppServer | undefined;
  let wrapper: string | undefined;
  let error: string | undefined;
  let smoke: BrowserSmoke | undefined;
  try {
    server = await startAppServer(frontend.spec!, options.probeDir, { timeoutMs: 90_000 });
    // Also next to the probe copy as ../app-url, for scripts the reviewer writes.
    await writeFile(join(probeRoot, "app-url"), `${server.url}\n`);
    const smokeWrapper = await writeBrowserWrapper(join(probeRoot, "controller-bin"), { ...ab, session: "smoke", executablePath, socketDir, logPath: join(evidenceDir, "smoke-log.jsonl") });
    smoke = await browserSmoke(smokeWrapper, server.url, evidenceDir, probeRoot);
    if (!smoke.ok) error = smoke.error;
    wrapper = await writeBrowserWrapper(join(probeRoot, "bin"), { ...ab, session: "review", executablePath, socketDir, logPath });
    await options.emit("browser-smoke", formatSmoke(smoke).split("\n").slice(1).join("; ") || formatSmoke(smoke));
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    await options.emit("browser-review-error", error.slice(0, 500));
  }
  const smokeText = error ? `The controller could not exercise the app: ${error.slice(0, 1500)}\nEvery frontend criterion is unmet until the app starts and loads.` : formatSmoke(smoke!);

  const collectScreenshots = async (log: Awaited<ReturnType<typeof readBrowserLog>>): Promise<string[]> => {
    const kept: string[] = smoke?.screenshots ?? [];
    const sources = new Set<string>(log.filter((e) => e.exit === 0 && e.file).map((e) => e.file!));
    for (const name of await readdir(screenshotDir).catch(() => [] as string[])) if (name.endsWith(".png")) sources.add(join(screenshotDir, name));
    for (const source of sources) {
      if (!existsSync(source)) continue;
      const target = join(evidenceDir, `reviewer-${basename(source)}`);
      await copyFile(source, target).catch(() => {});
      if (existsSync(target)) kept.push(target);
    }
    return kept;
  };

  return {
    url: server?.url,
    wrapper,
    screenshotDir,
    smokeText,
    async finish(verdict) {
      const log = await readBrowserLog(logPath);
      const issues: string[] = [];
      const downgraded = new Set<number>();
      let enforced = verdict;
      if (error || !server) {
        for (const id of frontend.criteria) downgraded.add(id);
        issues.push(`The app could not be exercised in a browser, so the frontend criteria (${frontend.criteria.join(", ")}) are unmet: ${(error ?? "no server").slice(0, 400)}`);
      } else {
        const evidence = checkBrowserEvidence(frontend.criteria, verdict.criteria, log, server.url);
        evidence.downgraded.forEach((id) => downgraded.add(id));
        issues.push(...evidence.issues);
        const std = frontend.standardCriterion;
        if (std && smoke) {
          const problems = [
            smoke.pageErrors.length ? `uncaught page errors: ${smoke.pageErrors.join(" | ")}` : "",
            smoke.mobileOverflow ? "the page scrolls horizontally at a 375px-wide viewport" : "",
          ].filter(Boolean);
          if (problems.length) {
            downgraded.add(std);
            issues.push(`The controller's browser smoke check found ${problems.join("; ")} (criterion ${std}).`);
          }
        }
      }
      enforced = downgrade(verdict, [...downgraded].sort((a, b) => a - b), issues);
      const record: BrowserReviewRecord = {
        round, url: server?.url, ...(error ? { error: error.slice(0, 1000) } : {}), ...(smoke ? { smoke } : {}),
        commands: log.length, succeeded: log.filter((e) => e.exit === 0).length,
        downgraded: [...downgraded].sort((a, b) => a - b), issues, evidenceDir, screenshots: await collectScreenshots(log),
      };
      return { verdict: enforced, record };
    },
    async stop() {
      if (wrapper) await runProcess(wrapper, ["close"], { cwd: probeRoot, timeoutMs: 30_000 }).catch(() => {});
      await server?.stop();
      await rm(socketDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

export function browserReviewAddendumFor(session: BrowserReviewSession, frontend: FrontendState): string {
  if (!session.wrapper || !session.url) return `\n\nFRONTEND REVIEW: ${session.smokeText}`;
  return browserReviewAddendum({ wrapper: session.wrapper, url: session.url, screenshotDir: session.screenshotDir, smoke: session.smokeText, criteria: frontend.criteria });
}
