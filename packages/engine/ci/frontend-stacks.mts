/*
FNXC:AutonomousRunBrowser 2026-12-22-19:55:
Frontend runtime validation lane (P-08/P-09), CI only: B3 (React + Vite) and B4 (Next.js App Router) from the frontend production-readiness audit.
Dependencies are prepared by a trusted, networked job with scripts/fusion-prepare-dependency-cache.mjs; this harness runs on a qualified host (bwrap + delegated cgroup v2) and refuses any other.
Each stack: offline `npm ci` in the worker sandbox (no network namespace egress; probed), then the production browser-review path (two sandboxes, smoke, broker, evidence enforcement, snapshot integrity) with an honest scripted reviewer that judges only what the browser shows.
--expect start-failure is the negative control for a candidate without the writable app execution copy: the dev server must fail to start, and a start is reported as an unexpected pass.
No model is called and nothing is sent to a provider.
*/
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { parseArgs } from "node:util";
import { runBrowserReview } from "../src/autonomous-run/browser-review.ts";
import { dependencyPreflight, loadDependencyCache, withDependencyCache } from "../src/autonomous-run/dependency-cache.ts";
import { prepareNodeRuntime } from "../src/autonomous-run/runtimes.ts";
import { detectSandbox, runSandboxed, sandboxEnv } from "../src/autonomous-run/sandbox.ts";

const run = promisify(execFile);
const { values } = parseArgs({ options: { stack: { type: "string" }, app: { type: "string" }, cache: { type: "string" }, out: { type: "string" }, expect: { type: "string", default: "pass" } } });
const stack = values.stack as "b3" | "b4";
if (!["b3", "b4"].includes(stack) || !values.app || !values.cache || !values.out) throw new Error("usage: --stack b3|b4 --app <prepared app> --cache <dependency cache> --out <receipt.json> [--expect pass|start-failure]");

const STACKS = {
  b3: { start: "exec node_modules/.bin/vite --host 127.0.0.1 --port {port} --strictPort", url: "http://127.0.0.1:{port}/" },
  b4: { start: "NEXT_TELEMETRY_DISABLED=1 exec node_modules/.bin/next dev -H 127.0.0.1 -p {port}", url: "http://127.0.0.1:{port}/" },
} as const;

const receipt: Record<string, unknown> = { schema: "fusion-frontend-stack-v1", stack, expect: values.expect, providerCalls: 0 };
const checks: Record<string, boolean> = {};
const write = () => writeFileSync(values.out!, `${JSON.stringify({ ...receipt, checks }, null, 2)}\n`);

async function main(): Promise<boolean> {
  const capability = await detectSandbox();
  receipt.sandbox = { kind: capability.kind, cgroup: capability.limits?.version ?? null, reason: capability.reason ?? null };
  checks.qualifiedSandbox = capability.kind === "bwrap" && capability.limits?.version === 2;
  if (!checks.qualifiedSandbox) return false;

  const root = realpathSync(mkdtempSync(join(tmpdir(), `fusion-${stack}-`)));
  const probeRoot = join(root, "probe");
  const probeDir = join(probeRoot, "work");
  const runDir = join(root, "run");
  mkdirSync(probeRoot);
  mkdirSync(runDir);
  cpSync(resolve(values.app!), probeDir, { recursive: true });

  const runtimeDir = join(root, "runtime");
  mkdirSync(runtimeDir);
  const prepared = await prepareNodeRuntime({ dir: runtimeDir });
  const { cache, problems } = await loadDependencyCache(resolve(values.cache!));
  receipt.runtimeProblems = prepared.problems;
  receipt.cacheProblems = problems;
  checks.runtimeAndCache = Boolean(prepared.runtime && cache && !problems.length);
  if (!prepared.runtime || !cache) return false;
  const runtime = withDependencyCache(prepared.runtime, cache);

  // The same preflight the controller runs before planning.
  const preflight = await dependencyPreflight({ repoDir: probeDir, files: readdirSync(probeDir), manifests: ["package.json"], cache, runtimeTools: Object.keys(prepared.runtime.tools ?? {}) });
  receipt.preflight = preflight;
  checks.preflightAccepts = !preflight.refuse;
  if (preflight.refuse) return false;

  // Offline install inside the worker sandbox. The egress probe must fail: the worker has no route out.
  const egress = "node -e \"fetch('https://registry.npmjs.org/',{signal:AbortSignal.timeout(5000)}).then(()=>{console.log('EGRESS_OPEN');process.exit(3)},()=>console.log('EGRESS_BLOCKED'))\"";
  const install = await runSandboxed(capability, `${egress} && npm ci --no-audit --no-fund`, { cwd: probeDir, writable: [probeDir], runtime }, { timeoutMs: 600_000, maxOutputChars: 8000, env: sandboxEnv({}, "/tmp") });
  receipt.install = { exit: install.exitCode, output: install.output.slice(-2000) };
  checks.egressBlocked = install.output.includes("EGRESS_BLOCKED") && !install.output.includes("EGRESS_OPEN");
  checks.offlineInstall = install.exitCode === 0 && existsSync(join(probeDir, "node_modules", ".bin", stack === "b3" ? "vite" : "next"));
  if (!checks.offlineInstall) return false;

  const frontend = { spec: { ...STACKS[stack], criteria: [1] }, criteria: [1, 2], standardCriterion: 2 };
  const events: string[] = [];
  const session = await runBrowserReview({ frontend, probeRoot, probeDir, runDir, runId: `stack-${stack}`, round: 1, runtime, emit: async (type, message) => { events.push(`${type}: ${message.slice(0, 400)}`); } });
  try {
    receipt.url = session.url ?? null;
    receipt.smoke = session.smokeText.slice(0, 3000);
    if (values.expect === "start-failure") {
      checks.startFailedAsExpected = !session.url;
      const { record } = await session.finish({ verdict: "approve", summary: "negative control", issues: [], criteria: [{ id: 1, met: true, evidence: "", browser: [] }, { id: 2, met: true, evidence: "", browser: [] }] } as never);
      receipt.recordError = record.error ?? null;
      checks.approvalRefused = record.downgraded.includes(1) && record.downgraded.includes(2);
      return checks.startFailedAsExpected && checks.approvalRefused;
    }
    checks.started = Boolean(session.url && session.wrapper);
    if (!session.url || !session.wrapper) return false;
    const origin = new URL(session.url).origin;
    const browse = async (args: string[]) => (await run(session.wrapper!, args, { cwd: probeDir, timeout: 120_000, encoding: "utf8" }).then((r) => r.stdout.trim(), (e: { code?: number; stdout?: string }) => `EXIT ${e.code}: ${String(e.stdout ?? "").trim()}`));
    const steps: string[][] = stack === "b3" ? [
      ["open", session.url], ["fill", "#q", "LAMP"], ["wait", "800"], ["get", "text", "#list"], ["eval", "location.search"],
      ["open", `${origin}/?q=desk`], ["wait", "800"], ["get", "text", "#list"],
      ["set", "viewport", "375", "812"], ["eval", "document.documentElement.scrollWidth > window.innerWidth + 1"], ["errors"],
    ] : [
      ["open", session.url], ["eval", "window.__fusionMarker = 7"], ["click", "a[href='/about']"], ["wait", "3000"], ["get", "text", "h1"],
      ["eval", "document.querySelector(\"a[href='/about']\").getAttribute('aria-current')"], ["eval", "String(window.__fusionMarker) + location.pathname"],
      ["open", `${origin}/nope`], ["wait", "2000"], ["get", "text", "h1"],
      ["set", "viewport", "375", "812"], ["eval", "document.documentElement.scrollWidth > window.innerWidth + 1"], ["errors"],
    ];
    const results: Array<[string, string]> = [];
    for (const step of steps) results.push([step.join(" "), await browse(step)]);
    receipt.browser = results;
    const at = (prefix: string, n = 0) => results.filter(([c]) => c.startsWith(prefix))[n]?.[1] ?? "";
    const behavior = stack === "b3"
      ? /Desk lamp/.test(at("get text #list")) && /Floor lamp/.test(at("get text #list")) && !/Office chair|Standing desk/.test(at("get text #list"))
        && /q=LAMP/.test(at("eval location.search")) && /Standing desk/.test(at("get text #list", 1)) && !/Floor lamp/.test(at("get text #list", 1))
      : /About/.test(at("get text h1")) && /page/.test(at("eval document.querySelector")) && /7\/about/.test(at("eval String(window.__fusionMarker)")) && /Custom 404/.test(at("get text h1", 1));
    const phone = /false/.test(at("eval document.documentElement.scrollWidth"));
    checks.behavior = behavior;
    checks.phone = phone;
    const cite = results.map(([c]) => c);
    const claimed = {
      verdict: behavior && phone ? "approve" : "revise", summary: "scripted honest reviewer", issues: [],
      criteria: [
        { id: 1, met: behavior, evidence: "observed in the browser", browser: cite.filter((c) => !/^(set viewport|errors)/.test(c)) },
        { id: 2, met: phone, evidence: "phone width observed", browser: cite.filter((c) => /^(open|set viewport|eval document\.documentElement|errors)/.test(c)) },
      ],
    };
    const { verdict, record } = await session.finish(claimed as never);
    receipt.verdict = verdict.verdict;
    receipt.record = { error: record.error ?? null, downgraded: record.downgraded, commands: record.commands, succeeded: record.succeeded, bridgeFaults: record.bridgeFaults ?? null, issues: record.issues };
    checks.approvedWithEnforcedEvidence = verdict.verdict === "approve" && !record.error && record.downgraded.length === 0;
    // The dev server's writes stay in the disposable execution copy.
    checks.reviewCopyUntouched = !existsSync(join(probeDir, stack === "b3" ? "node_modules/.vite" : ".next")) && !existsSync(join(probeRoot, "app-run", stack === "b3" ? "node_modules/.vite" : ".next"));
    return Object.values(checks).every(Boolean);
  } finally {
    receipt.events = events.slice(-40);
    await session.stop().catch((error: unknown) => { receipt.stopError = String(error); checks.cleanStop = false; });
    if (values.expect !== "start-failure") checks.execCopyRemoved = !existsSync(join(probeRoot, "app-exec"));
  }
}

const ok = await main().catch((error: unknown) => { receipt.error = error instanceof Error ? error.stack ?? error.message : String(error); return false; });
receipt.ok = ok && Object.values(checks).every(Boolean);
write();
// FNXC:FrontendRuntimeCI 2026-12-22-20:12: artifact blob hosts are unreachable from the validation hosts, so the whole receipt (no secrets; providerCalls 0) goes to the job log for diagnosis.
console.log(`::group::receipt ${stack}`);
console.log(JSON.stringify({ ...receipt, checks }, null, 2));
console.log("::endgroup::");
process.exit(receipt.ok ? 0 : 1);
