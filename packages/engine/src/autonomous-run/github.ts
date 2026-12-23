/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Pull request creation for `fn run --pr`.
 * Prefers the `gh` CLI (it already handles auth, enterprise hosts and proxies); falls back to the REST API with GH_TOKEN/GITHUB_TOKEN.
 * Tokens are read from the environment only and are never logged or written to run artifacts.
 *
 * FNXC:AutonomousRunDelivery 2026-12-21-19:14:
 * Codex acceptance F3: a returned URL is not proof that the pull request is the one the run meant to open.
 * Creation and recovery return what GitHub reports (head SHA, head repository, base branch, draft state), and `pullRequestMismatch` compares it with the delivered commit so the pipeline fails closed on drift.
 */
import { runProcessBytes } from "./process.js";

export interface PullRequestRequest {
  owner: string;
  repo: string;
  head: string;
  base: string;
  title: string;
  body: string;
  draft?: boolean;
}

/** What GitHub reports about a pull request; fields GitHub did not return are empty strings / undefined and never match. */
export interface PullRequestInfo {
  url: string;
  headSha: string;
  headRepo: string;
  headRef: string;
  baseRepo: string;
  baseRef: string;
  draft: boolean | undefined;
  state: string;
  merged: boolean | undefined;
}

const INFO_JQ = "{url: .html_url, headSha: .head.sha, headRepo: .head.repo.full_name, headRef: .head.ref, baseRepo: .base.repo.full_name, baseRef: .base.ref, draft: .draft, state: .state, merged: .merged}";

function toInfo(data: unknown): PullRequestInfo | undefined {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;
  const head = (d.head ?? {}) as Record<string, unknown>;
  const base = (d.base ?? {}) as Record<string, unknown>;
  const repo = (head.repo ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const url = str(d.html_url) || str(d.url);
  if (!url.startsWith("http")) return undefined;
  return {
    url,
    headSha: str(d.headSha) || str(head.sha),
    headRepo: str(d.headRepo) || str(repo.full_name),
    headRef: str(d.headRef) || str(head.ref),
    baseRepo: str(d.baseRepo) || str((base.repo as Record<string, unknown> | undefined)?.full_name),
    baseRef: str(d.baseRef) || str(base.ref),
    draft: typeof d.draft === "boolean" ? d.draft : undefined,
    state: str(d.state),
    merged: typeof d.merged === "boolean" ? d.merged : undefined,
  };
}

/**
 * FNXC:AutonomousRunDelivery 2026-12-23-23:49:
 * Every `gh` call merged stderr into the text it parsed as JSON, so any stderr output (an update notice, a deprecation warning, a failing helper) made a pull request GitHub really created or returned unreadable.
 * Creation then fell back or failed as recoverable (a retry meets "already exists"), resume adoption missed the open pull request, and revalidation refused a valid saved one.
 * JSON is now parsed from stdout alone; stderr is kept only as the refusal reason.
 */
interface GhResult { exitCode: number | null; stdout: string; reason: string }

/** Bounds `gh` metadata output; a pull request response is a few kilobytes. */
const GH_MAX_STDOUT_BYTES = 4 * 1024 * 1024;

async function runGh(args: string[], cwd: string, label: string, input?: string): Promise<GhResult> {
  const result = await runProcessBytes("gh", args, { cwd, timeoutMs: 60_000, maxStdoutBytes: GH_MAX_STDOUT_BYTES, ...(input !== undefined ? { input } : {}) }, label);
  const stdout = result.overflowed ? "" : result.stdout.toString("utf8");
  const reason = (result.stderr.trim() || stdout.trim()).slice(0, 300) || (result.overflowed ? "gh output exceeded the metadata limit" : `gh exited ${result.exitCode ?? "without a code"}`);
  return { exitCode: result.overflowed ? null : result.exitCode, stdout, reason };
}

function parseInfo(output: string): PullRequestInfo | undefined {
  try {
    return toInfo(JSON.parse(output.trim()));
  } catch {
    return undefined;
  }
}

export async function createPullRequest(request: PullRequestRequest, cwd: string): Promise<PullRequestInfo> {
  // Report content may include private task data and can exceed Linux's
  // per-argument limit. Never include the PR body (or title) in argv/procfs:
  // gh api accepts the complete JSON request on stdin instead.
  const input = JSON.stringify({
    title: request.title, head: request.head, base: request.base,
    body: request.body, draft: Boolean(request.draft),
  });
  const gh = await runGh([
    "api", "--method", "POST", `repos/${request.owner}/${request.repo}/pulls`,
    "--input", "-", "--jq", INFO_JQ,
  ], cwd, "gh api POST /pulls (body via stdin)", input);
  const fromGh = gh.exitCode === 0 ? parseInfo(gh.stdout) : undefined;
  if (fromGh) return fromGh;

  /*
  FNXC:AutonomousRunDelivery 2026-12-23-23:12:
  External validation on gchalono/test-app: a duplicate PR create was reported only as "fetch failed", because the REST fallback threw (no proxy support in fetch) and GitHub's real reason from gh ("A pull request already exists", HTTP 422) was discarded.
  Every refusal now carries gh's own reason alongside the fallback's, so the operator sees why publication failed.
  */
  const ghReason = gh.reason;
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  if (!token) throw new Error(`could not create pull request: gh failed (${ghReason}) and no GH_TOKEN/GITHUB_TOKEN is set`);
  let response: Response;
  try {
    response = await fetch(`https://api.github.com/repos/${request.owner}/${request.repo}/pulls`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "fusion-run" },
      body: JSON.stringify({ title: request.title, head: request.head, base: request.base, body: request.body, draft: Boolean(request.draft) }),
    });
  } catch (error) {
    throw new Error(`could not create pull request: gh failed (${ghReason}); REST fallback failed (${error instanceof Error ? error.message : String(error)})`);
  }
  const data = (await response.json().catch(() => ({}))) as { html_url?: string; message?: string; errors?: Array<{ message?: string }> };
  const info = response.ok ? toInfo(data) : undefined;
  if (!info) {
    const detail = [data.message, ...(data.errors ?? []).map((e) => e.message)].filter(Boolean).join("; ");
    throw new Error(`could not create pull request: HTTP ${response.status} ${detail} (gh: ${ghReason})`.trim());
  }
  return info;
}

/**
 * FNXC:AutonomousRunRecovery 2026-12-21-04:07:
 * An open pull request for `head`, if any. A run interrupted after creating its pull request but before saving the URL uses this on resume instead of opening a duplicate.
 * Best effort through `gh`: any failure returns undefined and creation proceeds, which at worst fails loudly with GitHub's "already exists" error.
 */
export async function findOpenPullRequest(request: Pick<PullRequestRequest, "owner" | "repo" | "head">, headSha: string, cwd: string): Promise<PullRequestInfo | undefined> {
  // Only a PR whose head is the run's own commit is adopted, so an unrelated open PR on a reused --branch name is never reported as this run's.
  const gh = await runGh(["api", `repos/${request.owner}/${request.repo}/pulls?state=open&head=${encodeURIComponent(`${request.owner}:${request.head}`)}`, "--jq", `[.[] | select(.head.sha == "${headSha}")][0] // empty | ${INFO_JQ}`], cwd, "gh api GET /pulls (open, by head)");
  return gh.exitCode === 0 ? parseInfo(gh.stdout) : undefined;
}

// FNXC:AutonomousRunDelivery 2026-12-21-22:02: Bind the target repository and number independently of the source branch.
const pullUrl = /^https:\/\/github\.com\/([A-Za-z0-9_-][A-Za-z0-9_.-]*)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)$/;
export function matchesPullRepository(url: string, repository: { owner: string; repo: string }): boolean {
  const parts = pullUrl.exec(url);
  return !!parts && ![".", ".."].includes(parts[2]!) &&
    parts[1]!.toLowerCase() === repository.owner.toLowerCase() && parts[2]!.toLowerCase() === repository.repo.toLowerCase();
}

/** Re-read saved PR metadata from GitHub; a saved URL is only a locator, never proof of current state. */
export async function fetchPullRequest(url: string, cwd: string): Promise<PullRequestInfo> {
  const match = pullUrl.exec(url);
  if (!match) throw new Error("saved pull request URL is not a canonical GitHub pull URL");
  const [, owner, repo, number] = match;
  const result = await runGh(["api", `repos/${owner}/${repo}/pulls/${number}`, "--jq", INFO_JQ], cwd, `gh api GET /pulls/${number}`);
  const info = result.exitCode === 0 ? parseInfo(result.stdout) : undefined;
  if (!info) throw new Error(`could not revalidate saved pull request: ${result.reason || "GitHub metadata unavailable"}`);
  if (url.toLowerCase() !== info.url.toLowerCase()) throw new Error("saved pull request identity changed");
  return info;
}

export interface ExpectedPullRequest {
  owner: string;
  repo: string;
  head: string;
  base: string;
  commit: string;
  draft: boolean;
  state?: "open";
}

/** Every way `info` differs from the pull request the run delivered; empty when it matches exactly. */
export function pullRequestMismatch(info: PullRequestInfo, expected: ExpectedPullRequest): string[] {
  const problems: string[] = [];
  if (!matchesPullRepository(info.url, expected)) problems.push("pull request URL does not match target repository");
  if (info.headSha !== expected.commit) problems.push(`head is ${info.headSha || "unknown"}, not the delivered commit ${expected.commit}`);
  if (info.headRepo.toLowerCase() !== `${expected.owner}/${expected.repo}`.toLowerCase()) problems.push(`head repository is ${info.headRepo || "unknown"}, not ${expected.owner}/${expected.repo}`);
  if (info.headRef !== expected.head) problems.push(`head branch is ${info.headRef || "unknown"}, not ${expected.head}`);
  // FNXC:AutonomousRunDelivery 2026-12-21-22:04: Validate the API target independently of the browser URL.
  if (info.baseRepo.toLowerCase() !== (expected.owner + "/" + expected.repo).toLowerCase()) problems.push("base repository mismatch");
  if (info.baseRef !== expected.base) problems.push(`base is ${info.baseRef || "unknown"}, not ${expected.base}`);
  if (info.draft !== expected.draft) problems.push(`draft is ${info.draft === undefined ? "unknown" : String(info.draft)}, but ${expected.draft ? "a draft" : "a ready"} pull request was requested`);
  if (info.state !== (expected.state ?? "open")) problems.push(`pull request state is ${info.state || "unknown"}, not open`);
  if (info.merged !== false) problems.push(`pull request merged state is ${info.merged === undefined ? "unknown" : String(info.merged)}, not false`);
  return problems;
}
