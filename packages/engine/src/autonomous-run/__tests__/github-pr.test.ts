/**
 * FNXC:AutonomousRunDelivery 2026-12-21-19:14:
 * Codex acceptance F3: pull request creation and recovery returned only a URL, so the run never checked that GitHub's pull request is the delivered commit, from the run branch of this repository, into the run's base, with the requested draft state.
 * A fake `gh` on PATH answers with raw GitHub API JSON and applies the real `--jq` expression through jq, so the expressions themselves are exercised.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPullRequest, fetchPullRequest, findOpenPullRequest, pullRequestMismatch, type PullRequestInfo } from "../github.js";

const hasJq = (() => {
  try {
    execFileSync("jq", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const COMMIT = "a".repeat(40);
const EXPECTED = { owner: "acme", repo: "app", head: "fusion/run-1", base: "main", commit: COMMIT, draft: true };
const pr = (over: Record<string, unknown> = {}) => ({
  html_url: "https://github.com/acme/app/pull/7", draft: true, state: "open", merged: false,
  head: { sha: COMMIT, ref: "fusion/run-1", repo: { full_name: "acme/app" } },
  base: { ref: "main", repo: {full_name: "acme/app"} },
  ...over,
});

describe("pullRequestMismatch", () => {
  const info: PullRequestInfo = { url: "https://github.com/acme/app/pull/7", headSha: COMMIT, headRepo: "acme/app", headRef: "fusion/run-1", baseRepo: "acme/app", baseRef: "main", draft: true, state: "open", merged: false };

  it("accepts exactly the delivered pull request", () => {
    expect(pullRequestMismatch(info, EXPECTED)).toEqual([]);
    expect(pullRequestMismatch({ ...info, headRepo: "ACME/App" }, EXPECTED)).toEqual([]);
  });

  it("reports every drifted field, and unknown fields never match", () => {
    expect(pullRequestMismatch({ ...info, headSha: "b".repeat(40) }, EXPECTED)).toEqual([`head is ${"b".repeat(40)}, not the delivered commit ${COMMIT}`]);
    expect(pullRequestMismatch({ ...info, headRepo: "fork/app" }, EXPECTED)).toEqual(["head repository is fork/app, not acme/app"]);
    expect(pullRequestMismatch({ ...info, headRef: "other" }, EXPECTED)).toEqual(["head branch is other, not fusion/run-1"]);
    expect(pullRequestMismatch({ ...info, baseRef: "release" }, EXPECTED)).toEqual(["base is release, not main"]);
    expect(pullRequestMismatch({ ...info, draft: false }, EXPECTED)).toEqual(["draft is false, but a draft pull request was requested"]);
    expect(pullRequestMismatch({ ...info, draft: true }, { ...EXPECTED, draft: false })).toEqual(["draft is true, but a ready pull request was requested"]);
    expect(pullRequestMismatch({ ...info, state: "closed" }, EXPECTED)).toContain("pull request state is closed, not open");
    expect(pullRequestMismatch({ ...info, merged: true }, EXPECTED)).toContain("pull request merged state is true, not false");
    expect(pullRequestMismatch({ url: info.url, headSha: "", headRepo: "", headRef: "", baseRepo: "", baseRef: "", draft: undefined, state: "", merged: undefined }, EXPECTED)).toHaveLength(8);
  });
});

describe.skipIf(!hasJq)("pull request creation and recovery report what GitHub returned", () => {
  let dir: string;
  let savedPath: string | undefined;
  let savedTokens: [string | undefined, string | undefined];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fusion-fake-gh-"));
    writeFileSync(join(dir, "gh"), `#!/bin/bash
printf '%s\\0' "$@" > "${dir}/args"
cat > "${dir}/request.json"
expr=""; prev=""
for a in "$@"; do [ "$prev" = "--jq" ] && expr="$a"; prev="$a"; done
[ -n "$FAKE_GH_EXIT" ] && { echo "boom" >&2; exit "$FAKE_GH_EXIT"; }
[ -n "$FAKE_GH_NOTICE" ] && echo "A new release of gh is available: 2.99.0" >&2
jq -c "$expr" "${dir}/response.json"
`);
    chmodSync(join(dir, "gh"), 0o755);
    savedPath = process.env.PATH;
    savedTokens = [process.env.GH_TOKEN, process.env.GITHUB_TOKEN];
    process.env.PATH = `${dir}:${savedPath}`;
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_TOKEN;
    delete process.env.FAKE_GH_EXIT;
    delete process.env.FAKE_GH_NOTICE;
  });

  afterEach(() => {
    process.env.PATH = savedPath;
    if (savedTokens[0] !== undefined) process.env.GH_TOKEN = savedTokens[0];
    if (savedTokens[1] !== undefined) process.env.GITHUB_TOKEN = savedTokens[1];
    delete process.env.FAKE_GH_EXIT;
    delete process.env.FAKE_GH_NOTICE;
  });

  const args = () => readFileSync(join(dir, "args"), "utf8").split("\0").filter(Boolean);

  it("creation returns head SHA, head repository and branch, base and draft state", async () => {
    writeFileSync(join(dir, "response.json"), JSON.stringify(pr()));
    const info = await createPullRequest({ owner: "acme", repo: "app", head: "fusion/run-1", base: "main", title: "t", body: "b", draft: true }, dir);
    expect(info).toEqual({ url: "https://github.com/acme/app/pull/7", headSha: COMMIT, headRepo: "acme/app", headRef: "fusion/run-1", baseRepo: "acme/app", baseRef: "main", draft: true, state: "open", merged: false });
    expect(args()).toEqual(expect.arrayContaining(["repos/acme/app/pulls", "--input", "-", "--method", "POST"]));
    expect(args().some((arg) => arg.includes("body=") || arg.includes("title="))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, "request.json"), "utf8"))).toEqual({ title: "t", head: "fusion/run-1", base: "main", body: "b", draft: true });
    expect(pullRequestMismatch(info, EXPECTED)).toEqual([]);
  });

  it("does not put a large or sensitive report on argv and does not hit the Linux per-argument cap", async () => {
    writeFileSync(join(dir, "response.json"), JSON.stringify(pr()));
    const secret = "sensitive operator assignment";
    const body = secret + "x".repeat(260_000);
    const result = await createPullRequest({ owner: "acme", repo: "app", head: "fusion/run-1", base: "main", title: "t", body, draft: true }, dir);
    expect(result.headSha).toBe(COMMIT);
    expect(args().join(" ")).not.toContain(secret);
    expect(args().join(" ")).not.toContain("x".repeat(300));
    expect(JSON.parse(readFileSync(join(dir, "request.json"), "utf8")).body).toBe(body);
  });

  it("a pull request GitHub opened differently is reported as drift, not accepted by its URL", async () => {
    writeFileSync(join(dir, "response.json"), JSON.stringify(pr({ draft: false, base: { ref: "release", repo: {full_name: "acme/app"} }, head: { sha: "c".repeat(40), ref: "fusion/run-1", repo: { full_name: "fork/app" } } })));
    const info = await createPullRequest({ owner: "acme", repo: "app", head: "fusion/run-1", base: "main", title: "t", body: "b", draft: true }, dir);
    expect(pullRequestMismatch(info, EXPECTED)).toHaveLength(4);
  });

  it("creation fails loudly when gh fails and no token is set", async () => {
    writeFileSync(join(dir, "response.json"), "{}");
    process.env.FAKE_GH_EXIT = "1";
    await expect(createPullRequest({ owner: "acme", repo: "app", head: "h", base: "main", title: "t", body: "b" }, dir)).rejects.toThrow(/could not create pull request: gh failed \(boom\) and no GH_TOKEN\/GITHUB_TOKEN is set/);
  });

  // FNXC:AutonomousRunDelivery 2026-12-23-23:12: a publication refusal must keep gh's own reason when the REST fallback also fails (external validation reported only "fetch failed" for a duplicate PR).
  it("keeps gh's reason when the REST fallback cannot connect or GitHub refuses it", async () => {
    writeFileSync(join(dir, "response.json"), "{}");
    process.env.FAKE_GH_EXIT = "1";
    process.env.GH_TOKEN = "test-token";
    try {
      vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
      await expect(createPullRequest({ owner: "acme", repo: "app", head: "h", base: "main", title: "t", body: "b" }, dir)).rejects.toThrow(/gh failed \(boom\); REST fallback failed \(fetch failed\)/);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "Validation Failed", errors: [{ message: "A pull request already exists for acme:h." }] }), { status: 422 })));
      await expect(createPullRequest({ owner: "acme", repo: "app", head: "h", base: "main", title: "t", body: "b" }, dir)).rejects.toThrow(/HTTP 422 Validation Failed; A pull request already exists for acme:h\. \(gh: boom\)/);
    } finally {
      vi.unstubAllGlobals();
      delete process.env.GH_TOKEN;
    }
  });

  it("recovery adopts only the open pull request whose head is the run's commit, with its full details", async () => {
    writeFileSync(join(dir, "response.json"), JSON.stringify([pr({ html_url: "https://github.com/acme/app/pull/1", head: { sha: "d".repeat(40), ref: "fusion/run-1", repo: { full_name: "acme/app" } } }), pr()]));
    const info = await findOpenPullRequest({ owner: "acme", repo: "app", head: "fusion/run-1" }, COMMIT, dir);
    expect(info).toEqual({ url: "https://github.com/acme/app/pull/7", headSha: COMMIT, headRepo: "acme/app", headRef: "fusion/run-1", baseRepo: "acme/app", baseRef: "main", draft: true, state: "open", merged: false });
    expect(args()[1]).toBe(`repos/acme/app/pulls?state=open&head=${encodeURIComponent("acme:fusion/run-1")}`);
    writeFileSync(join(dir, "response.json"), JSON.stringify([pr({ head: { sha: "d".repeat(40), ref: "fusion/run-1", repo: { full_name: "acme/app" } } })]));
    expect(await findOpenPullRequest({ owner: "acme", repo: "app", head: "fusion/run-1" }, COMMIT, dir)).toBeUndefined();
    writeFileSync(join(dir, "response.json"), "[]");
    expect(await findOpenPullRequest({ owner: "acme", repo: "app", head: "fusion/run-1" }, COMMIT, dir)).toBeUndefined();
  });

  // FNXC:AutonomousRunDelivery 2026-12-23-23:49: gh stderr (update notices, warnings) was merged into the parsed JSON, so a pull request GitHub created, an open one to adopt on resume, or a saved one to revalidate read as failures.
  it("reads GitHub's answer from stdout even when gh writes a notice to stderr, on creation, recovery and revalidation", async () => {
    process.env.FAKE_GH_NOTICE = "1";
    writeFileSync(join(dir, "response.json"), JSON.stringify(pr()));
    const created = await createPullRequest({ owner: "acme", repo: "app", head: "fusion/run-1", base: "main", title: "t", body: "b", draft: true }, dir);
    expect(pullRequestMismatch(created, EXPECTED)).toEqual([]);
    const revalidated = await fetchPullRequest("https://github.com/acme/app/pull/7", dir);
    expect(revalidated).toEqual(created);
    writeFileSync(join(dir, "response.json"), JSON.stringify([pr()]));
    expect(await findOpenPullRequest({ owner: "acme", repo: "app", head: "fusion/run-1" }, COMMIT, dir)).toEqual(created);
  });

  it("names gh's stderr, not its stdout, when revalidation fails", async () => {
    writeFileSync(join(dir, "response.json"), "{}");
    process.env.FAKE_GH_EXIT = "1";
    await expect(fetchPullRequest("https://github.com/acme/app/pull/7", dir)).rejects.toThrow("could not revalidate saved pull request: boom");
  });
});
