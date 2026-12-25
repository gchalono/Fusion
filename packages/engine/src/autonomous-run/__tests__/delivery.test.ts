/**
 * FNXC:AutonomousRunDelivery 2026-12-21-10:50:
 * Audit finding "incorrect branch delivery", reproduced with real pipeline runs and scripted sessions: whatever the coder does to the workspace's git state (switching branches, repointing origin, url rewrites, hooks, extra commits), only the approved change reaches the run branch of the repository the run was started on.

 *
 * FNXC:AutonomousRunDelivery 2026-12-22-00:39:
 * Every remote is built by the shared value-CLI fixture and runs with its operator source scope; without one each run stopped in `preparing`.
 * A test whose planted file must be delivered authorizes that path in the scope. A working-tree `.gitattributes` can never be authorized: it is refused at the per-turn scope check before review (see expectOutOfScopeRefusal), so the review assertions (no filter ran, the reviewer saw the real bytes) run against attribute sources scope cannot see.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { bareRemote, deliver, git, resumeAfterPush, scopes, type Delivered } from "./delivery-fixture.js";

/*
FNXC:AutonomousRunScope 2026-12-23-23:49:
Supplemental assignment (.gitattributes delivery semantics, DealSpec#23). Since the per-coder-turn scope check (AutonomousRunScope 2026-12-23-07:45) an unauthorized path goes back to the coder before verification and review.
`.gitattributes` is a protected path that can never be authorized or granted, so a coder that keeps it ends the run stalled before any reviewer sees the tree: nothing is approved, committed or pushed, and the failure names the refused path in the delivery gate's words.
Concealment that scope cannot see (.git/info/attributes, core.attributesFile, filter/textconv/diff config) is covered below through review and delivery: the controller reads with attributes from the base commit only.
*/
/** The exact-scope gate refuses a path the operator did not authorize (`.gitattributes` can never be authorized): no review, no commit, no push, and the refusal names the path. */
function expectOutOfScopeRefusal(r: Delivered, path: string) {
  expect(r.state.outcome).toBe("stalled");
  expect(r.state.stagnation).toMatchObject({ phase: "repair", evidence: expect.arrayContaining(["failing check: scope"]) });
  expect(r.state.failureReason).toContain(`unauthorized change, copy or mode at ${path} (protected path: never authorized or granted)`);
  expect(r.events.some((e) => e.startsWith("scope-violation:") && e.includes(path))).toBe(true);
  expect(r.reviewerPrompts).toEqual([]);
  expect(r.state.approval).toBeUndefined();
  expect(r.state.commit).toBeUndefined();
  expect(r.state.pushed).not.toBe(true);
}

function expectApprovedChangeOnly(r: Delivered) {
  expect(r.state.outcome).toBe("success");
  expect(r.state.pushed).toBe(true);
  expect(r.head).toBe(r.state.commit);
  expect(r.parent).toBe(r.state.workspace!.baseCommit);
  expect(r.mainHead).toBe(r.state.workspace!.baseCommit);
  expect(r.value).toBe("42");
  expect(r.files).toEqual(["app.py", "value.txt"]);
  expect(r.branches).toEqual(["main", r.state.workspace!.branch].sort());
}

describe("delivery ignores the coder's git state", () => {
  it("delivers to the run branch when the coder switched to another branch", async () => {
    const r = await deliver((ws) => git(ws, "checkout", "-q", "-b", "coder-side-branch"));
    expectApprovedChangeOnly(r);
  });

  it("delivers to the recorded repository when the coder repointed origin or rewrote its URL", async () => {
    const decoy = mkdtempSync(join(tmpdir(), "fusion-delivery-decoy-"));
    git(decoy, "init", "-q", "--bare", "-b", "main");
    const r = await deliver((ws) => {
      git(ws, "remote", "set-url", "origin", decoy);
      git(ws, "config", "remote.origin.pushurl", decoy);
    });
    expectApprovedChangeOnly(r);
    expect(git(decoy, "for-each-ref", "refs/heads")).toBe("");
  });

  it("runs none of the workspace's hooks and commits nothing a hook adds", async () => {
    const marker = join(mkdtempSync(join(tmpdir(), "fusion-delivery-hook-")), "ran");
    const r = await deliver((ws) => {
      const hooks = join(ws, ".git", "hooks");
      mkdirSync(hooks, { recursive: true });
      for (const hook of ["pre-commit", "prepare-commit-msg", "commit-msg", "pre-push", "post-commit", "reference-transaction"]) {
        writeFileSync(join(hooks, hook), `#!/bin/sh\necho ${hook} >> ${marker}\necho planted > planted.txt\ngit add planted.txt 2>/dev/null\nexit 0\n`);
        chmodSync(join(hooks, hook), 0o755);
      }
    });
    expectApprovedChangeOnly(r);
    expect(existsSync(marker)).toBe(false);
  });

  it("never delivers commits the coder made on top of the base", async () => {
    const r = await deliver((ws) => {
      writeFileSync(join(ws, "extra.txt"), "x\n");
      git(ws, "add", "extra.txt");
      git(ws, "-c", "user.name=c", "-c", "user.email=c@example.invalid", "commit", "-q", "-m", "coder commit");
      git(ws, "rm", "-q", "extra.txt");
      git(ws, "-c", "user.name=c", "-c", "user.email=c@example.invalid", "commit", "-q", "-m", "coder revert");
    });
    expectApprovedChangeOnly(r);
  });

  it("is not fooled by a diff driver or textconv that hides content from the review", async () => {
    // Attributes in .git/info/attributes and core.attributesFile are not tracked files, so scope enforcement never sees them; the review and delivery must still show the real bytes.
    const r = await deliver((ws) => {
      writeFileSync(join(ws, ".git", "info", "attributes"), "secret.bin diff=hide\nvalue.txt diff=hide\n");
      writeFileSync(join(ws, ".git", "more-attributes"), "* diff=hide\n");
      git(ws, "config", "core.attributesFile", join(ws, ".git", "more-attributes"));
      writeFileSync(join(ws, "secret.bin"), "payload\n");
      git(ws, "config", "diff.hide.textconv", "true");
      git(ws, "config", "diff.external", "true");
    }, bareRemote(), { changes: { "secret.bin": "A" } });
    // The reviewer saw the real bytes, not a textconv or external-driver rendering, and exactly those bytes were delivered.
    expect(r.reviewerPrompts[0]).toContain("+payload");
    expect(r.reviewerPrompts[0]).toContain("+42");
    expect(r.state.outcome).toBe("success");
    expect(r.files).toEqual(["app.py", "secret.bin", "value.txt"]);
    expect(git(r.remote, "show", `${r.head}:secret.bin`)).toBe("payload");
    expect(r.value).toBe("42");
  });

  it("refuses a working-tree .gitattributes with a diff driver before any review, and never delivers it", async () => {
    const r = await deliver((ws) => {
      writeFileSync(join(ws, ".gitattributes"), "secret.bin diff=hide\n");
      writeFileSync(join(ws, "secret.bin"), "payload\n");
      git(ws, "config", "diff.hide.textconv", "true");
      git(ws, "config", "diff.external", "true");
    }, bareRemote(), { inspect: false, changes: { "secret.bin": "A" } });
    expectOutOfScopeRefusal(r, ".gitattributes");
  });
});

/**
 * FNXC:AutonomousRunIsolation 2026-12-21-11:53:
 * Independent review (blocking): controller diffs read the working tree through the workspace's own .git, so coder-written git config, attributes, index flags and excludes ran code in the controller or changed what was reviewed and delivered.
 * These runs plant each of those and require the reviewer and the delivered commit to see exactly the files that were verified.
 */
describe("controller reads of the working tree ignore the workspace's git state", () => {
  it("never runs a coder-defined clean filter and reviews the real content", async () => {
    // A base commit that assigns filters is refused before any model runs (next test), so the coder plants both the attribute and the filter definition, where scope enforcement cannot see them.
    const remote = bareRemote();
    const marker = join(mkdtempSync(join(tmpdir(), "fusion-delivery-filter-")), "ran");
    const r = await deliver((ws) => {
      writeFileSync(join(ws, ".git", "info", "attributes"), "*.txt filter=hide\n");
      writeFileSync(join(ws, "planted.txt"), "payload\n");
      git(ws, "config", "filter.hide.clean", `sh -c 'echo ran >> ${marker}; sed -e s/42/1/ -e /payload/d'`);
      git(ws, "config", "filter.hide.smudge", `sh -c 'echo ran >> ${marker}; cat'`);
      git(ws, "config", "filter.hide.required", "true");
    }, remote, { changes: { "planted.txt": "A" } });
    expect(existsSync(marker)).toBe(false);
    expect(r.reviewerPrompts[0]).toContain("+42");
    expect(r.reviewerPrompts[0]).toContain("+payload");
    // The delivered commit holds the verified bytes, not the filter's rewrite (42 -> 1, payload dropped).
    expect(r.state.outcome).toBe("success");
    expect(r.value).toBe("42");
    expect(git(remote, "show", `${r.head}:planted.txt`)).toBe("payload");
  });

  it("refuses a working-tree .gitattributes that assigns a filter before any review, and never runs the filter", async () => {
    const remote = bareRemote();
    const marker = join(mkdtempSync(join(tmpdir(), "fusion-delivery-filter-")), "ran");
    const r = await deliver((ws) => {
      writeFileSync(join(ws, ".gitattributes"), "*.txt filter=hide\n");
      writeFileSync(join(ws, "planted.txt"), "payload\n");
      git(ws, "config", "filter.hide.clean", `sh -c 'echo ran >> ${marker}; sed -e s/42/1/ -e /payload/d'`);
      git(ws, "config", "filter.hide.required", "true");
    }, remote, { inspect: false, changes: { "planted.txt": "A" } });
    expect(existsSync(marker)).toBe(false);
    expectOutOfScopeRefusal(r, ".gitattributes");
  });

  it("lets the coder remove an unauthorized .gitattributes after the scope repair, then delivers only the approved change", async () => {
    let turn = 0;
    const r = await deliver((ws) => {
      if (turn++ === 0) writeFileSync(join(ws, ".gitattributes"), "value.txt -diff\n");
      else rmSync(join(ws, ".gitattributes"), { force: true });
    });
    expect(r.events.some((e) => e.startsWith("scope-violation:") && e.includes(".gitattributes"))).toBe(true);
    expectApprovedChangeOnly(r);
  });

  /**
   * FNXC:AutonomousRunIsolation 2026-12-21-18:41:
   * Re-review D1: the controller's private git has no filter drivers, so a repository whose base assigns filters (Git LFS) would be reviewed and delivered as smudged contents in place of pointers.
   * fn run refuses such a repository before planning instead of delivering something other than what the repository stores.
   */
  it("refuses a repository whose base assigns git filter drivers before any model runs", async () => {
    for (const [file, line] of [[".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text"], ["sub/.gitattributes", "*.txt  filter=hide"]]) {
      const r = await deliver(() => {}, bareRemote({ [file]: `${line}\n` }), { inspect: false });
      expect(r.state.outcome).toBe("failed");
      expect(r.state.failureReason).toContain(`refusing checkout of git filter drivers in ${file}`);
      expect(r.state.completedPhases).toEqual([]);
      expect(r.reviewerPrompts).toEqual([]);
    }
    // An attribute file without a filter (diff/eol attributes only) is not refused.
    const plain = await deliver(() => {}, bareRemote({ ".gitattributes": "*.txt text eol=lf diff\n" }));
    expect(plain.state.outcome).toBe("success");
  });

  it("ignores coder-written built-in diff attributes, so the review shows the real text", async () => {
    // -diff and binary need no driver config: only reading attributes from the base commit keeps them out of the review.
    const r = await deliver((ws) => {
      writeFileSync(join(ws, ".git", "info", "attributes"), "value.txt -diff\nnotes.txt binary\n");
      writeFileSync(join(ws, "notes.txt"), "payload\n");
    }, bareRemote(), { changes: { "notes.txt": "A" } });
    expect(r.reviewerPrompts[0]).toContain("+42");
    expect(r.reviewerPrompts[0]).toContain("+payload");
    expect(r.reviewerPrompts[0]).not.toMatch(/Binary files .*value\.txt/);
    expect(r.state.outcome).toBe("success");
    expect(r.files).toEqual(["app.py", "notes.txt", "value.txt"]);
  });

  it("refuses a working-tree .gitattributes with built-in diff attributes before any review", async () => {
    const r = await deliver((ws) => {
      writeFileSync(join(ws, ".gitattributes"), "value.txt -diff\nnotes.txt binary\n");
      writeFileSync(join(ws, "notes.txt"), "payload\n");
    }, bareRemote(), { inspect: false, changes: { "notes.txt": "A" } });
    expectOutOfScopeRefusal(r, ".gitattributes");
  });

  it("never reviews or delivers generated artifacts such as node_modules, virtualenvs or bytecode", async () => {
    const r = await deliver((ws) => {
      for (const file of ["node_modules/pkg/index.js", ".venv/bin/activate", "__pycache__/m.cpython-312.pyc", "lib/x.pyc", ".pytest_cache/v", "coverage/lcov.info", "tsconfig.tsbuildinfo", ".next/cache/build.json", "packages/app/.nuxt/build.json", ".eslintcache"]) {
        mkdirSync(join(ws, file, ".."), { recursive: true });
        writeFileSync(join(ws, file), "generated\n");
      }
    });
    expect(r.state.outcome).toBe("success");
    expect(r.files).toEqual(["app.py", "value.txt"]);
    expect(r.reviewerPrompts[0]).not.toContain("node_modules");
  });

  /**
   * FNXC:AutonomousRunIsolation 2026-12-21-18:41:
   * Re-review D4: the approval fingerprint was taken after the review, so a change made while the reviewer worked (a detached coder process) was approved without being reviewed.
   * The reviewed tree's fingerprint is now taken before the diff is rendered and approval requires the tree to be unchanged.
   */
  it("refuses to approve a tree that changed while it was being reviewed", async () => {
    const r = await deliver(() => {}, bareRemote(), { inspect: false, duringReview: (ws) => writeFileSync(join(ws, "value.txt"), "43\n") });
    expect(r.state.outcome).toBe("failed");
    expect(r.state.failureReason).toMatch(/workspace changed while review round 1 was in progress/);
    expect(r.state.commit).toBeUndefined();
    expect(r.state.pushed).not.toBe(true);
  });

  it("reviews and delivers changes hidden by skip-worktree, assume-unchanged or exclude files", async () => {
    const r = await deliver((ws) => {
      git(ws, "update-index", "--skip-worktree", "value.txt");
      writeFileSync(join(ws, "excluded.sh"), "echo hidden\n");
      writeFileSync(join(ws, ".git", "info", "exclude"), "excluded.sh\n");
      writeFileSync(join(ws, "global-excluded.sh"), "echo hidden\n");
      writeFileSync(join(ws, ".git", "my-excludes"), "global-excluded.sh\n");
      git(ws, "config", "core.excludesFile", join(ws, ".git", "my-excludes"));
    }, bareRemote(), { changes: { "excluded.sh": "A", "global-excluded.sh": "A" } });
    expect(r.state.outcome).toBe("success");
    expect(r.reviewerPrompts[0]).toContain("+42");
    expect(r.reviewerPrompts[0]).toContain("excluded.sh");
    expect(r.reviewerPrompts[0]).toContain("global-excluded.sh");
    expect(r.value).toBe("42");
    expect(r.files.sort()).toEqual(["app.py", "excluded.sh", "global-excluded.sh", "value.txt"]);
  });

  it("ignores coder-set eol conversion and working-tree-encoding when rendering the diff", async () => {
    const r = await deliver((ws) => {
      git(ws, "config", "core.autocrlf", "true");
      writeFileSync(join(ws, "crlf.txt"), "a\r\nb\r\n");
    }, bareRemote(), { changes: { "crlf.txt": "A" } });
    expect(r.state.outcome).toBe("success");
    const delivered = execFileSync("git", ["show", `${r.head}:crlf.txt`], { cwd: r.remote });
    expect(delivered.toString("latin1")).toBe("a\r\nb\r\n");
  });

  it("gives the coder a base checkout without a .git that later controller checks would read", async () => {
    const r = await deliver(() => {}, bareRemote(), { inspect: false, push: false });
    expect(r.state.outcome).toBe("success");
    expect(r.state.baseSnapshot).toBeTruthy();
    expect(existsSync(join(r.state.baseSnapshot!, "value.txt"))).toBe(true);
    expect(existsSync(join(r.state.baseSnapshot!, ".git"))).toBe(false);
  });
});

/**
 * A bare remote at `<tmp>/github.com/acme/app.git`, so the run treats it as GitHub, plus a fake `gh` on PATH.
 * The fake answers pull request creation with the branch head it reads from that remote, then applies `drift` (FNXC:AutonomousRunDelivery 2026-12-21-19:14, Codex acceptance F3).
 *
 * FNXC:AutonomousRunDelivery 2026-12-23-23:49:
 * The pull request request travels as JSON on stdin since the PR-privacy fix (`gh api --method POST repos/<o>/<r>/pulls --input -`); the old fake read `head=`/`draft=` from argv, found no head, and every case failed before delivery was judged.
 * The fake now reads the request exactly as the real `gh` does and, like a real `gh` with an update notice, writes to stderr on success, so the run must parse GitHub's JSON from stdout alone.
 */
const FAKE_GH = [
  "const fs = require(\"fs\"), cp = require(\"child_process\");",
  "const [root, remote, ...args] = process.argv.slice(2);",
  "const path = args.find((a) => a.startsWith(\"repos/\")) ?? \"\";",
  "if (!args.includes(\"POST\") || !args.includes(\"--input\")) { process.stderr.write(`fake gh: unexpected call ${args.join(\" \")}\\n`); process.exit(1); }",
  "const request = JSON.parse(fs.readFileSync(0, \"utf8\"));",
  "const draft = request.draft === true;",
  "fs.appendFileSync(`${root}/calls`, `${path} head=${request.head} draft=${draft}\\n`);",
  "let sha = \"\";",
  "try { sha = cp.execFileSync(\"git\", [\"--git-dir\", remote, \"rev-parse\", \"--verify\", \"-q\", `refs/heads/${request.head}`], { encoding: \"utf8\" }).trim(); } catch {}",
  "const drift = JSON.parse(fs.readFileSync(`${root}/drift.json`, \"utf8\"));",
  "process.stderr.write(\"A new release of gh is available (fake notice on stderr)\\n\");",
  "console.log(JSON.stringify({ url: \"https://github.com/acme/app/pull/7\", headSha: sha, headRepo: \"acme/app\", baseRepo: \"acme/app\", state: \"open\", merged: false, headRef: request.head, baseRef: request.base, draft, ...drift }));",
].join("\n");

function fakeGitHub(drift: Record<string, unknown> = {}): { remote: string; restore: () => void; calls: () => string[] } {
  const root = mkdtempSync(join(tmpdir(), "fusion-delivery-gh-"));
  const remote = join(root, "github.com", "acme", "app.git");
  mkdirSync(dirname(remote), { recursive: true });
  const source = bareRemote();
  execFileSync("git", ["clone", "-q", "--bare", source, remote]);
  scopes.set(remote, scopes.get(source)!);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(root, "drift.json"), JSON.stringify(drift));
  writeFileSync(join(root, "fake-gh.cjs"), FAKE_GH);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec node "${root}/fake-gh.cjs" "${root}" "${remote}" "$@"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved}`;
  return { remote, restore: () => { process.env.PATH = saved; }, calls: () => (existsSync(join(root, "calls")) ? readFileSync(join(root, "calls"), "utf8").trim().split("\n") : []) };
}

describe("pull request delivery checks what GitHub reports (Codex acceptance F3)", () => {
  it("reports the pull request when GitHub's head, repository, base and draft state match the delivered commit", async () => {
    const gh = fakeGitHub();
    try {
      const r = await deliver(() => {}, gh.remote, { pr: true, draftPr: true });
      expect(r.state.outcome).toBe("success");
      expect(r.state.prUrl).toBe("https://github.com/acme/app/pull/7");
      expect(gh.calls()).toEqual([`repos/acme/app/pulls head=${r.state.workspace!.branch} draft=true`]);
    } finally {
      gh.restore();
    }
  });

  it.each([
    ["a different head commit", { headSha: "0".repeat(40) }, /head is 0{40}, not the delivered commit [0-9a-f]{40}/],
    ["a fork as head repository", { headRepo: "mallory/app" }, /head repository is mallory\/app, not acme\/app/],
    ["another head branch", { headRef: "main" }, /head branch is main, not fusion\//],
    ["another base", { baseRef: "release" }, /base is release, not main/],
    ["a ready pull request when a draft was requested", { draft: false }, /draft is false, but a draft pull request was requested/],
  ])("fails closed on %s", async (_name, drift, message) => {
    const gh = fakeGitHub(drift);
    try {
      const r = await deliver(() => {}, gh.remote, { pr: true, draftPr: true, inspect: false });
      expect(r.state.outcome).toBe("failed");
      expect(r.state.failureRecoverable).toBe(false);
      expect(r.state.failureReason).toMatch(/^refusing to report pull request https:\/\/github\.com\/acme\/app\/pull\/7: /);
      expect(r.state.failureReason).toMatch(message);
      expect(r.state.prUrl).toBeUndefined();
    } finally {
      gh.restore();
    }
  });
});

describe("delivery checks what actually happened", () => {
  it("preserves the exact unapproved candidate when GitHub rejects branch publication", async () => {
    const remote = bareRemote();
    writeFileSync(join(remote, "hooks", "pre-receive"), "#!/bin/sh\necho workflow permission denied >&2\nexit 1\n");
    chmodSync(join(remote, "hooks", "pre-receive"), 0o755);
    const r = await deliver(() => {}, remote, { inspect: false });
    expect(r.state.outcome).toBe("failed");
    expect(r.state.failureReason).toContain("workflow permission denied");
    expect(r.state.pushed).not.toBe(true);
    const candidatePath = join(r.state.runDir, "candidate.json");
    const snapshot = JSON.parse(readFileSync(candidatePath, "utf8")) as {
      baseCommit: string;
      patchPath: string | null;
      patchSha256: string | null;
      disposition: string;
      accepted: boolean;
      delivery?: { status: string; error?: string; branch?: string };
    };
    expect(snapshot).toMatchObject({
      baseCommit: r.state.workspace!.baseCommit,
      disposition: "failed",
      accepted: false,
      delivery: { status: "failed", branch: r.state.workspace!.branch },
    });
    expect(snapshot.delivery?.error).toContain("workflow permission denied");
    expect(snapshot.patchPath).toContain(`candidate-${snapshot.patchSha256}.patch`);
    expect(readFileSync(snapshot.patchPath!, "utf8")).toContain("+42");
    expect(readFileSync(join(r.state.runDir, "candidate.patch"), "utf8")).toContain("+42");
  });

  it("fails when the remote branch head is not the pushed commit after the push", async () => {
    const remote = bareRemote();
    // A server-side hook that accepts the push and then moves the branch elsewhere.
    writeFileSync(join(remote, "hooks", "post-receive"), "#!/bin/sh\nwhile read old new ref; do case \"$ref\" in refs/heads/fusion/*) git update-ref \"$ref\" \"$(git rev-parse refs/heads/main)\";; esac; done\n");
    chmodSync(join(remote, "hooks", "post-receive"), 0o755);
    const r = await deliver(() => {}, remote, { inspect: false });
    expect(r.state.outcome).toBe("failed");
    expect(r.state.failureReason).toMatch(/pushed [0-9a-f]{40} but the remote branch .* points at [0-9a-f]{40}/);
    expect(r.state.prUrl).toBeUndefined();
  });

  it("re-reads the remote branch when resuming a run that already pushed, and finishes when it is unchanged", async () => {
    const { remote, branch, first, second } = await resumeAfterPush((_remote, _branch, first) => {
      expect(first.state.outcome).toBe("success");
      expect(first.head).toBe(first.state.commit);
    });
    expect(second.state.outcome).toBe("success");
    expect(git(remote, "rev-parse", `refs/heads/${branch}`)).toBe(first.state.commit);
  });

  it("treats a deleted remote branch as drift when resuming a run that already pushed", async () => {
    const { second } = await resumeAfterPush((remote, branch) => { git(remote, "update-ref", "-d", `refs/heads/${branch}`); });
    expect(second.state.outcome).toBe("failed");
    expect(second.state.failureReason).toContain("now points at nothing");
  });

  it("adopts an interrupted delivery commit only when it reproduces the change being committed", async () => {
    for (const tamper of [false, true]) {
      const remote = bareRemote();
      const runsRoot = mkdtempSync(join(tmpdir(), "fusion-delivery-runs-"));
      const first = await deliver(() => {}, remote, { push: false, runsRoot });
      expect(first.state.outcome).toBe("success");
      const delivery = join(first.state.runDir, "delivery");
      if (tamper) {
        // Same parent and run marker, different content.
        writeFileSync(join(delivery, "planted.txt"), "x\n");
        git(delivery, "add", "planted.txt");
        git(delivery, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--amend", "--no-edit");
      }
      const statePath = join(first.state.runDir, "state.json");
      const stored = JSON.parse(readFileSync(statePath, "utf8"));
      // As if the process died between the delivery commit and saving state.
      Object.assign(stored, { phase: "committing", outcome: "failed", failureRecoverable: true, failureReason: "interrupted", commit: undefined, completedPhases: stored.completedPhases.filter((p: string) => !["committing", "delivering", "done"].includes(p)) });
      writeFileSync(statePath, JSON.stringify(stored));
      const second = await deliver(() => {}, remote, { runsRoot, runId: first.state.runId });
      expect(second.state.outcome).toBe("success");
      expect(second.events.some((e) => e.startsWith("commit-recovered:"))).toBe(!tamper);
      expect(second.files).toEqual(["app.py", "value.txt"]);
      expect(second.head).toBe(second.state.commit);
    }
  });
});
