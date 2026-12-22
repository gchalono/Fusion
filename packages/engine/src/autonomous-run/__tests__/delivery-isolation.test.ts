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
import { binaryDiffAgainstBase, commitApprovedPatch, diffManifest, prepareDeliveryClone, pushBranch, type Workspace } from "../workspace.js";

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
