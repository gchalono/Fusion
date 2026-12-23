/**
 * FNXC:AutonomousRunIsolation 2026-12-21-18:41:
 * Re-review of the delivery fixes (D2, D3): the delivery clone's own .git/config was honored by the credentialed push, so a planted `remote.*.receivepack`, `url.*.insteadOf`, hook path or fsmonitor ran code or redirected the push.
 * Delivery git commands now run through a private git dir that never reads the clone's config; these tests plant each of those in the clone and require that nothing runs and the push reaches only the recorded repository.
 * The manifest must also keep paths that contain a TAB whole.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { binaryDiffAgainstBase, commitApprovedPatch, diffManifest, filterAttributeFiles, prepareDeliveryClone, pushBranch, type Workspace } from "../workspace.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function remoteAndWorkspace(): { remote: string; ws: Workspace } {
  const seed = mkdtempSync(join(tmpdir(), "fusion-diso-seed-"));
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, "value.txt"), "1\n");
  git(seed, "add", "-A");
  git(seed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  const remote = mkdtempSync(join(tmpdir(), "fusion-diso-remote-"));
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(seed, "push", "-q", remote, "main");
  const dir = mkdtempSync(join(tmpdir(), "fusion-diso-ws-"));
  git(dir, "clone", "-q", remote, ".");
  const baseCommit = git(dir, "rev-parse", "HEAD");
  return { remote, ws: { dir, repo: remote, baseBranch: "main", branch: "fusion/run-1", remoteWasEmpty: false, baseCommit } };
}

describe("delivery clone configuration is never honored", () => {
  it("pushes only to the recorded repository and runs nothing planted in the delivery clone's config", async () => {
    const { remote, ws } = remoteAndWorkspace();
    writeFileSync(join(ws.dir, "value.txt"), "42\n");
    const patchDir = mkdtempSync(join(tmpdir(), "fusion-diso-patch-"));
    const patchFile = join(patchDir, "changes.patch");
    writeFileSync(patchFile, await binaryDiffAgainstBase(ws));

    const delivery = await prepareDeliveryClone(ws, join(mkdtempSync(join(tmpdir(), "fusion-diso-delivery-")), "clone"));
    const marks = mkdtempSync(join(tmpdir(), "fusion-diso-marks-"));
    const hijack = mkdtempSync(join(tmpdir(), "fusion-diso-hijack-"));
    git(hijack, "init", "-q", "--bare", "-b", "main");
    const hooks = join(delivery.dir, ".git", "planted-hooks");
    mkdirSync(hooks);
    for (const hook of ["pre-push", "reference-transaction", "post-commit"]) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\necho ${hook} >> ${marks}/hook\n`);
      chmodSync(join(hooks, hook), 0o755);
    }
    const plant = (key: string, value: string) => git(delivery.dir, "config", key, value);
    plant("remote.origin.receivepack", `sh -c 'echo receivepack >> ${marks}/receivepack; exec git-receive-pack "$@"' --`);
    plant(`url.${hijack}.insteadOf`, remote);
    plant("core.hooksPath", hooks);
    plant("core.fsmonitor", `sh -c 'echo fsmonitor >> ${marks}/fsmonitor'`);
    plant("credential.helper", `!sh -c 'echo helper >> ${marks}/helper'`);
    plant("user.name", "Planted Identity");

    const commit = await commitApprovedPatch(delivery, patchFile, "Set value to 42\n\nFusion-Run: run-1");
    await pushBranch(delivery, commit, false);

    expect(existsSync(join(marks, "receivepack"))).toBe(false);
    expect(existsSync(join(marks, "hook"))).toBe(false);
    expect(existsSync(join(marks, "fsmonitor"))).toBe(false);
    expect(existsSync(join(marks, "helper"))).toBe(false);
    // The push reached the recorded repository, not the insteadOf target.
    expect(git(remote, "rev-parse", "refs/heads/fusion/run-1")).toBe(commit);
    expect(git(hijack, "for-each-ref")).toBe("");
    expect(git(remote, "show", `${commit}:value.txt`)).toBe("42");
    expect(git(remote, "log", "-1", "--format=%an", commit)).not.toBe("Planted Identity");
    expect(git(remote, "log", "-1", "--format=%B", commit)).toBe("Set value to 42\n\nFusion-Run: run-1");
  });
});

/** Run `fn` with extra process environment, restoring it afterwards. */
async function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe("independent review of #33 follow-ups (FNXC:AutonomousRunDelivery 2026-12-21-19:35)", () => {
  it("D2: preparing delivery for an empty remote runs nothing planted in the delivery clone's config", async () => {
    // The workspace of an empty remote holds only the controller's empty root commit.
    const dir = mkdtempSync(join(tmpdir(), "fusion-diso-ws-"));
    git(dir, "init", "-q", "-b", "main");
    const baseCommit = execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit-tree", "4b825dc642cb6eb9a060e54bf8d69288fbee4904", "-m", "init"], { cwd: dir, encoding: "utf8" }).trim();
    git(dir, "update-ref", "refs/heads/main", baseCommit);
    const remote = mkdtempSync(join(tmpdir(), "fusion-diso-remote-"));
    git(remote, "init", "-q", "--bare", "-b", "main");
    const ws: Workspace = { dir, repo: remote, baseBranch: "main", branch: "fusion/run-1", remoteWasEmpty: true, baseCommit };
    // `git init` copies the template's config into the delivery clone: the same keys a background process could append.
    const marks = mkdtempSync(join(tmpdir(), "fusion-diso-marks-"));
    const template = mkdtempSync(join(tmpdir(), "fusion-diso-template-"));
    writeFileSync(join(template, "config"), `[url "ext::sh -c touch% ${marks}/pwned% >&2% ;% false"]\n\tinsteadOf = ${dir}\n[protocol "ext"]\n\tallow = always\n[core]\n\tfsmonitor = sh -c 'touch ${marks}/fsmonitor'\n`);
    const delivery = await withEnv({ GIT_TEMPLATE_DIR: template }, () => prepareDeliveryClone(ws, join(mkdtempSync(join(tmpdir(), "fusion-diso-delivery-")), "clone")));
    expect(existsSync(join(marks, "pwned"))).toBe(false);
    expect(existsSync(join(marks, "fsmonitor"))).toBe(false);
    expect(git(delivery.dir, "rev-parse", "refs/heads/main")).toBe(baseCommit);
    writeFileSync(join(dir, "value.txt"), "42\n");
    const patchFile = join(mkdtempSync(join(tmpdir(), "fusion-diso-patch-")), "changes.patch");
    writeFileSync(patchFile, await binaryDiffAgainstBase(ws));
    const commit = await commitApprovedPatch(delivery, patchFile, "Add value");
    await pushBranch(delivery, commit, true);
    expect(git(remote, "rev-parse", "refs/heads/main")).toBe(baseCommit);
    expect(git(remote, "rev-parse", "refs/heads/fusion/run-1")).toBe(commit);
  });

  it("D1: finds a filter driver in the base commit however large the tree or the attribute file is", async () => {
    const build = (files: Record<string, string>, many: number) => {
      const dir = mkdtempSync(join(tmpdir(), "fusion-diso-attr-"));
      git(dir, "init", "-q", "-b", "main");
      for (const [name, content] of Object.entries(files)) {
        mkdirSync(join(dir, name, ".."), { recursive: true });
        writeFileSync(join(dir, name), content);
      }
      // A path listing far beyond the 20 KB output cap, sorting after the root .gitattributes.
      for (let i = 0; i < many; i++) {
        mkdirSync(join(dir, "src", `module_${i}`), { recursive: true });
        writeFileSync(join(dir, "src", `module_${i}`, `file_${i}.txt`), "");
      }
      git(dir, "add", "-A");
      git(dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
      return { dir, commit: git(dir, "rev-parse", "HEAD") };
    };
    const big = build({ ".gitattributes": "*.bin filter=lfs diff=lfs merge=lfs -text\n" }, 1500);
    expect(await filterAttributeFiles(big.dir, big.commit)).toEqual([".gitattributes"]);
    const longAttributes = "*.bin filter=lfs -text\n" + Array.from({ length: 2000 }, (_, i) => `*.ext${i} text`).join("\n") + "\n";
    const long = build({ ".gitattributes": longAttributes, "deep/er/.gitattributes": "*.x filter=crypt\r\n" }, 0);
    expect(await filterAttributeFiles(long.dir, long.commit)).toEqual([".gitattributes", "deep/er/.gitattributes"]);
    const clean = build({ ".gitattributes": "* text=auto eol=lf\n*.png -diff binary\n# filter=lfs in a comment is not an attribute\nnofilter=x\n" }, 1500);
    expect(await filterAttributeFiles(clean.dir, clean.commit)).toEqual([]);
  });

  it("commits with git commit's message cleanup and the operator's identity, else a Fusion identity", async () => {
    for (const globalName of ["Operator Person", undefined]) {
      const { ws } = remoteAndWorkspace();
      writeFileSync(join(ws.dir, "value.txt"), "42\n");
      const patchFile = join(mkdtempSync(join(tmpdir(), "fusion-diso-patch-")), "changes.patch");
      writeFileSync(patchFile, await binaryDiffAgainstBase(ws));
      const globalConfig = join(mkdtempSync(join(tmpdir(), "fusion-diso-global-")), "gitconfig");
      writeFileSync(globalConfig, globalName ? `[user]\n\tname = ${globalName}\n\temail = op@example.invalid\n` : "");
      const { commit, dir } = await withEnv({ GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" }, async () => {
        const delivery = await prepareDeliveryClone(ws, join(mkdtempSync(join(tmpdir(), "fusion-diso-delivery-")), "clone"));
        return { commit: await commitApprovedPatch(delivery, patchFile, "\n  \nTitle line   \n\n\n\nBody\t\n\n\nTrailer: x  \n\n"), dir: delivery.dir };
      });
      // Raw object: headers, a blank line, then the message exactly as stored.
      const raw = execFileSync("git", ["cat-file", "-p", commit], { cwd: dir, encoding: "utf8" });
      expect(raw.slice(raw.indexOf("\n\n") + 2)).toBe("Title line\n\nBody\n\nTrailer: x\n");
      const author = git(dir, "log", "-1", "--format=%an <%ae>", commit);
      expect(author).toBe(globalName ? "Operator Person <op@example.invalid>" : "Fusion <fusion@users.noreply.github.com>");
    }
  });
});

describe("diff manifest", () => {
  it("keeps a path that contains a TAB whole", async () => {
    const { ws } = remoteAndWorkspace();
    writeFileSync(join(ws.dir, "tab\tname.txt"), "x\ny\n");
    writeFileSync(join(ws.dir, "value.txt"), "42\n");
    const manifest = await diffManifest(ws);
    expect(manifest).toEqual(expect.arrayContaining([
      { path: "tab\tname.txt", status: "A", added: 2, deleted: 0, binary: false },
      { path: "value.txt", status: "M", added: 1, deleted: 1, binary: false },
    ]));
    expect(manifest).toHaveLength(2);
  });
});
