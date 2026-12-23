/**
 * FNXC:AutonomousRunDelivery 2026-12-23-23:12:
 * Runtime-lane external delivery validation against the authorized gchalono/test-app (no model call, no paid inference).
 * It exercises the real runtime seams against GitHub:
 * - exact-base acquisition and refusal of an unavailable base;
 * - byte-exact candidate store and candidate-tree identity;
 * - branch creation and idempotent re-push;
 * - draft PR creation and verification, and URL revalidation;
 * - resume-time PR recovery without duplicates;
 * - duplicate-create refusal, non-fast-forward rejection and unauthorized-repository refusal.
 * Run from the repository root with credentials scoped to test-app (gh and git):
 *   node --experimental-transform-types scripts/runtime-validation/external-delivery.ts
 * Node resolves the `.js` specifiers below only from a build; the 2026-12-23 run used a copy with `.ts` specifiers (15/15 checks).
 * It closes the validation PR and attempts to delete the branch afterwards.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { persistCandidateSnapshot } from "../../packages/engine/src/autonomous-run/candidate-store.js";
import { createPullRequest, fetchPullRequest, findOpenPullRequest, pullRequestMismatch } from "../../packages/engine/src/autonomous-run/github.js";
import { parseGitHubRepo, prepareWorkspace, pushBranch, remoteBranchHead } from "../../packages/engine/src/autonomous-run/workspace.js";

const REPO = "gchalono/test-app";
const BASE = "a8257eec7f306e452f62bc7308f5143e72ab4f46";
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
const BRANCH = `fusion/runtime-delivery-validation-${stamp}`;
const results: Array<{ check: string; ok: boolean; detail?: string }> = [];
const record = (check: string, ok: boolean, detail?: string) => { results.push({ check, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${check}${detail ? ` — ${detail}` : ""}`); };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const ident = ["-c", "user.name=Fusion runtime validation", "-c", "user.email=fusion@users.noreply.github.com"];

const root = mkdtempSync(join(tmpdir(), "fusion-external-delivery-"));
const runDir = join(root, "run");
mkdirSync(runDir);
let prUrl: string | undefined;
try {
  // 1. Exact-base acquisition.
  const ws = await prepareWorkspace({ repo: REPO, dir: join(root, "repo"), branch: BRANCH, baseBranch: "main", baseCommit: BASE });
  record("exact-base acquisition returns the pinned commit", ws.baseCommit === BASE, ws.baseCommit);
  record("workspace HEAD is the pinned base", git(ws.dir, "rev-parse", "HEAD") === BASE);
  const wrong = await prepareWorkspace({ repo: REPO, dir: join(root, "wrong"), branch: "x", baseBranch: "main", baseCommit: "0".repeat(40) }).then(() => "accepted", (e: Error) => e.message);
  record("an unavailable base commit is refused, never substituted", wrong !== "accepted" && /requested base commit/.test(wrong), wrong.split("\n")[0]);

  // 2. Candidate with text, non-UTF-8 text and binary changes.
  const dir = join(ws.dir, "fusion-delivery-validation");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${stamp}.txt`), `Runtime delivery validation ${stamp}\nNo product change; safe to close.\n`);
  writeFileSync(join(dir, `${stamp}-latin1.txt`), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  writeFileSync(join(dir, `${stamp}.bin`), Buffer.from([0, 255, 128, 10, 13]));
  const snap = await persistCandidateSnapshot({
    runDir, runId: `validation-${stamp}`, task: "runtime delivery validation", arm: "fusion", createdAt: new Date().toISOString(), phase: "delivering",
    models: {}, modelConfig: { delivery: { push: true, pr: true, draftPr: true } }, workspace: ws, disposition: "in_progress", verification: [], reviews: [],
  });
  const patchBytes = readFileSync(snap.patchPath!);
  record("candidate patch bytes match their content address", createHash("sha256").update(patchBytes).digest("hex") === snap.patchSha256);

  git(ws.dir, "add", "-A");
  git(ws.dir, ...ident, "commit", "-q", "-m", `Runtime delivery validation ${stamp}`);
  const commit = git(ws.dir, "rev-parse", "HEAD");
  record("run commit tree equals the candidate tree", git(ws.dir, "rev-parse", `${commit}^{tree}`) === snap.candidateTreeSha, snap.candidateTreeSha);

  // 3. Branch creation.
  await pushBranch(ws, commit, false);
  record("branch created on the external repository at the run commit", (await remoteBranchHead(ws)) === commit, BRANCH);
  // Re-push of the same commit is idempotent.
  const repush = await pushBranch(ws, commit, false).then(() => "ok", (e: Error) => e.message);
  record("re-pushing the same commit is idempotent", repush === "ok", repush.split("\n")[0]);

  // 4. Pull request publication and verification.
  const gh = parseGitHubRepo(ws.repo)!;
  const pr = await createPullRequest({ ...gh, head: BRANCH, base: "main", title: `[runtime validation] delivery ${stamp}`, body: "Credential-scoped runtime delivery validation (no model call). Safe to close; the branch is deleted after validation.", draft: true }, ws.dir);
  prUrl = pr.url;
  const problems = pullRequestMismatch(pr, { ...gh, head: BRANCH, base: "main", commit, draft: true });
  record("draft PR opened for exactly the delivered commit, branch and base", problems.length === 0, problems.join("; ") || pr.url);
  const reread = await fetchPullRequest(pr.url, ws.dir);
  record("saved PR URL revalidates against GitHub", pullRequestMismatch(reread, { ...gh, head: BRANCH, base: "main", commit, draft: true }).length === 0);

  // 5. Idempotency: an interrupted run must recover the existing PR, and a duplicate create must fail loudly.
  const recovered = await findOpenPullRequest({ ...gh, head: BRANCH }, commit, ws.dir);
  record("resume recovers the already-open PR instead of opening a duplicate", recovered?.url === pr.url, recovered?.url);
  const unrelated = await findOpenPullRequest({ ...gh, head: BRANCH }, "f".repeat(40), ws.dir);
  record("an open PR for a different head commit is not adopted", unrelated === undefined);
  const duplicate = await createPullRequest({ ...gh, head: BRANCH, base: "main", title: "duplicate", body: "duplicate", draft: true }, ws.dir).then((p) => `created ${p.url}`, (e: Error) => e.message);
  record("a duplicate PR create is refused and reported", !duplicate.startsWith("created"), duplicate.slice(0, 200));

  // 6. Failure reporting: a non-fast-forward publication is rejected with Git's reason and leaves the remote unchanged.
  git(ws.dir, "checkout", "-q", "--detach", BASE);
  writeFileSync(join(ws.dir, "diverged.txt"), "diverged\n");
  git(ws.dir, "add", "diverged.txt");
  git(ws.dir, ...ident, "commit", "-q", "-m", "diverged");
  const diverged = git(ws.dir, "rev-parse", "HEAD");
  const nonFf = await pushBranch(ws, diverged, false).then(() => "accepted", (e: Error) => e.message);
  record("a non-fast-forward publication is rejected and reported", nonFf !== "accepted" && /rejected|non-fast-forward|fetch first/i.test(nonFf), nonFf.split("\n").slice(0, 3).join(" | "));
  record("the rejected publication left the remote branch at the delivered commit", (await remoteBranchHead(ws)) === commit);
  const noRepo = await pushBranch({ ...ws, repo: "https://github.com/gchalono/fusion-runtime-validation-missing-repo" }, commit, false).then(() => "accepted", (e: Error) => e.message);
  record("publication to an unauthorized or missing repository is reported", noRepo !== "accepted", noRepo.split("\n").slice(0, 2).join(" | "));

  writeFileSync(join(root, "summary.json"), JSON.stringify({ repo: REPO, base: BASE, branch: BRANCH, commit, candidateTreeSha: snap.candidateTreeSha, patchSha256: snap.patchSha256, prUrl, results }, null, 2));
  console.log(readFileSync(join(root, "summary.json"), "utf8"));
} finally {
  // Clean up the external side effects: close the validation PR and delete the branch.
  if (prUrl) {
    const number = prUrl.split("/").pop();
    try { execFileSync("gh", ["api", "--method", "PATCH", `repos/${REPO}/pulls/${number}`, "-f", "state=closed", "--jq", ".state"], { stdio: "pipe" }); console.log(`closed ${prUrl}`); } catch (e) { console.log(`could not close ${prUrl}: ${(e as Error).message}`); }
  }
  try { execFileSync("gh", ["api", "--method", "DELETE", `repos/${REPO}/git/refs/heads/${BRANCH}`], { stdio: "pipe" }); console.log(`deleted ${BRANCH}`); } catch (e) { console.log(`branch delete: ${(e as Error).message.split("\n")[0]}`); }
  rmSync(root, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exitCode = failed ? 1 : 0;
}
