/**
 * FNXC:AutonomousRun 2026-12-20-21:27:
 * Pull request creation for `fn run --pr`.
 * Prefers the `gh` CLI (it already handles auth, enterprise hosts and proxies); falls back to the REST API with GH_TOKEN/GITHUB_TOKEN.
 * Tokens are read from the environment only and are never logged or written to run artifacts.
 */
import { runProcess } from "./process.js";

export interface PullRequestRequest {
  owner: string;
  repo: string;
  head: string;
  base: string;
  title: string;
  body: string;
  draft?: boolean;
}

export async function createPullRequest(request: PullRequestRequest, cwd: string): Promise<string> {
  const gh = await runProcess("gh", [
    "api", `repos/${request.owner}/${request.repo}/pulls`,
    "-f", `title=${request.title}`, "-f", `head=${request.head}`, "-f", `base=${request.base}`, "-f", `body=${request.body}`,
    ...(request.draft ? ["-F", "draft=true"] : []),
    "--jq", ".html_url",
  ], { cwd, timeoutMs: 60_000 });
  if (gh.exitCode === 0 && gh.output.trim().startsWith("http")) return gh.output.trim();

  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  if (!token) throw new Error(`could not create pull request: gh failed (${gh.output.trim().slice(0, 300)}) and no GH_TOKEN/GITHUB_TOKEN is set`);
  const response = await fetch(`https://api.github.com/repos/${request.owner}/${request.repo}/pulls`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "fusion-run" },
    body: JSON.stringify({ title: request.title, head: request.head, base: request.base, body: request.body, draft: Boolean(request.draft) }),
  });
  const data = (await response.json().catch(() => ({}))) as { html_url?: string; message?: string };
  if (!response.ok || !data.html_url) throw new Error(`could not create pull request: HTTP ${response.status} ${data.message ?? ""}`.trim());
  return data.html_url;
}

/**
 * FNXC:AutonomousRunRecovery 2026-12-21-04:07:
 * An open pull request for `head`, if any. A run interrupted after creating its pull request but before saving the URL uses this on resume instead of opening a duplicate.
 * Best effort through `gh`: any failure returns undefined and creation proceeds, which at worst fails loudly with GitHub's "already exists" error.
 */
export async function findOpenPullRequest(request: Pick<PullRequestRequest, "owner" | "repo" | "head">, headSha: string, cwd: string): Promise<string | undefined> {
  // Only a PR whose head is the run's own commit is adopted, so an unrelated open PR on a reused --branch name is never reported as this run's.
  const gh = await runProcess("gh", ["api", `repos/${request.owner}/${request.repo}/pulls?state=open&head=${encodeURIComponent(`${request.owner}:${request.head}`)}`, "--jq", `[.[] | select(.head.sha == "${headSha}")][0].html_url // empty`], { cwd, timeoutMs: 60_000 });
  const url = gh.output.trim();
  return gh.exitCode === 0 && url.startsWith("http") ? url : undefined;
}
